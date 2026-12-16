# Deploy RSS fitness Pro

Use a staging project with synthetic data and separate provider credentials first. The repository contains the build and database automation. No push should have access to a database owner connection.

## Hosting and DNS

1. Import the repository into a paid Vercel project. Select Next.js, Node 22 and root directory `pro`. Enable files outside the root directory and include changes from `src`, `packages` and `site` in deployment triggers. The [Vercel configuration](vercel.json) installs both lockfiles and stages only public landing assets. Use a region close to PostgreSQL.
2. Test on a stable staging domain with its own Clerk and Stripe test configuration. Use the exact HTTPS origin for `PUBLIC_APP_URL`, with no trailing slash. Build a staging extension with `PRO_ORIGIN` set to the same origin. A preview build must never inherit live data, migration, payment or encryption credentials.
3. Add `rss.fitness` to the production project. In Namecheap Advanced DNS, if Namecheap manages the authoritative DNS, replace the conflicting GitHub Pages apex records with the exact A record Vercel displays for host `@`. Remove conflicting AAAA or redirect records for the same host. Use Vercel's suggested CNAME for `www` if desired. Preserve mail and verification records. Wait for domain verification and TLS before enabling live callbacks. Record the old values before cutover.
4. The staging branch builds the static site from the same commit as Pro. GitHub Pages publishing is disabled in this workflow. The previous Pages deployment remains live until cutover. Leave PAGES_ORIGIN empty for the bundled site.
5. Keep `/pro`, `/api`, `/_next` and Clerk endpoints on Vercel. Configure firewall rate limits on device authorization, polling, public article retrieval and billing before launch. Allow normal device polling every three seconds. Avoid logging bodies, signed URLs, authorization headers or cookies.

