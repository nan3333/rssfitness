-- Existing subscriptions predate Plus. Keep their original limit.
ALTER TABLE billing_subscriptions
  ADD COLUMN tier text NOT NULL DEFAULT 'pro' CHECK (tier IN ('pro', 'plus'));
