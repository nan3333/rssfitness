import { requireClerkAccount } from "../../../../../lib/server/auth.js";
import { transaction } from "../../../../../lib/server/db.js";
import { errorResponse, json } from "../../../../../lib/server/http.js";
import { pairingRequest } from "../../../../../lib/server/pairing.js";

// A link may be opened by anyone. Looking it up must never grant access.
export async function POST(request) {
  try {
    const { accountId, subject } = await requireClerkAccount({ entitlement: true });
    const hash = await pairingRequest(request, subject);
    const { rows } = await transaction((client) => client.query(
      `SELECT platform, expires_at FROM device_authorization_requests
       WHERE user_code_hash = $1 AND expires_at > now()
         AND consumed_at IS NULL AND approved_at IS NULL`,
      [hash],
    ), { accountId });
    if (!rows.length) return json({ error: "INVALID_OR_EXPIRED_CODE" }, 400);
    return json({ platform: rows[0].platform, expiresAt: rows[0].expires_at });
  } catch (error) {
    return errorResponse(error);
  }
}
