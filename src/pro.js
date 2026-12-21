import { ordered } from "./sidebar.js";
import { checkProConsent, requestProAccess } from "./pro-permissions.js";
import * as db from "./store.js";

const api = globalThis.browser || chrome;
const origin = __RSS_PRO_ORIGIN__;
const $ = (selector) => document.querySelector(selector);
const status = $("#proStatus");
const notice = $("#proNotice");
notice.querySelector("button").onclick = () => { notice.hidden = true; };
function connectionNotice(message, state = "pending") {
  status.textContent = message;
  notice.dataset.state = state;
  notice.hidden = false;
  notice.querySelector("span").textContent = message;
}
const connect = $("#proConnect");
const disconnect = $("#proDisconnect");
const review = $("#proReview");
const accountButton = $("#proAccount");
const accountMenu = $("#proMenu");
const accountMenuStatus = $(".accountMenuStatus");
const avatarImage = $("#proAvatar");
let connectedSession = null;

function base64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function randomString(size = 32) {
  return base64url(crypto.getRandomValues(new Uint8Array(size)));
}
async function hash(value) {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
}
async function platform() {
  if (api.runtime.getBrowserInfo) {
    const info = await api.runtime.getBrowserInfo();
    return /firefox/i.test(info.name) ? "firefox" : "safari";
  }
  const ua = navigator.userAgent;
  if (/Edg\//.test(ua)) return "edge";
  if (/Safari\//.test(ua) && !/Chrome|Chromium|Edg\//.test(ua)) return "safari";
  return "chrome";
}
async function request(path, body, token) {
  await checkProConsent();
  const response = await fetch(origin + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: JSON.stringify(body),
    credentials: __RSS_STAGING__ ? "include" : "omit",
    redirect: __RSS_STAGING__ ? "manual" : "follow",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(10000),
  });
  const result = await response.json().catch(() => ({}));
  if (__RSS_STAGING__ && (response.type === "opaqueredirect" || (response.status === 401 && !result.error?.startsWith?.("DEVICE_")))) {
    if (path === "/api/v1/devices/authorize") await api.tabs.create({ url: origin + "/pro" });
    throw Error("Sign in to Vercel on the staging site in this browser, then retry the connection.");
  }
  if (!response.ok && response.status !== 202)
    throw Error(result.error || "Pro request failed");
  return { status: response.status, result };
}
async function ensureHostPermission() {
  // Called directly from a user click so the browser can show its permission
  // prompt without losing the transient user gesture to an earlier await.
  return requestProAccess(origin);
}
function showConnected(session) {
  connectedSession = session;
  $(".readerHeader .proSuffix").textContent = " Pro";
  if (accountMenuStatus) accountMenuStatus.textContent = session.profile?.displayName || "Pro account connected";
  if (accountButton) {
    accountButton.classList.add("proConnected");
    accountButton.setAttribute("aria-label", session.profile?.displayName
      ? `Pro account: ${session.profile.displayName}`
      : "Manage your Pro account");
    accountButton.title = "Manage your Pro connection and synced feeds";
  }
  if (avatarImage) {
    const hasAvatar = Boolean(session.profile?.avatarDataUrl);
    avatarImage.hidden = !hasAvatar;
    if (hasAvatar) avatarImage.src = session.profile.avatarDataUrl;
  }
  status.textContent = "Connected to Pro. Review which local feeds to sync before uploading.";
  connect.hidden = true;
  review.hidden = false;
  disconnect.hidden = false;
  disconnect.dataset.accountId = session.accountId;
}

function closeAccountMenu() {
  if (!accountMenu || !accountButton) return;
  accountMenu.hidden = true;
  accountButton.setAttribute("aria-expanded", "false");
}

async function reviewLocal({ url, automatic = false } = {}) {
  const session = connectedSession;
  if (!session) return false;
  const library = await db.list();
  const feeds = ordered(library.filter((feed) => !feed.pro && (!url || feed.url === url)));
  const remote = library.filter((feed) => feed.pro);
  if (!feeds.length) {
    if (!automatic && !url)
      connectionNotice("There are no local feeds to import.", "connected");
    return false;
  }
  window.dispatchEvent(new CustomEvent("rss-pro-review", { detail: {
    feeds, single: Boolean(url),
    feedLimit: await db.getProFeedLimit(session.accountId),
    existingCount: remote.length,
    existingPrivate: remote.filter((feed) => feed.pro.kind === "private").length,
    accountId: session.accountId,
    name: session.profile?.displayName,
    imported(count) {
      $("#options").close();
      window.dispatchEvent(new Event("rss-library-changed"));
      connectionNotice(`Imported ${count} ${count === 1 ? "feed" : "feeds"} into Pro. Articles will appear as Pro collects them.`, "connected");
    },
  }}));
  return true;
}

globalThis.rssProOfferFeed = (url) => reviewLocal({ url });
review.addEventListener("click", () => reviewLocal().catch((error) => {
  status.textContent = error.message;
}));

async function syncReader() {
  const session = connectedSession;
  window.removeEventListener("focus", syncReader);
  try {
    const library = await globalThis.rssProSync.syncNow();
    if (session.accountId !== library.accountId) return location.reload();
    window.dispatchEvent(new Event("rss-library-changed"));
    notice.hidden = true;
    if (await db.takeImportOffer(session.deviceId)) {
      await reviewLocal({ automatic: true });
    }
    status.textContent = "Connected and synced with Pro.";
  } catch (error) {
    const needsPlan = error.message === "PRO_ENTITLEMENT_REQUIRED";
    connectionNotice(needsPlan
      ? "Choose Pro or Supporter on the web, then return here to import your local library."
      : "Could not sync with Pro. " + error.message, "error");
    // The device may be approved before checkout finishes in the other tab.
    if (needsPlan) window.addEventListener("focus", syncReader, { once: true });
  }
}

async function startConnect() {
  if (connect.disabled) return;
  connect.disabled = true;
  accountButton.disabled = true;
  accountButton?.classList.add("proConnecting");
  connectionNotice("Opening RSS fitness Pro for sign-in…");
  try {
    // The account icon is an explicit user action. The extension uses a
    // device code and PKCE; it never reads Clerk's browser cookie.
    if (!(await ensureHostPermission())) throw Error("Pro access was declined. No data was sent.");
    const current = await db.getProSession();
    if (current) {
      await api.tabs.create({ url: origin + "/pro" });
      await globalThis.rssProSync.syncNow();
      location.reload();
      return;
    }
    const verifier = randomString(32);
    const challenge = await hash(verifier);
    const { result: authRequest } = await request("/api/v1/devices/authorize", {
      pkceChallenge: challenge,
      platform: await platform(),
    });
    const verification = new URL(authRequest.verificationUrl);
    if (verification.origin !== origin) throw Error("Unexpected Pro sign-in address. Check the server configuration.");
    verification.hash = "rss-extension=" + authRequest.userCode;
    connectionNotice("Compare code " + authRequest.userCode + " with the Pro tab. Approve only if it matches. Keep this reader open until it connects.");
    await api.tabs.create({ url: verification.href });
    const expires = Date.now() + authRequest.expiresIn * 1000;
    while (Date.now() < expires) {
      await new Promise((resolve) => setTimeout(resolve, authRequest.pollInterval * 1000));
      const { status: responseStatus, result } = await request("/api/v1/devices/poll", {
        deviceCode: authRequest.deviceCode,
        verifier,
      });
      if (responseStatus === 202 || result.status === "authorization_pending") continue;
      let session = {
        ...result,
        accessExpiresAt: Date.now() + result.accessExpiresIn * 1000,
        refreshExpiresAt: Date.now() + result.refreshExpiresIn * 1000,
      };
      await db.saveProSession(session, { offerImport: true });
      showConnected(session);
      connectionNotice("Signed in to Pro. Syncing your library…", "connected");
      try {
        session = await globalThis.rssProSync.loadProfile();
        showConnected(session);
      } catch { /* Keep the connected fallback icon if profile lookup is unavailable. */ }
      await syncReader();
      return;
    }
    throw Error("Connection expired. Start again when you are ready.");
  } catch (error) {
    connectionNotice(error.message, "error");
  } finally {
    accountButton.disabled = false;
    accountButton?.classList.remove("proConnecting");
    if (connect) connect.disabled = false;
  }
}

globalThis.rssProConnect = startConnect;
connect?.addEventListener("click", startConnect);
accountButton?.addEventListener("click", () => {
  if (!connectedSession) {
    startConnect();
    return;
  }
  const open = accountMenu.hidden;
  accountMenu.hidden = !open;
  accountButton.setAttribute("aria-expanded", String(open));
  if (open) accountMenu.querySelector("[role=menuitem]")?.focus();
});
accountMenu?.addEventListener("click", async (event) => {
  const action = event.target.closest("[data-pro-action]")?.dataset.proAction;
  if (!action) return;
  closeAccountMenu();
  if (action === "manage") {
    await api.tabs.create({ url: origin + "/pro" });
  } else if (action === "review") {
    await reviewLocal();
  } else if (action === "sync") {
    connectionNotice("Syncing your Pro library…");
    await syncReader();
  } else if (action === "signout") {
    disconnect?.click();
  }
});
document.addEventListener("pointerdown", (event) => {
  if (!event.target.closest(".accountControl")) closeAccountMenu();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && accountMenu && !accountMenu.hidden) {
    closeAccountMenu();
    accountButton?.focus();
  }
});

