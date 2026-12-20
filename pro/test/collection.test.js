import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { gzipSync, brotliCompressSync } from "node:zlib";
import https from "node:https";
import dns from "node:dns/promises";
import pg from "pg";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { migrate } from "../db/migrate.js";
import { GET, POST } from "../app/api/cron/collect/route.js";
import { libraryFeeds } from "../lib/server/library.js";
import { encryptPrivateValues } from "../lib/server/private-secrets.js";
import { articleContent } from "../lib/server/safe-feed-fetch.js";
import { normalizeLibrary } from "../../src/reader-model.js";
import { collectionHealth, deliverLocalAlert, needsAttention } from "../scripts/collection-health.js";
import { workerTransaction } from "../lib/server/db.js";

const completed = count => ({ count, succeeded: count, failed: 0, skipped: 0 });

test("local collection alerts reach stderr at the configured thresholds and clear after recovery", t => {
  const errors = t.mock.method(console, "error", () => {});
  const quiet = { failed: 0, abnormalLeases: 0, scheduleMismatch: 0, oldestDueSeconds: 3599, oldestCheckSeconds: 7199 };
  for (const signal of [
    { failed: 1 }, { abnormalLeases: 1 }, { scheduleMismatch: 1 },
    { oldestDueSeconds: 3600 }, { oldestCheckSeconds: 7200 },
  ]) {
    assert.equal(deliverLocalAlert({ public: quiet, private: { ...quiet, ...signal } }, 60), 1);
    assert.deepEqual(JSON.parse(errors.mock.calls.at(-1).arguments[0]),
      { event: "COLLECTION_HEALTH_ALERT", pools: ["private"], refreshMinutes: 60 });
  }
  assert.equal(deliverLocalAlert({ public: quiet, private: quiet }, 60), 0);
  assert.equal(errors.mock.callCount(), 5);
});

function publisher(t, respond) {
  t.mock.method(dns, "lookup", async () => [{ address: "1.1.1.1", family: 4 }]);
  return t.mock.method(https, "get", (url, options, callback) => {
    const { status = 200, headers = {}, body = "" } = respond(url, options);
    callback(Object.assign(Readable.from([Buffer.from(body)]), { statusCode: status, headers }));
    return new EventEmitter();
  });
}

