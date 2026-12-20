import { readIncremental, readLibrary } from "../../../src/library.js";
import { needsPrivacy } from "../../../packages/reader-core/privacy.js";
import { layoutPayload } from "../../../src/sidebar.js";
import { normalizeLibrary } from "../../../src/reader-model.js";
import { extractHtml } from "../../../src/article.js";
import * as cache from "./article-cache.js";
import { prepareRecovery, recover } from "./recovery.js";

async function request(path, body, method = body ? "POST" : "GET") {
  const response = await fetch("/api/v1/" + path, {
    method,
    redirect: "error",
    cache: "no-store",
    ...(body && {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  const data = await response.json();
  if (data.error === "ACCOUNT_CHANGED")
    throw Object.assign(Error("Account changed. Close this dialog and reload."), { code: data.error });
  if (response.status === 402)
    throw Error(
      "Your Pro subscription needs attention. Reload to choose a plan or open Account and billing to update payment details.",
    );
  if (data.error === "FEED_LIMIT_REACHED")
    throw Error("This would exceed your plan’s feed limit. Remove a feed or change your plan.");
  if (!response.ok) throw Error(data.error || "Pro request failed.");
  return data;
}

function importPublic(feeds) {
  return request("feeds/public/import", {
    feeds: feeds.map(({ url, title, folder }) => ({
      url,
      title,
      folder,
      publicConfirmed: true,
      states: [],
    })),
  });
}
const endpoint = (feed) => "feeds/" + feed.pro.kind + "/" + feed.pro.feedId;
const prefKey = (feed) => "rssfitness:" + feed.pro.accountId + ":" + feed.url;

export function webHost() {
  let reload, timer, accountId, generation = 0, refreshAfter = 0;
  let snapshot;
  const revisions = new Map();
  const unavailable = new Map();
  function watchCollection(feeds, version) {
    if (version !== generation) return;
    clearTimeout(timer);
    const waiting = feeds.filter(f => f.pending).map(f => f.feed_id);
    if (!waiting.length || !reload) return;
    const deadline = Date.now() + 360000;
    let delay = 1000;
    async function check() {
      if (version !== generation || document.hidden) return;
      try {
        const { pending } = await request("library?pending=1");
        if (version !== generation) return;
        if (waiting.some(id => !pending.includes(id))) return reload?.();
      } catch {
        // A transient status failure shouldn't replace the visible library.
      }
      delay = Math.min(delay * 2, 15000);
      if (version === generation && Date.now() < deadline)
        timer = setTimeout(check, delay);
    }
    timer = setTimeout(check, delay);
  }
  return {
    cloud: true,
    icon: "/icon.png",
    home: "/pro",
    listen(refresh) {
      reload = refresh;
      window.addEventListener("focus", refresh);
      return () => {
        generation++;
        clearTimeout(timer);
        reload = null;
        window.removeEventListener("focus", refresh);
      };
    },
    async list() {
      const version = ++generation;
      const prior = snapshot;
      const library = await readIncremental((cursor, query) =>
        request("library?cursor=" + encodeURIComponent(cursor) + query), prior);
      if (library.sync === 1) {
        const old = new Map(prior?.feeds.map(f => [f.feed_id, f.items]));
        for (const feed of library.feeds) feed.items ??= old.get(feed.feed_id);
      }
      watchCollection(library.feeds, version);
      const feeds = normalizeLibrary(library, library.accountId);
      if (version === generation) {
        this.feedLimit = library.feedLimit ?? 100;
        accountId = library.accountId;
        snapshot = library.sync === 1 ? library : undefined;
      }
      for (const feed of feeds) {
        const settings = JSON.parse(
          localStorage.getItem(prefKey(feed)) || "{}",
        );
        feed.photos = settings.photos;
        feed.reading = settings.reading;
        for (const item of feed.items) {
          const previous = revisions.get(feed.url + ":" + item.id);
          if (previous && item[previous.field] === previous.value)
            item.changed = previous.stamp;
        }
      }
      return feeds;
    },
    defaultPhotos: () => "ask",
    content: cache.content,
    async extract(feed, item, automatic) {
      const key = feed.url + ":" + item.id;
      if (automatic && unavailable.get(key) > Date.now()) return { unavailable: true };
      const { html, base, available } = await request("library/article", {
        feedId: feed.pro.feedId,
        itemId: item.id,
      });
      if (available === false) {
        unavailable.set(key, Date.now() + 600000);
        return { unavailable: true };
      }
      unavailable.delete(key);
      const full = extractHtml(html, base);
      try {
        await cache.save(feed, item, full);
      } catch {
        return { full, unsaved: true };
      }
      return { full };
    },
    async change(rows, field, value, stamp, expected) {
      for (const feedKind of ["public", "private"]) {
        const changes = rows.filter(
          ({ feed, i }) =>
            feed.pro.kind === feedKind &&
            (!expected ||
              revisions.get(feed.url + ":" + i.id)?.stamp === expected),
        );
        for (let start = 0; start < changes.length; start += 500) {
          const batch = changes.slice(start, start + 500);
          const entries = batch.map(({ feed, i }) => ({
            feedId: feed.pro.feedId,
            itemId: i.id,
          }));
          await request("library/state", { feedKind, entries, field, value });
          for (const { feed, i } of batch)
            revisions.set(feed.url + ":" + i.id, { field, value, stamp });
        }
      }
    },
    async refresh() {
      const recent = "Refresh already requested. You can refresh once a minute.";
      if (Date.now() < refreshAfter) return recent;
      const { queued, alreadyRequested } = await request("library/refresh", {});
      if (alreadyRequested) return recent;
      refreshAfter = Date.now() + 60000;
      return queued ? `Refreshing ${queued} ${queued === 1 ? "feed" : "feeds"}…` : "No new refreshes needed.";
    },
    async subscribe(data) {
      if (data.kind === "private") {
        if (
          !confirm(
            "Store this private address and any bearer token encrypted in your Pro account for collection?",
          )
        )
          return;
        const auth =
          data.auth === "bearer"
              ? { type: "bearer", token: data.token }
              : null;
        const { id } = await request("feeds/private", {
          url: data.url,
          title: data.title,
          folder: data.folder,
          auth,
        });
        return "pro:private:" + id;
      }
      const result = await importPublic([data]);
      return "pro:public:" + result.feeds[0].feedId;
    },
    organize(before, after) {
      return request(
        "library",
        { layout: layoutPayload(before, after) },
        "PATCH",
      );
    },
    async makePrivate(feed, replacement) {
      const { id } = await request("feeds/private", {
        url: replacement || feed.sourceUrl,
        publicFeedId: feed.pro.feedId,
        title: feed.pro.displayTitle,
        folder: feed.folder,
      });
      return "pro:private:" + id;
    },
    async replacePrivateAccess(feed, url, token) {
      const { kind, feedId, accountId: expectedAccountId } = feed.pro;
      if (kind !== "private" || !expectedAccountId || accountId !== expectedAccountId)
        throw Error("ACCOUNT_CHANGED");
      const result = await request(endpoint(feed), {
        expectedAccountId, url, auth: token ? { type: "bearer", token } : null,
      }, "PUT");
      if (result?.updated !== true || result.id !== feedId) throw Error("REPLACEMENT_UNCONFIRMED");
    },
    async edit(feed, { title, folder, reading, photos }) {
      await request(endpoint(feed), { title, folder }, "PATCH");
      localStorage.setItem(prefKey(feed), JSON.stringify({ reading, photos }));
    },
    async remove(feed) {
      await request(endpoint(feed), null, "DELETE");
      localStorage.removeItem(prefKey(feed));
    },
    importFeeds: importPublic,
    prepareRecovery(text) { return prepareRecovery(text, accountId); },
    async recover(review, form, progress) {
      if (review.accountId !== accountId) throw Error("Account changed. Refresh and try again.");
      await recover(review, form, request, progress);
    },
    async backup() {
      const data = await readLibrary((cursor) =>
        request("library?cursor=" + encodeURIComponent(cursor)),
      );
      if (accountId && accountId !== data.accountId) throw Error("Account changed. Reload before exporting.");
      return {
        format: "rssfitness-pro",
        version: 1,
        exportedAt: new Date().toISOString(),
        folders: data.folders,
        feeds: data.feeds.map((f) => ({
          kind: f.kind,
          feedId: f.feed_id,
          title: f.display_title || f.source_title,
          folderId: f.folder_id,
          url:
            f.kind === "public" && !needsPrivacy(f.source_url)
              ? f.source_url
              : undefined,
          // Avoid exporting private media URLs, markup, bearer credentials
          // or private source links. Private feed text can still be sensitive.
          items: f.items.map(({ id, title, body, read, starred, publishedAt, link }) => ({
            id, title, body, read: !!read, starred: !!starred, publishedAt,
            link: f.kind === "public" && !needsPrivacy(link) ? link : undefined,
          })),
        })),
      };
    },
  };
}
