// Local PGlite, no provider connections. Measures database work, not network
// latency or an end-to-end throughput guarantee. Run with Node 22.
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { migrate } from "../db/migrate.js";
import { libraryPage } from "../lib/server/library.js";
import { claimJobs, collectDue } from "../worker/collect.js";
import { mock } from "node:test";
import pg from "pg";
import https from "node:https";
import dns from "node:dns/promises";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";

const db = new PGlite({ extensions: { pgcrypto } });
const account = crypto.randomUUID();
const report = {};
const round = (n) => Math.round(n * 10) / 10;
async function plan(sql, params) {
  const result = await db.query("EXPLAIN (ANALYZE,FORMAT JSON) " + sql, params);
  const root = result.rows[0]["QUERY PLAN"][0];
  const scans = [];
  function visit(node) {
    if (node["Relation Name"] || node["Index Name"])
      scans.push([
        node["Index Name"] || node["Relation Name"],
        node["Actual Loops"],
        node["Actual Rows"],
        node["Rows Removed by Filter"] || 0,
      ]);
    for (const child of node.Plans || []) visit(child);
  }
  visit(root.Plan);
  return { ms: round(root["Execution Time"]), scans };
}
try {
  await migrate(db, { log() {} });
  await db.exec(`
    INSERT INTO accounts(id) VALUES ('${account}');
    INSERT INTO entitlements(account_id,status,current_period_end) VALUES ('${account}','active',now()+interval '1 day');
    INSERT INTO billing_subscriptions(stripe_subscription_id,account_id,status,current_period_end,tier)
      VALUES ('fixture','${account}','active',now()+interval '1 day','plus');
    INSERT INTO public_feeds(normalized_url)
      SELECT 'https://feeds.invalid/'||i FROM generate_series(1,5001) i;
    INSERT INTO public_feed_memberships(account_id,feed_id)
      SELECT '${account}',id FROM public_feeds ORDER BY id LIMIT 500;
    INSERT INTO public_feed_jobs(feed_id,available_at)
      SELECT id,now()+interval '1 day' FROM public_feeds;
    INSERT INTO public_entries(feed_id,item_id,body)
      SELECT feed_id,lpad(to_hex(i),64,'0'),repeat('z',256)
      FROM public_feed_memberships CROSS JOIN generate_series(1,100) i;
    ANALYZE;
    SET ROLE pro_app;
    SET app.account_id='${account}';
  `);
  const pages = [];
  let entries = 0,
    bytes = 0,
    cursor,
    calls = 0,
    peakHeap = 0;
  const client = {
    async query(sql, params) {
      if (pages.length < 2 && sql.includes("CROSS JOIN LATERAL"))
        report["page" + (pages.length + 1)] = await plan(sql, params);
      calls++;
      return db.query(sql, params);
    },
  };
  do {
    const start = performance.now();
    const page = await libraryPage(client, account, cursor);
    pages.push(round(performance.now() - start));
    cursor = page.next;
    entries += page.entries.length;
    bytes += Buffer.byteLength(JSON.stringify(page));
    peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed);
    assert.ok(pages.length <= 100);
  } while (cursor);
  assert.equal(entries, 50000);
  const latencies = pages.slice(2).sort((a, b) => a - b);
  report.sync = {
    entries,
    bytes,
    pages: pages.length,
    calls,
    p50ms: latencies[49],
    p95ms: latencies[93],
    peakHeapMiB: round(peakHeap / 1048576),
  };
  await db.exec("RESET ROLE; SET ROLE pro_worker; BEGIN");
  const idle = await claimJobs({
    async query(sql, params) {
      if (sql.includes("FROM public_feed_jobs"))
        report.idle = await plan(sql, params);
      return db.query(sql, params);
    },
  });
  assert.equal(idle.public.length, 0);
  await db.exec(`COMMIT; RESET ROLE;
    UPDATE public_feed_jobs SET available_at=now() WHERE feed_id IN (SELECT feed_id FROM public_feed_memberships);
    ANALYZE public_feed_jobs; SET ROLE pro_worker;`);
  const claimed = new Set();
  const start = performance.now();
  for (let i = 0; i < 10; i++) {
    await db.exec("BEGIN");
    const batch = await claimJobs(db);
    await db.exec("COMMIT");
    assert.equal(batch.public.length, 4);
    for (const id of batch.public) claimed.add(id);
  }
  assert.equal(claimed.size, 40);
  const ms = performance.now() - start;
  report.claim = {
    jobs: claimed.size,
    ms: round(ms),
    claimsPerSecond: round(40000 / ms),
  };
  await db.exec("UPDATE public_feed_jobs SET lease_until=NULL,attempts=0");
  process.env.DATABASE_URL_WORKER =
    "postgres://test:replace-me@fixture.invalid/db";
  // PGlite has a single connection. Serialize transactions but allow the
  // worker's four simulated publisher requests to overlap normally.
  let tail = Promise.resolve(),
    queries = 0,
    requests = 0,
    running = 0,
    peakFetch = 0;
  mock.method(pg.Pool.prototype, "connect", async () => {
    let release;
    const prior = tail;
    tail = new Promise((resolve) => {
      release = resolve;
    });
    await prior;
    return {
      query: (...args) => {
        queries++;
        return db.query(...args);
      },
      release,
    };
  });
  mock.method(dns, "lookup", async () => [{ address: "1.1.1.1", family: 4 }]);
  mock.method(https, "get", (url, opts, cb) => {
    assert.equal(url.hostname, "feeds.invalid");
    const statusCode = ++requests % 10 ? 200 : 503;
    peakFetch = Math.max(peakFetch, ++running);
    setTimeout(() => {
      running--;
      const text =
        "<rss><channel><item><title>Load probe</title><description>" +
        "x".repeat(1024) +
        "</description></item></channel></rss>";
      cb(
        Object.assign(Readable.from([Buffer.from(text)]), {
          statusCode,
          headers: {},
        }),
      );
    }, 100);
    return new EventEmitter();
  });
  const runAt = performance.now();
  const result = await collectDue();
  const elapsed = performance.now() - runAt;
  assert.deepEqual(result, { count: 40, succeeded: 36, failed: 4, skipped: 0 });
  assert.equal(peakFetch, 4);
  const {
    rows: [persisted],
  } = await db.query(`
    SELECT count(*) FILTER(WHERE available_at<=now())::int due,
      count(*) FILTER(WHERE lease_until IS NOT NULL)::int leased,
      (SELECT count(*)::int FROM public_entries WHERE title='Load probe') AS stored
    FROM public_feed_jobs`);
  assert.deepEqual(persisted, { due: 460, leased: 0, stored: 36 });
  report.processing = {
    ...result,
    ...persisted,
    queries,
    requests,
    peakFetch,
    ms: round(elapsed),
    successesPerSecond: round((result.succeeded * 1000) / elapsed),
  };
  report.peakProcessMiB = round(process.resourceUsage().maxRSS / 1024);
  console.log(JSON.stringify(report, null, 2));
} finally {
  mock.restoreAll();
  await db.close();
}
