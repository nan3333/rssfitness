import { readIncremental } from "./library.js";
import { checkProConsent } from "./pro-permissions.js";
import { needsPrivacy } from "../packages/reader-core/privacy.js";
import * as db from "./store.js";

const api = globalThis.browser || chrome;
const origin = __RSS_PRO_ORIGIN__;
// Web Locks coordinate the extension pages and alarm worker. Never acquire
// the sync lock from inside the rotation lock.
const withRotation = fn => navigator.locks.request("rssfitness-rotation", fn);
const withSync = fn => navigator.locks.request("rssfitness-sync", fn);

async function clearRevokedSession(session) {
  await db.clearProLocal(session);
  api.runtime.sendMessage({ action: "pro-session-invalid" }).catch(() => {});
}

async function request(path, { method = "GET", body, session }) {
  await checkProConsent();
  const refreshing = path === "/api/v1/devices/refresh";
  const response = await fetch(origin + path, {
    method,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(!refreshing && { Authorization: "Bearer " + session.accessToken }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    credentials: __RSS_STAGING__ ? "include" : "omit",
    redirect: __RSS_STAGING__ ? "manual" : "error",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(20000),
  });
  const result = await response.json().catch(() => null);
  if (__RSS_STAGING__ && (response.type === "opaqueredirect" || (response.status === 401 && !result?.error?.startsWith?.("DEVICE_")))) {
    throw Error("Sign in to Vercel on the staging site in this browser, then retry the connection.");
  }
  if (response.redirected || !/^application\/json(?:;|$)/i.test(response.headers.get("content-type") || "") ||
      !result || typeof result !== "object" || Array.isArray(result))
    throw Error("Unexpected response from Pro. Please retry.");
  if (!response.ok || result.error) {
    const error = Error(result.error || "Pro request failed");
    error.code = result.error || "";
    if (response.status === 401 && ["DEVICE_SESSION_INVALID", "DEVICE_SESSION_REQUIRED"].includes(error.code)) {
      if (refreshing) await clearRevokedSession(session);
      else await withRotation(() => clearRevokedSession(session));
    }
    throw error;
  }
  return result;
}

async function sessionReady(expectedAccount) {
  const session = await db.getProSession();
  if (!session) throw Error("Connect this extension to Pro first.");
  if (expectedAccount && expectedAccount !== session.accountId)
    throw Error("Pro account changed. Reload and try again.");
  if (session.accessExpiresAt >= Date.now() + 60_000) return session;
  return withRotation(async () => {
    const current = await db.getProSession();
    if (current?.accountId !== session.accountId || current.deviceId !== session.deviceId)
      throw Error("Pro session changed. Reload and try again.");
    if (current.accessExpiresAt >= Date.now() + 60_000) return current;
    const result = await request("/api/v1/devices/refresh", {
      method: "POST", session: current, body: { refreshToken: current.refreshToken },
    });
    if (result.accountId !== current.accountId || result.deviceId !== current.deviceId ||
        !result.accessToken || !result.refreshToken || !(result.accessExpiresIn > 0) || !(result.refreshExpiresIn > 0))
      throw Error("Invalid Pro session response.");
    const updated = {
      ...current,
      ...result,
      accessExpiresAt: Date.now() + result.accessExpiresIn * 1000,
      refreshExpiresAt: Date.now() + result.refreshExpiresIn * 1000,
    };
    await db.saveProSession(updated, { expected: current });
    return updated;
  });
}

function dataUrl(blob, bytes) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return `data:${blob.type};base64,${btoa(binary)}`;
}

