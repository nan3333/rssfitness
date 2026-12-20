const feedId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const digest = /^[a-f0-9]{64}$/;
const isDigest = value => typeof value === "string" && digest.test(value);
const validFeed = feed => typeof feed?.feed_id === "string" && feedId.test(feed.feed_id) &&
  ["public", "private"].includes(feed.kind);
const validHeader = data => Array.isArray(data.feeds) && Array.isArray(data.folders) &&
  data.folders.every(f => typeof f?.id === "string" && typeof f.name === "string") &&
  (data.sidebarOrder === undefined || Array.isArray(data.sidebarOrder)) &&
  Number.isSafeInteger(data.feedLimit) && data.feedLimit > 0;

// One validator represents the entire bounded snapshot. Use it as each
// slice's local marker so missing or invalidated slices prevent a cache hit.
function canReuseCompact(prior, account) {
  return prior?.compact === true && prior.sync === 1 && isDigest(prior.stamp) &&
    (!account || prior.accountId === account) && validHeader(prior) &&
    prior.feeds.length === Object.keys(prior.versions || {}).length &&
    prior.feeds.length === Object.keys(prior.counts || {}).length &&
    new Set(prior.feeds.map(f => f?.feed_id)).size === prior.feeds.length &&
    prior.feeds.every(f => validFeed(f) && prior.versions[f.feed_id] === prior.stamp &&
      Number.isSafeInteger(prior.counts?.[f.feed_id]) && prior.counts[f.feed_id] >= 0 &&
      (f.items === undefined || (Array.isArray(f.items) && f.items.length === prior.counts[f.feed_id])));
}

function compactSnapshot(head) {
  const {sizes, ...snapshot} = head;
  if (head.sync !== 1 || head.compact !== true || !isDigest(head.stamp) ||
      head.next !== undefined || head.partial !== undefined || head.entries !== undefined ||
      !validHeader(head) || !Array.isArray(sizes) || sizes.length !== head.feeds.length)
    throw Error("Invalid compact library.");
  const versions = {}, counts = {};
  let total = 0;
  for (const [i, feed] of head.feeds.entries()) {
    if (!validFeed(feed) || versions[feed.feed_id] || !Array.isArray(feed.items) ||
        feed.items.length !== sizes[i] || total + sizes[i] > 500 ||
        feed.items.some((item, j) => !isDigest(item?.id) ||
          (j > 0 && item.id <= feed.items[j - 1].id)))
      throw Error("Invalid compact library.");
    total += sizes[i];
    versions[feed.feed_id] = head.stamp;
    counts[feed.feed_id] = sizes[i];
  }
  return { ...snapshot, versions, counts };
}

