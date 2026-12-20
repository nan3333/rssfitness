import { needsAttention } from "./collection-health.js";

const initial = { diagnostic: 0, public: 0, private: 0, forecast: 0, spend: 0 };
const week = 7 * 24 * 60 * 60 * 1000;
const counts = ["due", "leased", "abnormalLeases", "scheduleMismatch", "failed", "unchecked"];
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const natural = value => Number.isSafeInteger(value) && value >= 0;

function validState(previous) {
  if (!record(previous)) return false;
  const keys = Object.keys(previous);
  if (!keys.length) return true;
  return keys.length === Object.keys(initial).length && keys.every(key =>
    Object.hasOwn(initial, key) && (key === "spend" ? [0, 50, 60, 75] : [0, 1]).includes(previous[key]));
}

function validPool(pool) {
  return record(pool) && natural(pool.eligible) &&
    counts.every(key => natural(pool[key]) && pool[key] <= pool.eligible) &&
    pool.due + pool.leased <= pool.eligible &&
    natural(pool.oldestDueSeconds) && (pool.due > 0 || pool.oldestDueSeconds === 0) &&
    natural(pool.oldestCheckSeconds);
}

function fresh(forecast, now) {
  if (!record(forecast) || !natural(forecast.monthlyUsdCents) || !natural(now)) return false;
  const { asOf } = forecast;
  if (typeof asOf !== "string" ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(asOf)) return false;
  const time = Date.parse(asOf);
  // Reject normalized dates such as February 30 and the next day's midnight at 24:00.
  return time <= now && now - time < week &&
    new Date(time).toISOString().slice(0, 19) === asOf.slice(0, 19);
}

// Keep only numeric levels. Never route raw diagnostics or forecast input to a recipient.
export function evaluate(previous, { summary, minutes, forecast, now }) {
  if (!validState(previous)) throw Error("Invalid pilot alert state.");

  const state = { ...initial, ...previous };
  const events = [];
  function update(key, level) {
    if (state[key] === level) return;
    state[key] = level;
    events.push({ key, status: level ? "alert" : "recovery", level });
  }

  // A failed reading opens a data alert and leaves the last observed incidents intact.
  const valid = Number.isInteger(minutes) && minutes >= 15 && minutes <= 1440 &&
    record(summary) && validPool(summary.public) && validPool(summary.private);
  update("diagnostic", valid ? 0 : 1);
  if (valid) {
    for (const key of ["public", "private"]) {
      const pool = summary[key];
      if (needsAttention({ [key]: pool }, minutes)) update(key, 1);
      // Empty queues and unchecked replacements cannot prove a successful check.
      else if (pool.eligible > 0 && pool.unchecked === 0) update(key, 0);
    }
  }

  const current = fresh(forecast, now);
  update("forecast", current ? 0 : 1);
  if (current) {
    const cents = forecast.monthlyUsdCents;
    update("spend", cents >= 7500 ? 75 : cents >= 6000 ? 60 : cents >= 5000 ? 50 : 0);
  }
  return { state, events };
}
