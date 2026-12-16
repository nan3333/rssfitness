-- The definer may be a non-superuser subject to FORCE ROW LEVEL SECURITY.
-- Allow only the pruning function owner to see protected public bookmarks.
DO $$
DECLARE pruning_owner name;
BEGIN
  SELECT pg_get_userbyid(proowner) INTO pruning_owner
    FROM pg_proc WHERE oid='public.prune_public_feed_entries(uuid)'::regprocedure;
  IF pruning_owner IN ('pro_worker','pro_app') THEN
    RAISE EXCEPTION 'Runtime roles must not own retention functions';
  END IF;
  EXECUTE format('CREATE POLICY retention_stars ON public.public_entry_state
    FOR SELECT TO %I USING (is_starred)', pruning_owner);
END $$;

CREATE INDEX public_star_lookup ON public_entry_state(feed_id,item_id) WHERE is_starred;
