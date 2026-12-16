import { createHash } from "node:crypto";
import { requireClerkAccount } from "../../../../../lib/server/auth.js";
import { transaction } from "../../../../../lib/server/db.js";
import { errorResponse, json, readJson } from "../../../../../lib/server/http.js";

export async function POST(request) {
  try {
    const { accountId } = await requireClerkAccount({ entitlement: true });
    const body = await readJson(request, 2_000);
    const code = typeof body?.userCode === "string" ? body.userCode.toUpperCase().replace(/[^A-Z0-9]/g, "") : "";
    if (!/^[A-Z2-9]{10}$/.test(code)) return json({ error: "INVALID_OR_EXPIRED_CODE" }, 400);
    const hash = createHash("sha256").update(code.slice(0, 5) + "-" + code.slice(5)).digest();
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
