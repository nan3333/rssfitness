import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { handle } from "../monitor/run.js";

function fixture() {
  const env = {
    NODE_ENV: "production", VERCEL_ENV: "production", STAGING_JOBS: "1",
    RSS_NEON_PROJECT_ID: "staging", RSS_NEON_BRANCH_ID: "test",
    STRIPE_SECRET_KEY: "rk_test_preview", CRON_SECRET: randomBytes(32).toString("hex"),
    FEED_KEYRING: JSON.stringify({ current: "v1", keys: { v1: randomBytes(32).toString("hex") } }),
    MONITOR_RESEND_KEY: "test-only", MONITOR_FROM: "alerts@notify.rss.fitness",
  };
  const pool = { eligible: 1, failed: 0, unchecked: 0, leased: 0, abnormalLeases: 0,
    oldestCheckSeconds: 10, oldestDueSeconds: 0, due: 0, scheduleMismatch: 0 };
  const summary = { public: { ...pool }, private: { ...pool } };
  const rows = Object.fromEntries(["primary", "drill"].map(name => [name, {
    name, forecast: { asOf: new Date().toISOString(), monthlyUsdCents: 4900 }, checkpoint: {},
  }]));
  const store = {
    claim: async name => structuredClone(rows[name]),
    save: async (ticket, checkpoint) => { rows[ticket.name].checkpoint = structuredClone(checkpoint); },
    finish: async (ticket, checkpoint, scheduled) => {
      await store.save(ticket, checkpoint);
      rows[ticket.name].scheduled = scheduled;
    },
  };
  const submissions = [];
  const options = { env, store, pause: async () => {}, read: async () => summary,
    send: async (url, init) => {
      assert.equal(url, "https://api.resend.com/emails");
      assert.equal(init.redirect, "error");
      assert.equal(init.headers.Authorization, "Bearer test-only");
      assert(!init.headers["X-Api-Key"]);
      const body = JSON.parse(init.body);
      assert.deepEqual(body.to, ["hello@rss.fitness"]);
      assert.equal(body.from, env.MONITOR_FROM);
      submissions.push({ ...body, key: init.headers["Idempotency-Key"] });
      return Response.json({ id: "accepted" });
    } };
  const run = async (name = "primary", secret = env.CRON_SECRET) => {
    const request = new Request("https://staging.test/api/cron/monitor", {
      headers: { authorization: "Bearer " + secret },
    });
    const response = await handle(request, name, options);
    assert.equal(await response.text(), "");
    assert.equal(response.headers.get("cache-control"), "no-store");
    return response.status;
  };
  return { run, summary, rows, env, options, submissions };
}

test("monitor refuses missing authorization, preview app, live credentials and overlapping claims", async () => {
  const { run, env, options, submissions } = fixture();
  assert.equal(await run("primary", "wrong"), 401);
  for (const changes of [{ STAGING_JOBS: undefined }, { STRIPE_SECRET_KEY: "rk_live_fixture" },
    { MONITOR_FROM: "other@rss.fitness" }, { RSS_NEON_BRANCH_ID: "" },
    { VERCEL_ENV: "preview" }, { STAGING_COLLECTION_TOKEN: env.CRON_SECRET }]) {
    options.env = { ...env, ...changes };
    assert.equal(await run(), 503);
  }
  options.env = env;
  options.store.claim = async () => null;
  assert.equal(await run(), 409);
  assert.equal(submissions.length, 0);
});

test("hosted trial detects an actual failure separately from pilot forecast and primary heartbeat", async () => {
  const { run, summary, rows, submissions } = fixture();
  rows.primary.forecast.monthlyUsdCents = 6143;
  rows.primary.checkpoint.state = { public: 0, private: 0, diagnostic: 0, forecast: 0, spend: 60 };
  assert.equal(await run(), 204);
  const saved = structuredClone(rows.primary);
  assert.equal(saved.scheduled, true);
  assert.equal(await run("drill"), 204);
  summary.public.failed = 1;
  rows.drill.forecast.monthlyUsdCents = 7500;
  assert.equal(await run("drill"), 204);
  assert.equal(await run("drill"), 204);
  summary.public.failed = 0;
  rows.drill.forecast.monthlyUsdCents = 4900;
  assert.equal(await run("drill"), 204);
  assert.equal(await run("drill"), 204);
  assert.deepEqual(rows.primary, saved);
  assert.equal(rows.drill.scheduled, false);
  assert.deepEqual(rows.drill.checkpoint.receipts.map(e => [e.key, e.level]),
    [["public", 1], ["spend", 75], ["public", 0], ["spend", 0]]);
  assert.equal(submissions.length, 4);
  assert(submissions.every(m => m.subject.startsWith("[RSS fitness staging TEST]")));
  assert(rows.drill.checkpoint.receipts.every(e => e.acceptedAt && !e.receivedAt));
});

