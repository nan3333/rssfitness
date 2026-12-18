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
