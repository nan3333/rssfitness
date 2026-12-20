-- Staging only. Run after setup.sql in one owner transaction on the pinned
-- test branch. The worker receives counts, never account or receipt rows.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_catalog.pg_class
    WHERE oid = to_regclass('public.staging_monitor') AND relkind = 'r'
      AND relowner = current_user::regrole
      AND obj_description(oid, 'pg_class') = 'RSS fitness staging monitor v1'
  ) THEN
    RAISE EXCEPTION 'Unexpected staging monitor table';
  END IF;
  IF EXISTS (
    SELECT FROM pg_catalog.pg_proc
    WHERE oid = to_regprocedure('public.staging_privacy_review()')
      AND (proowner <> current_user::regrole OR
        obj_description(oid, 'pg_proc') IS DISTINCT FROM 'RSS fitness staging privacy v1')
  ) THEN
    RAISE EXCEPTION 'Unexpected staging privacy function';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.staging_privacy_review()
RETURNS TABLE (
  cancelled integer, "reviewCandidates" integer, receipts integer,
  "deadlinesWithin48Hours" integer, "deadlinesPassed" integer, "recentDeadlines" integer,
  "staleCheckouts" integer
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET TimeZone = 'UTC'
AS $$
BEGIN
  -- Even owners can see a deceptively empty queue under FORCE RLS.
  -- Check every input on every sample, including pending checkouts.
  IF (WITH required(tab,pol) AS (VALUES
        ('accounts','collection_accounts'), ('entitlements','collection_entitlements'),
        ('billing_subscriptions','collection_tier'), ('billing_checkout_attempts','enrollment_attempts'),
        ('erasure_receipts','erasure_owner'))
      SELECT count(*) FROM required r
      JOIN pg_class c ON c.relnamespace='public'::regnamespace AND c.relname=r.tab
      JOIN pg_policies p ON p.schemaname='public' AND p.tablename=r.tab AND p.policyname=r.pol
      WHERE c.relkind='r' AND c.relowner=current_user::regrole AND c.relrowsecurity AND c.relforcerowsecurity
        AND p.permissive='PERMISSIVE' AND p.qual='true' AND current_user=ANY(p.roles)
        AND p.cmd IN ('SELECT','ALL')
        AND NOT EXISTS (SELECT FROM pg_policies x WHERE x.schemaname='public'
          AND x.tablename=r.tab AND x.cmd IN ('SELECT','ALL') AND x.permissive='RESTRICTIVE')
     ) <> 5 THEN
    RAISE EXCEPTION 'INCOMPLETE_VISIBILITY';
  END IF;

  -- Match the offline privacy-review.js cross-check. These are prompts for
  -- operator review, not authorization to erase or evidence of disposal.
  RETURN QUERY
    WITH candidates AS (
      SELECT a.id, greatest(a.last_interaction_at,a.created_at,e.updated_at,
        (SELECT max(b.updated_at) FROM public.billing_subscriptions b WHERE b.account_id=a.id)) AS latest
      FROM public.accounts a JOIN public.entitlements e ON a.id=e.account_id
      WHERE e.status='cancelled'
    ), account_counts AS (
      SELECT count(*)::int AS total,
        count(*) FILTER (
          WHERE c.latest + interval '6 months' <= statement_timestamp()
            AND EXISTS (SELECT FROM public.billing_subscriptions b
                        WHERE b.account_id=c.id AND b.status='canceled')
            AND NOT EXISTS (SELECT FROM public.billing_subscriptions b WHERE b.account_id=c.id
                            AND (b.status NOT IN ('canceled','incomplete_expired') OR b.access_until>now()))
            AND NOT EXISTS (SELECT FROM public.billing_checkout_attempts t WHERE t.account_id=c.id)
        )::int AS eligible
      FROM candidates c
    ), deadlines AS (
      SELECT erased_at + interval '30 days' AS due FROM public.erasure_receipts
    ), receipt_counts AS (
      SELECT count(*)::int AS total,
        count(*) FILTER (WHERE due BETWEEN now() AND now()+interval '48 hours')::int AS upcoming,
        count(*) FILTER (WHERE due < now())::int AS past,
        count(*) FILTER (WHERE due >= now()-interval '48 hours' AND due < now())::int AS recent
      FROM deadlines
    )
    SELECT a.total, a.eligible, d.total, d.upcoming, d.past, d.recent,
      (SELECT count(*)::int FROM public.billing_checkout_attempts
       WHERE created_at <= now()-interval '12 hours'
          OR (nullif(session_id,'') IS NULL AND created_at <= now()-interval '6 hours'))
    FROM account_counts a CROSS JOIN receipt_counts d;
END $$;

COMMENT ON FUNCTION public.staging_privacy_review() IS 'RSS fitness staging privacy v1';
REVOKE ALL ON FUNCTION public.staging_privacy_review() FROM PUBLIC, pro_app, pro_worker;
GRANT EXECUTE ON FUNCTION public.staging_privacy_review() TO pro_worker;

-- CREATE OR REPLACE retains old grants. Fail the transaction on unexpected
-- privileges or a schema that cannot produce a complete sample.
DO $$
BEGIN
  IF has_function_privilege('pro_app','public.staging_privacy_review()','EXECUTE') OR EXISTS (
    SELECT FROM pg_catalog.pg_proc p, aclexplode(p.proacl) a
    WHERE p.oid='public.staging_privacy_review()'::regprocedure
      AND a.grantee NOT IN (p.proowner, 'pro_worker'::regrole)
  ) THEN
    RAISE EXCEPTION 'Unexpected staging privacy access';
  END IF;
  PERFORM * FROM public.staging_privacy_review();
END $$;
