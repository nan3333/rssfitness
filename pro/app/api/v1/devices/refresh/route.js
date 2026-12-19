import { createHash, randomBytes } from "node:crypto";
import { HttpError } from "../../../../../lib/server/auth.js";
import { transaction } from "../../../../../lib/server/db.js";
import { errorResponse, json, readJson } from "../../../../../lib/server/http.js";

const digest = (value) => createHash("sha256").update(value).digest();

export async function POST(request) {
  try {
    const body = await readJson(request, 2_000);
    const refreshToken = body?.refreshToken;
    if (typeof refreshToken !== "string" || !/^[A-Za-z0-9_-]{60,80}$/.test(refreshToken))
      return json({ error: "DEVICE_SESSION_INVALID" }, 401);
    const oldHash = digest(refreshToken);
    const nextAccess = randomBytes(32).toString("base64url");
    const nextRefresh = randomBytes(48).toString("base64url");
    const result = await transaction(async (client) => {
      await client.query("SELECT set_config('app.refresh_hash', $1, true)", [oldHash.toString("hex")]);
      const found = await client.query(
        `SELECT account_id, id FROM devices WHERE refresh_token_hash = $1
           AND refresh_expires_at > now() AND revoked_at IS NULL FOR UPDATE`,
        [oldHash],
      );
      const row = found.rows[0];
      if (!row) throw new HttpError(401, "DEVICE_SESSION_INVALID");
      await client.query("SELECT set_config('app.account_id', $1, true)", [row.account_id]);
      const account = await client.query("SELECT 1 FROM accounts WHERE id=$1 AND deleted_at IS NULL", [row.account_id]);
      if (!account.rows.length) throw new HttpError(401, "DEVICE_SESSION_INVALID");
      await client.query(
        `UPDATE devices SET refresh_token_hash = $3,
           refresh_expires_at = now() + interval '30 days', last_seen_at = now()
         WHERE account_id = $1 AND id = $2`,
        [row.account_id, row.id, digest(nextRefresh)],
      );
      await client.query(
        "UPDATE device_access_tokens SET revoked_at = now() WHERE account_id = $1 AND device_id = $2 AND revoked_at IS NULL",
        [row.account_id, row.id],
      );
      await client.query(
        `INSERT INTO device_access_tokens (token_hash, account_id, device_id, expires_at)
         VALUES ($1, $2, $3, now() + interval '15 minutes')`,
        [digest(nextAccess), row.account_id, row.id],
      );
      return { accountId: row.account_id, deviceId: row.id };
    });
    return json({
      ...result,
      accessToken: nextAccess,
      refreshToken: nextRefresh,
      accessExpiresIn: 900,
      refreshExpiresIn: 60 * 60 * 24 * 30,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
