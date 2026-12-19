// Run with collection and enrollment paused after 0008. Never print source data.
import { pathToFileURL } from "node:url";
import { workerTransaction } from "../lib/server/db.js";
import { workerScope } from "./worker-scope.js";
import { decryptPrivateValues, privateFeedFilter } from "../lib/server/private-secrets.js";
import { cleanPrivateArchive, enrollmentKeys, privateContentFilter } from "../lib/server/private-content.js";

export async function maintainPrivateFeed(client, accountId, feedId) {
  const { rows: [feed] } = await client.query(
    `SELECT * FROM private_feeds WHERE account_id=$1 AND id=$2 AND ${privateFeedFilter()} FOR UPDATE`,
    [accountId, feedId]);
  if (!feed) return null;
  const { url, auth } = await decryptPrivateValues(accountId, feedId, feed);
  const filter = privateContentFilter([url], auth);
  const changed = await cleanPrivateArchive(client, accountId, feedId, filter);
  const key = enrollmentKeys(accountId, url, auth)[0];
  const updated = await client.query(
    `UPDATE private_feeds SET source_title=$3,display_title=$4,etag=$5,last_modified=$6,enrollment_key=$7
      WHERE account_id=$1 AND id=$2 AND (source_title,display_title,etag,last_modified,enrollment_key)
      IS DISTINCT FROM ($3,$4,$5,$6,$7)`,
    [accountId, feedId, filter.clean(feed.source_title), filter.clean(feed.display_title),
      filter.clean(feed.etag), filter.clean(feed.last_modified), key]);
  return changed + updated.rowCount;
}

export function maintenanceOptions(args, env = process.env) {
  const scope = workerScope(env);
  const expected = Number(args[1]?.slice("--expected=".length));
  if (args[0] !== "--" + scope || !/^--expected=(0|[1-9]\d*)$/.test(args[1]) ||
      !Number.isSafeInteger(expected) ||
      !(args.length === 2 || (args.length === 3 && args[2] === "--apply")))
    throw new Error("PRIVATE_MAINTENANCE_ARGUMENTS");
  return { scope, expected, write: args.length === 3 };
}

export async function scopedJobs(client, expected) {
  const accounts = await client.query("SELECT DISTINCT account_id FROM private_feed_jobs");
  const jobs = [];
  for (const { account_id } of accounts.rows) {
    await client.query("SELECT set_config('app.account_id',$1,true)", [account_id]);
    const feeds = await client.query(
      `SELECT j.account_id,j.feed_id FROM private_feed_jobs j
         JOIN private_feeds f ON f.account_id=j.account_id AND f.id=j.feed_id
        WHERE j.account_id=$1 AND ${privateFeedFilter()}`, [account_id]);
    jobs.push(...feeds.rows);
  }
  if (jobs.length !== expected) throw new Error("PRIVATE_INVENTORY_MISMATCH");
  return jobs;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const rollback = new Error("dry run");
  try {
    const { scope, expected, write } = maintenanceOptions(process.argv.slice(2));
    let inspected = 0, changes = 0;
    const jobs = await workerTransaction(client => scopedJobs(client, expected));
    for (const { account_id, feed_id } of jobs) {
      try {
        await workerTransaction(async client => {
          const count = await maintainPrivateFeed(client, account_id, feed_id);
          if (count === null) throw new Error("PRIVATE_INVENTORY_CHANGED");
          inspected++;
          changes += count;
          if (!write) throw rollback;
        }, { accountId: account_id });
      } catch (error) {
        if (error !== rollback) throw error;
      }
    }
    await workerTransaction(client => scopedJobs(client, expected));
    console.log({ scope, write, inspected, changes });
    if (!write && changes) process.exitCode = 1;
  } catch {
    console.error("Private maintenance incomplete. Check scope, key versions and database grants.");
    process.exitCode = 1;
  }
}
