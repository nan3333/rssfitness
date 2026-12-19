-- A keyed, account-bound enrollment identifier. NULL is reserved for legacy
-- rows until the private maintenance pass. Older duplicate feeds must remain
-- readable until their owner explicitly chooses which copy to keep.
ALTER TABLE private_feeds ADD COLUMN enrollment_key bytea;
CREATE INDEX private_enrollment_idx ON private_feeds(account_id,enrollment_key)
  WHERE removed_at IS NULL;
