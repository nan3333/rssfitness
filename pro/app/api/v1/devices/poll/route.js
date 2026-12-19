import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { transaction } from "../../../../../lib/server/db.js";
import { errorResponse, json, readJson } from "../../../../../lib/server/http.js";

const accessSeconds = 900;
const refreshSeconds = 60 * 60 * 24 * 30;
const digest = (value) => createHash("sha256").update(value).digest();

export async function POST(request) {
  try {
    const body = await readJson(request, 2_000);
    const deviceCode = body?.deviceCode;
    const verifier = body?.verifier;
    if (typeof deviceCode !== "string" || !/^[A-Za-z0-9_-]{40,50}$/.test(deviceCode) ||
        typeof verifier !== "string" || !/^[A-Za-z0-9_-]{43,128}$/.test(verifier))
      return json({ error: "INVALID_DEVICE_AUTHORIZATION" }, 400);
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const codeHash = digest(deviceCode);
    const result = await transaction(async (client) => {
      const found = await client.query(
        `SELECT pkce_challenge, approved_account_id, expires_at, consumed_at, platform
         FROM device_authorization_requests WHERE device_code_hash = $1 FOR UPDATE`,
        [codeHash],
      );
      const row = found.rows[0];
      if (!row || row.expires_at <= new Date() || row.consumed_at)
        return { error: "INVALID_DEVICE_AUTHORIZATION" };
      const expected = Buffer.from(row.pkce_challenge);
      const actual = Buffer.from(challenge);
      if (expected.length !== actual.length || !timingSafeEqual(expected, actual))
        return { error: "INVALID_DEVICE_AUTHORIZATION" };
      if (!row.approved_account_id) return { pending: true };

      await client.query("SELECT set_config('app.account_id', $1, true)", [row.approved_account_id]);
      const account = await client.query("SELECT 1 FROM accounts WHERE id=$1 AND deleted_at IS NULL", [row.approved_account_id]);
      if (!account.rows.length) return { error: "INVALID_DEVICE_AUTHORIZATION" };
      const device = await client.query(
        `INSERT INTO devices (account_id, label, platform)
         VALUES ($1, $2, $3) RETURNING id`,
        [row.approved_account_id, "RSS fitness extension", row.platform],
      );
      const deviceId = device.rows[0].id;
      const accessToken = randomBytes(32).toString("base64url");
      const refreshToken = randomBytes(48).toString("base64url");
      await client.query(
        `UPDATE devices SET refresh_token_hash = $3,
           refresh_expires_at = now() + interval '30 days', last_seen_at = now()
         WHERE account_id = $1 AND id = $2`,
        [row.approved_account_id, deviceId, digest(refreshToken)],
      );
      await client.query(
        `INSERT INTO device_access_tokens (token_hash, account_id, device_id, expires_at)
         VALUES ($1, $2, $3, now() + interval '15 minutes')`,
        [digest(accessToken), row.approved_account_id, deviceId],
      );
      await client.query("UPDATE device_authorization_requests SET consumed_at = now() WHERE device_code_hash = $1", [codeHash]);
      return { accessToken, refreshToken, deviceId, accountId: row.approved_account_id };
    });
    if (result.error) return json({ error: result.error }, 400);
    if (result.pending) return json({ status: "authorization_pending" }, 202);
    return json({
      status: "authorized",
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      deviceId: result.deviceId,
      accountId: result.accountId,
      accessExpiresIn: accessSeconds,
      refreshExpiresIn: refreshSeconds,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