test("same submission key survives a lost acknowledgment and retries stop before expiration", async () => {
  const { run, summary, options, rows, submissions } = fixture();
  summary.public.failed = 1;
  const real = options.send;
  options.send = async (...args) => { await real(...args); throw Error("timeout"); };
  assert.equal(await run(), 503);
  assert.equal(rows.primary.checkpoint.pending.length, 1);
  assert.equal(await run(), 503);
  assert.equal(submissions[0].key, submissions[1].key);
  options.now = () => Date.now() + 24 * 3600000;
  assert.equal(await run(), 503);
  assert.equal(submissions.length, 2);
});

test("inbox verification waits without resending and never shares credentials", async () => {
  const { run, summary, options, env, rows, submissions } = fixture();
  env.MONITOR_INBOX_KEY = "read-only";
  const submit = options.send;
  let visible = false;
  options.send = async (url, init) => {
    if (url.startsWith("https://api.resend.com/")) return submit(url, init);
    assert.equal(url, "https://api.foundermail.mx/messages/hello%40rss.fitness/query");
    assert(!init.headers.Authorization);
    assert.equal(init.headers["X-Api-Key"], "read-only");
    const { from, to, subject, text } = submissions[0];
    const messages = visible ? [{ from: [from], to, subject, body: text,
      direction: "Inbound", folderRole: "Inbox", isDeleted: false, isHtml: false }] : [];
    return Response.json({ total: messages.length, messages });
  };
  summary.private.failed = 1;
  assert.equal(await run(), 503);
  assert.equal(rows.primary.checkpoint.pending.length, 1);
  visible = true;
  delete env.MONITOR_INBOX_KEY;
  assert.equal(await run(), 503);
  assert.equal(rows.primary.checkpoint.pending.length, 1);
  assert.equal(rows.primary.checkpoint.receipts.length, 0);
  env.MONITOR_INBOX_KEY = "read-only";
  assert.equal(await run(), 204);
  assert.equal(submissions.length, 1);
  assert(rows.primary.checkpoint.receipts[0].receivedAt);
});

test("store outage warns on the primary only with a stable daily key", async () => {
  const { run, options, submissions, rows } = fixture();
  const claim = options.store.claim;
  rows.primary.scheduledAt = new Date(Date.now() - 30 * 60000);
  options.store.claim = async () => { throw Error("database unavailable"); };
  assert.equal(await run("drill"), 503);
  assert.equal(submissions.length, 0);
  assert.equal(await run(), 503);
  assert.equal(await run(), 503);
  assert.equal(submissions.length, 2);
  assert.equal(submissions[0].key, submissions[1].key);
  assert.match(submissions[0].subject, /ALERT diagnostic/);
  options.store.claim = claim;
  assert.equal(await run(), 204);
  assert.equal(await run(), 204);
  assert.equal(submissions.length, 3);
  assert.match(submissions[2].subject, /RECOVERY heartbeat/);
});

test("partial checkpoints cannot hide a missed completion or repeat a gap notification", async () => {
  const { run, options, submissions, rows } = fixture();
  const start = Date.now();
  rows.primary.scheduledAt = new Date(start);
  const finish = options.store.finish;
  options.store.finish = async () => { throw Error("finish interrupted"); };
  options.now = () => start + 15 * 60000;
  assert.equal(await run(), 503);
  options.now = () => start + 30 * 60000;
  assert.equal(await run(), 503);
  assert.equal(submissions.filter(m => m.subject.includes("RECOVERY heartbeat")).length, 1);
  options.store.finish = finish;
  options.now = () => start + 45 * 60000;
  assert.equal(await run(), 204);
  assert.equal(submissions.filter(m => m.subject.includes("RECOVERY heartbeat")).length, 1);
});
