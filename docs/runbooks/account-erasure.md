# Account erasure and activity export

The owner-operator handles case decisions. Only aggregate screening runs in the staging monitor. Keep case processing outside the web server, worker and public CI. Only act on an approved request or a reviewed inactive cancellation. A database connection by itself authorizes neither.

## Eligibility

Use the private support channel support@rss.fitness. Match a verified Clerk identity, the internal account UUID and provider customer mapping against the request in a protected case system. For lapsed users use verified account recovery. An email address or a public issue alone is insufficient. Hold ambiguous cases and resolve legal or payment holds before starting.

Each day review support requests, inactive cancellations and the disposal register. Use a protected owner session after migration 0012 or later. For all three operator commands set `MIGRATION_DATABASE_URL` to the direct owner connection with `sslmode=verify-full`. Use the provider's direct endpoint. Pooler endpoints and `sslmode=require` fail validation. The only optional URL parameters are `channel_binding` and `application_name`. Supply `RSS_NEON_PROJECT_ID` and `RSS_NEON_BRANCH_ID` from the independently checked inventory. Keep passwords and case records out of shell history.

Run `node pro/scripts/privacy-review.js` with a JSON object containing the confirmed `project` and `branch` on private stdin. This read-only command checks database identity, table ownership and visibility of open checkout attempts. A failed check means the queue is unknown. Escalate it the same day. The result reports cancelled accounts, candidates for review, total erasure receipts, and totals whose 30-day deadlines fall in the next 48 hours or have passed. It also flags deadlines passed in the last 48 hours and unresolved checkout attempts missing a session ID after six hours or still present after twelve hours. Follow [billing reconciliation](billing-reconciliation.md) before releasing a reservation. Age alone cannot authorize clearance. A receipt can legitimately outlast copies for which it guards against restoration. Reconcile both deadline counts against independent destruction evidence. A zero count cannot establish disposal.

Use this query in a protected owner session to put matching IDs in the case queue only. Do not send query results to application logs.

```sql
BEGIN READ ONLY;
SET LOCAL TIME ZONE 'UTC';
SELECT a.id FROM public.accounts a JOIN public.entitlements e ON a.id=e.account_id
 WHERE e.status='cancelled'
   AND greatest(a.last_interaction_at, a.created_at, e.updated_at,
       (SELECT max(updated_at) FROM public.billing_subscriptions WHERE account_id=a.id))
       + interval '6 months' <= statement_timestamp()
   AND EXISTS (SELECT FROM public.billing_subscriptions b WHERE b.account_id=a.id AND b.status='canceled')
   AND NOT EXISTS (SELECT FROM public.billing_subscriptions b WHERE b.account_id=a.id
       AND (b.status NOT IN ('canceled','incomplete_expired') OR b.access_until>now()))
   AND NOT EXISTS (SELECT FROM public.billing_checkout_attempts t WHERE t.account_id=a.id)
 ORDER BY e.updated_at;
ROLLBACK;
```

The list is advisory. The command rechecks under the account lock. Require at least one cancelled subscription and six full UTC calendar months since the latest cancellation, billing update, account creation or interaction. Legacy accounts start a full observation window at migration. Authenticated web use and device edits count. Device reads, scheduled polling and token refresh alone do not. Confirm recent provider sign-ins and open support cases separately. Local offline activity is invisible until a device reconnects. Defer on uncertainty. Never delete for a failed payment or an expired trial alone.

## Process one account

1. Stop new checkout for the affected account, drain in-flight jobs and resolve any in-progress payment. Verify cancellation, closure of every checkout attempt and absence of unpaid or active service directly at the provider. Reconcile stored state. An open local attempt blocks deletion even when it looks old. Resolve it through approved billing reconciliation. Never manufacture a webhook or clear a live attempt.
2. Use the protected migration environment with a direct TLS owner connection and independently pinned Neon project and branch. Supply one JSON object over private stdin. Do not place customer values on the command line. Fields are project, branch, accountId, subject and reason. Use reason `inactive` for inactivity and `requested` only for a verified explicit deletion. Run `node pro/scripts/erase-account.js` without options. Require `eligible`. Dry-run returns no personal details and rolls back. On any mismatch or error stop.
3. Resolve any requested export before deletion. For a limited lapsed-account activity export use the same matched input, add boolean identityVerified and an unused, ACL-restricted local destination path in an encrypted directory and run with `--export`. Verify the file is scoped to the account. It contains subscription and folder IDs and read/star state for normal hashed article IDs. This is not a restore archive or a full provider record. Deliver only via an approved private mechanism and remove the file after verified receipt under the case retention policy.
4. Recheck the account match. Close portal sessions and reconcile remaining financial retention with the payment processor. Remove unnecessary provider profile fields using approved operations. Revoke Clerk sessions, disable the matched identity and complete its deletion. Record outcome IDs privately. If provider steps fail, keep access restricted and retry only unfinished steps. The local command makes no provider calls.
5. Before changing the database, record the account UUID, hash of the Clerk subject and approved deletion in an encrypted suppression ledger outside the database recovery boundary. Retain the case binding securely during reconciliation. Confirm the UUID against the private case and the branch against the inventory. Require a matching dry run and the automated identity and target checks. For `--apply` require confirmAccountId matching accountId and all five booleans set to true only after evidence is available — identityVerified, exportResolved, checkoutAndBillingClosed, sessionsAndIdentityRemoved and recoverySuppressionRecorded.
6. Run `node pro/scripts/erase-account.js --apply` with the reviewed input. Expect `erased` or, on a matching retry, `already-erased`. The account and dependent identity, token, authorization, subscription, feed, job, reading and operation rows are removed in one transaction. Shared feeds remain for other subscribers. The database retains an account UUID, subject digest and erasure time to reject stale identity sessions. Provider event deduplication records remain separate. A timeout or uncertain result requires repeating the same reviewed case and checking the receipt before any further action.
7. Verify absence of dependent rows through the protected operator environment, both readers denied, no private jobs, no new billing, and unrelated subscriptions intact. Confirm affected devices receive revocation when they reconnect. Remote erasure cannot wipe a permanently offline device or the independent free library. Record only sanitized counts and outcome in project evidence.

