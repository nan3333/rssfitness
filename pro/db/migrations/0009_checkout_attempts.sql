-- Keep the idempotency key across a lost provider response or process crash.
-- The checkout URL is a bearer link and must never be logged or stored.
CREATE TABLE billing_checkout_attempts (
  account_id uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  attempt_id uuid NOT NULL DEFAULT gen_random_uuid(),
  price_id text NOT NULL,
  customer_id text NOT NULL,
  session_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE billing_checkout_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_checkout_attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY checkout_tenant ON billing_checkout_attempts
  USING (account_id = nullif(current_setting('app.account_id', true),'')::uuid)
  WITH CHECK (account_id = nullif(current_setting('app.account_id', true),'')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON billing_checkout_attempts TO pro_app;

-- Maintenance enumerates the minimal customer bridge, never bypassing
-- tenant policies. Refuse to migrate if this would omit an overdue account.
CREATE POLICY verify_overdue_bridge ON billing_subscriptions FOR SELECT TO CURRENT_USER USING (true);
DO $$
BEGIN
  IF EXISTS (
    SELECT FROM billing_subscriptions s
    WHERE s.status='past_due' AND
      (SELECT count(*) FROM stripe_customer_account_map m WHERE m.account_id=s.account_id) <> 1
  ) THEN RAISE EXCEPTION 'Reconcile missing or ambiguous overdue customer mappings before migration';
  END IF;
END $$;
DROP POLICY verify_overdue_bridge ON billing_subscriptions;
