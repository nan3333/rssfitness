import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluate } from "../scripts/pilot-alerts.js";

const now = Date.parse("2026-03-03T00:00:00Z");
const forecast = (monthlyUsdCents, at = now) => ({ asOf: new Date(at).toISOString(), monthlyUsdCents });
const pool = {
  eligible: 2, due: 1, leased: 1, abnormalLeases: 0, scheduleMismatch: 0, failed: 0,
  unchecked: 0, oldestDueSeconds: 899, oldestCheckSeconds: 1799,
};
const summary = { public: pool, private: pool };
const input = { summary, minutes: 15, forecast: forecast(4999), now };
const normal = { diagnostic: 0, public: 0, private: 0, forecast: 0, spend: 0 };
const alert = (key, level = 1) => ({ key, level, status: "alert" });
const recovery = key => ({ key, level: 0, status: "recovery" });

function step(previous, changes, expected) {
  const next = { ...input, ...changes };
  const { state, events } = evaluate(Object.freeze(previous), next);
  assert.deepEqual(events, expected);
  assert.deepEqual(evaluate(JSON.parse(JSON.stringify(state)), next), { state, events: [] });
  return state;
}

test("pilot cost levels change at exact cent boundaries in both directions", () => {
  let state = step({}, {}, []);
  assert.deepEqual(state, normal);
  for (const [cents, level] of [
    [5000, 50], [5999, 50], [6000, 60], [7499, 60], [7500, 75], [9999, 75],
    [7499, 60], [5999, 50], [4999, 0], [8000, 75], [0, 0],
  ]) {
    const emitted = level === state.spend ? [] : [level ? alert("spend", level) : recovery("spend")];
    state = step(state, { forecast: forecast(cents) }, emitted);
    assert.deepEqual(state, { ...normal, spend: level });
  }
});

test("missing or stale forecasts retain spending alerts until a fresh reading", () => {
  const boundary = now - 7 * 86400000;
  let state = step({}, { forecast: forecast(7500, boundary + 1) }, [alert("spend", 75)]);
  state = step(state, { forecast: forecast(0, boundary) }, [alert("forecast")]);
  assert.deepEqual(state, { ...normal, forecast: 1, spend: 75 });
  for (const bad of [
    null, undefined, {}, [], forecast(0, now + 1), forecast(0, boundary - 1),
    forecast("0"), forecast(null), forecast(-1), forecast(0.1), forecast(Number.MAX_SAFE_INTEGER + 1),
    ...["2026-02-30T00:00:00Z", "2026-03-02T24:00:00Z", "2026-03-02",
      "2026-03-02T20:00:00", "private data", 0].map(asOf => ({ asOf, monthlyUsdCents: 0 })),
  ]) assert.deepEqual(step(state, { forecast: bad }, []), state);
  assert.deepEqual(step(state, { now: NaN }, []), state);
  const updated = step(state, { forecast: { asOf: "2026-03-03T00:00:00Z", monthlyUsdCents: 7500 } },
    [recovery("forecast")]);
  assert.deepEqual(step(updated, {}, [recovery("spend")]), normal);
});

test("collector alerts use the configured refresh interval and recover independently", () => {
  for (const signal of [
    { failed: 1 }, { abnormalLeases: 1 }, { scheduleMismatch: 1 },
    { oldestDueSeconds: 900 }, { oldestCheckSeconds: 1800 },
  ]) {
    const bad = { ...pool, ...signal, details: "never forward this" };
    let state = step({}, { summary: { public: bad, private: bad } }, [alert("public"), alert("private")]);
    assert.deepEqual(state, { ...normal, public: 1, private: 1 });
    state = step(state, { summary: { public: pool, private: bad } }, [recovery("public")]);
    assert.deepEqual(step(state, {}, [recovery("private")]), normal);
  }
});

test("collection recovery requires eligible jobs and no unchecked replacements", () => {
  const empty = { ...pool, eligible: 0, due: 0, leased: 0, oldestDueSeconds: 0, oldestCheckSeconds: 0 };
  const pending = { ...pool, unchecked: 1 };
  const failed = { ...pending, failed: 1 };
  const waiting = { public: empty, private: pending };
  assert.deepEqual(step({}, { summary: waiting }, []), normal);
  const open = step({}, { summary: { public: failed, private: failed } }, [alert("public"), alert("private")]);
  assert.deepEqual(step(open, { summary: waiting }, []), open);
  assert.deepEqual(step(open, { summary: { public: pending, private: empty } }, []), open);
  const partial = step(open, { summary: { public: pool, private: pending } }, [recovery("public")]);
  assert.deepEqual(partial, { ...normal, private: 1 });
  assert.deepEqual(step(partial, {}, [recovery("private")]), normal);
});

test("invalid diagnostic data cannot resolve incidents or block valid spending updates", () => {
  const bad = { ...pool, failed: 1 };
  let state = step({}, { summary: { ...summary, public: bad } }, [alert("public")]);
  state = step(state, { summary: null, forecast: forecast(6000) }, [alert("diagnostic"), alert("spend", 60)]);
  assert.deepEqual(state, { ...normal, diagnostic: 1, public: 1, spend: 60 });
  for (const invalid of [
    { summary: undefined }, { summary: {} }, { summary: { public: pool } },
    ...[null, 0, 14, 1441, 60.5, "15"].map(minutes => ({ minutes })),
    ...[null, {}, { ...pool, failed: "0" }, { ...pool, oldestDueSeconds: -1 }, { ...pool, due: 2 },
      { ...pool, eligible: 0 }, { ...pool, leased: undefined }, { ...pool, unchecked: NaN }]
      .map(value => ({ summary: { ...summary, private: value } })),
  ]) assert.deepEqual(step(state, { ...invalid, forecast: forecast(6000) }, []), state);
  state = step(state, { forecast: null }, [recovery("diagnostic"), recovery("public"), alert("forecast")]);
  assert.deepEqual(step(state, {}, [recovery("forecast"), recovery("spend")]), normal);
});

test("corrupt persisted state is never mistaken for a clean start", () => {
  for (const bad of [null, [], "bad", { public: 1 }, { ...normal, spend: 74 },
    { ...normal, private: false }, { ...normal, extra: "private data" }])
    assert.throws(() => evaluate(bad, input), /^Error: Invalid pilot alert state\.$/);
});