## Recovery and retention

The owner-operator reviews the [automated staging checks](staging-monitor.md) and handles exceptions. Before a planned absence, pause invitations and preserve existing service, support and portal access. Reconcile missed checks on return. Defer destructive action if any evidence is missing. Test the published mail link with a disposable case in a local mailbox, then verify private delivery and a reply through the actual monitored inbox. Keep case data out of public issues. At each daily review record the time, operator, candidate and deferred counts, next review and any escalation. Escalate missed reviews the same day.

If an unauthorized party obtained a publisher credential, treat it as compromised. For internal retention alone, assess access and record the owner's disposition privately. For confirmed or suspected disclosure, have the feed owner revoke it at the publisher, issue a replacement through a private channel, update the encrypted subscription and confirm fresh collection. Confirm revocation with the issuer. Recheck archived media and exports without printing links. Keep the affected feed paused if revocation or safe collection cannot be verified. Rotating the application encryption key alone leaves the publisher credential usable.

Block access, collection and billing on every restored clone. Compare it with the independent deletion ledger before allowing any traffic. Reconcile payments against current provider records first. For every suppressed account, verify the UUID and subject digest match the restored identity, then replay the approved erasure against the isolated target. A restored older snapshot can show an active plan or later interaction. Keep the clone isolated until reconciliation and reviewed erasure succeed. Never override eligibility or rely on receipts from the restored snapshot alone.

Run `node pro/scripts/check-restore.js` in the protected operator environment with the direct migration connection using `sslmode=verify-full`. Supply a private JSON object on stdin with independently pinned target `project` and `branch`, the independently counted `expectedCount` and a nonempty `cases` array. For each case join `accountId` and `subjectDigest` (lowercase SHA-256 hex) from the independent ledger with the exact `subject` from the protected case binding in memory. Never add raw subjects to the ledger. The read-only check requires a matching receipt, no account and no remaining identity link, including a reassigned subject. Reconcile the reported count against the independent register. Stop on any error or missing case. For an empty register the operator must confirm no pending cases against protected case records and provider history. A successful match cannot prove the register is complete.

Backups containing erased account data must expire within 30 days of deletion. Confirm the provider setting and disposal of clones, external exports and snapshots. Retain the minimum suppression record until all affected recovery points expire and Clerk identity deletion and invalidation of stale sessions are verified. Review daily for disposal of receipts and matching external ledger entries once these conditions hold. Escalate overdue disposal to the privacy owner.

## Rehearsal and rollback

Keep the following registers in the approved encrypted case system, outside the database restore boundary. Store the suppression ledger separately from raw identity bindings. Keep real case data out of this repository.

| Register | Fields to complete |
| --- | --- |
| Daily coverage | UTC review time, operator, automated check time and result, support cases received and answered, cancelled and candidate counts, deferred cases, due and elapsed deadlines, next check, escalation owner |
| Copy inventory | Restricted case reference, copy type and location, custodian, earliest deletion UTC, maximum disposal time, configured expiry, actual removal and end of recoverability, evidence reference, operator sign-off |
| Recovery drill | Quarantined target, source checkpoint UTC, expected case count, pre-replay refusal, billing and session checks, replay result, unaffected control, final verification, resource disposal and expiry follow-up |

Keep an entire selectable restore interval between the test seed and erasure. First prove that the isolated copy contains the deleted fixture and fails the suppression check. A restore that already contains the final receipt does not test replay. Retain the control account throughout. Record permanent disposal only when the copy can no longer be recovered.

Inventory provider history, any existing backups, point-in-time clones, downloaded exports and support attachments. For each record its custodian, earliest applicable deletion, disposal deadline and destruction evidence in a restricted register. Configure expiry within 30 days of deletion, including detached copies. Remove exports after verified delivery. Review the register daily, escalate before a missed deadline and confirm expiry from the provider and local inventories. Keep recovery keys separately access-controlled and exercise decryption of a synthetic private feed during each recovery drill.

Run `node --test pro/test/restore.test.js` for a physical pre-deletion backup and isolated restore. Repeat on a quarantined provider clone under separate authorization before relying on provider recovery.

Migration 0010 adds a timestamp with default now(), an index over cancelled entitlements, eligibility guards and an empty receipt table. Rehearse on an isolated clone, verify runtime role restrictions and check provider history and key availability. The pilot relies on provider recovery alone. Loss of that history or the required key can make recovery impossible. The suppression ledger contains minimal case identifiers and cannot restore customer data. Coordinate deployment with 0011 before resuming workers. Older authentication code ignores receipts, so preserve the new guards during any rollback. Monitor lock waits and volume of new activity writes. Stop on lock timeouts or ambiguous identities. After committed erasure never recover deleted data to reverse the action.

`node --test pro/test/erasure.test.js` exercises synthetic accounts and permissions locally. Separately rehearse a verified request, inactive account, provider failure and restore with a suppressed identity in authorized sandbox environments before enabling paid access.
