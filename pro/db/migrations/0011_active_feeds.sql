-- Keep subscriptions, articles and stars across plan changes. Rank public
-- and private memberships together, including on passive Plus expiry.
ALTER TABLE public.public_feed_memberships ADD COLUMN preferred boolean NOT NULL DEFAULT false;
ALTER TABLE public.private_feeds ADD COLUMN preferred boolean NOT NULL DEFAULT false;
CREATE POLICY collection_private_memberships ON public.private_feeds
  FOR SELECT TO CURRENT_USER USING (removed_at IS NULL);
CREATE POLICY collection_tier ON public.billing_subscriptions
  FOR SELECT TO CURRENT_USER USING (true);

CREATE FUNCTION public.active_feed_ids(tenant uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT id FROM (
    SELECT feed_id AS id, preferred, created_at FROM public.public_feed_memberships
      WHERE account_id=tenant AND removed_at IS NULL
    UNION ALL
    SELECT id, preferred, created_at FROM public.private_feeds
      WHERE account_id=tenant AND removed_at IS NULL
  ) f ORDER BY preferred DESC, created_at, id
  LIMIT (CASE WHEN EXISTS (
    SELECT FROM public.billing_subscriptions WHERE account_id=tenant AND tier='plus'
      AND status IN ('active','trialing','past_due') AND access_until>statement_timestamp()
  ) THEN 500 ELSE 100 END)
$$;
REVOKE ALL ON FUNCTION public.active_feed_ids(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.active_feed_ids(uuid) TO pro_app;

CREATE FUNCTION public.can_collect_private(tenant uuid, source uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT public.can_collect_account(tenant)
     AND source IN (SELECT public.active_feed_ids(tenant))
$$;
REVOKE ALL ON FUNCTION public.can_collect_private(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.can_collect_private(uuid,uuid) TO pro_worker;

CREATE OR REPLACE FUNCTION public.can_collect_public(p_feed uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT EXISTS (
    SELECT FROM public.public_feed_memberships m
     WHERE m.feed_id=p_feed AND m.removed_at IS NULL
       AND public.can_collect_account(m.account_id)
       AND p_feed IN (SELECT public.active_feed_ids(m.account_id))
  )
$$;