// The operation log alone cannot describe collection, retention or membership
// changes. Reconcile a complete index, transferring only changed feed slices.
// A feed without an items property reuses the old slice. [] explicitly clears it.
export async function readIncremental(fetchPage, previous, expectedAccount) {
  const index = () => fetchPage("start", "&sync=1");
  // Negotiate only on the first request. A paged read must finish against
  // another index even if the library shrinks partway through.
  const knownStamp = canReuseCompact(previous, expectedAccount) ? previous.stamp : null;
  const sizeHint = !previous?.compact && isDigest(previous?.oversized) &&
    (!expectedAccount || expectedAccount === previous.accountId) ? previous.oversized : null;
  const validator = knownStamp || sizeHint;
  let head = await fetchPage("start", "&sync=1&compact=1" + (validator ? "&known=" + validator : ""));
  const accountId = head.accountId;
  if (typeof accountId !== "string" || !accountId || (expectedAccount && accountId !== expectedAccount))
    throw Error("Account changed during sync.");
  if (head.unchanged !== undefined) {
    if (!knownStamp || head.sync !== 1 || head.unchanged !== true || head.stamp !== knownStamp ||
        previous.accountId !== accountId || Object.keys(head).length !== 4)
      throw Error("Invalid unchanged library.");
    // Preserve the raw prior snapshot for the web reader. The extension
    // fills these slices from IndexedDB inside its installation transaction.
    const { feeds, folders, storage, sidebarOrder, feedLimit, versions, counts } = previous;
    return { accountId, sync: 1, compact: true, stamp: knownStamp, versions, counts,
      feeds: feeds.map(({items, ...feed}) => feed), folders, storage, sidebarOrder, feedLimit };
  }
  if (head.compact !== undefined) return compactSnapshot(head);
  const oversized = isDigest(head.oversized) ? head.oversized : undefined;
  if (head.sync === undefined) {
    // Old hosts ignore the extra flag. Reuse their first page on rollback.
    if (head.versions || head.partial || !Array.isArray(head.feeds)) throw Error("Invalid library response.");
    return readLibrary(cursor => cursor === "start" ? head : fetchPage(cursor, ""));
  }
  const known = previous?.accountId === accountId && !previous.compact ? previous.versions : null;
  const fetched = new Map();
  for (let pass = 0; pass <= 3; pass++) {
    if (head.accountId !== accountId) throw Error("Account changed during sync.");
    const { versions, counts, feeds } = head;
    if (head.sync !== 1 || !versions || !counts || !Array.isArray(feeds) || !Array.isArray(head.folders) ||
        Object.keys(counts).length !== feeds.length ||
        Object.keys(versions).length !== feeds.length || new Set(feeds.map(f => f.feed_id)).size !== feeds.length ||
        feeds.some(f => !validFeed(f) ||
          !isDigest(versions[f.feed_id]) || f.items !== undefined ||
          !Number.isSafeInteger(counts[f.feed_id]) || counts[f.feed_id] < 0))
      throw Error("Invalid library index.");
    const changed = feeds.map(f => f.feed_id).filter(id =>
      known?.[id] !== versions[id] &&
      (fetched.get(id)?.version !== versions[id] || fetched.get(id).items.length !== counts[id]));
    if (!changed.length) {
      return { ...head, oversized, feeds: feeds.map(f => known?.[f.feed_id] === versions[f.feed_id]
        ? f : { ...f, items: fetched.get(f.feed_id).items }) };
    }
    if (pass === 3) break;
    for (let start = 0; start < changed.length; start += 40) {
      const ids = changed.slice(start, start + 40);
      const filter = "&feeds=" + ids.join(",");
      const batch = new Map(ids.map(id => [id, { version: versions[id], items: [] }]));
      let cursor = "start", last = "";
      for (let page = 0; ; page++) {
        if (page >= 10000) throw Error("Invalid sync cursor.");
        const result = await fetchPage(cursor, filter);
        if (result.accountId !== accountId) throw Error("Account changed during sync.");
        if (result.partial !== true || !Array.isArray(result.entries)) throw Error("Invalid library page.");
        for (const { feed_id, ...item } of result.entries) {
          const key = feed_id + "." + item.id;
          if (!batch.has(feed_id) || !isDigest(item.id) || key <= last) throw Error("Invalid library entry.");
          batch.get(feed_id).items.push(item);
          last = key;
        }
        if (result.next == null) break;
        if (!result.entries.length || result.next !== last) throw Error("Invalid sync cursor.");
        cursor = result.next;
      }
      for (const [id, slice] of batch) fetched.set(id, slice);
    }
    // Collection can run while paging. Carry forward only slices whose
    // opening version still matches, retrying just those that raced.
    head = await index();
  }
  throw Error("Library changed during sync. Please retry.");
}

// Never apply a partial response or combine data from different accounts.
export async function readLibrary(fetchPage) {
  const first = await fetchPage("start");
  if (!first.entries) return first; // Older API during rollout.
  const feeds = new Map(
    first.feeds.map((f) => [f.feed_id, { ...f, items: [] }]),
  );
  const seen = new Set();
  let page = first;
  for (;;) {
    if (page.accountId !== first.accountId)
      throw Error("Account changed during sync.");
    for (const { feed_id, ...item } of page.entries) {
      const feed = feeds.get(feed_id);
      if (!feed) throw Error("Subscriptions changed. Refresh to sync again.");
      feed.items.push(item);
    }
    if (!page.next) break;
    if (seen.has(page.next) || seen.size >= 10000)
      throw Error("Invalid sync cursor.");
    seen.add(page.next);
    page = await fetchPage(page.next);
  }
  return {
    accountId: first.accountId,
    folders: first.folders,
    feedLimit: first.feedLimit,
    storage: first.storage,
    sidebarOrder: first.sidebarOrder,
    feeds: [...feeds.values()],
  };
}
