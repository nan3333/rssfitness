import { lockState } from "../../../../../../lib/server/state-locks.js";
import { privateFeedFilter } from "../../../../../../lib/server/private-secrets.js";
import { replacePrivateCredentials } from "../../../../../../lib/server/replace-private-credentials.js";
import { scheduleCollection } from "../../../../../../lib/server/collection.js";
import { requireAccount } from "../../../../../../lib/server/auth.js";
import { transaction } from "../../../../../../lib/server/db.js";
import { errorResponse, json, readJson } from "../../../../../../lib/server/http.js";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function PUT(request, { params }) {
  try {
    const actor = await requireAccount(request, { entitlement: true });
    const { id } = await params;
    if (!uuid.test(id)) return json({ error: "INVALID_FEED_ID" }, 400);
    const body = await readJson(request, 24_000);
    const feedId = id.toLowerCase();
    if (await replacePrivateCredentials(actor, feedId, body))
      scheduleCollection(actor.accountId, [feedId]);
    return json({ id: feedId, updated: true });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request, { params }) {
  try {
    const { accountId } = await requireAccount(request);
    const { id } = await params;
    if (!uuid.test(id)) return json({ error: "INVALID_FEED_ID" }, 400);
    const deleted = await transaction(async (client) => {
      await lockState(client, accountId, { privateFeed: true });
      const result = await client.query(
        `DELETE FROM private_feeds WHERE account_id = $1 AND id = $2 AND ${privateFeedFilter()} RETURNING id`,
        [accountId, id],
      );
      return result.rowCount > 0;
    }, { accountId });
    return deleted ? json({ deleted: true }) : json({ error: "FEED_NOT_FOUND" }, 404);
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(request, { params }) {
  try {
    const { accountId } = await requireAccount(request, { entitlement: true });
    const { id } = await params;
    if (!uuid.test(id)) return json({ error: "INVALID_FEED_ID" }, 400);
    const body = await readJson(request, 4_000);
    if (typeof body?.title !== "string" || body.title.length > 200 ||
        typeof body?.folder !== "string" || body.folder.length > 100)
      return json({ error: "INVALID_FEED_SETTINGS" }, 400);
    await transaction(async (client) => {
      let folderId = null;
      if (body.folder.trim()) {
        const folder = await client.query(
          `INSERT INTO folders (account_id, name) VALUES ($1, $2)
           ON CONFLICT (account_id, name) DO UPDATE SET name=EXCLUDED.name RETURNING id`,
          [accountId, body.folder.trim()]);
        folderId = folder.rows[0].id;
      }
      const updated = await client.query(
        `UPDATE private_feeds SET display_title=$3, folder_id=$4
         WHERE account_id=$1 AND id=$2 AND removed_at IS NULL AND ${privateFeedFilter()} RETURNING id`,
        [accountId, id, body.title.trim(), folderId]);
      if (!updated.rowCount) throw new Error("FEED_NOT_FOUND");
    }, { accountId });
    return json({ updated: true });
  } catch (error) {
    if (error?.message === "FEED_NOT_FOUND") return json({ error: error.message }, 404);
    return errorResponse(error);
  }
}