export async function loadProfile() {
  const session = await sessionReady();
  const profile = await request("/api/v1/account/profile", { session });
  let avatarDataUrl = "";
  if (profile.avatarAvailable) {
    try {
      await checkProConsent();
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
  await db.saveProSession(updated, { expected: session });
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
    if (!feedId || typeof feedId !== "string") throw Error("Pro did not confirm the import.");
    await db.putProSource(session, url, feedId, kind);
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
        method: "POST", session,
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
        method: "POST", session,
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
    return syncNow();
  }
  return library;
}

export async function updateFeed(feed) {
  if (!feed.pro) return false;
  const session = await sessionReady(feed.pro.accountId);
  await request(`/api/v1/feeds/${feed.pro.kind}/${feed.pro.feedId}`, {
    method: "PATCH", session,
    body: { title: feed.title || "", folder: feed.folder || "" },
  });
  return true;
}

async function flush(session) {
  while (true) {
    const operations = await db.getProOperations(session.accountId, 100);
    if (!operations.length) break;
    const result = await request("/api/v1/operations", {
      method: "POST", session,
      body: { operations: operations.map(({ accountId, ...operation }) => operation) },
    });
    const { changes, lastDeviceSequence } = result;
    if (!Array.isArray(changes) || changes.length !== operations.length ||
        lastDeviceSequence !== operations.at(-1).sequence ||
        changes.some((change, index) =>
          change?.id !== operations[index].id || typeof change.duplicate !== "boolean" ||
          (change.conflict !== undefined && change.conflict !== "ARTICLE_NOT_IN_LIBRARY") ||
          typeof change.cursor !== "string" || !/^[1-9]\d{0,18}$/.test(change.cursor) ||
          BigInt(change.cursor) > 9223372036854775807n ||
          (index && BigInt(change.cursor) <= BigInt(changes[index - 1].cursor))))
      throw Error("Pro did not confirm all changes. They will be retried.");
    await db.acknowledgeProOperations(session, changes);
  }
}

export function syncNow() {
  return withSync(async () => {
    const session = await sessionReady();
    await flush(session);
    return pull(session);
  });
}

async function pull(session) {
  const previous = await db.proManifest(session.accountId);
  const library = await readIncremental((cursor, query) =>
    request("/api/v1/library?cursor=" + encodeURIComponent(cursor) + query, { session }),
    previous, session.accountId);
  await db.replaceProLibrary(session, library, previous);
  if (globalThis.document?.querySelector("#proStatus") && await db.takeProConflict(session))
    window.dispatchEvent(new Event("rss-pro-conflict"));
  return library;
}

export async function unsubscribe(feed, pauseLocal = true) {
  if (!feed.pro) return false;
  return withSync(async () => {
    const session = await sessionReady(feed.pro.accountId);
    const { kind, feedId } = feed.pro;
    const result = await request(`/api/v1/feeds/${kind}/${feedId}`, { method: "DELETE", session });
    if ((kind === "private" ? result.deleted : result.removed) !== true)
      throw Error("Pro did not confirm removal. Refresh your library.");
    await db.unlinkProFeed(session, feedId, pauseLocal);
    return true;
  });
}

export function revoke(expected, confirmDiscard) {
  return withSync(() => navigator.locks.request("rssfitness-edits", async () => {
    const session = await sessionReady(expected.accountId);
    if (session.deviceId !== expected.deviceId)
      throw Error("The connected device changed. Reload the reader.");
    try {
      await flush(session);
    } catch (error) {
      const pending = await db.getProOperations(session.accountId, Infinity);
      if (!pending.length) throw error;
      if (!confirmDiscard(pending.length)) return null;
    }
    const result = await request("/api/v1/devices/revoke", {
      method: "POST", session,
      body: { deviceId: session.deviceId },
    });
    if (result.revoked !== true) throw Error("Pro did not confirm sign-out.");
    await db.clearProLocal(session);
    return session.deviceId;
  }));
}

async function saveLayout(layout, session) {
  session ??= await sessionReady();
  await request("/api/v1/library", {method:"PATCH",session,body:{layout}});
}
async function makePrivate(feed,replacement) {
  await syncNow();
  const session=await sessionReady(feed.pro.accountId);
  const {id}=await request("/api/v1/feeds/private", {
    method:"POST",session,
    body:{url:replacement||feed.sourceUrl,publicFeedId:feed.pro.feedId,title:feed.title,folder:feed.folder}
  });
  if (!id || typeof id !== "string") throw Error("Pro did not confirm the private feed.");
  await db.putProSource(session,feed.sourceUrl,id,"private");
  await syncNow();
  return "pro:private:"+id;
}
export async function replacePrivateAccess(feed, url, token) {
  const { kind, feedId, accountId } = feed.pro;
  if (kind !== "private" || !accountId) throw Error("ACCOUNT_CHANGED");
  const session = await sessionReady(accountId);
  const result = await request("/api/v1/feeds/private/" + feedId, {
    method: "PUT", session,
    body: { expectedAccountId: accountId, url, auth: token ? { type: "bearer", token } : null },
  });
  if (result?.updated !== true || result.id !== feedId) throw Error("REPLACEMENT_UNCONFIRMED");
}
globalThis.rssProSync = { saveLayout, makePrivate, replacePrivateAccess, syncSelected, syncNow, updateFeed, unsubscribe, revoke, loadProfile };
