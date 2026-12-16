import { requireClerkAccount } from "../../../../../lib/server/auth.js";
import { transaction } from "../../../../../lib/server/db.js";
import {
  errorResponse,
  json,
  readJson,
} from "../../../../../lib/server/http.js";
import { fetchPublicArticle } from "../../../../../lib/server/safe-feed-fetch.js";

export async function POST(request) {
  try {
    const { accountId } = await requireClerkAccount({ entitlement: true });
    const { feedId, itemId } = (await readJson(request, 1024)) || {};
    if (!/^[a-f0-9-]{36}$/i.test(feedId) || !/^[a-f0-9]{64}$/i.test(itemId))
      return json({ error: "INVALID_ARTICLE" }, 400);
    // The caller identifies an entry, never a destination or credentials.
    const result = await transaction(
      (client) =>
        client.query(
          `SELECT e.link FROM public_entries e JOIN public_feed_memberships m ON m.feed_id = e.feed_id
       WHERE m.account_id = $1 AND m.removed_at IS NULL AND e.feed_id = $2 AND e.item_id = $3`,
          [accountId, feedId, itemId],
        ),
      { accountId },
    );
    const link = result.rows[0]?.link;
    if (!link) return json({ error: "ARTICLE_NOT_IN_LIBRARY" }, 404);
    try {
      // No database writes. The browser extracts the text and caches it locally.
      return json(await fetchPublicArticle(link));
    } catch {
      return json({ error: "Could not load this publisher’s article." }, 502);
    }
  } catch (error) {
    return errorResponse(error);
  }
}
