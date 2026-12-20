# Collection capacity and paid enrollment

## Before opening enrollment

The operations owner sets the live account ceiling after a protected service rehearsal and cost review. Leave `LIVE_CHECKOUT` unset until approved. When enabling sales set `COLLECTION_ACCOUNT_LIMIT` explicitly. Missing, zero or unsupported limits refuse new live checkout reservations. The deployment check rejects unsupported values. Sandbox keys without a limit skip this gate. Set a limit in a disposable test environment to rehearse it.

The separate staging jobs slot inherits the one-minute collection schedule. The staging web slot has no schedule. This changes staging from 288 to 1,440 scheduled invocations per day. It leaves feed refresh intervals, retry delays and batch limits unchanged. Verify actual invocations and costs in the protected jobs project. Restoring the prior staging bundle restores the five-minute cadence, which can attempt at most 480 public feeds per hour.

The current ceiling accepts only 1 or 2, and only when `500 × limit ≤ 20 × FEED_REFRESH_MINUTES`. One-minute cron can start at most ten batches of four public and four private jobs in each run, with a 45-second deadline for starting work. The formula reserves half of that ideal budget and assumes every paid account can grow to 500 disjoint sources. Private feeds have a separate 25 per-account cap. At 60 minutes two accounts fit the arithmetic. At 30 minutes one fits. At 15 minutes neither fits. This deliberately small pilot limit does not guarantee that even one full account is sustainable against slow publishers.

Count each account once across open checkout attempts, nonterminal subscriptions and currently valid active, trial or grace grants. All deployments sharing the database also share the ceiling. The checkout transaction takes the existing account lock and then a global advisory lock for admission, rechecks at READ COMMITTED and releases the lock on reservation commit before contacting Stripe. A full pool returns 503 with `CHECKOUT_CAPACITY_REACHED`. Retries of an existing reservation, cancellation, reading and collection continue. Existing accounts stay entitled even when the limit is lowered.

Review unresolved reservations daily. An abandoned checkout can occupy the final slot until its owner retries or an operator safely reconciles it. Follow [billing reconciliation](billing-reconciliation.md). Never clear a reservation on elapsed time alone. Review grants and provider-side changes made outside the application separately, as these can add active accounts without passing through checkout.

## Local measurement and thresholds

Use Node 22 from the root with Pro dependencies installed. All fixtures below are disposable and make no provider calls.

- `node --test pro/test/collection-capacity.test.js` checks restricted roles, current and expired states, retry handling, a bound on data returned for markup-heavy pages, 1,050 older stars, sparse windows and a delayed final feed.
- `node pro/scripts/test-enrollment-lock.js` uses a local, preloaded PostgreSQL 16 Alpine image with no network or host volumes. It verifies a real advisory lock wait and a new snapshot after the first reservation commits.
- `node pro/scripts/measure-collection.js` loads PGlite with one Plus account, 500 public memberships, 100 entries per source, 256-byte bodies and 5,001 queued feeds. Plan rows list the index or relation, loops, returned rows per loop and rows filtered. The first two probes use EXPLAIN ANALYZE. Timing percentiles exclude those probes.
- Add `--mixed` to extend that run with two Plus accounts holding 475 public and 25 encrypted private feeds apiece. The worker runs back to back against simulated 100 ms publishers. The harness checks that the health diagnostic detects 19 public and five private HTTP 503s, no retries occur while backed off and every feed stores one new item after advancing the disposable retry jobs. Timings include database and worker execution. They exclude gaps between scheduled invocations and the hour of retry delay.

One Windows run on 19 December 2026 measured the following. Rerun on representative hardware before drawing performance conclusions.

| Measurement | Observed |
|---|---|
| First two entry queries | Eight public feed probes each, about 15 and 9 ms. The earlier audit saw 500 per page. |
| Full snapshot | 50,000 entries, 100 pages, 202 client queries, 24.24 MB of JSON. Page p50 was 15.5 ms and p95 was 17.5 ms. |
| Idle claims | Queue index scan, no matching public jobs, no catalog scan and about 0.1 ms |
| Due claims | 40 distinct jobs in ten batches in 27.7 ms with no publisher traffic |
| Processing 500 due jobs for one cron invocation | 40 requests with 100 ms synthetic response delay and four concurrent requests. 36 entries persisted, four simulated HTTP 503s backed off, 460 jobs remained due and no lease remained held. About 1.25 seconds and 428 database statements including transaction control. |
| Mixed 1,000-feed rehearsal | 24 busy invocations and one recovery invocation. All 1,000 feeds stored the expected item after 1,024 requests. Eight peak concurrent requests, 11,638 database statements including diagnostics, busy invocation p95 1,250.4 ms and maximum 1,561.7 ms. No remaining failures, leases or schedule mismatches. |
| Memory | Sampled JS heap peaked at 44.3 MiB during paging. Peak process memory was 667.5 MiB including the entire in-process database. Browser memory and hosted worker memory require separate measurements. |

At the two-account hourly ceiling, 1,000 distinct subscriptions could require 24,000 scheduled publisher checks per day plus immediate dispatch, retries and manual refresh. One full snapshot per account per hour at the measured payload would transfer about 1.16 GB of uncompressed JSON per day. Multiple devices or more frequent sync multiply this. Use actual poll frequency, compression, request duration, provider transfer, compute, database and storage rates for a budget. No dollar costs or sustainable production throughput were measured locally.

Check [queue health](collection-health.md) and alert delivery. Pause new checkout on any sustained growth in due work, overdue jobs reaching one refresh interval, last successful checks reaching two intervals, or a forecast exceeding the approved budget. Investigate failures, occupancy, publisher latency, connection saturation and memory before reopening. Do not increase enrollment based only on database claim speed.

## Migration and recovery

Apply 0012 after 0011 and before switching app versions. Stop enrollment across old and new instances during cutover. The migration adds an owner-only read policy and a restricted aggregate function, and builds two queue indexes in the existing migration transaction. No accounts or jobs are rewritten. Budget for two index builds, temporary write blocking, ongoing index writes on reschedules and WAL. Check the staging lock window and disk headroom on a representative clone first. Use the runner's lock timeout and roll back on contention. Verify grants and the repeat migration before resuming service.

The reader keeps the existing feed/item cursor. It visits an initial eight memberships and additional windows of 32 if sparse, retains the latest 100 plus all starred entries per feed, and limits article payload transfer before final JSON byte checks. Old clients continue to consume the same response.

Both workers omit article and image URLs over 8,192 bytes and keep up to 30 thumbnails. For older records the reader omits oversized article links, image lists above 256 KiB and markup above 256,000 characters. Title and body use the existing 1,000 and 64,000 character storage limits. This projection preserves the original database row, article identity, stars and reading state so a single oversized item cannot block subsequent pages.

The indexes and admission helper are additive. If reverting the app, leave live checkout paused because older writers do not check the global limit. Resolve reservations before any further migration and preserve the billing and deletion history on restore.
