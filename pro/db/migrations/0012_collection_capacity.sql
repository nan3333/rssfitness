-- Match claim order even when the queue has thousands of future jobs.
CREATE INDEX public_jobs_due_idx ON public.public_feed_jobs(available_at,feed_id);
CREATE INDEX private_jobs_due_idx ON public.private_feed_jobs(available_at,account_id,feed_id);

-- The owner can already read entitlements (0006) and subscriptions (0011).
-- Include unresolved checkouts without exposing another tenant's billing data.
CREATE POLICY enrollment_attempts ON public.billing_checkout_attempts
  FOR SELECT TO CURRENT_USER USING (true);
CREATE FUNCTION public.collection_seat_available(seats integer) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT seats BETWEEN 1 AND 2 AND count(*) < seats FROM (
    SELECT account_id FROM public.billing_checkout_attempts
    UNION
    SELECT account_id FROM public.billing_subscriptions
      WHERE status NOT IN ('canceled','incomplete_expired')
    UNION
    SELECT account_id FROM public.entitlements
      WHERE status IN ('active','trialing','grace') AND current_period_end > statement_timestamp()
  ) occupied
$$;
REVOKE ALL ON FUNCTION public.collection_seat_available(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.collection_seat_available(integer) TO pro_app;
