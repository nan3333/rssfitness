import { day, policy, usage, plan, size } from "./retention.js";
const stores = ["feeds", "content", "cache", "settings"];
function split(tx, f) {
  const now = Date.now();
  for (const i of f.items) {
    if (i.body === undefined) continue;
    const key = [f.url, i.id];
    const data = { body: i.body, markup: i.markup, images: i.images };
    tx.objectStore("content").put(data, key);
    i.bytes = size(data);
    i.received = Number.isFinite(i.received) ? Math.min(now, i.received) : now;
    if (i.full) {
      tx.objectStore("cache").put(i.full, key);
      i.cached = Number.isFinite(i.cached) ? Math.min(now, i.cached) : now;
      i.cacheBytes = size(i.full);
    } else if (!i.cacheBytes) {
      i.cacheBytes = 0;
      i.cached = 0;
    }
    delete i.body;
    delete i.markup;
    delete i.images;
    delete i.full;
  }
  return f;
}
const ready = new Promise((resolve, reject) => {
  const r = indexedDB.open("reader", 2);
  r.onupgradeneeded = (e) => {
    const db = r.result;
    if (!e.oldVersion) db.createObjectStore("feeds", { keyPath: "url" });
    for (const name of stores.slice(1)) db.createObjectStore(name);
    // Upgrade atomically, walking one old feed at a time. Old records have no
    // reliable arrival timestamp, so start their retention period at migration.
    if (e.oldVersion === 1) {
      const tx = r.transaction;
      const cursor = tx.objectStore("feeds").openCursor();
      cursor.onsuccess = () => {
        const c = cursor.result;
        if (!c) return;
        c.update(split(tx, c.value));
        c.continue();
      };
    }
  };
  r.onsuccess = () => {
    r.result.onversionchange = () => r.result.close();
    resolve(r.result);
  };
  r.onerror = () => reject(r.error);
});
async function transact(fn, mode = "readwrite") {
  const db = await ready;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let result;
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(tx.error || Error("Storage operation failed"));
    try {
      result = fn(tx.objectStore("feeds"), tx);
    } catch (e) {
      tx.abort();
      reject(e);
    }
  });
}
export async function list() {
  return (await transact((s) => s.getAll(), "readonly")).result;
}
export function update(keys, fn) {
  return transact((s, tx) => {
    for (const key of keys) {
      const r = s.get(key);
      r.onsuccess = () => {
        const f = fn(r.result, key, tx);
        if (f) s.put(split(tx, f));
      };
    }
  });
}
export function subscribe(feeds) {
  const incoming = new Map(feeds.map((f) => [f.url, f]));
  return update(
    incoming.keys(),
    (old, key) =>
      old || { ...incoming.get(key), items: [], modified: Date.now() },
  );
}
export function replace(feeds) {
  return transact((s, tx) => {
    for (const name of ["feeds", "content", "cache"])
      tx.objectStore(name).clear();
    for (const f of feeds) s.put(split(tx, f));
  });
}
export const remove = (key) =>
  transact((s, tx) => {
    s.delete(key);
    const range = IDBKeyRange.bound([key], [key, []]);
    for (const name of ["content", "cache"]) tx.objectStore(name).delete(range);
  });
export async function content(url, id) {
  const [body, full] = await transact(
    (s, tx) =>
      ["content", "cache"].map((n) => tx.objectStore(n).get([url, id])),
    "readonly",
  );
  return body.result ? { ...body.result, full: full.result } : null;
}
export function saveArticle(url, item, full) {
  return update([url], (f, key, tx) => {
    const i = f?.items.find((i) => i.id === item.id && i.link === item.link);
    if (!i) return;
    tx.objectStore("cache").put(full, [url, i.id]);
    i.cached = Date.now();
    i.cacheBytes = size(full);
    return f;
  });
}
export async function snapshot() {
  const r = await transact((s, tx) => {
    const feeds = s.getAll();
    feeds.onsuccess = () => {
      for (const f of feeds.result)
        for (const i of f.items) {
          const key = [f.url, i.id];
          const data = tx.objectStore("content").get(key);
          data.onsuccess = () => Object.assign(i, data.result);
          if (i.cacheBytes) {
            const full = tx.objectStore("cache").get(key);
            full.onsuccess = () => (i.full = full.result);
          }
        }
    };
    return feeds;
  }, "readonly");
  return r.result;
}
export async function info() {
  const [feeds, p] = await transact(
    (s, tx) => [s.getAll(), tx.objectStore("settings").get("policy")],
    "readonly",
  );
  return { ...usage(feeds.result), policy: policy(p.result) };
}
export function configure(value) {
  return transact((s, tx) =>
    tx.objectStore("settings").put(policy(value), "policy"),
  );
}
export function clean(mode = "daily") {
  return transact((s, tx) => {
    const settings = tx.objectStore("settings");
    const result = { removed: 0, cleared: 0, unread: 0 };
    const last = settings.get("last");
    last.onsuccess = () => {
      const now = Date.now();
      if (mode === "startup" && now - last.result < day) return;
      const prefs = settings.get("policy");
      const query = s.getAll();
      query.onsuccess = () => {
        const { remove, drop } = plan(
          query.result,
          prefs.result,
          mode === "cachePreview" ? "cache" : mode,
          now,
        );
        result.removed = remove.size;
        result.cleared = drop.size;
        result.unread = [...remove].filter((i) => !i.read).length;
        if (mode === "preview" || mode === "cachePreview") return;
        for (const f of query.result) {
          let dirty = false;
          f.items = f.items.filter((i) => {
            const key = [f.url, i.id];
            if (remove.has(i)) {
              dirty = true;
              tx.objectStore("content").delete(key);
              tx.objectStore("cache").delete(key);
              (f.excluded ??= []).push([i.id, now]);
              return false;
            }
            if (drop.has(i)) {
              dirty = true;
              tx.objectStore("cache").delete(key);
              i.cached = i.cacheBytes = 0;
            }
            return true;
          });
          if (dirty) s.put(f);
        }
        if (["daily", "startup", "manual"].includes(mode))
          settings.put(now, "last");
      };
    };
    return result;
  });
}
