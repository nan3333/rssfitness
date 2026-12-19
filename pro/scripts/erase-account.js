// Offline operator tool. Runtime identities cannot write suppression receipts.
// One independently verified account at a time, with no provider calls.
import { readFileSync, openSync, writeFileSync, closeSync } from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { databaseGuard } from "../lib/server/database-target.js";

const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/;
const checks = [
  "identityVerified", "exportResolved", "checkoutAndBillingClosed",
  "sessionsAndIdentityRemoved", "recoverySuppressionRecorded",
];

// Portable activity record for lapsed users. Include no URLs, credentials,
// article bodies, titles, filenames or other free text supplied by publishers.
export async function exportActivity(client, { accountId, subject, identityVerified }) {
  if (!uuid.test(accountId) || typeof subject !== "string" || !subject.trim() || identityVerified !== true)
    throw Error("INVALID_CASE");
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    await client.query("SELECT set_config('app.account_id',$1,true), set_config('app.identity_subject',$2,true)",
      [accountId, subject]);
    const match = await client.query(
      "SELECT 1 FROM identity_links WHERE account_id=$1 AND subject=$2 AND provider='clerk'", [accountId, subject]);
    if (!match.rows.length) throw Error("IDENTITY_MISMATCH");
    const feeds = await client.query(
      `SELECT 'public' AS kind,feed_id,folder_id FROM public_feed_memberships WHERE account_id=$1 AND removed_at IS NULL
        UNION ALL SELECT 'private',id,folder_id FROM private_feeds WHERE account_id=$1 AND removed_at IS NULL`,
      [accountId]);
    const states = await client.query(
      `SELECT 'public' AS kind,s.feed_id,s.item_id,s.is_read,s.is_starred,s.updated_at
         FROM public_entry_state s JOIN public_feed_memberships m USING (account_id,feed_id)
        WHERE s.account_id=$1 AND m.removed_at IS NULL AND s.item_id ~ '^[0-9a-f]{64}$'
        UNION ALL SELECT 'private',s.feed_id,s.item_id,s.is_read,s.is_starred,s.updated_at
         FROM private_entry_state s JOIN private_feeds m ON s.account_id=m.account_id AND s.feed_id=m.id
        WHERE s.account_id=$1 AND m.removed_at IS NULL AND s.item_id ~ '^[0-9a-f]{64}$'`,
      [accountId]);
    return { version: 1, feeds: feeds.rows, states: states.rows };
  } finally {
    await client.query("ROLLBACK");
  }
}

