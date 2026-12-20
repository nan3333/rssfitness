import { tiers } from "../plans.js";
import { membership } from "./membership.js";
import { isEntitled } from "./entitlements.js";
import { auth } from "@clerk/nextjs/server";
import { createHash, randomUUID } from "node:crypto";
import { transaction } from "./db.js";

import { HttpError } from "./http.js";
export { HttpError };

export async function clerkSubject() {
  if (!process.env.CLERK_SECRET_KEY || !process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY)
    throw new HttpError(503, "AUTH_NOT_CONFIGURED");
  const session = await auth();
  if (!session.isAuthenticated || !session.userId) throw new HttpError(401, "SIGN_IN_REQUIRED");
  return session.userId;
}

export async function resolveAccount(subject) {
  return transaction(
    async (client) => {
      // Serialize first use and erasure for this identity, including a stale
      // Clerk session that reaches the app after its account was removed.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [subject]);
      const removed = await client.query(
        "SELECT 1 FROM erasure_receipts WHERE subject_digest = $1", [digest(subject)],
      );
      if (removed.rows.length) throw new HttpError(401, "ACCOUNT_UNAVAILABLE");
      const found = await client.query(
        "SELECT account_id FROM identity_links WHERE provider = 'clerk' AND subject = $1 LIMIT 1",
        [subject],
      );
      const accountId = found.rows[0]?.account_id ?? randomUUID();
      await client.query("SELECT set_config('app.account_id', $1, true)", [accountId]);
      if (found.rows[0]) {
        // A web visit counts even if the subscription is no longer active.
        const active = await client.query(
          "UPDATE accounts SET last_interaction_at=clock_timestamp() WHERE id=$1 AND deleted_at IS NULL RETURNING id",
          [accountId],
        );
        if (!active.rows.length) throw new HttpError(401, "ACCOUNT_UNAVAILABLE");
        return accountId;
      }
      await client.query("INSERT INTO accounts (id) VALUES ($1)", [accountId]);
      await client.query(
        "INSERT INTO identity_links (provider, subject, account_id) VALUES ('clerk', $1, $2)",
        [subject, accountId],
      );
      await client.query("INSERT INTO entitlements (account_id) VALUES ($1)", [accountId]);
      return accountId;
    },
    { identitySubject: subject },
  );
}

async function requireFeedLimit(accountId) {
  const row = await membership(accountId);
  if (!isEntitled(row)) throw new HttpError(402, "PRO_ENTITLEMENT_REQUIRED");
  return tiers[row.tier].feedLimit;
}

export async function requireClerkAccount({ entitlement = false } = {}) {
  const subject = await clerkSubject();
  const accountId = await resolveAccount(subject);
  return { accountId, subject, feedLimit: entitlement ? await requireFeedLimit(accountId) : undefined };
}

export async function requireDeviceAccount(request, { entitlement = false } = {}) {
  const token = /^Bearer ([A-Za-z0-9_-]{32,})$/.exec(request.headers.get("authorization") || "")?.[1];
  if (!token) throw new HttpError(401, "DEVICE_SESSION_REQUIRED");
  const tokenHash = createHash("sha256").update(token).digest();
  const found = await transaction(async (client) => {
    await client.query("SELECT set_config('app.access_token_hash', $1, true)", [tokenHash.toString("hex")]);
    const result = await client.query(
      `SELECT account_id, device_id FROM device_access_tokens
       WHERE token_hash = $1 AND expires_at > now() AND revoked_at IS NULL LIMIT 1`, [tokenHash],
    );
    const row = result.rows[0];
    if (!row) return null;
    await client.query("SELECT set_config('app.account_id', $1, true)", [row.account_id]);
    const device = await client.query(
      `SELECT 1 FROM devices d JOIN accounts a ON a.id=d.account_id
       WHERE d.account_id=$1 AND d.id=$2 AND d.revoked_at IS NULL AND a.deleted_at IS NULL LIMIT 1`,
      [row.account_id, row.device_id],
    );
    if (!device.rows.length) return null;
    // Background library reads, profile pulls and token rotation are not
    // evidence of use. Count an explicit device edit even when it hits 402.
    if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method)) {
      const updated = await client.query(
        "UPDATE accounts SET last_interaction_at=clock_timestamp() WHERE id=$1 AND deleted_at IS NULL RETURNING id",
        [row.account_id],
      );
      if (!updated.rows.length) return null;
    }
    return row;
  });
  if (!found) throw new HttpError(401, "DEVICE_SESSION_INVALID");
  const { account_id: accountId, device_id: deviceId } = found;
  return { accountId, deviceId, feedLimit: entitlement ? await requireFeedLimit(accountId) : undefined };
}

export async function requireAccount(request, options = {}) {
  if (/^Bearer\s/i.test(request.headers.get("authorization") || ""))
    return requireDeviceAccount(request, options);
  return requireClerkAccount(options);
}

export function digest(value) {
  return createHash("sha256").update(value).digest();
}
