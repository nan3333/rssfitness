# Staging collection and pilot budget monitor

**Operating mode.** The hosted job submits alerts through Resend. Keep mailbox access separate and verify delivery in FounderMail during drills or incident investigations. Use the staging database for every forecast review after installation.

The dedicated `rssfitness-staging-jobs` project checks both staging collection pools and the rolling pilot cost forecast every 15 minutes at minutes 12, 27, 42 and 57 UTC. This adds 2,880 scheduled calls per 30 days. The collector still runs every minute. The web app and live service have no monitor route. The operator PC may be offline after verified cutover.

## Review the latest check

Use the verified staging connection. Check the project and branch against the independent staging inventory before reading or changing any state.

```sql
SELECT current_setting('neon.project_id'), current_setting('neon.branch_id');
SELECT name, forecast, checked_at, scheduled_at, now() - scheduled_at AS age,
       checkpoint->'state' AS levels, jsonb_array_length(checkpoint->'pending') AS pending,
       checkpoint->'privacy' AS privacy, lease_until
FROM public.staging_monitor WHERE name = 'primary';
```

- Expect a recent scheduled check, no pending messages and no persistent lease. Investigate a missing or over-22-minute heartbeat, repeated 503 responses or expired leases in staging job history. Confirm that both scheduled routes are registered and the cron secret matches. An interrupted run can be reclaimed after three minutes.
- Follow [collection health](collection-health.md) for public or private failures. Recovery requires a healthy pool with checked eligible feeds. A missing diagnostic, empty pool or unchecked replacement cannot clear an incident. A failure resolved between samples may be missed.
- Read alerts at **hello@rss.fitness**. A receipt confirms arrival. An operator must still investigate. A database outage triggers a best-effort diagnostic, deduplicated per UTC day. A resumed poll reports a gap after a missed check. If scheduling itself stops, the service cannot email while down. Review the heartbeat independently.

## Daily privacy screening

Install [privacy.sql](../../pro/monitor/privacy.sql) after setup and before enabling the new jobs bundle. Verify the same test target. Run the whole file in one owner transaction and roll back on any error. Confirm that the application cannot execute the function and the worker gets one row matching the [offline review](account-erasure.md). Never install an owner credential on the scheduler.

The first successful primary sample each UTC day checks cancellations after six months of inactivity, stalled checkout attempts and erasure receipt deadlines. Expect a current UTC `observedAt` after the first poll, seven counts and `unavailable=false`. The drill skips this check. A failed read keeps the previous result, alerts and retries on the next poll. Investigate a missing or stale sample even if ordinary collection is healthy.

- Review support and the protected register daily. The worker sends a fixed reminder when candidates, stalled checkouts or deadlines within 48 hours either side of day 30 need review. A rise in elapsed deadlines after missed samples also prompts review. Reconcile every gap against the private register. No account or billing action runs automatically.
- A cleared prompt means the current sample has no matching signal. Only the operator can verify identity, resolve a checkout, reconcile suppression records and confirm actual disposal. Older receipts alone do not indicate recoverable copies.
- Before rolling back, drain or reconcile pending privacy notifications with a compatible sender. Earlier bundles reject unknown event types. Retain the function for any active reader. Removing it first triggers an unavailable alert.

## Refresh the forecast from any authorized workstation

Review the next 30 days of hosting, usage after credits, database compute and history, authentication and payment costs at least weekly and after material changes. This is a manual forecast. The monitor has no invoice access or automatic spending cutoff. At $50 investigate usage and credits. At $60 hold new enrollment and review costs. At $75 obtain approval before any increase. Below $50 clears the spending incident. Missing, invalid or seven-day-old data opens a separate alert and preserves the prior spending tier.

1. With the staging owner connection, read the row above and copy the exact previous `asOf` string. Check that the project and branch match the staging inventory. Keep owner credentials out of the jobs project.
2. In a transaction, execute [update-forecast.sql](../../pro/monitor/update-forecast.sql) with five bound parameters in order — the expected project ID, expected branch ID, previous `asOf`, actual new UTC review timestamp and total in integer USD cents. For a SQL console use `PREPARE review(text,text,text,timestamptz,integer) AS` before the UPDATE statement and `EXECUTE review(...)` with the five values. Never advance the date without reviewing the amount.
3. Commit only for exactly one returned primary row with the expected amount and date. Otherwise roll back and inspect the pins, previous date, lease and inputs. Read back the committed forecast and check the next scheduled sample. The old Windows forecast file has no effect on the hosted job.

## Install, rehearse and recover

- Verify the shared **test** project, branch, host, sandbox billing and schema revision. In an owner transaction apply [setup.sql](../../pro/monitor/setup.sql) and insert one primary row with the reviewed forecast and reconciled incident levels. Use empty pending and receipt arrays only after confirming the previous queues are clear. Preserve the original review time. Never overwrite an existing row. The application role has no access. The worker cannot edit the forecast or create rows.
- Use the branch-restricted GitHub environment `pro-staging` with `MONITOR_BRANCH_ID`, `MONITOR_FROM` set to `alerts@notify.rss.fitness`, and a sending-only `MONITOR_RESEND_KEY`. Supply a separate `MONITOR_INBOX_KEY` only for approved hosted receipt checks. These values go to the staging jobs runtime only. Deploy through the reviewed staging workflow. Check that unauthorized requests fail and observe a real scheduled heartbeat.
- For an authorized rehearsal use a separate `drill` row and disposable staging feed between scheduled polls. Authenticated POST checks only that row. Verify a failure, repeat, recovery and steady state through the collector. Check the TEST message IDs directly in FounderMail. Confirm no duplicate, no pending event, no primary forecast change and no residual fixture. Never call the scheduled GET manually to demonstrate scheduling.
- Resend acceptance sets `acceptedAt`. Only an exact inbound FounderMail Inbox match sets `receivedAt`. Without hosted inbox access, independently check receipt. An event queued with required verification stays pending if access is lost. Restore access or the missing Inbox item before retrying. Submission retries reuse the original ID and stop after 23 hours. Reconcile unresolved events against provider records. Never erase the queue or reset IDs to force a retry.
- Disable the old Windows task only after delivery, recovery and a real scheduled check pass. Retain its local state for rollback. To roll back, stop the hosted monitor schedule while preserving the collection schedule, reconcile outstanding mail and copy the latest forecast and levels to the prior installation before resuming the task. Windows fallback requires the operator to remain signed in and online. Preserve the staging table for recovery and remove unneeded credentials from the staging environment and active deployment after rollback.