// Caller must use the migration owner and the guarded, direct connection.
export async function eraseAccount(client, request, apply = false) {
  const { accountId, subject, reason } = request;
  if (!uuid.test(accountId) || typeof subject !== "string" || !subject.trim()
      || !["requested", "inactive"].includes(reason)) throw Error("INVALID_CASE");
  if (apply && (request.confirmAccountId !== accountId || checks.some(k => request[k] !== true)))
    throw Error("INCOMPLETE_CHECKS");
  const digest = createHash("sha256").update(subject).digest();
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL lock_timeout='5s'");
    await client.query("SET LOCAL TIME ZONE 'UTC'");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [subject]);
    await client.query("SELECT set_config('app.account_id',$1,true), set_config('app.identity_subject',$2,true)",
      [accountId, subject]);
    const { rows: [account] } = await client.query(
      "SELECT id FROM accounts WHERE id=$1 FOR UPDATE", [accountId]);
    if (!account) {
      const receipt = await client.query(
        "SELECT 1 FROM erasure_receipts WHERE account_id=$1 AND subject_digest=$2", [accountId, digest]);
      if (!receipt.rows.length) throw Error("IDENTITY_MISMATCH");
      await client.query("ROLLBACK");
      return "already-erased";
    }
    const link = await client.query(
      "SELECT 1 FROM identity_links WHERE account_id=$1 AND subject=$2 AND provider='clerk'", [accountId, subject]);
    if (!link.rows.length) throw Error("IDENTITY_MISMATCH");
    // A candidate list is advisory. Recheck at commit under the same lock
    // used by account activity, checkout and webhook reconciliation.
    const { rows: [state] } = await client.query(
      `SELECT
         e.status IN ('inactive','cancelled','expired')
           AND NOT EXISTS (SELECT FROM billing_subscriptions WHERE account_id=$1
             AND (status NOT IN ('canceled','incomplete_expired') OR access_until > now()))
           AND NOT EXISTS (SELECT FROM billing_checkout_attempts WHERE account_id=$1)
           AS billing_clear,
         e.status='cancelled'
           AND EXISTS (SELECT FROM billing_subscriptions WHERE account_id=$1 AND status='canceled')
           AND greatest(a.last_interaction_at, a.created_at, e.updated_at,
               (SELECT max(updated_at) FROM billing_subscriptions WHERE account_id=$1))
             + interval '6 months' <= statement_timestamp() AS inactive
       FROM accounts a JOIN entitlements e ON e.account_id=a.id WHERE a.id=$1`, [accountId]);
    if (!state?.billing_clear) throw Error("BILLING_REVIEW_REQUIRED");
    if (reason === "inactive" && !state.inactive) throw Error("NOT_INACTIVE");
    if (!apply) {
      await client.query("ROLLBACK");
      return "eligible";
    }
    // One atomic boundary for every tenant-owned row and the receipt.
    // Shared catalog entries and other subscribers keep their state.
    await client.query("SELECT pg_advisory_xact_lock(43121, hashtext($1::text))", [accountId]);
    await client.query("INSERT INTO erasure_receipts(account_id,subject_digest) VALUES($1,$2)", [accountId, digest]);
    const feeds = await client.query(
      "SELECT feed_id FROM public_feed_memberships WHERE account_id=$1 AND removed_at IS NULL", [accountId]);
    await client.query("DELETE FROM accounts WHERE id=$1", [accountId]);
    if (feeds.rows.length) {
      await client.query(
        `DELETE FROM public_feed_jobs j USING public_feed_active_counts c
         WHERE c.feed_id=j.feed_id AND c.active_count=0 AND j.feed_id=ANY($1::uuid[])`,
        [feeds.rows.map(f => f.feed_id)]);
    }
    const remain = await client.query("SELECT 1 FROM accounts WHERE id=$1", [accountId]);
    if (remain.rows.length) throw Error("ERASURE_FAILED");
    await client.query("COMMIT");
    return "erased";
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let client;
  try {
    const { MIGRATION_DATABASE_URL: connectionString, RSS_NEON_PROJECT_ID, RSS_NEON_BRANCH_ID } = process.env;
    const apply = process.argv.length === 3 && process.argv[2] === "--apply";
    const exporting = process.argv.length === 3 && process.argv[2] === "--export";
    if (!apply && !exporting && process.argv.length !== 2) throw Error("INVALID_OPTION");
    const request = JSON.parse(readFileSync(0, "utf8"));
    if (!RSS_NEON_PROJECT_ID || !RSS_NEON_BRANCH_ID || request.project !== RSS_NEON_PROJECT_ID ||
      request.branch !== RSS_NEON_BRANCH_ID ||
      !["verify-full", "require"].includes(new URL(connectionString).searchParams.get("sslmode")))
      throw Error("INVALID_TARGET");
    client = new pg.Client({ connectionString, connectionTimeoutMillis: 5000 });
    await client.connect();
    await databaseGuard(connectionString, "migration")(client);
    if (exporting) {
      const data = await exportActivity(client, request);
      const fd = openSync(request.destination, "wx", 0o600);
      try { writeFileSync(fd, JSON.stringify(data)); }
      finally { closeSync(fd); }
      console.log("exported");
    } else console.log(await eraseAccount(client, request, apply));
  } catch (error) {
    const known = ["INVALID_CASE", "INCOMPLETE_CHECKS", "IDENTITY_MISMATCH", "BILLING_REVIEW_REQUIRED",
      "NOT_INACTIVE", "INVALID_OPTION", "INVALID_TARGET"];
    console.error(known.includes(error.message) ? error.message : "Account erasure unconfirmed. Check target and retry safely.");
    process.exitCode = 1;
  } finally {
    await client?.end();
  }
}
