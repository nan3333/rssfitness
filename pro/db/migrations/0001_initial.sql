-- Pro schema. Apply only to a dedicated development or production database.
-- Private feed secrets are application-encrypted before they reach Postgres.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE identity_links (
  provider text NOT NULL,
  subject text NOT NULL,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, subject),
  UNIQUE (account_id, provider)
);

CREATE TABLE account_settings (
  account_id uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  label text NOT NULL DEFAULT 'Browser extension',
  platform text NOT NULL,
  refresh_token_hash bytea,
  refresh_expires_at timestamptz,
  last_device_sequence bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  UNIQUE (account_id, id)
);
CREATE POLICY device_refresh_lookup ON devices
  USING (refresh_token_hash = decode(current_setting('app.refresh_hash', true), 'hex'))
  WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);

-- OAuth device linking avoids browser-specific callback APIs (notably Safari).
-- Only hashes of the high-entropy device/access tokens are persisted.
CREATE TABLE device_authorization_requests (
  device_code_hash bytea PRIMARY KEY,
  user_code_hash bytea NOT NULL UNIQUE,
  pkce_challenge text NOT NULL,
  platform text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  approved_account_id uuid REFERENCES accounts(id) ON DELETE CASCADE,
  approved_at timestamptz,
  consumed_at timestamptz,
  failed_attempts integer NOT NULL DEFAULT 0
);
CREATE INDEX device_authorization_expiry_idx ON device_authorization_requests(expires_at);

CREATE TABLE device_access_tokens (
  token_hash bytea PRIMARY KEY,
  account_id uuid NOT NULL,
  device_id uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (account_id, device_id) REFERENCES devices(account_id, id) ON DELETE CASCADE
);
CREATE INDEX device_access_expiry_idx ON device_access_tokens(expires_at) WHERE revoked_at IS NULL;
ALTER TABLE device_access_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE device_access_tokens FORCE ROW LEVEL SECURITY;
CREATE POLICY device_token_scope ON device_access_tokens
  USING (
    token_hash = decode(current_setting('app.access_token_hash', true), 'hex') OR
    account_id = nullif(current_setting('app.account_id', true), '')::uuid
  )
  WITH CHECK (account_id = nullif(current_setting('app.account_id', true), '')::uuid);

CREATE TABLE folders (
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL,
  sort_order integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, id),
  UNIQUE (account_id, name)
);

-- Shared catalog contains only feeds explicitly enrolled as public.
CREATE TABLE public_feeds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  normalized_url text NOT NULL UNIQUE,
  title text NOT NULL DEFAULT '',
  etag text,
  last_modified text,
  checked_at timestamptz,
  next_check_at timestamptz NOT NULL DEFAULT now(),
  failures integer NOT NULL DEFAULT 0,
  last_error_code text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public_entries (
  feed_id uuid NOT NULL REFERENCES public_feeds(id) ON DELETE CASCADE,
  item_id text NOT NULL,
  link text NOT NULL DEFAULT '',
  title text NOT NULL DEFAULT '',
  published_at timestamptz,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  body text NOT NULL DEFAULT '',
  markup text NOT NULL DEFAULT '',
  images jsonb NOT NULL DEFAULT '[]'::jsonb,
  search_vector tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('simple', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(body, '')), 'B')
  ) STORED,
  PRIMARY KEY (feed_id, item_id)
);
CREATE INDEX public_entries_search_idx ON public_entries USING gin(search_vector);
CREATE INDEX public_entries_seen_idx ON public_entries(feed_id, first_seen_at DESC);

CREATE TABLE public_feed_memberships (
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  feed_id uuid NOT NULL REFERENCES public_feeds(id),
  folder_id uuid,
  display_title text NOT NULL DEFAULT '',
  overrides jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  revision bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, feed_id),
  FOREIGN KEY (account_id, folder_id) REFERENCES folders(account_id, id)
);
CREATE INDEX public_membership_feed_active_idx ON public_feed_memberships(feed_id) WHERE removed_at IS NULL;

