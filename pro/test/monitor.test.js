import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { check } from "../scripts/monitor.js";

const pool = {
  eligible: 1, failed: 0, leased: 0, unchecked: 0, abnormalLeases: 0, due: 0,
  scheduleMismatch: 0, oldestDueSeconds: 0, oldestCheckSeconds: 60,
};
function input(failed, monthlyUsdCents) {
  const now = Date.now();
  return {
    now, minutes: 60,
    summary: { public: { ...pool, failed }, private: pool },
    forecast: { asOf: new Date(now).toISOString(), monthlyUsdCents },
  };
}
function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), "rss-alerts-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("missing or mismatched receipts persist across restarts and preserve incident order", async t => {
  const dir = temporary(t), observed = [];
  const first = await check(dir, input(1, 7500), async event => {
    observed.push(event);
    return event.key === "public" ? "accepted" : event.id;
  });
  assert.equal(first.pending, 1);
  assert.deepEqual(first.delivered.map(e => e.key), ["spend"]);
  const second = await check(dir, input(0, 4000), async event => {
    if (event.key === "public") throw Error("unavailable");
    return event.id;
  });
  assert.equal(second.pending, 2);
  assert.equal(second.delivered[0].status, "recovery");
  const third = await check(dir, input(0, 4000), async event => event.id);
  assert.deepEqual(third.delivered.map(e => e.status), ["alert", "recovery"]);
  assert.deepEqual(third.delivered[0], observed[0]);
  assert.equal(third.pending, 0);
  const unchanged = await check(dir, input(0, 4000), async () => assert.fail());
  assert.equal(unchanged.pending, 0);
  assert.deepEqual(unchanged.delivered, []);
});

test("a delayed receipt cannot hold a later accepted spending escalation", async t => {
  const dir = temporary(t);
  const pending = async event => {
    if (event.level === 50) throw Object.assign(Error("awaiting inbox"), { submitted: true });
    return event.id;
  };
  assert.equal((await check(dir, input(0, 5000), pending)).pending, 1);
  const next = await check(dir, input(0, 7500), pending);
  assert.deepEqual(next.delivered.map(e => e.level), [75]);
  assert.equal(next.pending, 1);
  const restored = await check(dir, input(0, 7500), async e => e.id);
  assert.deepEqual(restored.delivered.map(e => e.level), [50]);
  assert.equal(restored.pending, 0);
  assert.equal(restored.state.spend, 75);
});

test("malformed monitor state fails closed and is preserved", async t => {
  const dir = temporary(t);
  const file = join(dir, "monitor.json");
  for (const data of ["{", "null", '{"state":{"public":5},"pending":[]}',
    '{"state":{},"pending":[{"key":"public","level":1,"status":"alert","id":"bad"}]}']) {
    writeFileSync(file, data);
    await assert.rejects(check(dir, input(0, 2500), async event => event.id));
    assert.equal(readFileSync(file, "utf8"), data);
  }
});
