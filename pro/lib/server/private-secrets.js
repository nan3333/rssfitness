import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

import { validatePrivateFeedUrl, validateFeedAuth } from "./feed-auth.js";

const localId = "localhost-aes-gcm-v1";
const unavailable = () => new Error("PRIVATE_FEED_ENCRYPTION_UNAVAILABLE");

// The original database column name is retained so no schema rewrite is needed.
export function feedScope(env = process.env) {
  if (env.STAGING_JOBS === "1") {
    if (!/^rk_test_/.test(env.STRIPE_SECRET_KEY || "")) throw unavailable();
    return "preview";
  }
  if (env.VERCEL_ENV === "preview") return "preview";
  if (env.VERCEL_ENV === "production" || env.NODE_ENV === "production") return "production";
  return "local";
}

// Only fixed SQL literals can reach a query. The same test DB can contain
// localhost and preview feeds, but each environment owns its own keys.
export function privateFeedFilter() {
  switch (feedScope()) {
    case "local": return "kms_key_id = 'localhost-aes-gcm-v1'";
    case "preview": return "kms_key_id LIKE 'preview:%'";
    default: return "kms_key_id LIKE 'production:%'";
  }
}

export function feedKeyring(env = process.env) {
  const scope = feedScope(env);
  if (scope === "local") {
    if (env.PUBLIC_APP_URL !== "http://localhost:3000" ||
        !/^[a-f0-9]{64}$/.test(env.LOCAL_FEED_KEY || "")) throw unavailable();
    return { current: localId, keys: new Map([[localId, env.LOCAL_FEED_KEY]]) };
  }
  let config;
  try { config = JSON.parse(env.FEED_KEYRING); } catch { throw unavailable(); }
  if (!config?.keys || typeof config.current !== "string" || env.LOCAL_FEED_KEY)
    throw unavailable();
  const keys = new Map();
  for (const [version, value] of Object.entries(config.keys)) {
    if (!/^v[1-9][0-9]*$/.test(version) || typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value))
      throw unavailable();
    keys.set(scope + ":" + version, value);
  }
  const current = scope + ":" + config.current;
  if (!keys.has(current)) throw unavailable();
  return { current, keys };
}

function seal(key, value, aad) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(aad));
  const encrypted = Buffer.concat([
    cipher.update(value, "utf8"),
    cipher.final(),
  ]);
  return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
}
function open(key, blob, aad) {
  const nonce = blob.subarray(0, 12);
  const tag = blob.subarray(12, 28);
  const encrypted = blob.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString(
    "utf8",
  );
}

function wrappingKey(ring, id) {
  const value = ring.keys.get(id);
  if (!value) throw unavailable();
  return Buffer.from(value, "hex");
}

function wrap(ring, key, context) {
  const master = wrappingKey(ring, ring.current);
  try {
    return { keyId: ring.current, wrappedKey: seal(master, key.toString("base64"), context) };
  } finally {
    master.fill(0);
  }
}

export async function encryptPrivateValues(accountId, feedId, url, auth) {
  const ring = feedKeyring();
  const address = validatePrivateFeedUrl(url).href;
  const bearer = validateFeedAuth(auth);
  const key = randomBytes(32);
  const prefix = accountId + ":" + feedId;
  try {
    return {
      encryptedUrl: seal(key, address, prefix + ":url:v1"),
      encryptedAuth: bearer ? seal(key, JSON.stringify(bearer), prefix + ":auth:v1") : null,
      ...wrap(ring, key, prefix + ":key:v1"),
    };
  } finally {
    key.fill(0);
  }
}

export async function decryptPrivateValues(accountId, feedId, row) {
  const ring = feedKeyring();
  const prefix = accountId + ":" + feedId;
  const master = wrappingKey(ring, row.kms_key_id);
  let key;
  try {
    key = Buffer.from(open(master, row.wrapped_data_key, prefix + ":key:v1"), "base64");
    const url = validatePrivateFeedUrl(open(key, row.encrypted_url, prefix + ":url:v1")).href;
    const auth = row.encrypted_auth
      ? validateFeedAuth(JSON.parse(open(key, row.encrypted_auth, prefix + ":auth:v1")))
      : null;
    const values = { url, auth };
    if (ring.current !== row.kms_key_id)
      values.rotation = wrap(ring, key, prefix + ":key:v1");
    return values;
  } finally {
    master.fill(0);
    key?.fill(0);
  }
}