-- A tenant-neutral count lets public workers stop fetching a shared feed after
-- its last subscriber leaves without granting worker access to memberships.
CREATE TABLE public_feed_active_counts (
  feed_id uuid PRIMARY KEY REFERENCES public_feeds(id) ON DELETE CASCADE,
  active_count integer NOT NULL CHECK (active_count >= 0)
);
CREATE FUNCTION maintain_public_feed_active_count() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' AND NEW.removed_at IS NULL THEN
    INSERT INTO public_feed_active_counts (feed_id, active_count) VALUES (NEW.feed_id, 1)
    ON CONFLICT (feed_id) DO UPDATE SET active_count = public_feed_active_counts.active_count + 1;
  ELSIF TG_OP = 'DELETE' AND OLD.removed_at IS NULL THEN
    UPDATE public_feed_active_counts SET active_count = active_count - 1 WHERE feed_id = OLD.feed_id;
  ELSIF TG_OP = 'UPDATE' AND OLD.removed_at IS NOT NULL AND NEW.removed_at IS NULL THEN
    INSERT INTO public_feed_active_counts (feed_id, active_count) VALUES (NEW.feed_id, 1)
    ON CONFLICT (feed_id) DO UPDATE SET active_count = public_feed_active_counts.active_count + 1;
  ELSIF TG_OP = 'UPDATE' AND OLD.removed_at IS NULL AND NEW.removed_at IS NOT NULL THEN
    UPDATE public_feed_active_counts SET active_count = active_count - 1 WHERE feed_id = OLD.feed_id;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER public_membership_active_count_insert
AFTER INSERT ON public_feed_memberships
FOR EACH ROW EXECUTE FUNCTION maintain_public_feed_active_count();
CREATE TRIGGER public_membership_active_count_update
AFTER UPDATE OF removed_at ON public_feed_memberships
FOR EACH ROW EXECUTE FUNCTION maintain_public_feed_active_count();
CREATE TRIGGER public_membership_active_count_delete
AFTER DELETE ON public_feed_memberships
FOR EACH ROW EXECUTE FUNCTION maintain_public_feed_active_count();
REVOKE ALL ON FUNCTION maintain_public_feed_active_count() FROM PUBLIC;

CREATE TABLE public_entry_state (
  account_id uuid NOT NULL,
  feed_id uuid NOT NULL,
  item_id text NOT NULL,
  is_read boolean NOT NULL DEFAULT false,
  is_starred boolean NOT NULL DEFAULT false,
  read_revision bigint NOT NULL DEFAULT 0,
  star_revision bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, feed_id, item_id),
  FOREIGN KEY (account_id, feed_id) REFERENCES public_feed_memberships(account_id, feed_id) ON DELETE CASCADE
);

-- Keep retention's star check inside a definer function. The worker can prune
-- old public entries without receiving direct access to per-account state.
CREATE FUNCTION prune_public_feed_entries(p_feed_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  DELETE FROM public_entries e
   WHERE e.feed_id = p_feed_id
     AND e.first_seen_at < pg_catalog.now() - interval '60 days'
     AND NOT EXISTS (
       SELECT 1 FROM public_entry_state s
        WHERE s.feed_id = e.feed_id AND s.item_id = e.item_id AND s.is_starred
     );
END $$;
REVOKE ALL ON FUNCTION prune_public_feed_entries(uuid) FROM PUBLIC;

-- Each private feed has an opaque ID scoped to exactly one person/account.
-- encrypted_url and encrypted_auth are envelope-encrypted by the service.
CREATE TABLE private_feeds (
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  encrypted_url bytea NOT NULL,
  encrypted_auth bytea,
  wrapped_data_key bytea NOT NULL,
  kms_key_id text NOT NULL,
  encryption_version integer NOT NULL DEFAULT 1,
  display_title text NOT NULL DEFAULT '',
  folder_id uuid,
  etag text,
  last_modified text,
  checked_at timestamptz,
  next_check_at timestamptz NOT NULL DEFAULT now(),
  failures integer NOT NULL DEFAULT 0,
  last_error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  revision bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, id),
  FOREIGN KEY (account_id, folder_id) REFERENCES folders(account_id, id)
);
CREATE INDEX private_feeds_due_idx ON private_feeds(next_check_at) WHERE removed_at IS NULL;

CREATE TABLE private_entries (
  account_id uuid NOT NULL,
  feed_id uuid NOT NULL,
  item_id text NOT NULL,
  link text NOT NULL DEFAULT '',
  title text NOT NULL DEFAULT '',
  published_at timestamptz,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  body text NOT NULL DEFAULT '',
  markup text NOT NULL DEFAULT '',
  images jsonb NOT NULL DEFAULT '[]'::jsonb,
  search_vector tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('simple', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(body, '')), 'B')
  ) STORED,
  PRIMARY KEY (account_id, feed_id, item_id),
  FOREIGN KEY (account_id, feed_id) REFERENCES private_feeds(account_id, id) ON DELETE CASCADE
);
CREATE INDEX private_entries_search_idx ON private_entries USING gin(search_vector);
CREATE INDEX private_entries_seen_idx ON private_entries(account_id, feed_id, first_seen_at DESC);

