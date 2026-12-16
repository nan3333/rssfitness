import test from "node:test";
import { randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import {
  encryptPrivateValues,
  decryptPrivateValues,
} from "../lib/server/private-secrets.js";

test("local wrapping key is bound to account, feed and development environment", async () => {
  delete process.env.VERCEL_ENV;
  process.env.NODE_ENV = "development";
  process.env.PUBLIC_APP_URL = "http://localhost:3000";
  process.env.LOCAL_FEED_KEY = randomBytes(32).toString("hex");
  const url = "https://example.test/feed?auth=sample";
  const auth = { type: "bearer", token: "test" };
  const e = await encryptPrivateValues("one", "feed", url, auth);
  const row = {
    kms_key_id: e.keyId,
    encrypted_url: e.encryptedUrl,
    encrypted_auth: e.encryptedAuth,
    wrapped_data_key: e.wrappedKey,
  };
  assert.deepEqual(await decryptPrivateValues("one", "feed", row), {
    url,
    auth,
  });
  await assert.rejects(decryptPrivateValues("two", "feed", row));
  await assert.rejects(decryptPrivateValues("one", "different", row));
  process.env.NODE_ENV = "production";
  await assert.rejects(
    decryptPrivateValues("one", "feed", row),
    /ENCRYPTION_UNAVAILABLE/,
  );
  await assert.rejects(
    encryptPrivateValues("one", "feed", url, auth),
    /ENCRYPTION_UNAVAILABLE/,
  );
});

test("preview keys rotate without changing ciphertext and reject other scopes", async () => {
  delete process.env.LOCAL_FEED_KEY;
  process.env.VERCEL_ENV = "preview";
  const keys = { v1: randomBytes(32).toString("hex"), v2: randomBytes(32).toString("hex") };
  process.env.FEED_KEYRING = JSON.stringify({ current: "v1", keys });
  const url = "https://example.test/feed?token=fixture";
  const e = await encryptPrivateValues("a", "f", url, null);
  const row = { kms_key_id: e.keyId, encrypted_url: e.encryptedUrl, wrapped_data_key: e.wrappedKey };
  assert.equal(e.keyId, "preview:v1");
  process.env.FEED_KEYRING = JSON.stringify({ current: "v2", keys });
  const { rotation } = await decryptPrivateValues("a", "f", row);
  assert.equal(rotation.keyId, "preview:v2");
  process.env.FEED_KEYRING = JSON.stringify({ current: "v2", keys: { v2: keys.v2 } });
  await assert.rejects(decryptPrivateValues("a", "f", row));
  row.kms_key_id = rotation.keyId;
  row.wrapped_data_key = rotation.wrappedKey;
  assert.equal((await decryptPrivateValues("a", "f", row)).url, url);
  for (const raw of ["https://user:pass@example.test/feed", "https://example.test/feed?Password=x"])
    await assert.rejects(encryptPrivateValues("a", "f", raw, null), /INVALID_FEED_AUTH/);
  for (const auth of [{type:"basic"}, {type:"bearer", token:"bad\nvalue"}, {type:"bearer", token:"ok",password:"x"}])
    await assert.rejects(encryptPrivateValues("a", "f", url, auth), /INVALID_FEED_AUTH/);
  process.env.VERCEL_ENV = "production";
  await assert.rejects(decryptPrivateValues("a", "f", row));
});
