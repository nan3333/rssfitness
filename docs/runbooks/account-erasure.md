# Account erasure and activity export

The account operator and a second reviewer own this procedure. Keep it outside the web server, worker and public CI. Only act on an approved request or a reviewed inactive cancellation. A database connection by itself authorizes neither.

## Eligibility

Use the private support channel support@rss.fitness. Match a verified Clerk identity, the internal account UUID and provider customer mapping against the request in a protected case system. For lapsed users use verified account recovery. An email address or a public issue alone is insufficient. Hold ambiguous cases and resolve legal or payment holds before starting.

Each day, an authorized operator reviews inactive cancellations. Use a protected, pinned owner session after migrations through 0011. Select candidate UUIDs into the protected queue only, never application logs.

```sql
SELECT a.id FROM accounts a JOIN entitlements e ON a.id=e.account_id
 WHERE e.status='cancelled' AND e.updated_at <= now() - interval '6 months'
   AND a.last_interaction_at <= now() - interval '6 months'
 ORDER BY e.updated_at;
```

The list is advisory. The command rechecks under the account lock. Require at least one cancelled subscription and six full UTC calendar months since the latest cancellation, billing update, account creation or interaction. Legacy accounts start a full observation window at migration. Authenticated web use and device edits count. Device reads, scheduled polling and token refresh alone do not. Confirm recent provider sign-ins and open support cases separately. Local offline activity is invisible until a device reconnects. Defer on uncertainty. Never delete for a failed payment or an expired trial alone.

## Process one account

1. Stop new checkout for the affected account, drain in-flight jobs and resolve any in-progress payment. Verify cancellation, closure of every checkout attempt and absence of unpaid or active service directly at the provider. Reconcile stored state. An open local attempt blocks deletion even when it looks old. Resolve it through approved billing reconciliation. Never manufacture a webhook or clear a live attempt.
2. Use the protected migration environment with a direct TLS owner connection and independently pinned Neon project and branch. Supply one JSON object over private stdin. Do not place customer values on the command line. Fields are project, branch, accountId, subject and reason. Use reason `inactive` for inactivity and `requested` only for a verified explicit deletion. Run `node pro/scripts/erase-account.js` without options. Require `eligible`. Dry-run returns no personal details and rolls back. On any mismatch or error stop.
3. Resolve any requested export before deletion. For a limited lapsed-account activity export use the same matched input, add boolean identityVerified and an unused, ACL-restricted local destination path in an encrypted directory and run with `--export`. Verify the file is scoped to the account. It contains subscription and folder IDs and read/star state for normal hashed article IDs. This is not a restore archive or a full provider record. Deliver only via an approved private mechanism and remove the file after verified receipt under the case retention policy.
4. Recheck the account match. Close portal sessions and reconcile remaining financial retention with the payment processor. Remove unnecessary provider profile fields using approved operations. Revoke Clerk sessions, disable the matched identity and complete its deletion. Record outcome IDs privately. If provider steps fail, keep access restricted and retry only unfinished steps. The local command makes no provider calls.
5. Before changing the database, record the account UUID, hash of the Clerk subject and approved deletion in an encrypted suppression ledger outside the database recovery boundary. Retain the case binding securely during reconciliation. Use a separate reviewer to confirm the UUID and branch. For `--apply` require confirmAccountId matching accountId and all five booleans set to true only after evidence is available — identityVerified, exportResolved, checkoutAndBillingClosed, sessionsAndIdentityRemoved and recoverySuppressionRecorded.
6. Run `node pro/scripts/erase-account.js --apply` with the reviewed input. Expect `erased` or, on a matching retry, `already-erased`. The account and dependent identity, token, authorization, subscription, feed, job, reading and operation rows are removed in one transaction. Shared feeds remain for other subscribers. The database retains an account UUID, subject digest and erasure time to reject stale identity sessions. Provider event deduplication records remain separate. A timeout or uncertain result requires repeating the same reviewed case and checking the receipt before any further action.
7. Verify absence of dependent rows through the protected operator environment, both readers denied, no private jobs, no new billing, and unrelated subscriptions intact. Confirm affected devices receive revocation when they reconnect. Remote erasure cannot wipe a permanently offline device or the independent free library. Record only sanitized counts and outcome in project evidence.

## Recovery and retention

Block access, collection and billing on every restored clone. Compare it with the independent deletion ledger before allowing any traffic. Reconcile payments against current provider records first. For every suppressed account, verify the UUID and subject digest match the restored identity, then replay the approved erasure against the isolated target. A restored older snapshot can show an active plan or later interaction. Keep the clone isolated until reconciliation and reviewed erasure succeed. Never override eligibility or rely on receipts from the restored snapshot alone.

Backups containing erased account data must expire within 30 days of deletion. Confirm the provider setting and disposal of clones, external exports and snapshots. Retain the minimum suppression record until all affected recovery points expire and Clerk identity deletion and invalidation of stale sessions are verified. Review daily for disposal of receipts and matching external ledger entries once these conditions hold. Escalate overdue disposal to the privacy owner.

## Rehearsal and rollback

Migration 0010 adds a timestamp with default now(), an index over cancelled entitlements, eligibility guards and an empty receipt table. Rehearse on an isolated clone, verify runtime role restrictions and keep an independent database and key backup. Coordinate deployment with 0011 before resuming workers. Older authentication code ignores receipts, so preserve the new guards during any rollback. Monitor lock waits and volume of new activity writes. Stop on lock timeouts or ambiguous identities. After committed erasure never recover deleted data to reverse the action.

`node --test pro/test/erasure.test.js` exercises synthetic accounts and permissions locally. Separately rehearse a verified request, inactive account, provider failure, restore with a suppressed identity and backup expiry in authorized sandbox environments before enabling paid access.
