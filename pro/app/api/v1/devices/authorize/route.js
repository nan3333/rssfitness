import { createHash, randomBytes } from "node:crypto";
import { transaction } from "../../../../../lib/server/db.js";
import {
  errorResponse,
  json,
  readJson,
} from "../../../../../lib/server/http.js";

const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function userCode() {
  const bytes = randomBytes(10);
  return Array.from(bytes, (value) => alphabet[value & 31])
    .join("")
    .replace(/(.{5})/, "$1-");
}

export async function POST(request) {
  try {
    const body = await readJson(request, 2_000);
    const challenge = body?.pkceChallenge;
    const platform = body?.platform;
    if (typeof challenge !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(challenge))
      return json({ error: "INVALID_PKCE_CHALLENGE" }, 400);
    if (!new Set(["chrome", "edge", "firefox", "safari"]).has(platform))
      return json({ error: "INVALID_PLATFORM" }, 400);
    const deviceCode = randomBytes(32).toString("base64url");
    const code = userCode();
    const expiresIn = 600;
    const enrolled = await transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(19276524)");
      await client.query(
        "DELETE FROM device_authorization_requests WHERE expires_at < now()",
      );
      const outstanding = await client.query(
        "SELECT count(*)::int AS n FROM device_authorization_requests WHERE consumed_at IS NULL",
      );
      if (outstanding.rows[0].n >= 1000) return false;
      await client.query(
        `INSERT INTO device_authorization_requests
         (device_code_hash, user_code_hash, pkce_challenge, platform, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '10 minutes')`,
        [
          createHash("sha256").update(deviceCode).digest(),
          createHash("sha256").update(code).digest(),
          challenge,
          platform,
        ],
      );
      return true;
    });
    if (!enrolled)
      return json(
        { error: "Too many pending sign-ins. Try again in a few minutes." },
        429,
      );
    return json({
      deviceCode,
      userCode: code,
      verificationUrl: `${new URL(process.env.PUBLIC_APP_URL || request.url).origin}/pro`,
      expiresIn,
      pollInterval: 3,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
