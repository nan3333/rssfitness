-- Start a full observation window for legacy accounts. The former device
-- last_seen_at also counts unattended refreshes and cannot establish inactivity.
ALTER TABLE public.accounts ADD COLUMN last_interaction_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX cancelled_idle_candidates ON public.entitlements(updated_at, account_id)
 WHERE status = 'cancelled';

CREATE POLICY collection_accounts ON public.accounts FOR SELECT TO CURRENT_USER USING (true);
CREATE OR REPLACE FUNCTION public.can_collect_account(p_account uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT EXISTS (
    SELECT FROM public.entitlements e
    JOIN public.accounts a ON a.id=e.account_id
    WHERE e.account_id=p_account AND a.deleted_at IS NULL
      AND e.status IN ('active','trialing','grace')
      AND e.current_period_end > statement_timestamp()
  )
$$;

-- No foreign key to the deleted account. Never retain addresses, articles,
-- billing IDs, or a raw identity here. Runtime cannot write or enumerate.
CREATE TABLE public.erasure_receipts (
  account_id uuid PRIMARY KEY,
  subject_digest bytea UNIQUE NOT NULL,
  erased_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.erasure_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.erasure_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY erasure_owner ON public.erasure_receipts TO CURRENT_USER USING (true);
CREATE POLICY erasure_identity ON public.erasure_receipts FOR SELECT TO pro_app
  USING (subject_digest = sha256(convert_to(current_setting('app.identity_subject',true),'UTF8')));
GRANT SELECT(subject_digest) ON public.erasure_receipts TO pro_app;
