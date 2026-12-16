import {readLibrary} from "./library.js";
import { needsPrivacy } from "../packages/reader-core/privacy.js";
import * as db from "./store.js";

const api = globalThis.browser || chrome;
const origin = __RSS_PRO_ORIGIN__;
let invalidatingSession = false;

async function clearRevokedSession() {
  if (invalidatingSession) return;
  invalidatingSession = true;
  try { await db.clearProLocal(); } catch { /* The revoked token remains unusable on later retries. */ }
  api.runtime.sendMessage({ action: "pro-session-invalid" }).catch(() => {});
  invalidatingSession = false;
}

async function request(path, { method = "GET", body, token } = {}) {
  const response = await fetch(origin + path, {
    method,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    credentials: __RSS_STAGING__ ? "include" : "omit",
    redirect: __RSS_STAGING__ ? "manual" : "follow",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(20000),
  });
  const result = await response.json().catch(() => ({}));
  if (__RSS_STAGING__ && (response.type === "opaqueredirect" || (response.status === 401 && !result.error?.startsWith?.("DEVICE_")))) {
    throw Error("Sign in to Vercel on the staging site in this browser, then retry the connection.");
  }
  if (!response.ok) {
    const error = Error(result.error || "Pro request failed");
    error.code = result.error || "";
    if (["DEVICE_SESSION_INVALID", "DEVICE_SESSION_REQUIRED"].includes(error.code))
      await clearRevokedSession();
    throw error;
  }
  return result;
}

async function sessionReady() {
  let session = await db.getProSession();
  if (!session) throw Error("Connect this extension to Pro first.");
  if (session.accessExpiresAt < Date.now() + 60_000) {
    const result = await request("/api/v1/devices/refresh", {
      method: "POST", body: { refreshToken: session.refreshToken },
    });
    session = {
      ...session,
      ...result,
      accessExpiresAt: Date.now() + result.accessExpiresIn * 1000,
      refreshExpiresAt: Date.now() + result.refreshExpiresIn * 1000,
    };
    await db.saveProSession(session);
  }
  return session;
}

function dataUrl(blob, bytes) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return `data:${blob.type};base64,${btoa(binary)}`;
}

export async function loadProfile() {
  const session = await sessionReady();
  const profile = await request("/api/v1/account/profile", { token: session.accessToken });
  let avatarDataUrl = "";
  if (profile.avatarAvailable) {
    try {
      const response = await fetch(origin + "/api/v1/account/avatar", {
        headers: { Authorization: "Bearer " + session.accessToken },
        credentials: __RSS_STAGING__ ? "include" : "omit",
        redirect: __RSS_STAGING__ ? "manual" : "follow",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        signal: AbortSignal.timeout(8000),
      });
      const type = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      if (response.ok && ["image/jpeg", "image/png", "image/webp", "image/gif"].includes(type)) {
        const blob = await response.blob();
        if (blob.size > 0 && blob.size <= 512 * 1024) {
          const bytes = new Uint8Array(await blob.arrayBuffer());
          avatarDataUrl = dataUrl(blob, bytes);
        }
      }
    } catch { /* The profile name and fallback icon still work when the avatar is unavailable. */ }
  }
  const updated = {
    ...session,
    profile: { displayName: profile.displayName || "Pro account", avatarDataUrl },
  };
  await db.saveProSession(updated);
  return updated;
}

function states(feed) {
  // The import endpoints accept up to 500 hashes. Older backups can contain
  // non-hash IDs, and protected stars can outlive the local retention limit.
  const items = feed.items.filter((item) => /^[a-f0-9]{64}$/i.test(item.id));
  if (items.length > 500)
    items.sort((a, b) => Number(!!b.star) - Number(!!a.star) || b.date - a.date);
  return items.slice(0, 500).map((item) => ({
    itemId: item.id,
    read: Boolean(item.read),
    starred: Boolean(item.star),
  }));
}

export async function syncSelected(selected, accountId, progress) {
  const session = await sessionReady();
  if (session.accountId !== accountId)
    throw Error("Account changed. Reopen the import in your Pro account.");
  const existing = await db.getProSources(session.accountId);
  const sources = new Map(existing.map((row) => [row.sourceUrl, row]));
  const pending = selected.filter((feed) => !sources.has(feed.url));
  if (pending.some((f) => f.proReview !== "private" && (f.privateFeed || needsPrivacy(f.url))))
    throw Error("Personal feeds must be imported as private.");
  async function remember(url, feedId, kind) {
    await db.putProSource(accountId, url, feedId, kind);
    sources.set(url, { feedId, kind });
  }
  let completed = selected.length - pending.length;
  progress(completed);
  for (let offset = 0; offset < pending.length; offset += 10) {
    const batch = pending.slice(offset, offset + 10);
    const publicFeeds = batch.filter((feed) => feed.proReview === "public");
    const privateFeeds = batch.filter((feed) => feed.proReview === "private");
    if (publicFeeds.length) {
      const result = await request("/api/v1/feeds/public/import", {
        method: "POST", token: session.accessToken,
        body: { feeds: publicFeeds.map((feed) => ({
          url: feed.url, title: feed.title, folder: feed.folder,
          publicConfirmed: true, states: states(feed),
        })) },
      });
      for (const entry of result.feeds)
        await remember(entry.url, entry.feedId, "public");
      completed += result.feeds.length;
      progress(completed);
    }
    for (const feed of privateFeeds) {
      const result = await request("/api/v1/feeds/private", {
        method: "POST", token: session.accessToken,
        body: { url: feed.url, title: feed.title, folder: feed.folder, states: states(feed) },
      });
      await remember(feed.url, result.id, "private");
      progress(++completed);
    }
  }
  const library = await syncNow();
  if (library.accountId !== accountId) throw Error("Account changed during import.");
  // Preserve a custom sidebar on an initial import. Never reorder an existing
  // library or send a local URL as part of the layout.
  if (!library.sidebarOrder?.length && library.feeds.length === selected.length &&
      selected.some((feed) => Number.isInteger(feed.sidebarIndex))) {
    const layout = selected.map(({ url }) => {
      const { feedId, kind } = sources.get(url);
      return { id: feedId, kind };
    });
    await saveLayout(layout, session);
    library.sidebarOrder = layout.map((row) => row.id);
    await db.replaceProLibrary(accountId, library);
  }
  return library;
}

