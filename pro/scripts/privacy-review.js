// Aggregate planning aid only. No case identifiers or provider operations.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { databaseGuard } from "../lib/server/database-target.js";
import { privacyTarget, requirePrivacyOwner } from "./privacy-target.js";

export async function reviewPrivacy(client) {
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    await client.query("SET LOCAL TIME ZONE 'UTC'");
    await client.query("SET LOCAL statement_timeout='10s'");
    await requirePrivacyOwner(client);
    // FORCE RLS applies even to an owner. In particular, schemas before
    // migration 0012 can silently hide a pending checkout from the review.
    const { rows: [visibility] } = await client.query(`
      WITH required(tab,pol) AS (VALUES
        ('accounts','collection_accounts'), ('entitlements','collection_entitlements'),
        ('billing_subscriptions','collection_tier'), ('billing_checkout_attempts','enrollment_attempts'),
        ('erasure_receipts','erasure_owner'))
      SELECT count(*)=5 AND bool_and(p.permissive='PERMISSIVE' AND p.qual='true'
             AND current_user=ANY(p.roles) AND p.cmd IN ('SELECT','ALL')) AS ok
      FROM required r JOIN pg_policies p ON p.schemaname='public'
        AND p.tablename=r.tab AND p.policyname=r.pol
      WHERE NOT EXISTS (SELECT FROM pg_policies x WHERE x.schemaname='public'
        AND x.tablename=r.tab AND x.cmd IN ('SELECT','ALL') AND x.permissive='RESTRICTIVE')`);
    if (!visibility?.ok) throw Error("INCOMPLETE_VISIBILITY");
    const { rows: [counts] } = await client.query(`
      WITH cancelled AS (
        SELECT a.id, greatest(a.last_interaction_at,a.created_at,e.updated_at,
          (SELECT max(b.updated_at) FROM public.billing_subscriptions b WHERE b.account_id=a.id)) AS latest
        FROM public.accounts a JOIN public.entitlements e ON a.id=e.account_id
        WHERE e.status='cancelled'
      )
      SELECT count(*)::int AS cancelled,
        count(*) FILTER (
          WHERE c.latest + interval '6 months' <= statement_timestamp()
            AND EXISTS (SELECT FROM public.billing_subscriptions b
                        WHERE b.account_id=c.id AND b.status='canceled')
            AND NOT EXISTS (SELECT FROM public.billing_subscriptions b WHERE b.account_id=c.id
                            AND (b.status NOT IN ('canceled','incomplete_expired') OR b.access_until>now()))
            AND NOT EXISTS (SELECT FROM public.billing_checkout_attempts t WHERE t.account_id=c.id)
        )::int AS "reviewCandidates",
        (SELECT count(*)::int FROM public.erasure_receipts) AS receipts,
        (SELECT count(*)::int FROM public.erasure_receipts
          WHERE erased_at + interval '30 days' BETWEEN now() AND now()+interval '48 hours')
          AS "deadlinesWithin48Hours",
        (SELECT count(*)::int FROM public.erasure_receipts
          WHERE erased_at + interval '30 days' < now()) AS "deadlinesPassed",
        (SELECT count(*)::int FROM public.erasure_receipts
          WHERE erased_at + interval '30 days' < now()
            AND erased_at + interval '30 days' >= now()-interval '48 hours') AS "recentDeadlines",
        (SELECT count(*)::int FROM public.billing_checkout_attempts
          WHERE created_at <= now()-interval '12 hours'
            OR (nullif(session_id,'') IS NULL AND created_at <= now()-interval '6 hours')) AS "staleCheckouts"
      FROM cancelled c`);
    return counts;
  } finally {
    await client.query("ROLLBACK");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let client;
  try {
    if (process.argv.length !== 2) throw Error("INVALID_OPTION");
    const connectionString = privacyTarget(JSON.parse(readFileSync(0, "utf8")));
    client = new pg.Client({ connectionString, connectionTimeoutMillis: 5000 });
    await client.connect();
    await databaseGuard(connectionString, "migration")(client);
    console.log(JSON.stringify(await reviewPrivacy(client)));
  } catch {
    console.error("Privacy review incomplete. Verify the owner connection, target and schema.");
    process.exitCode = 1;
  } finally {
    await client?.end();
  }
}
