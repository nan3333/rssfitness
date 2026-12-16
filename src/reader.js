import { layoutPayload } from "./sidebar.js";
import { createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { ReaderApp } from "./reader-app.jsx";
import { ThemeProvider } from "./reader-theme.jsx";
import { extensionUI } from "./extension-ui.jsx";
import { origin } from "./core.js";
import * as db from "./store.js";
import { choices, defaults } from "./retention.js";
import { extractArticle } from "./article.js";

const api = globalThis.browser || chrome;
const $ = (s) => document.querySelector(s);
function el(tag, text, cls) {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}
let feeds = [];
let reload, photosChanged;
const broad = ["https://*/*", "http://*/*"];
let allSites = false;
let wideGrants = [];
async function readAccess() {
  const wasAll = allSites;
  const { origins = [] } = await api.permissions.getAll();
  const granted = origins.filter(
    (o) => broad.includes(o) || o === "*://*/*" || o === "<all_urls>",
  );
  wideGrants = granted;
  allSites =
    granted.some((o) => !broad.includes(o)) ||
    broad.every((o) => granted.includes(o));
  $("#access").setAttribute("aria-checked", granted.length ? "true" : "false");
  $("#modeInfo").textContent = allSites
    ? "Standard mode. RSS fitness can fetch feeds from any HTTP or HTTPS site. Turn this off to keep access for subscribed sites only."
    : granted.length
      ? "Partial access. Turn this off to remove the remaining broad permission."
      : "Privacy mode. RSS fitness asks for individual sites as you subscribe.";
  if (wasAll !== allSites) photosChanged();
  return granted;
}
async function individual() {
  const origins = [
    ...new Set(feeds.filter((f) => !f.pro).map((f) => origin(f.url))),
  ];
  const wide = wideGrants;
  // Register the narrower grants before removing the wildcard. Browsers can
  // merge redundant permissions, so verify coverage again after removal.
  if (wide.length) {
    const covered = origins.filter(
      (o) => allSites || wide.includes(new URL(o).protocol + "//*/*"),
    );
    if (covered.length) await api.permissions.request({ origins: covered });
    await api.permissions.remove({ origins: wide });
    if ((await readAccess()).length)
      throw Error(
        "Could not remove broad access. Check browser extension settings.",
      );
  }
  if (origins.length && !(await api.permissions.contains({ origins }))) {
    $("#recover").hidden = false;
    if (!(await api.permissions.request({ origins }).catch(() => false)))
      throw Error(
        "Existing feeds are saved. Allow their sites together to resume updates.",
      );
  }
  $("#recover").hidden = true;
}
async function choose(wide) {
  const welcome = $("#welcome");
  const message = welcome.open ? $("#welcome [role=alert]") : $("#accessError");
  message.textContent = "";
  const controls = [
    $("#access"),
    $("#recover"),
    $("#standard"),
    $("#privateMode"),
  ];
  controls.forEach((b) => (b.disabled = true));
  try {
    if (wide) {
      if (!(await api.permissions.request({ origins: broad })))
        throw Error(
          "All-site access declined. You can choose individual sites instead.",
        );
      if (!allSites && !(await api.permissions.contains({ origins: broad })))
        throw Error("All-site access is unavailable.");
      $("#recover").hidden = true;
    } else if (!wideGrants.length && !$("#recover").hidden) {
      await grant(feeds.filter((f) => !f.pro));
      $("#recover").hidden = true;
    } else await individual();
    localStorage.onboarded = "yes";
    if (welcome.open) welcome.close();
  } catch (e) {
    message.textContent = e.message;
  } finally {
    await readAccess();
    controls.forEach((b) => (b.disabled = false));
  }
}

async function grant(arr) {
  if (allSites) return;
  const origins = [...new Set(arr.map((f) => origin(f.url)))];
  if (!(await api.permissions.request({ origins })))
    throw Error("Permission declined. No changes made.");
}

const host = {
  icon: "icon128.png",
  async list() {
    feeds = await db.list();
    return feeds;
  },
  listen(refresh, updatePhotos, notify) {
    reload = refresh;
    photosChanged = updatePhotos;
    window.addEventListener("unhandledrejection", (e) =>
      notify(e.reason.message),
    );
    window.addEventListener("rss-library-changed", reload);
    api.runtime.onMessage.addListener((m) => {
      if (m.action === "changed") reload();
      if (m.action === "pro-signed-out" || m.action === "pro-session-invalid")
        location.reload();
    });
    $("#standard").onclick = () => choose(true);
    $("#privateMode").onclick = $("#recover").onclick = () => choose(false);
    $("#access").onclick = () =>
      choose($("#access").getAttribute("aria-checked") !== "true");
    $("#welcome").oncancel = (e) => {
      e.preventDefault();
      choose(false);
    };
    api.permissions.onAdded.addListener(readAccess);
    api.permissions.onRemoved.addListener(readAccess);
    Promise.all([db.list(), readAccess()]).then(([library]) => {
      if (!localStorage.onboarded && !library.length && !allSites)
        $("#welcome").showModal();
      else localStorage.onboarded = "yes";
    });
  },
  defaultPhotos: () => (allSites ? "always" : "ask"),
  content: (feed, item) => db.content(feed.url, item.id),
  async extract(feed, item, automatic) {
    if (automatic) {
      if (!(await api.permissions.contains({ origins: [origin(item.link)] })))
        throw Error("Select Load full article to allow this publisher.");
    } else await grant([{ url: item.link }]);
    const full = await extractArticle(item.link);
    await db.saveArticle(feed.url, item, full);
    return { full };
  },
  async change(changes, field, val, stamp, expected) {
    const byFeed = new Map(),
      applied = new Set();
    for (const { feed, i } of changes) {
      if (!byFeed.has(feed.url)) byFeed.set(feed.url, new Set());
      byFeed.get(feed.url).add(i.id);
    }
    await db.update(byFeed.keys(), (f) => {
      if (!f) return;
      for (const i of f.items)
        if (
          byFeed.get(f.url).has(i.id) &&
          (!expected || i.changed === expected)
        ) {
          i[field] = val;
          i.changed = stamp;
          applied.add(f.url + "\n" + i.id);
        }
      return f;
    });
    const remoteChanges = changes.filter(
      ({ feed, i }) => feed.pro && applied.has(feed.url + "\n" + i.id),
    );
    if (remoteChanges.length)
      await globalThis.rssProSync.queueChanges(remoteChanges, field, val);
  },
  async refresh(feed) {
    if (feed) await grant([feed]);
    const result = await api.runtime.sendMessage({
      action: "refresh",
      only: feed?.url,
    });
    if (result.error) throw Error(result.error);
  },
  accessHint: () =>
    allSites
      ? "All-site access is enabled."
      : "RSS fitness asks for permission when you add a new site.",
  async subscribe({ url: link, folder, kind }, redirect) {
    await grant([{ url: link }]);
    for (let n = 0; n < 3; n++) {
      const result = await api.runtime.sendMessage({
        action: "add",
        url: link,
        folder,
      });
      if (result.error) throw Error(result.error);
      if (result.next) {
        redirect(result.next);
        if (
          origin(link) !== origin(result.next) &&
          !(await api.permissions.contains({ origins: [origin(result.next)] }))
        )
          throw Error(
            "Feed found on another site. Subscribe again to allow access.",
          );
        link = result.next;
        continue;
      }
      if (kind === "private")
        await db.update([link], (f) => f && { ...f, privateFeed: true });
      return link;
    }
    throw Error("Try a direct feed address.");
  },
  afterSubscribe(link) {
    globalThis.rssProOfferFeed?.(link)?.catch(() => {});
  },
  makePrivate: (feed, replacement) =>
    globalThis.rssProSync.makePrivate(feed, replacement),
  async organize(before, after) {
    const layout = layoutPayload(before, after);
    if (layout.length) await globalThis.rssProSync.saveLayout(layout);
    const positions = new Map(
      after.map((f, sidebarIndex) => [
        f.url,
        { sidebarIndex, folder: f.folder },
      ]),
    );
    await db.update(
      positions.keys(),
      (f, key) => f && { ...f, ...positions.get(key) },
    );
  },
  async edit(feed, data) {
    if (feed.pro) await globalThis.rssProSync.updateFeed({ ...feed, ...data });
    await db.update(
      [feed.url],
      (current) => current && { ...current, ...data, modified: Date.now() },
    );
  },
  async remove(feed) {
    if (feed.pro) await globalThis.rssProSync.unsubscribe(feed);
    else await db.remove(feed.url);
  },
  beforeSettings() {
    readAccess().then(async () => {
      const origins = [
        ...new Set(feeds.filter((f) => !f.pro).map((f) => origin(f.url))),
      ];
      $("#recover").hidden =
        allSites ||
        !origins.length ||
        (await api.permissions.contains({ origins }));
    });
  },
  importHint: (data) =>
    allSites
      ? ""
      : " Allow access to " +
        new Set(data.map((f) => origin(f.url))).size +
        " sites.",
  async importFeeds(data, replace) {
    await grant(data);
    if (replace) await db.replace(data);
    else await db.subscribe(data);
  },
  backup: async () => ({ version: 1, feeds: await db.snapshot() }),
};

// The device connection script binds the account controls after this script.
const root = createRoot($("#root"));
flushSync(() =>
  root.render(h(ThemeProvider, null, h(ReaderApp, { host, ...extensionUI }))),
);
$("#storageDialog .close").onclick = () => $("#storageDialog").close();
const fields = {
  read: "Keep read articles",
  unread: "Keep unread articles",
  cache: "Keep full text",
  perFeed: "Articles per feed",
  limit: "Storage target",
};
const mb = (bytes) =>
  bytes === 0
    ? "0 MB"
    : bytes < 100000
      ? Math.ceil(bytes / 1000) + " KB"
      : (bytes / 1000000).toFixed(1) + " MB";
function selections() {
  return Object.fromEntries(
    Object.keys(fields).map((k) => [k, Number($("#keep-" + k).value)]),
  );
}
for (const [key, title] of Object.entries(fields)) {
  const label = el("label", title),
    select = el("select");
  select.id = "keep-" + key;
  for (const n of choices[key]) {
    const unit =
      key === "limit"
        ? " MB"
        : key === "perFeed"
          ? ""
          : n === 1
            ? " day"
            : " days";
    select.append(new Option(n ? n + unit : "No limit", n));
  }
  select.onchange = async () => {
    await db.configure(selections());
    await storageStats();
    $("#cleanupResult").textContent =
      "Saved. New limits apply on the next cleanup or refresh.";
  };
  label.append(select);
  $("#retention").append(label);
}
async function storageStats() {
  const { bytes, cache, articles, stars, policy } = await db.info();
  for (const k of Object.keys(fields)) $("#keep-" + k).value = policy[k];
  $("#usage").textContent =
    mb(bytes) + (policy.limit ? " of " + policy.limit + " MB" : "");
  $("#meter").hidden = !policy.limit;
  $("#meter").max = policy.limit * 1000000 || 1;
  $("#meter").value = bytes;
  $("#stats").textContent =
    articles.toLocaleString() +
    " articles · " +
    stars.toLocaleString() +
    " starred · " +
    mb(cache) +
    " full text";
}
$("#storage").onclick = async () => {
  $("#cleanupResult").textContent = "";
  await storageStats();
  $("#storageDialog").showModal();
};
$("#resetLimits").onclick = async () => {
  await db.configure(defaults);
  await storageStats();
  $("#cleanupResult").textContent = "Default limits restored.";
};
async function cleanup(cacheOnly) {
  const result = $("#cleanupResult");
  try {
    const estimate = await db.clean(cacheOnly ? "cachePreview" : "preview");
    if (!estimate.removed && !estimate.cleared) {
      result.textContent = "Nothing to clean up.";
      return;
    }
    if (
      !confirm(
        cacheOnly
          ? "Clear " +
              estimate.cleared +
              " cached full articles? Feed entries and starred text stay saved."
          : "Remove " +
              estimate.removed +
              " articles (" +
              estimate.unread +
              " unread) and clear " +
              estimate.cleared +
              " additional cached copies? Starred articles stay saved. This cannot be undone.",
      )
    )
      return;
    const { removed, cleared } = await db.clean(cacheOnly ? "cache" : "manual");
    await reload();
    await storageStats();
    result.textContent =
      "Removed " +
      removed +
      " articles and cleared " +
      cleared +
      " cached copies.";
  } catch (e) {
    result.textContent = e.message;
  }
}
$("#clean").onclick = () => cleanup(false);
$("#clearCache").onclick = () => cleanup(true);
