-- Apply as the database owner after 0001_initial.sql and roles.sql.
-- The worker preserves starred entries without reading per-account state.
CREATE OR REPLACE FUNCTION prune_public_feed_entries(p_feed_id uuid) RETURNS void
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
GRANT EXECUTE ON FUNCTION prune_public_feed_entries(uuid) TO pro_worker;
REVOKE DELETE ON public_entries FROM pro_worker;
