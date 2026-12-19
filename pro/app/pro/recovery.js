import { hasLoginCredentials, needsPrivacy } from "../../../packages/reader-core/privacy.js";

// Files are untrusted. Only send the membership and article-state allowlist.
// The shared catalog always gets article content from the publisher.
export function prepareRecovery(text, accountId) {
  let data;
  try { data = JSON.parse(text); } catch {}
  const invalid = () => { throw Error("Choose an RSS fitness Pro export. Local backups belong in the extension."); };
  if (!accountId || data?.version !== 1 || !Array.isArray(data.feeds) ||
      !data.feeds.length || data.feeds.length > 500 || !Array.isArray(data.folders) ||
      (data.format !== undefined && data.format !== "rssfitness-pro")) invalid();
  const folders = new Map();
  for (const folder of data.folders) {
    if (typeof folder?.id !== "string" || typeof folder.name !== "string" ||
        folder.name.length > 100 || folders.has(folder.id)) invalid();
    folders.set(folder.id, folder.name);
  }
  const seen = new Set();
  const feeds = data.feeds.map(feed => {
    if (!["private","public"].includes(feed?.kind) || !Array.isArray(feed.items) ||
        typeof feed.title !== "string" || feed.title.length > 200 ||
        (feed.folderId && !folders.has(feed.folderId))) invalid();
    let url;
    if (feed.kind === "public" && feed.url !== undefined) {
      try { url = new URL(feed.url); } catch { invalid(); }
      if (!["http:", "https:"].includes(url.protocol) || url.href.length > 4096 ||
          url.hash || needsPrivacy(url.href) || seen.has(url.href)) invalid();
      seen.add(url.href);
    } else if (feed.url || feed.auth) invalid();
    const ids = new Set();
    const states = feed.items.map(item => {
      if (typeof item?.id !== "string" || !/^[a-f0-9]{64}$/.test(item.id) ||
          ids.has(item.id) || typeof item.read !== "boolean" ||
          typeof item.starred !== "boolean") invalid();
      ids.add(item.id);
      return { itemId: item.id, read: item.read, starred: item.starred };
    });
    const archive = feed.items.map(({ title, body }) => ({
      title: typeof title === "string" ? title : "",
      body: typeof body === "string" ? body : "",
    }));
    return { url: url?.href, title: feed.title, folder: folders.get(feed.folderId) || "", states, archive };
  });
  return { accountId, feeds };
}

export async function recover({ accountId, feeds }, form, request, progress) {
  const selected = [];
  const sources = new Set();
  for (const [index, { url: address, title, folder, states }] of feeds.entries()) {
    if (!form.has("include-" + index)) continue;
    const feed = { url: address, title, folder, states };
    if (feed.url) {
      selected.push({ ...feed, publicConfirmed: true });
    } else {
      let url;
      try { url = new URL(form.get("url-" + index)); } catch {}
      if (url?.protocol !== "https:" || hasLoginCredentials(url) || url.port || url.hash ||
          url.href.length > 4096 || sources.has(url.href))
        throw Error("Enter a distinct private HTTPS address for each selected private feed.");
      sources.add(url.href);
      const token = form.get("token-" + index)?.trim();
      if (token && !/^[A-Za-z0-9._~+/-]+=*$/.test(token)) throw Error("Invalid bearer token.");
      selected.push({ ...feed, url: url.href, auth: token ? { type: "bearer", token } : null });
    }
  }
  if (!selected.length) throw Error("Choose the feeds to restore.");
  const expectedAccountId = accountId;
  const ids = new Set();
  for (const feed of selected) {
    let saved;
    progress("Restoring subscription " + (ids.size + 1) + " of " + selected.length + "…");
    // Bound request sizes even for large archives and long private URLs.
    for (let offset = 0; offset < Math.max(1, feed.states.length); offset += 400) {
      const part = { ...feed, states: feed.states.slice(offset, offset + 400) };
      let id;
      if (part.publicConfirmed) {
        const result = await request("feeds/public/import", { expectedAccountId, feeds: [part] });
        if (result.feeds?.[0]?.url === part.url) id = result.feeds[0].feedId;
      } else {
        const result = await request("feeds/private", { expectedAccountId, ...part });
        id = result.id;
      }
      if (!id || (saved && saved !== id)) throw Error("Could not verify the restored subscription.");
      saved = id;
    }
    ids.add(saved);
  }
  const library = await request("library?cursor=start");
  const actual = new Set(library.feeds?.map(feed => feed.feed_id));
  if (library.accountId !== accountId || ids.size !== selected.length || [...ids].some(id => !actual.has(id)))
    throw Error("Could not verify the restored library. Refresh and check your subscriptions.");
}
