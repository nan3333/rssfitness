-- NULL means the provider has not confirmed the upcoming renewal.
-- Old periods, grants and overlapping subscriptions must never imply renewal.
ALTER TABLE public.billing_subscriptions ADD COLUMN cancel_at_period_end boolean;
