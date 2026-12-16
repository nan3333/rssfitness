import { readLibrary } from "../../../src/library.js";
import { needsPrivacy } from "../../../packages/reader-core/privacy.js";
import { layoutPayload } from "../../../src/sidebar.js";
import { normalizeLibrary } from "../../../src/reader-model.js";
import { extractHtml } from "../../../src/article.js";
import * as cache from "./article-cache.js";

async function request(path, body, method = body ? "POST" : "GET") {
  const response = await fetch("/api/v1/" + path, {
    method,
    cache: "no-store",
    ...(body && {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  const data = await response.json();
  if (response.status === 402)
    throw Error(
      "Your Pro subscription needs attention. Reload to choose a plan or open Account and billing to update payment details.",
    );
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
  let reload, timer;
  const revisions = new Map();
  function followUp() {
    clearTimeout(timer);
    timer = setTimeout(() => reload?.(), 6000);
  }
  return {
    cloud: true,
    icon: "/icon.png",
    home: "/pro",
    listen(refresh) {
      reload = refresh;
      window.addEventListener("focus", refresh);
      return () => {
        clearTimeout(timer);
        reload = null;
        window.removeEventListener("focus", refresh);
      };
    },
    async list() {
      const library = await readLibrary((cursor) =>
        request("library?cursor=" + encodeURIComponent(cursor)),
      );
      const feeds = normalizeLibrary(library, library.accountId);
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
    async extract(feed, item) {
      const { html, base } = await request("library/article", {
        feedId: feed.pro.feedId,
        itemId: item.id,
      });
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
      const { queued } = await request("library/refresh", {});
      followUp();
      return "Refresh queued for " + queued + " feeds.";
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
        followUp();
        return "pro:private:" + id;
      }
      const result = await importPublic([data]);
      followUp();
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
        title: feed.title,
        folder: feed.folder,
      });
      return "pro:private:" + id;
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
    async backup() {
      const data = await readLibrary((cursor) =>
        request("library?cursor=" + encodeURIComponent(cursor)),
      );
      return {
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
          items: f.items,
        })),
      };
    },
  };
}