export async function updateFeed(feed) {
  if (!feed.pro) return false;
  const session = await sessionReady();
  await request(`/api/v1/feeds/${feed.pro.kind}/${feed.pro.feedId}`, {
    method: "PATCH", token: session.accessToken,
    body: { title: feed.title || "", folder: feed.folder || "" },
  });
  return true;
}

export async function queueChanges(changes, field, value) {
  const updates = changes.filter(({ feed }) => feed.pro);
  if (!updates.length) return;
  const session = await db.getProSession();
  if (!session) return;
  const remoteField = field === "star" ? "star" : "read";
  await db.enqueueProOperations(session.accountId, updates.map(({ feed, i }) => ({
    feedKind: feed.pro.kind,
    feedId: feed.pro.feedId,
    itemId: i.id,
    field: remoteField,
    value: Boolean(value),
  })));
  try { await syncNow(); } catch { /* Offline changes remain in the account-scoped outbox. */ }
}

export async function syncNow() {
  const session = await sessionReady();
  while (true) {
    const operations = await db.getProOperations(session.accountId, 100);
    if (!operations.length) break;
    const result = await request("/api/v1/operations", {
      method: "POST", token: session.accessToken,
      body: { operations: operations.map(({ accountId, ...operation }) => operation) },
    });
    for (const operation of operations) await db.removeProOperation(session.accountId, operation.id);
    const cursor = result.changes?.at(-1)?.cursor;
    if (cursor) await db.setProCursor(session.accountId, cursor);
  }
  const library = await readLibrary(cursor=>request("/api/v1/library?cursor="+encodeURIComponent(cursor), { token: session.accessToken }));
  if(library.accountId!==session.accountId)throw Error("Account changed during sync.");
  const activeIds = new Set((library.feeds || []).map((feed) => feed.feed_id));
  for (const source of await db.getProSources(session.accountId))
    if (!activeIds.has(source.feedId))
      await db.removeProSource(session.accountId, source.sourceUrl);
  // Public URLs are not secrets, so persist their account mapping. This also
  // prevents a local copy of a web-added public feed from being polled twice.
  for (const feed of library.feeds || [])
    if (feed.kind === "public" && feed.source_url)
      await db.putProSource(session.accountId, feed.source_url, feed.feed_id, "public");
  await db.replaceProLibrary(session.accountId, library);
  return library;
}

export async function unsubscribe(feed) {
  if (!feed.pro) return false;
  const session = await sessionReady();
  const endpoint = feed.pro.kind === "private"
    ? `/api/v1/feeds/private/${feed.pro.feedId}`
    : `/api/v1/feeds/public/${feed.pro.feedId}`;
  await request(endpoint, { method: "DELETE", token: session.accessToken });
  const mapping = await db.getProSources(session.accountId);
  const source = mapping.find((row) => row.feedId === feed.pro.feedId);
  if (source) await db.removeProSource(session.accountId, source.sourceUrl);
  await syncNow();
  return true;
}

export async function revoke() {
  const session = await sessionReady();
  await request("/api/v1/devices/revoke", {
    method: "POST", token: session.accessToken,
    body: { deviceId: session.deviceId },
  });
  return session.deviceId;
}

async function saveLayout(layout, session) {
  session ??= await sessionReady();
  await request("/api/v1/library", {method:"PATCH",token:session.accessToken,body:{layout}});
}
async function makePrivate(feed,replacement) {
  await syncNow();
  const session=await sessionReady();
  const {id}=await request("/api/v1/feeds/private", {
    method:"POST",token:session.accessToken,
    body:{url:replacement||feed.sourceUrl,publicFeedId:feed.pro.feedId,title:feed.title,folder:feed.folder}
  });
  await db.putProSource(session.accountId,feed.sourceUrl,id,"private");
  await syncNow();
  return "pro:private:"+id;
}
globalThis.rssProSync = { saveLayout, makePrivate, syncSelected, syncNow, queueChanges, updateFeed, unsubscribe, revoke, loadProfile };
