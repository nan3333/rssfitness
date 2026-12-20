import { parse, discover, origin, merge } from "./core.js";
import { list, update, clean, getProSession } from "./store.js";
import { day } from "./retention.js";
import { syncNow } from "./pro-sync.js";
const api = globalThis.browser || chrome;
const reader = api.runtime.getURL("reader.html");
api.action.onClicked.addListener(async () => {
  const tab = (await api.tabs.query({})).find((t) => t.url === reader);
  if (tab) {
    await api.tabs.update(tab.id, { active: true });
    await api.windows.update(tab.windowId, { focused: true });
  } else await api.tabs.create({ url: reader });
});
async function fetchFeed(link, previous = {}) {
  if (!(await api.permissions.contains({ origins: [origin(link)] })))
    throw Error("Site access needed. Select this feed and grant access.");
  const headers = {};
  // Reparse once even when an unchanged feed predates media support.
  const upgrade = !previous.mediaParsed;
  if (!upgrade && previous.etag) headers["If-None-Match"] = previous.etag;
  if (!upgrade && previous.last) headers["If-Modified-Since"] = previous.last;
  const res = await fetch(link, {
    headers,
    credentials: "omit",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(20000),
  });
  if (res.status === 304) return {};
  if (!res.ok) throw Error("HTTP " + res.status);
  const stream = res.body.getReader(),
    decoder = new TextDecoder();
  let text = "",
    bytes = 0;
  while (true) {
    const { value, done } = await stream.read();
    if (done) break;
    bytes += value.length;
    if (bytes > 5000000) {
      await stream.cancel();
      throw Error("Feed exceeds 5 MB");
    }
    text += decoder.decode(value, { stream: true });
  }
  text += decoder.decode();
  if (
    /<html[\s>]|<!doctype html/i.test(text.slice(0, 500)) &&
    !/<(rss|feed)[\s>]/i.test(text.slice(0, 500))
  ) {
    const next = discover(text, res.url);
    if (!next || next === link)
      throw Error("No feed advertised. Try a direct RSS or Atom URL.");
    return { next };
  }
  return {
    ...(await parse(text, res.url)),
    etag: res.headers.get("etag"),
    last: res.headers.get("last-modified"),
  };
}
const running = new Map();
async function refresh(f, probe = false) {
  const key = f.url;
  try {
    const data = await fetchFeed(key, f);
    if (data.next) {
      if (probe) return { next: data.next };
      throw Error("Feed moved. Subscribe to " + data.next);
    }
    await update([key], (old, _, tx) => {
      if (!old && !probe) return;
      const current = old || {
        ...f,
        title: data.title,
        items: [],
        modified: Date.now(),
      };
      if (data.items) {
        const live = new Map(data.items.map((i) => [i.id, i]));
        const now = Date.now();
        // Keep deleted IDs while published, plus 90 days after last sighting.
        current.excluded = (current.excluded || [])
          .filter(([id, when]) => live.has(id) || now - when < 90 * day)
          .map(([id, when]) => [id, live.has(id) ? now : when]);
        for (const [id] of current.excluded) live.delete(id);
        for (const i of current.items)
          if (i.cacheBytes && live.has(i.id) && live.get(i.id).link !== i.link)
            tx.objectStore("cache").delete([key, i.id]);
        current.items = merge(current.items, [...live.values()]);
      }
      return {
        ...current,
        rich: true,
        mediaParsed: true,
        etag: data.etag ?? (data.items ? null : current.etag),
        last: data.last ?? (data.items ? null : current.last),
        checked: Date.now(),
        due: Date.now() + 3600000,
        error: "",
        failures: 0,
      };
    });
    if (probe) await clean("limits");
    return { url: key };
  } catch (e) {
    if (!probe)
      await update(
        [key],
        (old) =>
          old && {
            ...old,
            error: e.message,
            failures: (old.failures || 0) + 1,
            due: Date.now() + Math.min(24, 2 ** (old.failures || 0)) * 3600000,
          },
      );
    return { error: e.message };
  }
}
async function run(force = false, only) {
  const queue = (await list()).filter((f) => !f.pro && !f.localPaused).filter((f) =>
    only ? f.url === only : force || !(f.due > Date.now()),
  );
  if (!queue.length) {
    if (await getProSession().catch(() => null)) {
      await syncNow().catch(() => {});
      if (!force) api.runtime.sendMessage({ action: "changed" }).catch(() => {});
    }
    return { ok: true };
  }
  async function consume() {
    while (queue.length) {
      const f = queue.shift();
      if (!running.has(f.url))
        running.set(
          f.url,
          refresh(f).finally(() => running.delete(f.url)),
        );
      await running.get(f.url);
    }
  }
  await Promise.all(Array.from({ length: 4 }, consume));
  await clean("limits");
  if (await getProSession().catch(() => null)) await syncNow().catch(() => {});
  if (!force) api.runtime.sendMessage({ action: "changed" }).catch(() => {});
  return { ok: true };
}
api.runtime.onMessage.addListener((msg, sender, respond) => {
  if (msg.action === "pro-session-invalid") {
    api.runtime.sendMessage({ action: "pro-signed-out" }).catch(() => {});
    return;
  }
  if (sender.url !== reader) return;
  const job =
    msg.action === "add"
      ? refresh({ url: msg.url, folder: msg.folder }, true)
      : msg.action === "refresh"
        ? run(true, msg.only)
        : null;
  if (!job) return;
  job.then(respond, (e) => respond({ error: e.message }));
  return true;
});
async function schedule() {
  if (!(await api.alarms.get("cleanup")))
    await api.alarms.create("cleanup", { periodInMinutes: 1440 });
  if (!(await api.alarms.get("poll")))
    await api.alarms.create("poll", { periodInMinutes: 10 });
}
api.alarms.onAlarm.addListener((a) => {
  if (a.name === "poll") run();
  if (a.name === "cleanup") maintain();
});
async function maintain(mode = "daily") {
  const result = await clean(mode);
  if (result.removed || result.cleared)
    api.runtime.sendMessage({ action: "changed" }).catch(() => {});
}
api.runtime.onStartup.addListener(() => {
  schedule();
  maintain("startup");
  run();
});
api.runtime.onInstalled.addListener(schedule);
schedule();
