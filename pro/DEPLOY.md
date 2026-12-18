# Deploy RSS fitness Pro

## Private production initialization

Use the [private release workflow](../.github/workflows/build.yml) on `codex/production` for this phase. The public site remains on GitHub Pages. Leave the apex and www records alone. A push runs validation. Only a manual run with `private_production=true` on that branch can start the two gated production jobs. The previous guidance for public cutover and live Stripe settings below is for a later release.

1. Create a fresh Neon project named `rssfitness-production` and retain its empty default database. In the `database-production` GitHub environment, save the direct owner URL as the secret `MIGRATION_DATABASE_URL`. Save the project and branch IDs independently as variables `RSS_NEON_PROJECT_ID` and `RSS_NEON_BRANCH_ID`. The database job checks both IDs before writes, creates restricted logins, applies migrations through 0006, and verifies both pooled connections. Existing login passwords are never replaced.
2. Create an empty Vercel project named `rssfitness-production` with Vercel Authentication for all deployments. Keep Git integration, custom domains, shared variables, Stripe credentials and preview secrets disconnected. Use the same team as staging. In GitHub's `pro-production` environment, save `PRODUCTION_APP_ID` as a variable and a token scoped to that single project as the secret `VERCEL_PRODUCTION_TOKEN`. The job verifies that this token cannot access either staging project and checks deployment protection before sending sensitive runtime variables to Vercel.
3. Both environments use the staging Neon ID as an exclusion check and the same two production login passwords. Only the database job gets the owner URL. Only the deployment job gets the production Vercel credential, Clerk keys, feed keyring and cron secret. Keep both environments restricted to `codex/production` and require review before either job starts.
4. Review the commit and run `gh workflow run build.yml --repo nan3333/rssfitness --ref codex/production -f private_production=true`. Check the Actions run and approve the database job first. After successful verification, approve the private deployment. A canceled deployment does not undo committed database changes. Fix forward or restore a known compatible backup.
5. Confirm that the generated Vercel address requires authentication. The app and collector share one production project. Checkout, portal and Stripe webhook endpoints are blocked in private mode. Configure and verify Clerk DNS separately before testing sign-in on a matching domain. Retain a portable encrypted key backup off the deployment machine, with its passphrase held separately. Test a restore of the actual database and keyring before any real users join.

The private release excludes production billing by design. The existing `check:deploy -- --live` test expects Stripe configuration and belongs to a later paid release.

## Production readiness

**December 15, 2026 · Staging verified · Paid launch on hold**

The [staging workflow](../.github/workflows/build.yml) tests and deploys both Vercel projects. The scheduled collection and Stripe lifecycle checks below were separate staging exercises. Repeat them on the release candidate.

| Area | Status | Evidence or remaining work |
| --- | --- | --- |
| Build and deployment | Verified on staging | GitHub tests passed. Both projects deployed with the rotated secret. The protected web app served the landing page and Pro. Anonymous library requests returned 401. |
| Background collection | Verified on staging | A scheduled run collected 32 entries from an encrypted test feed. The jobs host rejected unauthenticated collection and returned 404 for the Pro page. Cron checks every five minutes. Feeds default to hourly refresh. |
| Private feed handling | Verified on staging | Local and hosted private feeds use separate key scopes. The collector decrypted a test link. Publisher passwords are unsupported. A production key recovery drill remains open. |
| Billing | Partially verified | Stripe sandbox subscription creation, cancellation and duplicate delivery were checked. Invalid signatures returned 400. Both paid checkout journeys, renewals, failed payments and plan changes still need end-to-end verification. |
| Database migrations | Verified on staging | The clone and shared test database matched 0001. Both accepted the baseline and migrations through 0003, then a clean repeat run. A rollback-only test preserved a star and a recent entry while removing an old unstarred entry. |
| Storage and stars | Automated tests passed | The private article quota was tested at 250 MB and one byte over. Both public and private stars beyond the newest 100 entries sync. Shared public content is outside the allowance. |
| Recovery | Rehearsed on test data | A local backup restored into a fresh database. The Neon clone recovered a local private link and the separate staging key backup decrypted a synthetic private feed. Production needs its own restore drill. |
| Reader and account isolation | Independent review pending | Synthetic extension import, privacy, retry and recovery tests passed. A separate reviewer must verify the running system with two accounts. |
| Production infrastructure | Pending | Dedicated database, live provider settings, recovery, monitoring, release controls and domain cutover remain open. The staging workflow cannot publish the live app. |

### Remaining steps in order

