import { requireClerkAccount } from "../../../../../lib/server/auth.js";
import { transaction } from "../../../../../lib/server/db.js";
import { activeSelection } from "../../../../../lib/server/active-feeds.js";
import { json, readJson, errorResponse } from "../../../../../lib/server/http.js";

async function selection(request) {
  try {
    const { accountId, feedLimit } = await requireClerkAccount({ entitlement: true });
    const body = request.method === "POST" ? await readJson(request) : null;
    if (request.method === "POST" && body?.expectedAccountId !== accountId)
      return json({ error: "ACCOUNT_CHANGED" }, 409);
    const ids = request.method === "POST" ? body.ids ?? null : undefined;
    return json(await transaction(client => activeSelection(client, accountId, feedLimit, ids), { accountId }));
  } catch (error) { return errorResponse(error); }
}
export const GET = selection;
export const POST = selection;
