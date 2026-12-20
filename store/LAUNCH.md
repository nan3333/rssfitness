# RSS fitness 0.5.6 launch decision

**December 18, 2026 · Hold paid launch and store submission.** Local release candidates target https://rss.fitness. At the public check, /pro returned 404, /privacy.html described the free extension only, and the public issue tracker responded successfully. The [0.5.2 staging run](https://github.com/nan3333/rssfitness/actions/runs/50557427326) covered commit 2b3c498 and the database was migrated through 0013. The [0.5.3 staging run](https://github.com/nan3333/rssfitness/actions/runs/50560882866) aligned the billing return and device approval origins. Repeat the hosted checks on 0.5.6.

## Evidence already available

- The project owner verified feed separation with multiple accounts and exercised billing and scheduled cancellation. The real subscription has yet to reach its end.
- Stripe Test Clocks passed for monthly and annual plans on December 18. Pro canceled at the period boundary without a new invoice and renewed successfully for a separate customer. Pro Plus failed renewal, kept access until the seven-day cutoff and recovered after payment. Both disposable clocks and all six test customers were removed. The local webhook processed sandbox events with local signatures. Hosted delivery remains a separate check.
- The local cancellation test uses a signed synthetic event, simulated Stripe retrieval and an isolated database. Paid access passed one millisecond before expiry, failed at and after expiry without a deletion event, and stayed off after deletion, duplicate delivery and a stale update. This covers one subscription. Another valid subscription can legitimately keep the account active.
- The account page shows “Ends on” or “Renews on” when the provider confirms the schedule. Otherwise it shows the paid access deadline. Verify both transitions after a hosted portal visit.
- Automated checks passed for the extension, Chromium and Edge upgrades from 0.1.0, Firefox lint and browser workflows, simulated Pro checkout and reader flows, Pro tests, local production build and smoke test. Both production dependency audits reported zero known vulnerabilities. The Git history scan found no matching credential patterns.
- An extracted source ZIP reproduced the four browser packages and the source archive with matching SHA-256 values. Browser tests use temporary profiles and some simulated grants. Safari, signed installs and native prompts remain manual.

## Before accepting payments

1. **Roll out collection and billing changes.** Apply migrations through 0013, complete private maintenance, reconcile existing overdue accounts, then verify the updated worker and app on staging together. Local tests confirm that private collection pauses at expiry, public polling requires an eligible subscriber, and renewed access resumes collection without deleting subscriptions.
2. **Verify payment recovery on the deployed build.** Grace is capped at seven days from the unpaid renewal. The reader directs overdue customers to Manage billing once grace ends. Check the portal can settle the invoice and confirm retry settings and cancellation timing. Verify concurrent checkout tabs and downgrade above the lower feed limit.
3. **Check the hosted integration.** Verify the four Checkout links, the 100 and 500 feed limits, activation, portal, plan switch and actual webhook deliveries. Use the [clock procedure](../pro/STRIPE_SANDBOX.md#verify-a-month-of-access-without-waiting-a-month) with a new customer. Confirm web and device library requests return 402 after expiry. Check a canceled customer can reach billing and support.
4. **Verify private support and deletion.** Check delivery to support@rss.fitness and the terms at /support. Confirm prepayment, renewal, cancellation at term end and refund disclosures before checkout. Test verified export and deletion, including private credentials, jobs, sessions, Clerk and billing records. Rehearse daily review of canceled accounts after six months of inactivity, backup expiry within 30 days of deletion and suppression during restore. Confirm tax, pricing and market settings.
5. **Prepare production separately.** Follow [deployment and recovery](../pro/DEPLOY.md). Use restricted app and worker roles, migrations through 0013, separate recoverable production keys and a tested restore. Configure production Clerk, Stripe prices, portal and signed webhook, TLS, cron and rate limits. Run `npm --prefix pro run check:deploy -- --live` inside the protected production environment. Verify service connectivity separately. Alert on failed webhooks, stale collection, elevated errors, storage and spend. Check that logs omit credentials and private URLs. Keep LIVE_CHECKOUT unset pending approval.

## Before publishing store listings

- [ ] Review the diff and rerun hosted CI on the final commit. Preserve previous deployment and DNS values. Test rollback and a way to stop new checkout without disrupting existing customers.
- [ ] Deploy the site and Pro service under controlled access. Verify the final domain serves the updated policy, support, Pro, login, device pairing, correct plan links, signed callbacks and scheduled collection. Keep public payments gated until ready.
- [ ] Confirm a clean free profile makes no Pro API calls. Try native grant, denial, withdrawal and recovery. Test browser restart, offline edits, account switch, device revocation, backup restore, and a signed update where available.
- [ ] Confirm [store answers](SUBMISSION.md), publisher details, reviewer credentials and checksums. Rebuild from the reviewed commit and compare against the candidate. Submit Chrome, Edge and Firefox separately. Keep badges pending until public links work.
- [ ] Hold Safari until packaging, payment review and device testing are complete. It can follow the desktop rollout.

## First day

Watch checkout success against activations, duplicate subscriptions, overdue feeds, worker failures and support requests. Pause new sales on billing mismatch. Stop affected jobs on unintended collection. If isolation fails, restrict access immediately and investigate before reopening. Keep webhook processing and recovery available where safe. Use a compatible previous deployment or a forward fix. Store updates require a higher public version.
