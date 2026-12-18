-- Keep Stripe's period end for reconciliation. Only access_until grants service.
ALTER TABLE public.billing_subscriptions ADD COLUMN grace_until timestamptz;
ALTER TABLE public.billing_subscriptions ADD COLUMN access_until timestamptz
  GENERATED ALWAYS AS (CASE
    WHEN status IN ('active','trialing') THEN current_period_end
    WHEN status='past_due' AND grace_until IS NOT NULL AND current_period_end IS NOT NULL
      THEN least(current_period_end, grace_until)
  END) STORED;
CREATE INDEX billing_account_access ON public.billing_subscriptions(account_id, access_until DESC);

-- FORCE RLS also applies to a non-superuser migration/function owner. Never
-- grant workers direct access to membership lists or billing records.
CREATE POLICY collection_entitlements ON public.entitlements FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY collection_memberships ON public.public_feed_memberships FOR SELECT TO CURRENT_USER
  USING (removed_at IS NULL);

-- Old rows lack the renewal start. Bound their previous grace provisionally
-- from their last update, then reconcile against Stripe on the next event.
CREATE POLICY backfill_subscriptions ON public.billing_subscriptions TO CURRENT_USER USING (true);
CREATE POLICY backfill_access ON public.entitlements FOR UPDATE TO CURRENT_USER USING (true);
UPDATE public.billing_subscriptions SET grace_until = updated_at + interval '168 hours'
  WHERE status='past_due' AND current_period_end IS NOT NULL;
WITH best AS (
  SELECT DISTINCT ON (account_id) account_id, status, access_until
  FROM public.billing_subscriptions WHERE access_until IS NOT NULL
  ORDER BY account_id, access_until DESC, (status='past_due')
)
UPDATE public.entitlements e SET
  status = CASE WHEN b.access_until <= now() THEN 'expired'
                WHEN b.status='past_due' THEN 'grace' ELSE b.status END,
  current_period_end = b.access_until
FROM best b WHERE e.account_id=b.account_id AND e.status='grace';
UPDATE public.entitlements SET status='expired', current_period_end=now()
  WHERE status='grace' AND NOT EXISTS (
    SELECT 1 FROM public.billing_subscriptions b
    WHERE b.account_id=entitlements.account_id AND b.access_until IS NOT NULL
  );
DROP POLICY backfill_access ON public.entitlements;
DROP POLICY backfill_subscriptions ON public.billing_subscriptions;

CREATE FUNCTION public.can_collect_account(p_account uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT EXISTS (
    SELECT FROM public.entitlements
    WHERE account_id=p_account AND status IN ('active','trialing','grace')
      AND current_period_end > statement_timestamp()
  )
$$;
CREATE FUNCTION public.can_collect_public(p_feed uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT EXISTS (
    SELECT FROM public.public_feed_memberships m
    JOIN public.entitlements e ON e.account_id=m.account_id
    WHERE m.feed_id=p_feed AND m.removed_at IS NULL
      AND e.status IN ('active','trialing','grace')
      AND e.current_period_end > statement_timestamp()
  )
$$;
REVOKE ALL ON FUNCTION public.can_collect_account(uuid), public.can_collect_public(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.can_collect_account(uuid), public.can_collect_public(uuid) TO pro_worker;
