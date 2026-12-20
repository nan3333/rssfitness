import { requireAccount } from "../../../../lib/server/auth.js";
import { transaction } from "../../../../lib/server/db.js";
import { errorResponse, json } from "../../../../lib/server/http.js";

export async function GET(request) {
  try {
    const { accountId } = await requireAccount(request, { entitlement: true });
    const url = new URL(request.url);
    const raw = url.searchParams.get("after") || "0";
    const after = /^\d{1,20}$/.test(raw) && BigInt(raw) <= 9223372036854775807n ? raw : null;
    if (after === null) return json({ error: "INVALID_CURSOR" }, 400);
    const rows = await transaction(
      (client) => client.query(
        `SELECT account_sequence, device_id, operation_id, device_sequence,
                operation, accepted_at
         FROM sync_operations
         WHERE account_id = $1 AND account_sequence > $2::bigint
         ORDER BY account_sequence LIMIT 250`,
        [accountId, after],
      ),
      { accountId },
    );
    return json({ changes: rows.rows, cursor: rows.rows.at(-1)?.account_sequence || after });
  } catch (error) {
    return errorResponse(error);
  }
}