test("staging dispatch collects only selected due jobs and preserves subscriber names", async t => {
  const db = new PGlite({ extensions: { pgcrypto } });
  t.after(() => db.close());
  await migrate(db, { log() {} });
  const account = randomUUID(), pub = randomUUID(), priv = randomUUID(), other = randomUUID();
  delete process.env.LOCAL_FEED_KEY;
  Object.assign(process.env, {
    STAGING_JOBS: "1", STRIPE_SECRET_KEY: "rk_test_fixture",
    STAGING_COLLECTION_TOKEN: randomBytes(32).toString("hex"),
    FEED_KEYRING: JSON.stringify({ current: "v1", keys: { v1: randomBytes(32).toString("hex") } }),
    DATABASE_URL_WORKER: "postgresql://test:replace-me@fixture.invalid/test",
  });
  const enc = await encryptPrivateValues(account, priv, "https://news.test/private", null);
  await db.exec(`SET ROLE pro_app; SET app.account_id='${account}';
    INSERT INTO accounts(id) VALUES ('${account}');
    INSERT INTO entitlements(account_id,status,current_period_end) VALUES ('${account}','active',now()+interval '1 day');
    INSERT INTO public_feeds(id,normalized_url,etag)
      VALUES ('${pub}','https://news.test/rss','legacy'), ('${other}','https://news.test/other',NULL);
    INSERT INTO public_feed_memberships(account_id,feed_id)
      VALUES ('${account}','${pub}'), ('${account}','${other}');
    INSERT INTO public_feed_jobs(feed_id) VALUES ('${other}'), ('${pub}');`);
  await db.query(`INSERT INTO private_feeds(account_id,id,encrypted_url,wrapped_data_key,kms_key_id,display_title)
    VALUES ($1,$2,$3,$4,$5,'My name')`, [account, priv, enc.encryptedUrl, enc.wrappedKey, enc.keyId]);
  await db.query("INSERT INTO private_feed_jobs(account_id,feed_id) VALUES ($1,$2)",[account,priv]);
  const list = async () => normalizeLibrary({
    folders: [], feeds: (await libraryFeeds(db, account)).map(f => ({ ...f, items: [] })),
  }, account);
  assert.ok((await list()).every(f => f.pro.syncing));
  assert.equal((await list()).find(f => f.pro.feedId === pub).title, "news.test");
  await db.exec("RESET ROLE; SET ROLE pro_worker");
  t.mock.method(pg.Pool.prototype, "connect", async () => ({
    query: (sql, args) => db.query(sql, args), release() {},
  }));
  let failure = false, recovered = false;
  const upstream = publisher(t, (url, options) => {
    if (failure) return { status: 503 };
    if (recovered) return { body: "<rss><channel><title>OK</title><item><title>Recovered</title></item></channel></rss>" };
    assert.equal(options.headers["if-none-match"], undefined);
    return { body: url.pathname === "/rss"
      ? "<rss><channel><title>A &amp; B</title><item><title>Story</title></item></channel></rss>"
      : "<feed><title>Private Atom</title></feed>" };
  });
  const dispatch = (ids, token = process.env.STAGING_COLLECTION_TOKEN) =>
    POST(new Request("https://jobs.test/api/cron/collect", {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + token },
      body: JSON.stringify({ accountId: account, ids }),
    }));
  assert.equal((await dispatch([pub], "bad")).status, 401);
  assert.equal((await dispatch([])).status, 400);
  for (const id of [pub, priv]) {
    assert.deepEqual(await (await dispatch([id])).json(), completed(1));
    assert.deepEqual(await (await dispatch([id])).json(), completed(0));
  }
  assert.equal(upstream.mock.callCount(), 2);
  await db.exec("RESET ROLE; SET ROLE pro_app");
  const feeds = await list();
  assert.equal(feeds.find(f => f.pro.feedId === pub).title, "A & B");
  assert.equal(feeds.find(f => f.pro.feedId === priv).title, "My name");
  assert.deepEqual(feeds.filter(f => f.pro.syncing).map(f => f.pro.feedId), [other]);
  await db.exec("UPDATE private_feeds SET display_title=''");
  assert.equal((await list()).find(f => f.pro.feedId === priv).title, "Private Atom");
  assert.equal((await db.query("SELECT title FROM public_entries")).rows[0].title, "Story");

  // Simulate a late cancellation event. Expiry alone must stop both the
  // authenticated manual dispatch and the scheduled worker before any fetch.
  const second = randomUUID();
  await db.exec(`
    UPDATE entitlements SET current_period_end=now()-interval '1 second';
    UPDATE private_feed_jobs SET available_at=now();
    UPDATE public_feed_jobs SET available_at=now();
    RESET ROLE; SET ROLE pro_worker; RESET app.account_id`);
  await assert.rejects(db.query("SELECT * FROM entitlements"), { code: "42501" });
  await assert.rejects(db.query("SELECT * FROM public_feed_memberships"), { code: "42501" });
  process.env.CRON_SECRET = randomBytes(32).toString("hex");
  const cron = async () => (await GET(new Request("https://jobs.test/api/cron/collect", {
    headers: { authorization: "Bearer " + process.env.CRON_SECRET },
  }))).json();
  assert.deepEqual(await (await dispatch([pub, priv])).json(), completed(0));
  assert.deepEqual(await cron(), completed(0));
  assert.equal(upstream.mock.callCount(), 2);

  // Only the shared source remains eligible through another user's grace.
  await db.exec(`RESET ROLE; SET ROLE pro_app; SET app.account_id='${second}';
    INSERT INTO accounts(id) VALUES ('${second}');
    INSERT INTO entitlements(account_id,status,current_period_end) VALUES ('${second}','grace',now()+interval '1 hour');
    INSERT INTO public_feed_memberships(account_id,feed_id) VALUES ('${second}','${pub}');
    RESET ROLE; SET ROLE pro_worker; RESET app.account_id`);
  assert.deepEqual(await cron(), completed(1));
  assert.equal(upstream.mock.calls.at(-1).arguments[0].pathname, "/rss");
  await db.exec(`RESET ROLE; SET ROLE pro_app; SET app.account_id='${second}';
    UPDATE entitlements SET current_period_end=now();
    UPDATE public_feed_jobs SET available_at=now();
    RESET ROLE; SET ROLE pro_worker; RESET app.account_id`);
  assert.deepEqual(await cron(), completed(0));
  assert.equal(upstream.mock.callCount(), 3);
  // Renewing resumes the existing jobs and retains the original private feed.
  await db.exec(`RESET ROLE; SET ROLE pro_app; SET app.account_id='${account}';
    UPDATE entitlements SET status='active',current_period_end=now()+interval '1 month';
    RESET ROLE; SET ROLE pro_worker; RESET app.account_id`);
  assert.deepEqual(await (await dispatch([priv])).json(), completed(1));
  assert.equal(upstream.mock.calls.at(-1).arguments[0].pathname, "/private");

  // A successful cron transaction may contain zero successful fetches.
  // Check each queue independently because PGlite shares one SQL connection.
  const warnings = t.mock.method(console, "warn", () => {});
  for (const [kind, id] of [["public", pub], ["private", priv]]) {
    const due = () => db.query(`UPDATE ${kind}_feed_jobs SET available_at=now()-interval '2 hours' WHERE feed_id=$1`, [id]);
    const state = async () => (await db.query(`SELECT j.lease_until, j.attempts, f.checked_at,
      f.last_error_code, f.next_check_at = j.available_at AS matching,
      j.available_at > now()+interval '59 minutes' AND j.available_at <= now()+interval '1 hour' AS scheduled
      FROM ${kind}_feed_jobs j JOIN ${kind}_feeds f ON f.id=j.feed_id WHERE f.id=$1`, [id])).rows[0];
    await db.exec(`SET app.account_id='${account}'`);
    await due();
    const before = await state();
    const queue = await workerTransaction(collectionHealth);
    assert.equal(needsAttention(queue, 60), true);
    assert.ok(queue[kind].due >= 1);
    assert.ok(queue[kind].oldestDueSeconds >= 7200);
    failure = true;
    const result = await dispatch([id]);
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { count: 1, succeeded: 0, failed: 1, skipped: 0 });
    const failed = await state();
    assert.equal(failed.last_error_code, "FEED_HTTP_ERROR");
    assert.deepEqual(failed.checked_at, before.checked_at);
    assert.equal(failed.lease_until, null);
    assert.ok(failed.matching && failed.scheduled);
    const delayed = await workerTransaction(collectionHealth);
    assert.equal(delayed[kind].failed, 1);
    assert.equal(needsAttention(delayed, 60), true);
    assert.deepEqual(await (await dispatch([id])).json(), completed(0));
    const metrics = warnings.mock.calls.findLast(call => call.arguments[0] === "Collection incomplete").arguments[1];
    assert.ok(metrics.elapsedMs >= 0);
    assert.deepEqual(metrics, { count: 1, succeeded: 0, failed: 1, skipped: 0,
      batches: 1, elapsedMs: metrics.elapsedMs, targeted: true });
    assert.doesNotMatch(JSON.stringify(warnings.mock.calls.map(c => c.arguments)), /news\.test/);
    await due();
    failure = false;
    recovered = true;
    assert.deepEqual(await (await dispatch([id])).json(), completed(1));
    const success = await state();
    assert.equal(success.last_error_code, null);
    assert.equal(success.attempts, 0);
    assert.equal(success.lease_until, null);
    assert.ok(success.matching && success.checked_at > before.checked_at);
    const healthy = await workerTransaction(collectionHealth);
    assert.equal(healthy[kind].failed, 0);
    assert.equal(needsAttention(healthy, 60), false);
    await db.query(`UPDATE ${kind}_feed_jobs SET available_at=available_at+interval '1 hour' WHERE feed_id=$1`, [id]);
    const drift = await workerTransaction(collectionHealth);
    assert.equal(drift[kind].scheduleMismatch, 1);
    assert.equal(needsAttention(drift), true);
    await db.query(`UPDATE ${kind}_feed_jobs SET available_at=available_at-interval '1 hour',
      lease_until=now()-interval '1 second' WHERE feed_id=$1`, [id]);
    const stalled = await workerTransaction(collectionHealth);
    assert.equal(stalled[kind].abnormalLeases, 1);
    assert.equal(needsAttention(stalled), true);
    // A fresh lease can be committed after BEGIN but before the first snapshot.
    await db.exec("BEGIN");
    try {
      await new Promise(resolve => setTimeout(resolve, 15));
      for (const [minutes, expected] of [[3, 0], [4, 1]]) {
        await db.query(`UPDATE ${kind}_feed_jobs SET lease_until=statement_timestamp()+$2*interval '1 minute'
          WHERE feed_id=$1`, [id, minutes]);
        assert.equal((await collectionHealth(db))[kind].abnormalLeases, expected);
      }
    } finally {
      await db.exec("ROLLBACK");
    }
    await db.query(`UPDATE ${kind}_feed_jobs SET lease_until=NULL WHERE feed_id=$1`, [id]);
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM ${kind}_entries
       WHERE feed_id=$1 AND title='Recovered'`, [id])).rows[0].n, 1);
  }
});

test("publisher responses are decoded within limits and unavailable articles fall back safely", async t => {
  const warnings = t.mock.method(console, "warn", () => {});
  const html = "<article>Story</article>";
  const upstream = publisher(t, url => {
    const headers = { "content-type": "text/html; charset=utf-8" };
    if (url.pathname === "/blocked") return { status: 403 };
    if (url.pathname === "/redirect") return { status: 301, headers: { location: "https://127.0.0.1/" } };
    if (url.pathname === "/binary") return { headers: { "content-type": "application/pdf" } };
    if (url.pathname === "/br") return { headers: { ...headers, "content-encoding": "br" }, body: brotliCompressSync(html) };
    return { headers: { ...headers, "content-encoding": "gzip" },
      body: gzipSync(url.pathname === "/large" ? "a".repeat(5000001) : html) };
  });
  for (const path of ["br", "gzip"])
    assert.equal((await articleContent("https://news.test/" + path)).html, html);
  for (const path of ["blocked", "redirect", "binary", "large"])
    assert.deepEqual(await articleContent("https://news.test/" + path + "?token=sensitive"), { available: false });
  assert.equal(upstream.mock.callCount(), 6);
  assert.doesNotMatch(JSON.stringify(warnings.mock.calls.map(c => c.arguments)), /sensitive|news.test/);
});
