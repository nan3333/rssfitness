import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { evaluate } from "./pilot-alerts.js";

const messages = {
  privacyCheck: ["Staging privacy checks available again.", "Staging privacy review unavailable. FS should check access, schema and the daily queue."],
  privacyReview: ["No current staging privacy prompts. Confirm outstanding cases separately.", "FS should review staging inactive cancellations, stalled checkouts and disposal deadlines in the protected register. No action was taken on accounts."],
  heartbeat: ["Staging monitoring resumed after a gap. Review the missed checks."],
  delivery: ["Email delivery queue clear. Check the receipt log for confirmed deliveries.", "Email receipt missing. Check the monitor queue, sender and Inbox."],
  public: ["Public collection recovered.", "Inspect public collection failures, backlog, leases and schedule."],
  private: ["Private collection recovered.", "Inspect private collection failures, backlog, leases and schedule."],
  diagnostic: ["Collection diagnostics available again.", "Collection health unknown. Check the staging diagnostic."],
  forecast: ["Pilot forecast available again.", "Pilot forecast missing, invalid or stale. Update the 30-day forecast."],
  spend: {
    0: "Pilot forecast below $50 again.",
    50: "Pilot forecast at least $50. Investigate usage and credits.",
    60: "Pilot forecast at least $60. Hold new enrollment and review costs.",
    75: "Pilot forecast at or above the $75 ceiling. Any increase requires approval.",
  },
};

export function describe(event) {
  const { key, level, status, id } = event;
  if (!Object.hasOwn(messages, key) || !Number.isInteger(level) ||
      !Object.hasOwn(messages[key], level) || status !== (level ? "alert" : "recovery") ||
      typeof id !== "string" || !/^[0-9a-f]{32}$/.test(id))
    throw Error("Invalid pending notification");
  return messages[key][level];
}

function save(file, record) {
  const tmp = file + ".new";
  writeFileSync(tmp, JSON.stringify(record) + "\n", { mode: 0o600, flush: true });
  renameSync(tmp, file);
}

// The scheduler serializes runs. The state and its undelivered transitions
// move together. Retrying a delivery uses the same destination identifier.
export async function check(directory, input, deliver) {
  return transition(directory, input, deliver, evaluate);
}

export async function deliveryHealth(directory, pending, deliver) {
  return transition(directory, { now: Date.now() }, deliver, previous => {
    const level = pending ? 1 : 0;
    const events = (previous.delivery ?? 0) === level ? [] :
      [{ key: "delivery", level, status: level ? "alert" : "recovery" }];
    return { state: { delivery: level }, events };
  });
}

async function transition(directory, input, deliver, compute) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = join(directory, "monitor.json");
  let prior;
  try {
    prior = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    prior = { state: {}, pending: [] };
  }
  if (!prior?.state || !Array.isArray(prior.pending)) throw Error("Invalid monitor state");
  const { state, events } = compute(prior.state, input);
  const checkedAt = new Date(input.now).toISOString();
  const record = {
    checkedAt, state,
    pending: prior.pending.concat(events.map(event => ({
      ...event, at: checkedAt, id: randomUUID().replaceAll("-", ""),
    }))),
  };
  record.pending.forEach(describe);
  save(file, record);
  const delivered = [];
  // Preserve submission order. When the provider has accepted a message,
  // keep looking for its receipt without delaying subsequent escalations.
  const failed = new Set();
  for (const event of [...record.pending]) {
    if (failed.has(event.key)) continue;
    let receipt;
    try { receipt = await deliver(event, describe(event)); }
    catch (error) {
      if (error?.submitted === true) continue;
    }
    if (receipt !== event.id) {
      failed.add(event.key);
      continue;
    }
    record.pending.splice(record.pending.indexOf(event), 1);
    delivered.push(event);
    save(file, record);
  }
  return { checkedAt, state, delivered, pending: record.pending.length };
}
