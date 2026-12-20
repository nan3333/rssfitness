import { normalizeLibrary, proDate } from "./reader-model.js";
import { day, policy, usage, plan, size } from "./retention.js";
const stores = [
  "feeds",
  "content",
  "cache",
  "settings",
  "proAuth",
  "proCache",
  "proOutbox",
  "proSync",
];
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
  const r = indexedDB.open("reader", 3);
  r.onupgradeneeded = (e) => {
    const db = r.result;
    if (!db.objectStoreNames.contains("feeds"))
      db.createObjectStore("feeds", { keyPath: "url" });
    for (const name of stores.slice(1))
      if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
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
  // Read the polling preference and source mapping from the same snapshot.
  // A concurrent removal must not expose a pre-pause copy to the worker.
  let remote, links;
  const local = (await transact((feeds, tx) => {
    const auth = tx.objectStore("proAuth").get("session");
    auth.onsuccess = () => {
      if (!auth.result) return;
      const { accountId } = auth.result;
      const cache = tx.objectStore("proCache");
      remote = cache.getAll(IDBKeyRange.bound([accountId, "feed", ""], [accountId, "feed", "\uffff"]));
      links = cache.getAll(IDBKeyRange.bound([accountId, "source", ""], [accountId, "source", "\uffff"]));
    };
    return feeds.getAll();
  }, "readonly")).result;
  if (!remote) return local;
  // A batch import may stop before the next snapshot. Keep those local
  // feeds visible until their Pro copies are actually available.
  const cached = new Set(remote.result.map((feed) => feed.pro.feedId));
  const linkedUrls = new Set(links.result.filter((row) => cached.has(row.feedId)).map((row) => row.sourceUrl));
  const localUrls = new Set(local.map(feed => feed.url));
  const retained = new Set(links.result.filter(row => localUrls.has(row.sourceUrl)).map(row => row.feedId));
  // Older Pro caches only have the API timestamp. Support them offline too.
  for (const feed of remote.result) {
    // Give the editor a flag, never the retained private address.
    feed.retainedLocal = retained.has(feed.pro.feedId);
    for (const item of feed.items)
      if (item.date === undefined) item.date = proDate(item);
  }
  return [...local.filter((feed) => !linkedUrls.has(feed.url)), ...remote.result];
}
export function update(keys, fn) {
  return getProSession().then((session) => transact((s, tx) => {
    const edited = [];
    for (const key of keys) {
      const match = /^pro:(public|private):([0-9a-f-]{36})$/i.exec(key);
      if (match && session) {
        edited.push(match[2]);
        const cache = tx.objectStore("proCache");
        const cacheKey = [session.accountId, "feed", match[2]];
        const r = cache.get(cacheKey);
        r.onsuccess = () => {
          const feed = fn(r.result, key, tx);
          if (feed) cache.put(feed, cacheKey);
        };
      } else {
        const r = s.get(key);
        r.onsuccess = () => {
          const feed = fn(r.result, key, tx);
          if (feed) s.put(split(tx, feed));
        };
      }
    }
    if (edited.length) {
      const sync = tx.objectStore("proSync");
      const key = "manifest:" + session.accountId;
      const saved = sync.get(key);
      saved.onsuccess = () => {
        if (!saved.result?.metadata) return;
        for (const id of edited) delete saved.result.metadata[id];
        sync.put(saved.result, key);
      };
    }
  }));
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
export const remove = (key) => getProSession().then((session) => {
  const match = /^pro:(public|private):([0-9a-f-]{36})$/i.exec(key);
  if (match && session)
    return transact((_, tx) => tx.objectStore("proCache").delete([session.accountId, "feed", match[2]]));
  return transact((s, tx) => {
    s.delete(key);
    const range = IDBKeyRange.bound([key], [key, []]);
    for (const name of ["content", "cache"]) tx.objectStore(name).delete(range);
  });
});
export async function content(url, id) {
  const match = /^pro:(public|private):([0-9a-f-]{36})$/i.exec(url);
  const session = await getProSession();
  if (match && session) {
    const result = await transact((_, tx) => tx.objectStore("proCache").get([session.accountId, "feed", match[2]]), "readonly");
    const item = result.result?.items.find((entry) => entry.id === id);
    return item ? { body: item.body, markup: item.markup, images: item.images, full: item.full } : null;
  }
  const [body, full] = await transact(
    (s, tx) =>
      ["content", "cache"].map((n) => tx.objectStore(n).get([url, id])),
    "readonly",
  );
  return body.result ? { ...body.result, full: full.result } : null;
}
export function saveArticle(url, item, full) {
  if (/^pro:(public|private):[0-9a-f-]{36}$/i.test(url))
    return update([url], (feed) => {
      const found = feed?.items.find((entry) => entry.id === item.id && entry.link === item.link);
      if (!found) return;
      found.full = full;
      found.cached = Date.now();
      return feed;
    });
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

// Compare within the write transaction. A late reply for a previous device or
// access token must never overwrite (or sign out) the current connection.
async function proWrite(expected, write) {
  let matched = false;
  await transact((_, tx) => {
    const auth = tx.objectStore("proAuth").get("session");
    auth.onsuccess = () => {
      const current = auth.result;
      if (!expected && current) return;
      if (expected && (!current ||
          expected.accountId !== current.accountId ||
          expected.deviceId !== current.deviceId ||
          expected.accessToken !== current.accessToken)) return;
      matched = true;
      write(tx);
    };
  });
  if (!matched) throw Error("Pro session changed. Refresh the reader and try again.");
}

export function putProSource(session, sourceUrl, feedId, kind = "public") {
  return proWrite(session, tx => tx.objectStore("proCache").put({ sourceUrl, feedId, kind }, [session.accountId, "source", sourceUrl]));
}
export function proFeedMap(accountId, sourceUrl) {
  return transact((_, tx) => tx.objectStore("proCache").get([accountId, "source", sourceUrl]), "readonly");
}
// In one transaction expose the retained subscription and set its polling
// preference. Removals observed from another device default to paused.
function unlink(tx, accountId, row, pause) {
  tx.objectStore("proCache").delete([accountId, "source", row.sourceUrl]);
  const feeds = tx.objectStore("feeds");
  const local = feeds.get(row.sourceUrl);
  local.onsuccess = () => {
    if (local.result) feeds.put({ ...local.result, localPaused: pause });
  };
}
export function unlinkProFeed(session, feedId, pause) {
  return proWrite(session, tx => {
    const { accountId } = session;
    const cache = tx.objectStore("proCache");
    const links = cache.getAll(IDBKeyRange.bound([accountId, "source", ""], [accountId, "source", "\uffff"]));
    links.onsuccess = () => {
      for (const row of links.result)
        if (row.feedId === feedId) unlink(tx, accountId, row, pause);
    };
    cache.delete([accountId, "feed", feedId]);
  });
}
export async function getProFeedLimit(accountId) {
  return (await transact((_, tx) => tx.objectStore("proSync").get("limit:" + accountId), "readonly")).result ?? 100;
}
const feedRange = accountId =>
  IDBKeyRange.bound([accountId, "feed", ""], [accountId, "feed", "\uffff"]);

// Read keys rather than deserializing the whole offline archive on each alarm.
export async function proManifest(accountId) {
  const { index, keys } = await transact((_, tx) => ({
    index: tx.objectStore("proSync").get("manifest:" + accountId),
    keys: tx.objectStore("proCache").getAllKeys(feedRange(accountId)),
  }), "readonly");
  const saved = index.result;
  if (saved?.accountId !== accountId || !saved.versions || !saved.metadata) return null;
  const present = new Set(keys.result.map(key => key[2]));
  for (const id of Object.keys(saved.versions))
    if (!present.has(id)) delete saved.versions[id];
  // A compact validator covers the whole snapshot. Losing even one cached
  // feed or invalidating one optimistic edit requires an unconditional pull.
  if (saved.compact && (!saved.stamp || !Array.isArray(saved.feeds) ||
      saved.feeds.length !== present.size ||
      saved.feeds.some(f => !f || saved.versions[f.feed_id] !== saved.stamp))) return null;
  return saved;
}

export function replaceProLibrary(session, library, previous) {
  const { accountId } = session;
  if (library.accountId !== accountId) throw Error("Account changed during sync.");
  const reuse = new Set();
  const normalized = normalizeLibrary({ ...library, feeds: library.feeds.map(feed => {
    if (Array.isArray(feed.items)) return feed;
    if (library.sync !== 1 || previous?.accountId !== accountId ||
        !library.versions[feed.feed_id] || previous.versions[feed.feed_id] !== library.versions[feed.feed_id])
      throw Error("Incomplete library. Retry sync.");
    reuse.add(feed.feed_id);
    return { ...feed, items: [] };
  }) }, accountId);
  return proWrite(session, tx => {
    // If an edit landed while fetching pages, preserve its optimistic mirror
    // until the next push. A snapshot must never overwrite unsent work.
    const pending = tx.objectStore("proOutbox").count(outboxRange(accountId));
    pending.onsuccess = () => {
      if (pending.result) return;
      installLibrary(tx, accountId, library, normalized, reuse);
    };
  });
}
function installLibrary(tx, accountId, library, normalized, reuse) {
  const sync = tx.objectStore("proSync");
  // A local edit can invalidate a marker while the network request is in flight.
  const current = sync.get("manifest:" + accountId);
  sync.put(library.feedLimit ?? 100, "limit:" + accountId);
  const cache = tx.objectStore("proCache");
  // Update source mappings in the same transaction as the snapshot. A web
  // subscription matching a local public URL should suppress local polling.
  const active = new Set(normalized.map(feed => feed.pro.feedId));
  const links = cache.getAll(IDBKeyRange.bound([accountId, "source", ""], [accountId, "source", "\uffff"]));
  links.onsuccess = () => {
    for (const row of links.result)
      if (!active.has(row.feedId)) unlink(tx, accountId, row, true);
    for (const {sourceUrl, pro: {feedId, kind}} of normalized)
      if (kind === "public" && sourceUrl)
        cache.put({ sourceUrl, feedId, kind }, [accountId, "source", sourceUrl]);
  };
  const keys = cache.getAllKeys(feedRange(accountId));
  keys.onsuccess = () => {
    const existing = new Set(keys.result.map(key => key[2]));
    for (const key of keys.result) if (!active.has(key[2])) cache.delete(key);
    const metadata = {};
    for (const feed of normalized) {
      const id = feed.pro.feedId;
      metadata[id] = JSON.stringify({ ...feed, items: undefined });
      if (reuse.has(id)) {
        if (!existing.has(id) || current.result?.versions?.[id] !== library.versions[id]) return tx.abort();
        if (current.result.metadata[id] === metadata[id]) continue;
      }
      const key = [accountId, "feed", id];
      const request = cache.get(key);
      request.onsuccess = () => {
        const old = request.result;
        feed.photos = old?.photos;
        feed.reading = old?.reading;
        if (reuse.has(id)) feed.items = old.items;
        else if (old) {
          const previousItems = new Map(old.items.map(item => [item.id, item]));
          for (const item of feed.items) {
            const prior = previousItems.get(item.id);
            if (prior?.link === item.link && prior?.full) {
              item.full = prior.full;
              item.cached = prior.cached;
            }
            if (prior && item.read === prior.read && item.star === prior.star)
              item.changed = prior.changed;
          }
        }
        cache.put(feed, key);
      };
    }
    const key = "manifest:" + accountId;
    if (library.sync !== 1) return sync.delete(key);
    const index = { accountId, metadata, versions: library.versions };
    if (library.oversized) index.oversized = library.oversized;
    if (library.compact) {
      // Reconstruct the server header on an unchanged reply, even after a
      // local rename. Article data stays solely in proCache.
      const { stamp, counts, feedLimit, folders, sidebarOrder, storage } = library;
      Object.assign(index, {
        sync: 1, compact: true, stamp, counts, feedLimit, folders, sidebarOrder, storage,
        feeds: library.feeds.map(({ items, ...feed }) => feed),
      });
    }
    sync.put(index, key);
  };
}
// One transaction spans the optimistic mirror, outbox and sequence counter,
// including multi-feed actions and conditional undo.
export function changeItems(changes, field, value, stamp, expected) {
  const groups = new Map();
  let accountId;
  for (const { feed, i } of changes) {
    if (feed.pro) {
      accountId ??= feed.pro.accountId;
      if (!accountId || accountId !== feed.pro.accountId)
        throw Error("Cannot combine changes from different accounts.");
    }
    if (!groups.has(feed.url)) groups.set(feed.url, { feed, ids: new Set() });
    groups.get(feed.url).ids.add(i.id);
  }
  let queued = false;
  function write(tx) {
    const sync = tx.objectStore("proSync");
    const key = "state:" + accountId;
    let counter;
    if (accountId) {
      const state = sync.get(key);
      state.onsuccess = () => { counter = state.result || { deviceSequence: 0 }; };
      // Even a rejected or superseded edit may leave the server version
      // unchanged. Never reuse an optimistic local slice as authoritative.
      const marker = "manifest:" + accountId;
      const index = sync.get(marker);
      index.onsuccess = () => {
        if (!index.result?.versions) return;
        for (const { feed } of groups.values())
          if (feed.pro) delete index.result.versions[feed.pro.feedId];
        sync.put(index.result, marker);
      };
    }
    for (const { feed, ids } of groups.values()) {
      const store = tx.objectStore(feed.pro ? "proCache" : "feeds");
      const cacheKey = feed.pro && [accountId, "feed", feed.pro.feedId];
      const request = store.get(cacheKey || feed.url);
      request.onsuccess = () => {
        const current = request.result;
        if (!current) return;
        for (const item of current.items) {
          if (!ids.has(item.id) || (expected && item.changed !== expected)) continue;
          item[field] = value;
          item.changed = stamp;
          if (!feed.pro) continue;
          const operation = {
            id: crypto.randomUUID(), sequence: ++counter.deviceSequence, accountId,
            feedKind: feed.pro.kind, feedId: feed.pro.feedId, itemId: item.id,
            field, value: Boolean(value),
          };
          tx.objectStore("proOutbox").put(operation, [accountId, operation.id]);
          queued = true;
        }
        if (feed.pro) {
          sync.put(counter, key);
          store.put(current, cacheKey);
        } else store.put(current);
      };
    }
  }
  if (!accountId) return transact((_, tx) => write(tx));
  return navigator.locks.request("rssfitness-edits", async () => {
    const session = await getProSession();
    if (session?.accountId !== accountId) throw Error("Pro account changed. Reload the reader.");
    await proWrite(session, write);
    return queued;
  });
}

export async function getProSources(accountId) {
  const rows = await transact((_, tx) => tx.objectStore("proCache").getAll(
    IDBKeyRange.bound([accountId, "source", ""], [accountId, "source", "\uffff"], false, false),
  ), "readonly");
  return rows.result;
}

export async function getProState(accountId) {
  const row = await transact((_, tx) => tx.objectStore("proSync").get("state:" + accountId), "readonly");
  return row.result || { cursor: "0", deviceSequence: 0 };
}

export async function getProSession() {
  return (await transact((_, tx) => tx.objectStore("proAuth").get("session"), "readonly")).result;
}
export function saveProSession(session, { expected, offerImport = false } = {}) {
  return proWrite(expected, tx => {
    tx.objectStore("proAuth").put(session, "session");
    if (offerImport)
      tx.objectStore("proSync").put(true, "import:" + session.deviceId);
  });
}
// Claim once across reader tabs, only after the first successful Pro sync.
export async function takeImportOffer(deviceId) {
  const pending = await transact((_, tx) => {
    const sync = tx.objectStore("proSync");
    const key = "import:" + deviceId;
    const result = sync.get(key);
    sync.delete(key);
    return result;
  });
  return pending.result;
}
const outboxRange = accountId => IDBKeyRange.bound([accountId, ""], [accountId, "\uffff"]);
export async function getProOperations(accountId, limit = 100) {
  const result = await transact(
    (_, tx) => tx.objectStore("proOutbox").getAll(outboxRange(accountId)),
    "readonly",
  );
  return result.result.sort((a, b) => a.sequence - b.sequence).slice(0, limit);
}
export async function acknowledgeProOperations(session, changes) {
  let acknowledged = false;
  await proWrite(session, tx => {
    const outbox = tx.objectStore("proOutbox");
    const sync = tx.objectStore("proSync");
    const key = "cursor:" + session.accountId;
    const previous = sync.get(key);
    previous.onsuccess = () => {
      // Replays after a lost response still advance our last committed cursor.
      // Other devices can create gaps in the server's sequence.
      if (BigInt(changes[0].cursor) <= BigInt(previous.result ?? 0)) return;
      for (const change of changes) outbox.delete([session.accountId, change.id]);
      sync.put(changes.at(-1).cursor, key);
      if (changes.some(change => change.conflict))
        sync.put(true, "conflict:" + session.accountId);
      acknowledged = true;
    };
  });
  if (!acknowledged) throw Error("Pro did not confirm all changes. They will be retried.");
}
export async function takeProConflict(session) {
  let found;
  await proWrite(session, tx => {
    const sync = tx.objectStore("proSync");
    const key = "conflict:" + session.accountId;
    found = sync.get(key);
    sync.delete(key);
  });
  return found.result;
}
export function clearProLocal(session) {
  return proWrite(session, tx => {
    for (const name of ["proAuth", "proCache", "proOutbox", "proSync"])
      tx.objectStore(name).clear();
  });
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
