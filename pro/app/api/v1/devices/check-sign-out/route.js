import { auth } from "@clerk/nextjs/server";
import { requireClerkAccount } from "../../../../../lib/server/auth.js";
import { transaction } from "../../../../../lib/server/db.js";
import { errorResponse, json, readJson } from "../../../../../lib/server/http.js";

export async function POST(request) {
  try {
    const { deviceId, sessionId } = await readJson(request, 2000);
    if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(deviceId))
      return json({ error: "INVALID_DEVICE" }, 400);
    const session = await auth();
    if (!session.isAuthenticated || session.sessionId !== sessionId)
      return json({ error: "SESSION_CHANGED" }, 401);
    const { accountId } = await requireClerkAccount();
    // A URL alone must never log out an unrelated or newly connected account.
    const result = await transaction(client => client.query(
      `SELECT 1 FROM devices
       WHERE account_id = $1 AND id = $2 AND platform <> 'web-reader'
         AND revoked_at BETWEEN now() - interval '2 minutes' AND now()`,
      [accountId, deviceId],
    ), { accountId });
    return json({ matches: result.rowCount === 1 });
  } catch (error) {
    return errorResponse(error);
  }
}
