import { needsPrivacy } from "../../../../../../../packages/reader-core/privacy.js";
import { requireAccount } from "../../../../../../lib/server/auth.js";
import { transaction } from "../../../../../../lib/server/db.js";
import { errorResponse, json, readJson } from "../../../../../../lib/server/http.js";

const itemId = /^[a-f0-9]{64}$/i;
function normalize(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new Error("INVALID_FEED_URL"); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || !url.hostname)
    throw new Error("INVALID_FEED_URL");
  if (needsPrivacy(url.href)) throw new Error("PRIVATE_FEED_REQUIRED");
  url.hash = "";
  return url.href;
}

export async function POST(request) {
  try {
    const { accountId } = await requireAccount(request, { entitlement: true });
    const body = await readJson(request, 1_000_000);
    if (!Array.isArray(body?.feeds) || body.feeds.length < 1 || body.feeds.length > 100)
      return json({ error: "INVALID_FEED_SELECTION" }, 400);
    const feeds = body.feeds.map((feed) => {
      if (feed?.publicConfirmed !== true || typeof feed.url !== "string" || feed.url.length > 4096 ||
          !Array.isArray(feed.states) || feed.states.length > 500 ||
          !feed.states.every((state) => itemId.test(state.itemId) && typeof state.read === "boolean" && typeof state.starred === "boolean"))
        throw new Error("INVALID_FEED_SELECTION");
      return {
        url: normalize(feed.url),
        title: typeof feed.title === "string" ? feed.title.trim().slice(0, 200) : "",
        folder: typeof feed.folder === "string" ? feed.folder.trim().slice(0, 100) : "",
        states: feed.states,
      };
    });

    const imported = await transaction(async (client) => {
      await client.query("SELECT id FROM accounts WHERE id = $1 FOR UPDATE", [accountId]);
      const count = await client.query(
        `SELECT (SELECT count(*) FROM public_feed_memberships WHERE account_id = $1 AND removed_at IS NULL) +
                (SELECT count(*) FROM private_feeds WHERE account_id = $1 AND removed_at IS NULL) AS total`,
        [accountId],
      );
      const current = Number(count.rows[0].total);
      const result = [];
      let addedCount = 0;
      for (const feed of feeds) {
        const catalog = await client.query(
          `INSERT INTO public_feeds (normalized_url, title)
           VALUES ($1, $2)
           ON CONFLICT (normalized_url) DO UPDATE SET
             title = CASE WHEN public_feeds.title = '' THEN EXCLUDED.title ELSE public_feeds.title END
           RETURNING id`,
          [feed.url, feed.title],
        );
        const feedId = catalog.rows[0].id;
        const membership = await client.query(
          `SELECT removed_at FROM public_feed_memberships
           WHERE account_id = $1 AND feed_id = $2 FOR UPDATE`,
          [accountId, feedId],
        );
        const isActive = membership.rows[0] && !membership.rows[0].removed_at;
        if (!isActive) {
          if (current + addedCount >= 100) throw new Error("FEED_LIMIT_REACHED");
          addedCount++;
        }
        let folderId = null;
        if (feed.folder) {
          const folder = await client.query(
            `INSERT INTO folders (account_id, name) VALUES ($1, $2)
             ON CONFLICT (account_id, name) DO UPDATE SET name=EXCLUDED.name RETURNING id`,
            [accountId, feed.folder],
          );
          folderId = folder.rows[0].id;
        }
        await client.query(
          `INSERT INTO public_feed_memberships (account_id, feed_id, folder_id, display_title)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (account_id, feed_id) DO UPDATE SET removed_at = NULL`,
          [accountId, feedId, folderId, feed.title],
        );
        await client.query(
          `INSERT INTO public_entry_state (account_id, feed_id, item_id, is_read, is_starred)
           SELECT $1, $2, x.item_id, x.is_read, x.is_starred
           FROM jsonb_to_recordset($3::jsonb) AS x(item_id text, is_read boolean, is_starred boolean)
           ON CONFLICT (account_id, feed_id, item_id) DO UPDATE SET
             is_read = public_entry_state.is_read AND EXCLUDED.is_read,
             is_starred = public_entry_state.is_starred OR EXCLUDED.is_starred,
             updated_at = now()`,
          [accountId, feedId, JSON.stringify(feed.states.map((s) => ({ item_id: s.itemId, is_read: s.read, is_starred: s.starred })))],
        );
        await client.query(
          `INSERT INTO public_feed_jobs (feed_id) VALUES ($1)
           ON CONFLICT (feed_id) DO NOTHING`,
          [feedId],
        );
        result.push({ feedId, url: feed.url });
      }
      return result;
    }, { accountId });
    return json({ feeds: imported }, 201);
  } catch (error) {
    if (error?.message === "PRIVATE_FEED_REQUIRED")
      return json({ error: "Add personal feed links individually as private feeds." }, 400);
    if (error?.message === "INVALID_FEED_URL" || error?.message === "INVALID_FEED_SELECTION")
      return json({ error: error.message }, 400);
    if (error?.message === "FEED_LIMIT_REACHED") return json({ error: error.message }, 409);
    return errorResponse(error);
  }
}