disconnect?.addEventListener("click", async () => {
  const session = connectedSession;
  if (!session) return;
  if (!confirm("Sign out of the extension and the same Pro account on the web in this browser? Your free local library stays here.")) return;
  disconnect.disabled = true;
  try {
    if (!(await ensureHostPermission())) throw Error("Allow Pro site access to revoke this browser session.");
    const deviceId = await globalThis.rssProSync.revoke(session, count =>
      confirm(`Could not upload ${count} pending Pro change${count === 1 ? "" : "s"}. Discard and sign out? Cancel to stay signed in and keep your changes.`));
    if (!deviceId) {
      status.textContent = "Sign-out canceled. Pending changes are still on this device.";
      return;
    }
    connectedSession = null;
    $(".readerHeader .proSuffix").textContent = "";
    closeAccountMenu();
    accountButton?.classList.remove("proConnected");
    review.hidden = true;
    disconnect.hidden = true;
    connect.hidden = false;
    if (accountButton) {
      accountButton.setAttribute("aria-label", "Connect to your Pro account");
      accountButton.title = "Connect this extension to your Pro account";
    }
    if (avatarImage) {
      avatarImage.removeAttribute("src");
      avatarImage.hidden = true;
    }
    status.textContent = "Signed out. Your free local library is unchanged.";
    api.runtime.sendMessage({ action: "pro-signed-out" }).catch(() => {});
    try {
      await api.tabs.create({ url: origin + "/pro/sign-out#" + encodeURIComponent(deviceId) });
    } catch {
      alert("The extension signed out. Open RSS fitness Pro to sign out on the web.");
    }
    location.reload();
  } catch (error) {
    status.textContent = error.message + " The local Pro session was kept so you can retry revocation.";
  } finally {
    disconnect.disabled = false;
  }
});

db.getProSession().then(async (session) => {
  if (session) {
    showConnected(session);
    try {
      session = await globalThis.rssProSync.loadProfile();
      showConnected(session);
    } catch { /* Preserve the cached profile or fallback icon. */ }
    await syncReader();
  }
}).catch(() => {});
