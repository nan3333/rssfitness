# Collection health and service checks

Use the protected environment of the intended service. Do not combine secrets from different services or print their values. These checks do not authorize a deployment.

## Configuration

Run the corresponding command from the repository root with the runtime variables injected.

| Target | Shape check | Scope |
|---|---|---|
| Staging web | `npm --prefix pro run check:deploy -- --staging-web` | Vercel Preview HTTPS origin, test identity and billing, app login, paired dispatch token. Excludes worker login, schedule and callback credentials |
| Staging jobs | `npm --prefix pro run check:deploy -- --staging-jobs` | Dedicated production slot with STAGING_JOBS=1, restricted Stripe test key, signed callback, app and worker logins, independent dispatch and schedule tokens. Excludes Clerk and interactive settings |
| Live combined service | `npm --prefix pro run check:deploy -- --live` | Exact https://rss.fitness origin, bundled assets, live identity and billing, distinct app and worker logins, callback and cron. No staging settings |

Without a flag, the check infers the staging target from STAGING_JOBS. Validate after the paired staging token has been injected. Each service needs the environment-specific keyring, project pin and four distinct prices. Check identity redirects, actual provider credentials, privileges, signed callback delivery and stored article state separately. Leave live checkout paused until the owner authorizes it.

## Decide whether collection is working

The authenticated cron response retains `count` for claimed jobs. It equals `succeeded + failed + skipped`. Success requires a committed feed and job update and can include an unchanged publisher response. Quota rollback counts as failure. A job that loses eligibility before fetching is skipped. Failure of the batch infrastructure can return 503. A 200 with failures is degraded even when the job lease was released correctly. Watch the aggregate “Collection incomplete” warning in addition to unexpected HTTP failures and missed schedules. Do not use a collector request as a liveness probe.

Run `node pro/scripts/collection-health.js` from an authorized worker environment with the same scope and refresh interval, including NODE_ENV=production, the worker keyring, RSS_NEON_PROJECT_ID and RSS_NEON_BRANCH_ID. Set VERCEL_ENV=production on the live service and the dedicated staging jobs slot. The latter requires STAGING_JOBS=1 and the restricted test billing key. This separate read-only diagnostic reads eligible queues and aggregates private health one account at a time. It scales with account count. Run on demand or at a measured interval outside the cron request. Set an overall job timeout. It prints aggregate eligible, due, failed and unchecked counts plus oldest due and last-check ages for each pool. Due excludes current leases. Unchecked means no successful check recorded.

The counts include current leases, expired or overlong leases (`abnormalLeases`) and future job times differing from the feed's next check (`scheduleMismatch`). An immediate manual refresh can intentionally advance a job to now, so due jobs are excluded from this last count. A lease normally lasts three minutes. An expired lease can clear when another worker reclaims it. Nonempty collection logs include elapsed milliseconds, nonempty batch count and a flag distinguishing targeted work from scheduled work. Use provider invocation records to detect missed runs and idle periods.

- Exit 0 means no recorded failure, abnormal lease or future schedule mismatch, no queue age reaching a refresh cycle and no last-check age reaching two cycles. Zero eligible feeds alone cannot establish processing.
- Exit 1 requires inspection of provider failures, backlog, retry schedule, quota, key versions and worker capacity. Treat these limits as initial operating thresholds. Tune based on measured workload.
- Exit 2 means diagnostics failed. Verify grants, target scope and schema before relying on the results.

On exit 1 the command writes a local `COLLECTION_HEALTH_ALERT` JSON line to stderr with affected pool names and the configured refresh interval. At the default interval the thresholds are one failure, one expired or over-three-minute lease, one future schedule mismatch, 3,600 seconds overdue or 7,200 seconds since the last successful check. The next healthy check is silent on stderr. The [staging monitor](staging-monitor.md) uses the same checks and tracks delivery and recovery separately. Run `node pro/scripts/measure-collection.js --mixed` for disposable local delivery and recovery in both pools.

Operations owns ongoing monitoring. Exercise a disposable test feed that returns a temporary 503. Verify failure counts, unchanged success time, cleared lease and identical next-check and retry timestamps. Allow the next scheduled fetch to succeed and verify exactly one expected entry appears in the database and both readers. Check the error clears. Never log feed URLs, user data or credentials. Restrict immediate dispatch and scheduled workers together if collection is unsafe. Resume after eligibility, permissions and fixture outcomes are verified.

Run the isolated regression from the repository root with `node --test pro/test/deployment-shape.test.js pro/test/collection.test.js pro/test/database.test.js`. Real alert delivery, provider connectivity and production capacity need separate authorization and evidence.
