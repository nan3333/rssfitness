import { pathToFileURL } from "node:url";
import { workerTransaction } from "../lib/server/db.js";
import { privateFeedFilter } from "../lib/server/private-secrets.js";
import { refreshMinutes } from "../worker/schedule.js";
import { workerScope } from "./worker-scope.js";

// Run separately from cron and HTTP liveness. Use the restricted worker and
// preserve the normal private account boundary even for aggregate diagnostics.
export async function collectionHealth(client) {
  const fields = `count(*)::int AS eligible,
    count(*) FILTER (WHERE j.available_at <= now() AND
      (j.lease_until IS NULL OR j.lease_until < now()))::int AS due,
    count(*) FILTER (WHERE j.lease_until >= now())::int AS leased,
    count(*) FILTER (WHERE j.lease_until < now() OR j.lease_until > statement_timestamp()+interval '3 minutes')::int AS "abnormalLeases",
    count(*) FILTER (WHERE j.available_at > now() AND
      j.available_at IS DISTINCT FROM f.next_check_at)::int AS "scheduleMismatch",
    count(*) FILTER (WHERE f.last_error_code IS NOT NULL)::int AS failed,
    count(*) FILTER (WHERE f.checked_at IS NULL)::int AS unchecked,
    COALESCE(max(floor(EXTRACT(epoch FROM now()-j.available_at)))
      FILTER (WHERE j.available_at <= now() AND (j.lease_until IS NULL OR j.lease_until < now())),0)::int AS "oldestDueSeconds",
    COALESCE(max(floor(EXTRACT(epoch FROM now()-f.checked_at))),0)::int AS "oldestCheckSeconds"`;
  const pub = (await client.query(`SELECT ${fields}
    FROM public_feed_jobs j JOIN public_feeds f ON j.feed_id=f.id
    WHERE public.can_collect_public(f.id)`)).rows[0];
  const priv = Object.fromEntries(Object.keys(pub).map(key => [key, 0]));
  const accounts = await client.query("SELECT DISTINCT account_id FROM private_feed_jobs");
  for (const { account_id } of accounts.rows) {
    await client.query("SELECT set_config('app.account_id',$1,true)", [account_id]);
    const { rows: [part] } = await client.query(`SELECT ${fields}
      FROM private_feed_jobs j JOIN private_feeds f ON f.account_id=j.account_id AND j.feed_id=f.id
      WHERE f.account_id=$1 AND f.removed_at IS NULL AND ${privateFeedFilter()}
        AND public.can_collect_private(f.account_id,f.id)`, [account_id]);
    for (const key of Object.keys(priv))
      priv[key] = key.startsWith("oldest") ? Math.max(priv[key], part[key]) : priv[key] + part[key];
  }
  return { public: pub, private: priv };
}

export function needsAttention(summary, minutes = refreshMinutes()) {
  return Object.values(summary).some(pool =>
    pool.failed > 0 || pool.abnormalLeases > 0 || pool.scheduleMismatch > 0 ||
    pool.oldestDueSeconds >= minutes * 60 || pool.oldestCheckSeconds >= minutes * 120);
}

// Keep the machine-readable snapshot on stdout. Delivery is local to stderr.
export function deliverLocalAlert(summary, minutes = refreshMinutes()) {
  const pools = ["public", "private"].filter(name => needsAttention({ [name]: summary[name] }, minutes));
  if (!pools.length) return 0;
  console.error(JSON.stringify({ event: "COLLECTION_HEALTH_ALERT", pools, refreshMinutes: minutes }));
  return 1;
}

async function main() {
  try {
    workerScope();
    const summary = await workerTransaction(async client => {
      await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
      await client.query("SET LOCAL statement_timeout='10s'");
      return collectionHealth(client);
    });
    console.log(JSON.stringify(summary));
    process.exitCode = deliverLocalAlert(summary);
  } catch {
    console.error("Collection diagnostics unavailable. Verify worker role, scope and schema.");
    process.exitCode = 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
