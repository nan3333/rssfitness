import { needsPrivacy } from "../packages/reader-core/privacy.js";
export function proDate(item) {
  const value = item.publishedAt ?? item.published_at ?? item.date;
  const time = value == null ? NaN : new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

export function normalizeLibrary(library, accountId) {
  const folders = new Map(
    library.folders.map((folder) => [folder.id, folder.name]),
  );
  const ranks = new Map(
    (library.sidebarOrder || []).map((id, index) => [id, index]),
  );
  return library.feeds.map((source) => ({
    url: `pro:${source.kind}:${source.feed_id}`,
    sourceUrl: source.kind === "public" ? source.source_url : undefined,
    title: source.display_title || source.source_title ||
      (source.source_url ? new URL(source.source_url).hostname : "Private feed"),
    folder: folders.get(source.folder_id) || "",
    folderId: source.folder_id,
    sidebarIndex: ranks.get(source.feed_id),
    pro: {
      accountId,
      feedId: source.feed_id,
      kind: source.kind,
      displayTitle: source.display_title || "",
      sourceTitle: source.source_title || "",
      syncing: !!source.pending && !!source.initial,
      paused: !!source.paused,
      failed: !!source.failed && !source.pending && !source.storage_blocked,
      storage: source.kind === "private" ? library.storage : undefined,
      storageBlocked: !!source.storage_blocked,
    },
    items: source.items.map((item) => ({
      ...item,
      date: proDate(item),
      star: !!item.starred,
    })),
  }));
}

export const keyOf = (feed, item) => JSON.stringify([feed.url, item.id]);
export function rowsFor(feeds, scope, unread, selected) {
  const rows = [];
  for (const feed of feeds) {
    if (!["all", "star", feed.url, "g:" + feed.folder].includes(scope))
      continue;
    for (const i of feed.items) {
      if (scope === "star" && !i.star) continue;
      const key = keyOf(feed, i);
      if (unread && i.read && key !== selected) continue;
      rows.push({ feed, i, key });
    }
  }
  return rows.sort((a, b) => (b.i.date ?? -Infinity) - (a.i.date ?? -Infinity));
}

export function exportable(feeds) {
  return feeds
    .filter(
      (f) =>
        !f.privateFeed &&
        !needsPrivacy(f.sourceUrl || f.url) &&
        (!f.pro || (f.pro.kind === "public" && f.sourceUrl)),
    )
    .map((f) => ({ ...f, url: f.sourceUrl || f.url }));
}
