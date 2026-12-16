import { requireClerkAccount } from "../../../../../lib/server/auth.js";
import { transaction } from "../../../../../lib/server/db.js";
import { errorResponse, json } from "../../../../../lib/server/http.js";

export async function POST() {
  try {
    const { accountId } = await requireClerkAccount();
    const revoked = await transaction(async (client) => {
      await client.query(
        `UPDATE device_authorization_requests
         SET approved_account_id = NULL, approved_at = NULL, consumed_at = now()
         WHERE approved_account_id = $1 AND consumed_at IS NULL`,
        [accountId],
      );
      const devices = await client.query(
        `UPDATE devices SET revoked_at = now(), refresh_token_hash = NULL
         WHERE account_id = $1 AND platform <> 'web-reader' AND revoked_at IS NULL
         RETURNING id`,
        [accountId],
      );
      await client.query(
        `UPDATE device_access_tokens SET revoked_at = now()
         WHERE account_id = $1 AND revoked_at IS NULL
           AND device_id IN (
             SELECT id FROM devices WHERE account_id = $1 AND platform <> 'web-reader'
           )`,
        [accountId],
      );
      return devices.rowCount;
    }, { accountId });
    return json({ revokedDevices: revoked });
  } catch (error) {
    return errorResponse(error);
  }
}
