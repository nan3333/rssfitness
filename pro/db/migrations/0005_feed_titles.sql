-- Keep publisher metadata independent of the subscriber's optional name.
ALTER TABLE private_feeds ADD COLUMN source_title text NOT NULL DEFAULT '';

-- The old catalog was seeded from the first subscriber's personal label.
-- Keep those labels on memberships and re-read publisher metadata on next check.
UPDATE public_feeds SET title = '' WHERE title <> '';
