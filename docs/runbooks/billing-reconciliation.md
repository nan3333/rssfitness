# Billing rollout and overdue reconciliation

Owned by the backend and database operators. Test on isolated staging first.
The commands below require separately approved provider and database access.
Never paste identities, private links, connection strings or payloads into reports.

## Before enabling checkout

1. Pause new checkout and take a recovery point. Review existing Stripe sessions
   from the previous build. Expire outstanding unpaid sessions with operator
   approval, reconcile completed purchases and confirm no overlapping subscriptions.
   Older sessions have no local reservation. Keep the portal accessible.
2. Pause collection including immediate dispatch. Coordinate webhook cutover
   so old code cannot change billing during migration. Apply the complete migration
   series. Migration 0009 rejects missing or ambiguous mappings for overdue
   customers. Verify actual customer ownership before correcting such mappings.
3. Check the correct Stripe mode and all current and legacy price mappings.
   The restricted app needs Checkout session create, retrieve and expire permissions.
   A plan switch expires the existing open link before another link is offered.
   A completed payment awaiting its subscription update returns 409. An active,
   recoverable overdue or otherwise nonterminal subscription blocks a new checkout.
   A signed webhook updates state under the same account lock.
4. Exercise the sandbox with two tabs, different prices, delayed signed
   callbacks and an interrupted create response. Confirm a single payable link
   and one intended subscription and invoice. Verify portal and cancellation.

## Reconcile legacy overdue access

Migration 0006 cannot reconstruct an unpaid renewal from an update timestamp.
Replaying a processed event only confirms deduplication. Preserve the replay ledger.

- In the protected operator environment use the restricted app database URL,
  independently verified project and branch pins, the exact price configuration
  and a Stripe key with subscription and invoice read access in the same mode.
  Confirm the number of mapped overdue subscriptions against a separately verified
  inventory. If none exist, document the zero count.
- From the repository root run `node pro/scripts/reconcile-overdue.js`.
  This reads provider state, simulates database changes per account and rolls
  them back. Exit 0 indicates no differences, 1 indicates changes and 2 indicates
  incomplete verification. Review the aggregate output. Stop if observed
  coverage differs from the inventory.
- With explicit approval run `node pro/scripts/reconcile-overdue.js --apply`.
  Each account commits independently. On failure keep collection and checkout
  paused, inspect the failing context in an approved environment and rerun
  after correcting the cause. Never mint an event ID or reset event history.
- For continuing delinquency, the deadline is bounded by the earliest open
  unpaid renewal's non-prorated service start plus 168 hours, the current renewal
  boundary plus 168 hours, any earlier saved grace cutoff, and the paid period end.
  Missing ownership, unresolved prices, incomplete invoice lines or missing
  evidence stop the run. Investigate voided or written-off earlier invoices
  and unusual billing schedules separately before resuming. Do not infer a
  renewal from an invoice creation date.
- Run the dry check again and require zero changes. Verify stored effective
  deadlines, 402 responses on both readers after expiry and paused private
  collection. Another valid subscription may still confer access. For public
  feeds, check whether other eligible subscribers exist. Verify successful
  repayment and renewed collection before resuming.

## Recovery

An unrecognized price, ambiguous plan or invalid billing period on an ongoing
subscription causes webhook processing to return 503. The last confirmed
subscription, entitlement deadline and any checkout reservation remain intact.
Pause new checkout and account erasure during investigation. Compare Stripe's
current subscriptions against local records, including legacy cancellations
that could have been recorded during a price change. Verify price mappings,
the single subscription item and service dates. After correction, retry the
failed event and confirm one successful delivery before a duplicate. A prior
successful event stays deduplicated and needs separate reconciliation if its
stored state was incorrect. Never extend entitlement by hand.

For a lost checkout create response, retry with the original reservation and
unchanged configuration. Creates use the reservation UUID and a fixed expiration
12 hours after reservation. A missing session ID after six hours blocks automatic
creation. Match the customer and reservation UUID to the Checkout client reference
in the protected Stripe dashboard. Under a reviewed database repair, restore
the confirmed session ID or clear the unresolved reservation only after proving
there was no payment or payable session. Never clear an unknown purchase merely
because time elapsed. Review the subscription and invoices before reopening sales.

On rollback keep new checkout disabled until the replacement build can honor
reservations. Preserve event history, restore from a known recovery point only
with authorization and reconcile all intervening Stripe changes before resuming.
