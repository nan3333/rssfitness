-- Staging only. Run in an owner transaction after checking the project and
-- branch. Seed the reviewed forecast and previous checkpoint separately.
-- This setup never resets a forecast, incident, heartbeat or outstanding lease.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $$
BEGIN
  IF to_regclass('public.staging_monitor') IS NULL THEN
    CREATE TABLE public.staging_monitor (
      name text PRIMARY KEY CHECK (name IN ('primary', 'drill')),
      forecast jsonb NOT NULL CHECK (jsonb_typeof(forecast) = 'object'),
      checkpoint jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(checkpoint) = 'object'),
      checked_at timestamptz,
      scheduled_at timestamptz,
      lease_id uuid,
      lease_until timestamptz,
      CHECK ((lease_id IS NULL) = (lease_until IS NULL)),
      CHECK (scheduled_at IS NULL OR name = 'primary')
    );
    COMMENT ON TABLE public.staging_monitor IS 'RSS fitness staging monitor v1';
  ELSIF NOT EXISTS (
    SELECT FROM pg_class
      WHERE oid = 'public.staging_monitor'::regclass AND relkind = 'r'
        AND relowner = current_user::regrole
        AND obj_description(oid, 'pg_class') = 'RSS fitness staging monitor v1'
  ) THEN
    RAISE EXCEPTION 'Unexpected staging monitor table';
  END IF;
END $$;

REVOKE ALL ON TABLE public.staging_monitor FROM PUBLIC, pro_app, pro_worker;
GRANT SELECT, UPDATE (checkpoint, checked_at, scheduled_at, lease_id, lease_until)
  ON TABLE public.staging_monitor TO pro_worker;
