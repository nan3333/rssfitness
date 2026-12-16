-- Apply as the Neon project owner after 0001_initial.sql. Runtime login roles
-- must be separate from the project owner and must not own these tables.
-- Create LOGIN users separately in Neon and grant membership in pro_app or
-- pro_worker. Put their connection strings only in deployment secrets.
-- Group roles may already exist on another database in this cluster.
DO $$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['pro_app','pro_worker'] LOOP
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN NOBYPASSRLS',role_name);
    ELSIF EXISTS (SELECT FROM pg_roles WHERE rolname=role_name AND
      (rolsuper OR rolcanlogin OR rolbypassrls OR rolcreaterole OR rolcreatedb)) THEN
      RAISE EXCEPTION 'Unsafe group role';
    END IF;
  END LOOP;
END $$;

GRANT USAGE ON SCHEMA public TO pro_app, pro_worker;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  accounts, identity_links, account_settings, devices, folders,
  public_feed_memberships, public_entry_state,
  private_feeds, private_entries, private_entry_state,
  sync_operations, entitlements, billing_customers, billing_subscriptions
TO pro_app;
GRANT SELECT, INSERT, UPDATE ON public_feeds TO pro_app;
GRANT SELECT ON public_entries TO pro_app;
GRANT SELECT ON public_feed_active_counts TO pro_app, pro_worker;
GRANT EXECUTE ON FUNCTION maintain_public_feed_active_count() TO pro_app, pro_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON public_feed_jobs TO pro_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON private_feed_jobs TO pro_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  device_authorization_requests, device_access_tokens
TO pro_app;
GRANT SELECT, INSERT, UPDATE ON stripe_customer_account_map TO pro_app;
GRANT SELECT, INSERT ON processed_webhook_events TO pro_app;
GRANT USAGE, SELECT ON SEQUENCE sync_operations_account_sequence_seq TO pro_app;

GRANT SELECT, INSERT, UPDATE ON public_feeds TO pro_worker;
GRANT SELECT, INSERT, UPDATE ON public_entries TO pro_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON public_feed_jobs TO pro_worker;
GRANT EXECUTE ON FUNCTION prune_public_feed_entries(uuid) TO pro_worker;
GRANT SELECT, UPDATE ON private_feeds, private_feed_jobs TO pro_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON private_entries, private_entry_state TO pro_worker;

-- Add the deployment-created login roles as members, for example:
-- CREATE ROLE rssfitness_app_login LOGIN PASSWORD '<set-outside-source>';
-- GRANT pro_app TO rssfitness_app_login;
-- CREATE ROLE rssfitness_worker_login LOGIN PASSWORD '<set-outside-source>';
-- GRANT pro_worker TO rssfitness_worker_login;
