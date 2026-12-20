# Sync safety and removal

Before release, back up the database and matching key versions, rehearse on a clone, drain older state writers and run the existing transactional migration runner through 0007 and later required migrations. Keep the default READ COMMITTED isolation. Do not resume writes until all app instances support the account and catalog locks. Older extensions can consume successful batches but cannot explain the per-edit conflict. Upgrade the server before the extension.

0007 creates an index over active history and scrubs operations on absent or removed memberships. Plan for a full history scan, one index build and WAL for each changed row. The runner uses a ten second lock timeout. Stop on lock errors, duplicate drift or unacceptable clone duration and size growth. Never edit applied migrations. A failed transaction rolls back the change. After commit, redaction is deliberate and cannot be undone from the new rows. Prefer a forward fix. Reapply deletions and redactions before permitting reads from a recovery point.

Historical public removals followed by re-enrollment on the same membership may be indistinguishable from a continuous subscription in older schemas. Check prior removal records under approved access and scrub any additional affected history before release. Future removals are scrubbed transactionally, including conversions.

## Cursor publication

The extension currently reads full snapshots. The changes API still supports incremental clients. Both web and device writers must lock the same account before allocating any sync sequence and keep the lock through commit. Per-device locks alone allow a later cursor to commit first. Sequence gaps are valid after rollback or another account's insert. Consumers must use the returned cursor instead of deriving a sequence by counting operations.

Run `node pro/scripts/test-sync-locks.js` against the local preloaded PostgreSQL 16 Alpine image with Docker. The network-disabled fixture first reproduces the former missing change and then requires a real lock wait before exposing both device writes in order. It also verifies the prune/save interleavings. The in-process suite checks both HTTP writers and rejects cursors larger than PostgreSQL bigint.

## Marker cleanup

Tombstones preserve the sequence and UUID for duplicate responses without feed, article or state details. Device revocation clears existing markers. Daily, the authorized maintenance operator should clear markers for web sessions and devices whose access and refresh have both ended. Use the scoped app role in one transaction per verified account with transaction-local tenant context. Confirm the count against staging first. Never discard a live extension's replay marker.

```sql
DELETE FROM sync_operations o USING devices d
 WHERE d.id=o.device_id AND d.account_id=o.account_id
   AND o.account_id=current_setting('app.account_id')::uuid
   AND o.operation->>'kind'='article_unavailable'
   AND (d.revoked_at IS NOT NULL OR (
     (d.refresh_expires_at IS NULL OR d.refresh_expires_at <= now())
     AND NOT EXISTS (SELECT FROM device_access_tokens t WHERE t.account_id=d.account_id
       AND t.device_id=d.id AND t.revoked_at IS NULL AND t.expires_at>now())
   ));
```

## Local rehearsal

Run `node --test pro/test/sync-retention.test.js` for the two tenant migration and mixed device batches. Run `node pro/scripts/test-sync-locks.js` with a preloaded postgres:16-alpine Docker image for both transaction orders. It opens no external network and mounts no checkout files. Both writers wait on the catalog row. A star that wins is visible after pruning. A prune that wins is visible before article validation.