See [Vercel domain configuration](https://vercel.com/docs/domains/working-with-domains/add-a-domain) and [GitHub Pages domains](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/about-custom-domains-and-github-pages).

## Staging automation

Push reviewed changes to `codex/staging`. The validation workflow builds the app and extension packages, runs the migration and browser tests, then deploys through the GitHub environment `pro-staging`. Restrict it to that branch. Set environment variables `VERCEL_TEAM_ID`, `STAGING_APP_ID`, `STAGING_JOBS_ID` and the environment secret `VERCEL_TOKEN`. Use a dedicated scoped deployment credential. The staging job fails if the secret is missing. It checks access, project IDs and protection settings for both projects before deploying either one. Pull requests receive no deployment credentials. No workflow here deploys the customer-facing production app.

The web project `rssfitness` uses a protected Vercel Preview. The separate `rssfitness-staging-jobs` project uses its own production slot for Vercel Cron with sandbox credentials only. Never attach the application repository directly to the jobs project. The source allowlist in `scripts/staging-files.js` limits its routes to the signed Stripe callback and authenticated collector. Its five-minute cron checks for eligible feeds. The refresh interval remains 60 minutes. The jobs deployment needs STAGING_JOBS=1, CRON_SECRET, DATABASE_URL_WORKER, DATABASE_URL, FEED_KEYRING, a restricted Stripe test key, test prices and its own webhook secret. The web preview needs DATABASE_URL, FEED_KEYRING, test Clerk and Stripe configuration, and PUBLIC_APP_URL. The app and jobs service must share the same test database, test prices and preview keyring. Never reuse the Stripe CLI listener secret. Use separate Stripe accounts or sandboxes for staging and production.

Staging and local development can share this test database only. Their private feed keys, listings and worker leases are scoped separately. Public subscriptions, folder metadata, account settings and billing remain shared. Restart local workers on the updated code before using both. Legacy databases without the retention policy skip public pruning until baselined.

## Private feed keys

Store FEED_KEYRING as a sensitive server variable. Use JSON shaped like `{"current":"v1","keys":{"v1":"<64 lowercase hex digits>"}}`. Generate each version independently from 32 cryptographically random bytes using a trusted secret manager. Keep an encrypted recovery copy outside the database. The database column kms_key_id retains its historical name. Values such as preview:v1 and production:v1 identify the wrapping key. AES-256-GCM binds the URL, optional bearer token and data key to their account, feed and purpose. Password authentication is unsupported. Old password entries require removal and re-enrollment with a publisher-issued link.

To rotate, add v2 to both processes with v1 still current, deploy, then switch current to v2 on both and deploy again. The collector rewraps each data key on its next decryption. Keep v1 until all affected rows and required backup generations are accounted for. Use the restricted worker in the proper account context to verify key versions. Restore the previous keyring before restoring an older backup. Lost keys cannot be regenerated.

## Database setup

Use a dedicated PostgreSQL database with pgcrypto support. Take a snapshot first. Create two different restricted LOGIN roles through the provider, with inheritance and without ownership, admin, role creation or RLS bypass privileges. Create fresh credentials for each environment.

- Put the direct TLS owner URL only in a protected release environment as `MIGRATION_DATABASE_URL`. Set `APP_LOGIN_ROLE` and `WORKER_LOGIN_ROLE` to the two login names. The runner applies role memberships when those names are provided. Without them it sets up the group roles only.
- For GitHub Actions, configure protected environments `database-staging` and `database-production`, restricted to main with required reviewers. Set the owner URL as an environment secret and the login names as environment variables. Run **Apply Pro database migrations** from main, first for staging. The workflow is manual and never runs on pull requests.
- Alternatively run `npm ci --prefix pro` then `node pro/db/migrate.js` from the repository root with the same release environment. The runner uses a transaction, an advisory lock and checksums. Add new numbered files under `db/migrations`. Never edit an applied migration or roles.sql.
- For a previously hand-installed schema only, first compare it to 0001, check role ownership and test on a disposable clone. Run `node pro/db/migrate.js --baseline-existing` once. This trusts the original table definitions after limited RLS checks, reapplies grants and the cleanup function, and runs later migrations. Account-specific test data encrypted with LOCAL_FEED_KEY cannot be moved to production. Re-enroll private feeds in production using a new keyring.
- Runtime `DATABASE_URL` and `DATABASE_URL_WORKER` must be the corresponding restricted, pooled TLS connections. Never provide the owner URL to the web build or worker. For rollback, revert the deployment to a compatible build and use a tested database restore or forward fix. There is no destructive down migration.

## Runtime and billing

Use [the environment template](.env.example). Only the Clerk publishable key belongs in a public variable. Supply server secrets through Vercel environment settings. Use separate keyrings for staging and production. Never deploy LOCAL_FEED_KEY.

Configure Clerk redirects for the exact deployment domain, monthly and annual recurring prices, the Stripe portal and a signed subscription webhook at `/api/webhooks/stripe`. See [sandbox tests](STRIPE_SANDBOX.md). With the intended environment injected, run `npm --prefix pro run check:deploy` for staging or append `-- --live` for production. This checks configuration shape only. Never export production secrets into a public CI job.

Vercel Cron calls `/api/cron/collect` each minute in production. Set a random `CRON_SECRET` with at least 32 characters. Use a separate staging project for scheduled tests. Do not run the long-lived worker alongside the scheduled collector by default. For local development use `npm run worker` from pro. Restart it after code or key changes.

`FEED_REFRESH_MINUTES` defaults to 60 and accepts integers from 15 through 1440. At 15 minutes each active source is eligible for 96 scheduled checks per day instead of 24. Public sources are shared, private sources count per account. Unchanged feeds may return 304. Failures back off. Each cron run starts at most ten batches of four public and four private jobs, subject to a 45-second budget for starting batches. This caps each pool at 40 starts per minute even under ideal conditions. Monitor overdue jobs, failures, function duration, database size and provider budgets. Lower intervals only with measured headroom. See [cron limits](https://vercel.com/docs/cron-jobs/usage-and-pricing).

## Release checklist

- Run `node tests/check-secrets.js --history`, both production npm audits, root `npm test`, `npm --prefix pro test`, `npm --prefix pro run vercel-build` and `npm --prefix pro run test:smoke`. The smoke test disables Clerk and only checks public pages and rejected anonymous requests. Pattern scans cannot prove that a repository contains no credentials. Enable GitHub push protection and review the staged diff.
- Have an independent reviewer exercise two separate accounts, device approval, session revocation, offline sync and replay, account switching, private feed encryption and deletion, feed ordering and large libraries against staging. Confirm a real scheduled run and playback of an authorized test podcast. Check that old token-bearing URLs are rotated and removed from shared data before importing any existing database.
- Test checkout, cancellation, renewal, price changes and replayed Stripe events using test prices. Check provider logs for accidental private data. Confirm backups and restore behavior.
- Keep general paid rollout gated on those tests, storage limits and retention. The proposed 250 MB per-account limit is not enforced. Stars survive collector cleanup, but the current library returns only the latest 100 entries per feed and is not a complete archive.