1. **Verify the release candidate independently.** Use clean synthetic accounts and feeds. Record results for the [release checklist](#release-checklist) and [Stripe sandbox journeys](STRIPE_SANDBOX.md). Include free mode with no Pro traffic, both billing intervals from signup through activation, failed payment recovery, device revocation, offline replay and cross-account isolation. Resolve failures before enabling live payments.
2. **Prepare a controlled release.** Review and merge the staging changes to main when approved. Confirm Pages publishing is disabled on main. The manual [migration workflow](../.github/workflows/migrate.yml) requires main and does not perform the initial legacy baseline. Protect both database environments with reviewers and run the workflow against staging first. Choose a reviewed production commit and record the rollback procedure.
3. **Provision production separately.** Create a fresh database with restricted app and worker roles. Apply migrations, configure production-only secrets, Clerk redirects, Stripe prices and portal, signed webhook, cron and firewall rules. Run the [live configuration check](#runtime-and-billing). Set alerts for failed billing events, overdue feeds, database growth and spending. Test the protected production deployment before switching DNS.
4. **Cut over and verify.** Save the existing DNS records and rollback target. Follow [Hosting and DNS](#hosting-and-dns). Verify TLS, login, all four plan links, signed callbacks, scheduled collection and extension sync on the final domain before opening paid access. Keep the previous site available during cutover.

## Hosting and DNS

1. Import the repository into a paid Vercel project. Select Next.js, Node 22 and root directory `pro`. Enable files outside the root directory and include changes from `src`, `packages` and `site` in deployment triggers. The [Vercel configuration](vercel.json) installs both lockfiles and stages only public landing assets. Use a region close to PostgreSQL.
2. Test on a stable staging domain with its own Clerk and Stripe test configuration. Use the exact HTTPS origin for `PUBLIC_APP_URL`, with no trailing slash. Build a staging extension with `PRO_ORIGIN` set to the same origin. A preview build must never inherit live data, migration, payment or encryption credentials.
3. Add `rss.fitness` to the production project. In Namecheap Advanced DNS, if Namecheap manages the authoritative DNS, replace the conflicting GitHub Pages apex records with the exact A record Vercel displays for host `@`. Remove conflicting AAAA or redirect records for the same host. Use Vercel's suggested CNAME for `www` if desired. Preserve mail and verification records. Wait for domain verification and TLS before enabling live callbacks. Record the old values before cutover.
4. The staging branch builds the static site from the same commit as Pro. GitHub Pages publishing is disabled in this workflow. The previous Pages deployment remains live until cutover. Leave PAGES_ORIGIN empty for the bundled site.
5. Keep `/pro`, `/api`, `/_next` and Clerk endpoints on Vercel. Configure firewall rate limits on device authorization, polling, public article retrieval and billing before launch. Allow normal device polling every three seconds. Avoid logging bodies, signed URLs, authorization headers or cookies.

See [Vercel domain configuration](https://vercel.com/docs/domains/working-with-domains/add-a-domain) and [GitHub Pages domains](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/about-custom-domains-and-github-pages).

## Staging automation

Push reviewed changes to `codex/staging`. The validation workflow builds the app and extension packages, runs the migration and browser tests, then deploys through the GitHub environment `pro-staging`. Restrict it to that branch. Set environment variables `VERCEL_TEAM_ID`, `STAGING_APP_ID`, `STAGING_JOBS_ID` and `RSS_NEON_PROJECT_ID`. Pull requests receive no deployment credentials. No workflow here deploys the customer-facing production app.

Create two expiring [Vercel project tokens](https://vercel.com/docs/accounts/access-tokens) and save them as GitHub environment secrets in `pro-staging`. Expand the team and choose one project per token.

| Secret | Only permitted Vercel project |
| --- | --- |
| `VERCEL_APP_TOKEN` | `rssfitness` |
| `VERCEL_JOBS_TOKEN` | `rssfitness-staging-jobs` |

Before either deployment, the job checks project IDs, team and deployment protection. It also requires each credential to be denied access to the other project. A missing token, reuse, unexpected access or an inconclusive result stops both deployments. The job never falls back to `VERCEL_TOKEN`. After a successful rollout, remove the old GitHub environment secret and revoke its team token in Vercel. Both project tokens are available to this one trusted job. Limit who can push workflow changes. Each project token covers every environment within that project.

For agent access, use a project-scoped [Neon read-only OAuth grant](https://github.com/neondatabase/mcp-server-neon) with secrets hidden. The local `pro/scripts/staging-status.mjs` MCP server needs no credentials. It checks anonymous responses from the two Vercel sites and lists the paired staging workflow runs. It cannot inspect private logs, deploy or modify settings. Keep account-wide management grants and deployment tokens out of the app, agent configuration and repository.

The web project `rssfitness` uses a protected Vercel Preview. The separate `rssfitness-staging-jobs` project uses its own production slot for Vercel Cron with sandbox credentials only. Never attach the application repository directly to the jobs project. The source allowlist in `scripts/staging-files.js` limits its routes to the signed Stripe callback and authenticated collector. Its five-minute cron checks for eligible feeds. The refresh interval remains 60 minutes. The jobs deployment needs STAGING_JOBS=1, CRON_SECRET, DATABASE_URL_WORKER, DATABASE_URL, FEED_KEYRING, a restricted Stripe test key, test prices and its own webhook secret. The web preview needs DATABASE_URL, FEED_KEYRING, test Clerk and Stripe configuration, and PUBLIC_APP_URL. The app and jobs service must share the same test database, test prices and preview keyring. Never reuse the Stripe CLI listener secret. Use separate Stripe accounts or sandboxes for staging and production.

Apply migrations through [0005](db/migrations/0005_feed_titles.sql) before deploying either service. Publisher titles are populated on the next successful check. Existing personal names remain on subscriptions. Clearing the optional name restores the publisher title.

The staging deployment script generates a shared `STAGING_COLLECTION_TOKEN` for each pair of deployments. After saving subscriptions or accepting a manual refresh, the preview sends the affected IDs to the authenticated collector at `https://rssfitness-staging-jobs.vercel.app/api/cron/collect`. The token is separate from the cron secret. Deploy both projects together. Older previews fall back to the five-minute schedule. In a combined deployment, the app runs the same worker after responding using `DATABASE_URL_WORKER`.

Staging and local development can share this test database only. Their private feed keys, listings and worker leases are scoped separately. Public subscriptions, folder metadata, account settings and billing remain shared. Restart local workers on the updated code before using both. Legacy databases without the retention policy skip public pruning until baselined.

## Private feed keys

Store FEED_KEYRING as a sensitive server variable. Use JSON shaped like `{"current":"v1","keys":{"v1":"<64 lowercase hex digits>"}}`. Generate each version independently from 32 cryptographically random bytes using a trusted secret manager. Keep an encrypted recovery copy outside the database. The database column kms_key_id retains its historical name. Values such as preview:v1 and production:v1 identify the wrapping key. AES-256-GCM binds the URL, optional bearer token and data key to their account, feed and purpose. Password authentication is unsupported. Old password entries require removal and re-enrollment with a publisher-issued link.

To rotate, add v2 to both processes with v1 still current, deploy, then switch current to v2 on both and deploy again. The collector rewraps each data key on its next decryption. Keep v1 until all affected rows and required backup generations are accounted for. Use the restricted worker in the proper account context to verify key versions. Restore the previous keyring before restoring an older backup. Lost keys cannot be regenerated.

## Database setup

Use a dedicated PostgreSQL database with pgcrypto support. Take a snapshot first. Create two different restricted LOGIN roles through the provider, with inheritance and without ownership, admin, role creation or RLS bypass privileges. Create fresh credentials for each environment.

- Set `RSS_NEON_PROJECT_ID` independently from the database URL on each hosted service and in each migration environment. For migrations also set `RSS_NEON_BRANCH_ID` to the intended destination branch ID. This pin is optional on runtime connections. Each new pooled connection checks the Neon identity and the expected restricted role. The migration CLI checks the destination before taking a lock or applying SQL. These checks catch configuration mistakes. Only provider grants limit what a leaked credential can do.
- Put the direct TLS owner URL only in a protected release environment as `MIGRATION_DATABASE_URL`. Set `APP_LOGIN_ROLE` and `WORKER_LOGIN_ROLE` to the two login names. The runner applies role memberships when those names are provided. Without them it sets up the group roles only.
- For GitHub Actions, configure protected environments `database-staging` and `database-production`, restricted to main with required reviewers. Set the owner URL as an environment secret and the login names as environment variables. Run **Apply Pro database migrations** from main, first for staging. The workflow is manual and never runs on pull requests.
- Alternatively run `npm ci --prefix pro` then `node pro/db/migrate.js` from the repository root with the same release environment. The runner uses a transaction, an advisory lock and checksums. Add new numbered files under `db/migrations`. Never edit an applied migration or roles.sql.
- For a previously hand-installed schema only, first compare it to 0001, check role ownership and test on a disposable clone. Run `node pro/db/migrate.js --baseline-existing` once. Install dev dependencies for this one-time check. It compares tables, columns, constraints, indexes, row security, triggers and functions against an ephemeral PostgreSQL database built from 0001. It checks table ownership before recording the baseline and applying grants and later migrations. Investigate any mismatch before proceeding. Normal migrations do not need dev dependencies. Account-specific test data encrypted with LOCAL_FEED_KEY cannot be moved to production. Re-enroll private feeds in production using a new keyring.
- Runtime `DATABASE_URL` and `DATABASE_URL_WORKER` must be the corresponding restricted, pooled TLS connections. Never provide the owner URL to the web build or worker. For rollback, revert the deployment to a compatible build and use a tested database restore or forward fix. There is no destructive down migration.

## Storage and recovery

The collector and public-to-private conversion share an account lock. Each account has 250,000,000 bytes for private article IDs, URLs, titles, body text, markup and image metadata, including stars. Local and hosted test keys have separate scopes. Database overhead, shared public content (including public stars), downloaded full text and external media are outside this allowance. Monitor shared growth separately. This is a logical content limit, not a database size guarantee.

A private update that exceeds the limit rolls back as a batch. The worker clears conditional fetch validators, reports the limit to the reader and retries on schedule. Normal cleanup still runs. On refresh, unstarred private articles expire after 60 days or after 14 days if read and unchanged. Shared public articles expire on refresh after 60 days unless starred. Inactive sources can retain data beyond these windows. Both readers fetch the newest 100 entries per feed plus older stars. Web backup covers this window and can contain sensitive article or media links. It omits private subscription addresses and credentials.

Before migrations, retain a provider recovery point and a separately encrypted copy of all applicable key versions. Restore into an isolated database with scheduling and billing disabled. Check the schema, grants, tenant isolation, counts, stars and decryption using the matching keyring. Never print private URLs. Test collection only with a synthetic feed. Compare the restored state to the recovery point before redirecting traffic. A key backup bound to a developer's Windows account is insufficient for production.

## Runtime and billing

Use [the environment template](.env.example). Only the Clerk publishable key belongs in a public variable. Supply server secrets through Vercel environment settings. Use separate keyrings for staging and production. Never deploy LOCAL_FEED_KEY.

Apply migration `0004_pro_plus.sql` before deploying either service. Existing subscriptions default to Pro. Both services need the same four distinct price IDs in `STRIPE_PRICE_MONTHLY`, `STRIPE_PRICE_YEARLY`, `STRIPE_PRICE_PLUS_MONTHLY` and `STRIPE_PRICE_PLUS_YEARLY`.

Configure Clerk redirects for the exact deployment domain, the Stripe portal and a signed subscription webhook at `/api/webhooks/stripe`. See [sandbox tests](STRIPE_SANDBOX.md). With the intended environment injected, run `npm --prefix pro run check:deploy` for staging or append `-- --live` for production. This checks configuration shape only. Never export production secrets into a public CI job.

Vercel Cron calls `/api/cron/collect` each minute in production. Set a random `CRON_SECRET` with at least 32 characters. Use a separate staging project for scheduled tests. Do not run the long-lived worker alongside the scheduled collector by default. For local development use `npm run worker` from pro. Restart it after code or key changes.

`FEED_REFRESH_MINUTES` defaults to 60 and accepts integers from 15 through 1440. At 15 minutes each active source is eligible for 96 scheduled checks per day instead of 24. Public sources are shared, private sources count per account. Unchanged feeds may return 304. Failures back off. Each cron run starts at most ten batches of four public and four private jobs, subject to a 45-second budget for starting batches. This caps each pool at 40 starts per minute even under ideal conditions. Monitor overdue jobs, failures, function duration, database size and provider budgets. Lower intervals only with measured headroom. See [cron limits](https://vercel.com/docs/cron-jobs/usage-and-pricing).

## Release checklist

- Run `node tests/check-secrets.js --history`, both production npm audits, root `npm test`, `npm --prefix pro test`, `npm --prefix pro run vercel-build` and `npm --prefix pro run test:smoke`. The smoke test disables Clerk and only checks public pages and rejected anonymous requests. Pattern scans cannot prove that a repository contains no credentials. Enable GitHub push protection and review the staged diff.
- Have an independent reviewer exercise two separate accounts, device approval, session revocation, offline sync and replay, account switching, private feed encryption and deletion, feed ordering and large libraries against staging. Confirm a real scheduled run and playback of an authorized test podcast. Check that old token-bearing URLs are rotated and removed from shared data before importing any existing database.
- Test checkout, cancellation, renewal, price changes and replayed Stripe events using test prices. Check provider logs for accidental private data. Confirm backups and restore behavior.
- Before paid rollout, confirm storage behavior in both readers and review shared catalog growth, inactive source cleanup, account deletion and export. Signing out and canceling billing do not erase an account. Define the recovery window and verify the deletion process before accepting payments.