CREATE TABLE private_entry_state (
  account_id uuid NOT NULL,
  feed_id uuid NOT NULL,
  item_id text NOT NULL,
  is_read boolean NOT NULL DEFAULT false,
  is_starred boolean NOT NULL DEFAULT false,
  read_revision bigint NOT NULL DEFAULT 0,
  star_revision bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, feed_id, item_id),
  FOREIGN KEY (account_id, feed_id) REFERENCES private_feeds(account_id, id) ON DELETE CASCADE
);

CREATE TABLE sync_operations (
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  account_sequence bigserial NOT NULL,
  device_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  device_sequence bigint NOT NULL,
  operation jsonb NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, account_sequence),
  UNIQUE (account_id, device_id, operation_id),
  UNIQUE (account_id, device_id, device_sequence),
  FOREIGN KEY (account_id, device_id) REFERENCES devices(account_id, id)
);
CREATE INDEX sync_operations_pull_idx ON sync_operations(account_id, account_sequence);

CREATE TABLE public_feed_jobs (
  feed_id uuid PRIMARY KEY REFERENCES public_feeds(id) ON DELETE CASCADE,
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0
);
CREATE TABLE private_feed_jobs (
  account_id uuid NOT NULL,
  feed_id uuid NOT NULL,
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, feed_id),
  FOREIGN KEY (account_id, feed_id) REFERENCES private_feeds(account_id, id) ON DELETE CASCADE
);

CREATE TABLE entitlements (
  account_id uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'inactive' CHECK (status IN ('inactive','trialing','active','grace','expired','cancelled')),
  current_period_end timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE billing_customers (
  account_id uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  stripe_customer_id text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Minimal webhook lookup bridge. It stores no profile or content and is
-- readable only by the server roles that need to map a Stripe customer to an
-- account before setting that account's RLS context.
CREATE TABLE stripe_customer_account_map (
  stripe_customer_id text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE
);
CREATE TABLE billing_subscriptions (
  stripe_subscription_id text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  status text NOT NULL,
  current_period_end timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE processed_webhook_events (
  event_id text PRIMARY KEY,
  event_type text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now()
);

-- App requests set app.account_id transaction-locally after verifying identity.
-- Auth mapping and background workers use separate restricted credentials.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'account_settings','devices','folders','public_feed_memberships',
    'public_entry_state','private_feeds','private_entries','private_entry_state',
    'sync_operations','private_feed_jobs','entitlements','billing_customers',
    'billing_subscriptions'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_scope ON %I USING (account_id = nullif(current_setting(''app.account_id'', true), '''')::uuid) WITH CHECK (account_id = nullif(current_setting(''app.account_id'', true), '''')::uuid)',
      t
    );
  END LOOP;
END $$;

-- A separate role named pro_worker may claim tenant job rows. It still cannot
-- read a tenant's feed or content until it sets app.account_id for that job.
CREATE POLICY private_jobs_worker ON private_feed_jobs
  USING (pg_has_role(current_user, 'pro_worker', 'member'))
  WITH CHECK (pg_has_role(current_user, 'pro_worker', 'member'));

ALTER TABLE accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounts FORCE ROW LEVEL SECURITY;
CREATE POLICY account_self ON accounts
  USING (id = nullif(current_setting('app.account_id', true), '')::uuid)
  WITH CHECK (id = nullif(current_setting('app.account_id', true), '')::uuid);

ALTER TABLE identity_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity_links FORCE ROW LEVEL SECURITY;
CREATE POLICY identity_self ON identity_links
  USING (
    account_id = nullif(current_setting('app.account_id', true), '')::uuid OR
    (provider = 'clerk' AND subject = current_setting('app.identity_subject', true))
  )
  WITH CHECK (
    account_id = nullif(current_setting('app.account_id', true), '')::uuid AND
    provider = 'clerk' AND subject = current_setting('app.identity_subject', true)
  );

-- Public catalog rows are readable through a membership-scoped API query.
-- The application role receives no direct write grants to catalog tables.
