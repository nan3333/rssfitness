import { transaction } from "./db.js";
import { isEntitled } from "./entitlements.js";
import { validateFeedAuth, validatePrivateFeedUrl } from "./feed-auth.js";
import { HttpError } from "./http.js";
import { enrollmentKeys, privateContentFilter } from "./private-content.js";
import { decryptPrivateValues, encryptPrivateValues, privateFeedFilter } from "./private-secrets.js";
import { fetchAndParseFeed } from "./safe-feed-fetch.js";
import { lockState } from "./state-locks.js";

// Recheck the tenant, plan, duplicate and connection after the network
// round trip. Creation and removal take the same account lock.
async function connection(client, { accountId, deviceId }, id, keys) {
  const { rows: [feed] } = await client.query(
    `SELECT f.id, f.encrypted_url, f.encrypted_auth, f.wrapped_data_key, f.kms_key_id,
         f.enrollment_key=ANY($3::bytea[]) AS identical, e.status, e.current_period_end,
         f.id IN (SELECT public.active_feed_ids($1)) AS active
       FROM private_feeds f JOIN entitlements e ON e.account_id=f.account_id
       WHERE f.account_id=$1 AND f.id=$2 AND f.removed_at IS NULL AND ${privateFeedFilter()}`,
    [accountId, id, keys]);
  if (!feed) throw new HttpError(404, "FEED_NOT_FOUND");
  if (!isEntitled(feed)) throw new HttpError(402, "PRO_ENTITLEMENT_REQUIRED");
  if (!feed.active) throw new HttpError(409, "PRIVATE_FEED_PAUSED");
  if (deviceId && !(await client.query(
    "SELECT 1 FROM devices WHERE account_id=$1 AND id=$2 AND revoked_at IS NULL",
    [accountId, deviceId])).rowCount) throw new HttpError(401, "DEVICE_SESSION_INVALID");
  if (feed.identical) return feed;
  // A legacy source might still be waiting for its enrollment backfill.
  // Compare only those unindexed candidates in memory. Never rewrite a peer.
  const { rows: candidates } = await client.query(
    `SELECT id, enrollment_key, encrypted_url, encrypted_auth, wrapped_data_key, kms_key_id
       FROM private_feeds WHERE account_id=$1 AND id<>$2 AND removed_at IS NULL
       AND ${privateFeedFilter()} AND (enrollment_key IS NULL OR enrollment_key=ANY($3::bytea[]))`,
    [accountId, id, keys]);
  for (const row of candidates) {
    if (!row.enrollment_key) {
      const peer = await decryptPrivateValues(accountId, row.id, row);
      if (!enrollmentKeys(accountId, peer.url, peer.auth)[0].equals(keys[0])) continue;
    }
    throw new HttpError(409, "PRIVATE_FEED_DUPLICATE");
  }
  return feed;
}

export async function replacePrivateCredentials(actor, id, body) {
  const { accountId } = actor;
  if (body?.expectedAccountId !== accountId) throw new HttpError(409, "ACCOUNT_CHANGED");
  if (typeof body.url !== "string" || body.url.length > 4096) throw new HttpError(400, "INVALID_FEED_URL");
  if (Object.keys(body).some(k => !["expectedAccountId", "url", "auth"].includes(k)))
    throw new HttpError(400, "INVALID_FEED_AUTH");
  let url, auth;
  try {
    url = validatePrivateFeedUrl(body.url);
    auth = validateFeedAuth(body.auth);
  } catch (error) {
    throw new HttpError(400, error.message);
  }
  const keys = enrollmentKeys(accountId, url.href, auth);
  const before = await transaction(client => connection(client, actor, id, keys), { accountId });
  if (before.identical) return false;
  const old = await decryptPrivateValues(accountId, id, before);
  if (url.origin !== new URL(old.url).origin) throw new HttpError(400, "PRIVATE_FEED_ORIGIN_CHANGED");

  // Never forward the prior bearer. A new link alone explicitly replaces
  // both values. Check the publisher without holding any database locks.
  try {
    const data = await fetchAndParseFeed(url.href, auth);
    if (data.notModified) throw Error("NO_DOCUMENT");
    // Reject a publisher still serving links with the retired credential.
    const previous = privateContentFilter([old.url], old.auth);
    if ([data.title, data.etag, data.lastModified].some(value => previous.clean(value) !== value) ||
        data.items.some(item => [item.title, item.link, item.body, item.markup, ...item.images]
          .some(value => previous.clean(value) !== value)))
      throw Error("UNSAFE_DOCUMENT");
  } catch (error) {
    if (error.message === "FEED_DESTINATION_BLOCKED") throw new HttpError(400, "FEED_DESTINATION_BLOCKED");
    throw new HttpError(422, "PRIVATE_FEED_CHECK_FAILED");
  }
  const encrypted = await encryptPrivateValues(accountId, id, url.href, auth);
  return transaction(async client => {
    await lockState(client, accountId, { privateFeed: true });
    const current = await connection(client, actor, id, keys);
    if (current.identical) return false;
    // The encrypted URL is randomized even for a bearer-only change.
    // A keyring rewrap leaves it unchanged.
    const changed = await client.query(
      `UPDATE private_feeds SET encrypted_url=$4, encrypted_auth=$5, wrapped_data_key=$6,
         kms_key_id=$7, enrollment_key=$8, etag=NULL, last_modified=NULL,
         failures=0, last_error_code=NULL, next_check_at=now(), revision=revision+1
       WHERE account_id=$1 AND id=$2 AND encrypted_url=$3 AND removed_at IS NULL AND ${privateFeedFilter()}`,
      [accountId, id, before.encrypted_url, encrypted.encryptedUrl, encrypted.encryptedAuth,
        encrypted.wrappedKey, encrypted.keyId, keys[0]]);
    if (!changed.rowCount) throw new HttpError(409, "SUBSCRIPTION_CHANGED");
    await client.query(
      `INSERT INTO private_feed_jobs(account_id,feed_id,available_at) VALUES ($1,$2,now())
       ON CONFLICT (account_id,feed_id) DO UPDATE SET available_at=now(), lease_until=NULL, attempts=0`,
      [accountId, id]);
    return true;
  }, { accountId });
}
