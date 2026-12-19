import { pairingRequest } from "../../../../../lib/server/pairing.js";
import { requireClerkAccount } from "../../../../../lib/server/auth.js";
import { transaction } from "../../../../../lib/server/db.js";
import { errorResponse, json } from "../../../../../lib/server/http.js";

export async function POST(request) {
  try {
    const { accountId, subject } = await requireClerkAccount({ entitlement: true });
    const hash = await pairingRequest(request, subject, true);
    const approved = await transaction(async (client) => {
      const result = await client.query(
        `UPDATE device_authorization_requests
         SET approved_account_id = $2, approved_at = now()
         WHERE user_code_hash = $1 AND expires_at > now()
           AND consumed_at IS NULL AND approved_at IS NULL
         RETURNING platform`,
        [hash, accountId],
      );
      return result.rows[0] || null;
    }, { accountId });
    if (!approved) return json({ error: "INVALID_OR_EXPIRED_CODE" }, 400);
    return json({ approved: true, platform: approved.platform });
  } catch (error) {
    return errorResponse(error);
  }
}
