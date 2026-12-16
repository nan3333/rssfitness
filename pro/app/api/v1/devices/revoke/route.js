import { requireDeviceAccount } from "../../../../../lib/server/auth.js";
import { transaction } from "../../../../../lib/server/db.js";
import { errorResponse, json, readJson } from "../../../../../lib/server/http.js";

export async function POST(request) {
  try {
    const identity = await requireDeviceAccount(request);
    const body = await readJson(request, 2_000);
    if (body?.deviceId !== identity.deviceId) return json({ error: "DEVICE_SESSION_MISMATCH" }, 403);
    await transaction(async (client) => {
      await client.query(
        `UPDATE devices SET revoked_at = now(), refresh_token_hash = NULL,
          refresh_expires_at = NULL WHERE account_id = $1 AND id = $2`,
        [identity.accountId, identity.deviceId],
      );
      await client.query(
        `UPDATE device_access_tokens SET revoked_at = now()
         WHERE account_id = $1 AND device_id = $2 AND revoked_at IS NULL`,
        [identity.accountId, identity.deviceId],
      );
    }, { accountId: identity.accountId });
    return json({ revoked: true });
  } catch (error) {
    return errorResponse(error);
  }
}
