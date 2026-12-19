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
    count(*) FILTER (WHERE f.last_error_code IS NOT NULL)::int AS failed,
    count(*) FILTER (WHERE f.checked_at IS NULL)::int AS unchecked,
    COALESCE(max(floor(EXTRACT(epoch FROM now()-j.available_at)))
      FILTER (WHERE j.available_at <= now() AND (j.lease_until IS NULL OR j.lease_until < now())),0)::int AS "oldestDueSeconds",
    COALESCE(max(floor(EXTRACT(epoch FROM now()-f.checked_at))),0)::int AS "oldestCheckSeconds"`;
  const pub = (await client.query(`SELECT ${fields}
    FROM public_feed_jobs j JOIN public_feeds f ON j.feed_id=f.id
    WHERE public.can_collect_public(f.id)`)).rows[0];
  const priv = { eligible: 0, due: 0, failed: 0, unchecked: 0, oldestDueSeconds: 0, oldestCheckSeconds: 0 };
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
    pool.failed > 0 || pool.oldestDueSeconds >= minutes * 60 || pool.oldestCheckSeconds >= minutes * 120);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    workerScope();
    const summary = await workerTransaction(async client => {
      await client.query("SET TRANSACTION READ ONLY");
      await client.query("SET LOCAL statement_timeout='10s'");
      return collectionHealth(client);
    });
    console.log(JSON.stringify(summary));
    if (needsAttention(summary)) process.exitCode = 1;
  } catch {
    console.error("Collection diagnostics unavailable. Verify worker role, scope and schema.");
    process.exitCode = 2;
  }
}
