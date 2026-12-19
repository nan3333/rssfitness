import { lockState } from "../../../../../../lib/server/state-locks.js";
import { HttpError, requireAccount } from "../../../../../../lib/server/auth.js";
import { transaction } from "../../../../../../lib/server/db.js";
import { errorResponse, json, readJson } from "../../../../../../lib/server/http.js";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function DELETE(request, { params }) {
  try {
    const { accountId } = await requireAccount(request);
    const { id } = await params;
    if (!uuid.test(id)) return json({ error: "INVALID_FEED_ID" }, 400);
    await transaction(async (client) => {
      await lockState(client, accountId);
      const result = await client.query(
        `UPDATE public_feed_memberships SET removed_at = now()
         WHERE account_id = $1 AND feed_id = $2 AND removed_at IS NULL RETURNING feed_id`,
        [accountId, id],
      );
      if (!result.rowCount) throw new HttpError(404, "FEED_NOT_FOUND");
      await client.query("DELETE FROM public_entry_state WHERE account_id = $1 AND feed_id = $2", [accountId, id]);
      const remaining = await client.query(
        "SELECT active_count FROM public_feed_active_counts WHERE feed_id = $1", [id],
      );
      if (!Number(remaining.rows[0]?.active_count))
        await client.query("DELETE FROM public_feed_jobs WHERE feed_id = $1", [id]);
    }, { accountId });
    return json({ removed: true });
  } catch (error) { return errorResponse(error); }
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
        `UPDATE public_feed_memberships SET display_title=$3, folder_id=$4
         WHERE account_id=$1 AND feed_id=$2 AND removed_at IS NULL RETURNING feed_id`,
        [accountId, id, body.title.trim(), folderId]);
      if (!updated.rowCount) throw new HttpError(404, "FEED_NOT_FOUND");
    }, { accountId });
    return json({ updated: true });
  } catch (error) { return errorResponse(error); }
}
