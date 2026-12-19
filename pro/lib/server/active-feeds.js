import { libraryFeeds } from "./library.js";
import { HttpError } from "./http.js";

export async function activeSelection(client, accountId, limit, selected) {
  if (selected !== undefined)
    await client.query("SELECT id FROM accounts WHERE id=$1 FOR UPDATE", [accountId]);
  const feeds = await libraryFeeds(client, accountId);
  if (selected !== undefined) {
    const allowed = new Set(feeds.map(feed => feed.feed_id));
    if (!Array.isArray(selected) || feeds.length <= limit || selected.length !== limit ||
        new Set(selected).size !== limit || selected.some(id => !allowed.has(id)))
      throw new HttpError(409, "INVALID_ACTIVE_SELECTION");
    for (const [table, key] of [["public_feed_memberships", "feed_id"], ["private_feeds", "id"]])
      await client.query(
        `UPDATE ${table} SET preferred=(${key}=ANY($2::uuid[]))
          WHERE account_id=$1 AND removed_at IS NULL AND preferred IS DISTINCT FROM (${key}=ANY($2::uuid[]))`,
        [accountId, selected]);
    return activeSelection(client, accountId, limit);
  }
  return { accountId, limit, feeds: feeds.length <= limit ? [] : feeds.map((f) => ({
    id: f.feed_id, paused: f.paused,
    name: f.display_title || f.source_title || (f.source_url ? new URL(f.source_url).hostname : "Private feed"),
  })).sort((a,b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)) };
}
