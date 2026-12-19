-- Preserve the device sequence and operation UUID for lost-response retries.
-- This index also bounds each unsubscribe to its own account and subscription.
CREATE INDEX sync_feed_history ON public.sync_operations
  (account_id, (operation->>'feedKind'), (lower(operation->>'feedId')))
  WHERE operation->>'kind' = 'set_entry_state';

-- Migration-only policies cover FORCE RLS with a non-superuser table owner.
CREATE POLICY scrub_history ON public.sync_operations TO CURRENT_USER USING (true);
CREATE POLICY scrub_public ON public.public_feed_memberships FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY scrub_private ON public.private_feeds FOR SELECT TO CURRENT_USER USING (true);
UPDATE public.sync_operations o SET operation = '{"kind":"article_unavailable"}'
 WHERE operation->>'kind' = 'set_entry_state'
 AND NOT EXISTS (
   SELECT FROM public.public_feed_memberships m
    WHERE operation->>'feedKind' = 'public' AND m.account_id = o.account_id
      AND m.feed_id::text = lower(operation->>'feedId') AND m.removed_at IS NULL
      AND o.accepted_at >= m.created_at
 )
 AND NOT EXISTS (
   SELECT FROM public.private_feeds f
    WHERE operation->>'feedKind' = 'private' AND f.account_id = o.account_id
      AND f.id::text = lower(operation->>'feedId') AND f.removed_at IS NULL
      AND o.accepted_at >= f.created_at
 );
DROP POLICY scrub_history ON public.sync_operations;
DROP POLICY scrub_public ON public.public_feed_memberships;
DROP POLICY scrub_private ON public.private_feeds;

-- Invoke as the account-scoped writer. This deliberately includes public
-- to private conversions, which remove a membership before copying the state.
CREATE FUNCTION public.scrub_sync_history() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE source_id uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.removed_at IS NULL THEN RETURN NEW; END IF;
  IF TG_ARGV[0] = 'public' THEN source_id := OLD.feed_id;
  ELSE source_id := OLD.id;
  END IF;
  UPDATE public.sync_operations SET operation = '{"kind":"article_unavailable"}'
   WHERE account_id = OLD.account_id AND operation->>'kind' = 'set_entry_state'
     AND operation->>'feedKind' = TG_ARGV[0]
     AND lower(operation->>'feedId') = source_id::text;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.scrub_sync_history() FROM PUBLIC;
CREATE TRIGGER public_scrub_history AFTER DELETE OR UPDATE OF removed_at ON public.public_feed_memberships
  FOR EACH ROW EXECUTE FUNCTION public.scrub_sync_history('public');
CREATE TRIGGER private_scrub_history AFTER DELETE OR UPDATE OF removed_at ON public.private_feeds
  FOR EACH ROW EXECUTE FUNCTION public.scrub_sync_history('private');

CREATE FUNCTION public.clear_revoked_replays() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  DELETE FROM public.sync_operations WHERE account_id = NEW.account_id AND device_id = NEW.id
    AND operation->>'kind' = 'article_unavailable';
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.clear_revoked_replays() FROM PUBLIC;
CREATE TRIGGER clear_revoked_replays AFTER UPDATE OF revoked_at ON public.devices
  FOR EACH ROW WHEN (NEW.revoked_at IS NOT NULL)
  EXECUTE FUNCTION public.clear_revoked_replays();

-- The volatile function takes a fresh READ COMMITTED snapshot for the DELETE
-- after waiting on app writers. Keep the original execution grants and owner.
CREATE OR REPLACE FUNCTION public.prune_public_feed_entries(p_feed_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  PERFORM id FROM public.public_feeds WHERE id = p_feed_id FOR NO KEY UPDATE;
  DELETE FROM public.public_entries e
   WHERE e.feed_id = p_feed_id AND e.first_seen_at < now() - interval '60 days'
     AND NOT EXISTS (
       SELECT 1 FROM public.public_entry_state s
        WHERE s.feed_id = e.feed_id AND s.item_id = e.item_id AND s.is_starred
     );
END $$;
