import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { workerTransaction } from "../lib/server/db.js";
import { workerScope } from "../scripts/worker-scope.js";
import { refreshMinutes } from "../worker/schedule.js";
import { collectionHealth } from "../scripts/collection-health.js";
import { evaluate } from "../scripts/pilot-alerts.js";
import { describe } from "../scripts/monitor.js";
import { received } from "../scripts/foundermail.js";
import { createStore } from "./store.js";
import { dailyPrivacy, readPrivacy } from "./privacy.js";

async function health() {
  return workerTransaction(async client => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
    await client.query("SET LOCAL statement_timeout='10s'");
    return collectionHealth(client);
  });
}

function message(event, drill, from) {
  const title = drill ? "RSS fitness staging TEST" : "RSS fitness monitor";
  const note = drill ? "Staging drill only. No action required." :
    "Scope covers staging collection health and the production pilot forecast. Review the monitoring runbook.";
  return {
    from, to: ["hello@rss.fitness"],
    subject: "[" + title + "] " + event.status.toUpperCase() + " " + event.key + " #" + event.id,
    text: describe(event) + "\n" + note,
  };
}

async function submit(event, mail, env, send) {
  const response = await send("https://api.resend.com/emails", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + env.MONITOR_RESEND_KEY,
      "Idempotency-Key": "rss-monitor-" + event.id },
    body: JSON.stringify(mail),
  });
  if (!response.ok || !(await response.json()).id) throw Error("Submission failed");
}

// A store outage must not silently disable the very diagnostic that watches it.
// This path intentionally has no database dependency and uses one key per UTC day.
async function unavailable(env, send) {
  const id = createHash("sha256").update("rss-staging-unavailable/" + new Date().toISOString().slice(0, 10))
    .digest("hex").slice(0, 32);
  const event = { key: "diagnostic", status: "alert", level: 1, id };
  await submit(event, message(event, false, env.MONITOR_FROM), env, send);
}

export async function monitor(name, { env = process.env, store = createStore(), read = health,
  readReview = readPrivacy,
  send = fetch, now = Date.now, pause = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  const drill = name === "drill";
  const ticket = await store.claim(name);
  if (!ticket) return { busy: true };
  const summary = await read().catch(() => null);
  const prior = ticket.checkpoint;
  const { state, events } = evaluate(prior.state ?? {}, {
    summary, minutes: refreshMinutes(env.FEED_REFRESH_MINUTES), forecast: ticket.forecast, now: now(),
  });
  const iso = () => new Date(now()).toISOString();
  // A failed claim cannot record its own outage. Notify on the next poll
  // after a gap, even if a missed invocation never reached this process.
  let gapAfter = prior.gapAfter;
  if (!drill && ticket.scheduledAt && now() - new Date(ticket.scheduledAt).getTime() > 22 * 60000 &&
      gapAfter !== new Date(ticket.scheduledAt).toISOString()) {
    gapAfter = new Date(ticket.scheduledAt).toISOString();
    events.push({ key: "heartbeat", status: "recovery", level: 0 });
  }
  const privacy = drill ? null : await dailyPrivacy(prior, readReview, iso(), events);
  const data = {
    ...(privacy && { privacy }),
    state, sampledAt: iso(), ...(gapAfter && { gapAfter }),
    pending: [...(prior.pending ?? []), ...events.map(e => ({
      ...e, id: randomUUID().replaceAll("-", ""), at: iso(), requiresInbox: Boolean(env.MONITOR_INBOX_KEY),
    }))],
    receipts: prior.receipts ?? [],
  };
  // A stable ID is committed before any network side effect. A crash at
  // any point retries that ID and never extends its idempotency window.
  data.pending.forEach(describe);
  await store.save(ticket, data);
  const blocked = new Set();
  const deadline = now() + 75000;
  for (const event of [...data.pending]) {
    if (blocked.has(event.key) || now() >= deadline) continue;
    const mail = message(event, drill, env.MONITOR_FROM);
    if (!event.acceptedAt) {
      if (!event.attempt) {
        event.attempt = iso();
        await store.save(ticket, data);
      }
      const elapsed = now() - Date.parse(event.attempt);
      if (!(elapsed >= 0 && elapsed < 23 * 3600000)) {
        blocked.add(event.key);
        continue;
      }
      try { await submit(event, mail, env, send); }
      catch { blocked.add(event.key); continue; }
      event.acceptedAt = iso();
      await store.save(ticket, data);
    }
    if (event.requiresInbox) {
      if (!env.MONITOR_INBOX_KEY) continue;
      const verify = () => received(env.MONITOR_INBOX_KEY, mail, send).catch(() => false);
      if (!(await verify())) {
        if (!drill) continue;
        await pause(4500);
        if (!(await verify())) continue;
      }
      event.receivedAt = iso();
    }
    data.receipts = [...data.receipts.slice(-31), event];
    data.pending.splice(data.pending.indexOf(event), 1);
    await store.save(ticket, data);
  }
  await store.finish(ticket, data, !drill);
  return { pending: data.pending.length, diagnostic: state.diagnostic === 1 || privacy?.unavailable === true };
}

export async function handle(request, name, options = {}) {
  const env = options.env ?? process.env;
  const actual = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from("Bearer " + env.CRON_SECRET);
  const reply = status => new Response(null, { status, headers: { "Cache-Control": "no-store" } });
  if (!env.CRON_SECRET || env.CRON_SECRET.length < 32 || expected.length !== actual.length ||
      !timingSafeEqual(actual, expected)) return reply(401);
  try {
    if (env.STAGING_JOBS !== "1" || workerScope(env) !== "preview" ||
        env.MONITOR_FROM !== "alerts@notify.rss.fitness" || !env.MONITOR_RESEND_KEY ||
        env.CRON_SECRET === env.STAGING_COLLECTION_TOKEN) return reply(503);
  } catch { return reply(503); }
  try {
    const result = await monitor(name, options);
    return reply(result.busy ? 409 : result.pending || result.diagnostic ? 503 : 204);
  } catch {
    if (name === "primary") await unavailable(env, options.send ?? fetch).catch(() => {});
    return reply(503);
  }
}
