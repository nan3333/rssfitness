const compare = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});
const rank = (feed) => feed.sidebarIndex ?? Infinity;

// A folder occupies one top-level position, determined by its first member.
export function sections(feeds) {
  const groups = new Map();
  const result = [];
  for (const feed of feeds) {
    if (!feed.folder) {
      result.push({ id: feed.url, feeds: [feed] });
      continue;
    }
    if (!groups.has(feed.folder)) {
      const block = { id: "g:" + feed.folder, name: feed.folder, feeds: [] };
      groups.set(feed.folder, block);
      result.push(block);
    }
    groups.get(feed.folder).feeds.push(feed);
  }
  return result;
}
export function ordered(feeds) {
  const sorted = [...feeds].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      compare.compare(a.folder, b.folder) ||
      compare.compare(a.title, b.title),
  );
  // The server ranks only enrolled feeds. Reinsert this device's local
  // subscriptions at their saved positions after each Pro sync.
  const local = sorted.filter(
    (f) => !f.pro && Number.isInteger(f.sidebarIndex),
  );
  if (local.length && sorted.some((f) => f.pro)) {
    const slots = new Set(local);
    const merged = sorted.filter((f) => !slots.has(f));
    for (const feed of local) merged.splice(feed.sidebarIndex, 0, feed);
    return sections(merged).flatMap((s) => s.feeds);
  }
  return sections(sorted).flatMap((s) => s.feeds);
}
export function move(feeds, id, target, side) {
  if (id === target) return feeds;
  const blocks = sections(feeds);
  const from = blocks.find(
    (b) => b.id === id || b.feeds.some((f) => f.url === id),
  );
  const to = blocks.find(
    (b) => b.id === target || b.feeds.some((f) => f.url === target),
  );
  if (!from || (!to && target !== "root")) return feeds;
  const group = id.startsWith("g:");
  if (group && from === to) return feeds;
  const items = group ? from.feeds : from.feeds.filter((f) => f.url === id);
  const folder = group
    ? from.name
    : target === to?.id && side !== "inside"
      ? ""
      : to?.name || "";
  const remaining = feeds.filter((f) => !items.includes(f));
  const anchor =
    group || target === to?.id
      ? side === "before"
        ? to?.feeds[0]
        : to?.feeds.at(-1)
      : to?.feeds.find((f) => f.url === target);
  const index =
    target === "root"
      ? remaining.length
      : remaining.indexOf(anchor) + (side === "before" ? 0 : 1);
  if (anchor && items.includes(anchor)) return feeds;
  remaining.splice(index, 0, ...items.map((f) => ({ ...f, folder })));
  return remaining;
}

// Local URLs and credentials must never enter the Pro layout payload.
export function layoutPayload(before, after) {
  const previous = new Map(before.map((f) => [f.url, f.folder]));
  return after
    .filter((f) => f.pro)
    .map((f) => ({
      id: f.pro.feedId,
      kind: f.pro.kind,
      ...(previous.get(f.url) !== f.folder
        ? { folder: f.folder, previous: previous.get(f.url) }
        : {}),
    }));
}
