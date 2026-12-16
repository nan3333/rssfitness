import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { migrate } from "../db/migrate.js";
import {
  encryptPrivateValues,
  decryptPrivateValues,
} from "../lib/server/private-secrets.js";
import { privateUsage, privateLimit } from "../lib/server/storage.js";
import { libraryPage } from "../lib/server/library.js";
import { storePrivateBatch } from "../worker/private-storage.js";

test("legacy baseline, quota, old bookmarks and recovery with a separate key backup", async (t) => {
  const extensions = { pgcrypto };
  const db = new PGlite({ extensions });
  t.after(() => db.close());
  await db.exec(
    readFileSync(
      new URL("../db/migrations/0001_initial.sql", import.meta.url),
      "utf8",
    ),
  );
  await db.exec("ALTER TABLE private_entries DISABLE ROW LEVEL SECURITY");
  await assert.rejects(migrate(db, { baseline: true }), /Legacy schema/);
  await db.exec("ALTER TABLE private_entries ENABLE ROW LEVEL SECURITY");
  await migrate(db, { baseline: true, log: () => {} });
  await migrate(db, { log: () => assert.fail("migration repeated") });
  const account = randomUUID(),
    feed = randomUUID(),
    other = randomUUID(),
    shared = randomUUID();
  const keyBackup = JSON.stringify({
    current: "v1",
    keys: { v1: randomBytes(32).toString("hex") },
  });
  process.env.VERCEL_ENV = "preview";
  delete process.env.LOCAL_FEED_KEY;
  process.env.FEED_KEYRING = keyBackup;
  const url = "https://example.test/private?token=synthetic";
  const enc = await encryptPrivateValues(account, feed, url, null);
  await db.exec(
    `SET ROLE pro_app; SET app.account_id='${account}'; INSERT INTO accounts(id) VALUES ('${account}')`,
  );
  await db.query(
    `INSERT INTO private_feeds(account_id,id,encrypted_url,wrapped_data_key,kms_key_id)
    VALUES ($1,$2,$3,$4,$5),($1,$6,'other','other','preview:v1')`,
    [account, feed, enc.encryptedUrl, enc.wrappedKey, enc.keyId, other],
  );
  await db.query(
    "INSERT INTO public_feeds(id,normalized_url) VALUES ($1,'https://example.test/feed')",
    [shared],
  );
  await db.query(
    "INSERT INTO public_feed_memberships(account_id,feed_id) VALUES ($1,$2)",
    [account, shared],
  );
  await db.exec("RESET ROLE; SET ROLE pro_worker; BEGIN");
  const first = { id: "a".repeat(64), title: "Café", body: "🍎" };
  const bytes = 64 + 5 + 4 + 2;
  assert.equal(privateLimit, 250_000_000);
  // Fill the second subscription to exactly one article below the real quota.
  await db.query(
    `INSERT INTO private_entries(account_id,feed_id,item_id,markup)
     SELECT $1,$2,lpad(to_hex(i),64,'0'),repeat('x',249934 - CASE WHEN i=1 THEN $3::int ELSE 0 END)
     FROM generate_series(1,1000) i`,
    [account, other, bytes],
  );
  assert.equal(await storePrivateBatch(db, account, feed, [first]), true);
  assert.equal(await privateUsage(db, account), privateLimit);
  assert.equal(await storePrivateBatch(db, account, other, [first]), false);
  assert.equal(
    await storePrivateBatch(db, account, feed, [{ ...first, body: "🍎!" }]),
    false,
  );
  assert.equal(await privateUsage(db, account), privateLimit);
  await db.exec("COMMIT; RESET ROLE; SET ROLE pro_app");
  await db.query("DELETE FROM private_feeds WHERE id=$1 AND account_id=$2", [
    other,
    account,
  ]);
  assert.equal(await privateUsage(db, account), bytes);
  for (const [kind, id] of [
    ["public", shared],
    ["private", feed],
  ]) {
    await db.query(
      `INSERT INTO ${kind}_entry_state(account_id,feed_id,item_id,is_starred)
      VALUES($1,$2,$3,true)`,
      [account, id, first.id],
    );
  }
  await db.exec("RESET ROLE; SET ROLE pro_worker");
  await db.query("INSERT INTO public_entries(feed_id,item_id) VALUES($1,$2)", [
    shared,
    first.id,
  ]);
  await db.exec(`UPDATE private_entries SET first_seen_at=now()-interval '90 days';
    UPDATE public_entries SET first_seen_at=now()-interval '90 days';
    INSERT INTO public_entries(feed_id,item_id) SELECT '${shared}',lpad(to_hex(i),64,'0') FROM generate_series(1,110) i;
    INSERT INTO private_entries(account_id,feed_id,item_id) SELECT '${account}','${feed}',lpad(to_hex(i),64,'0') FROM generate_series(1,110) i;
    INSERT INTO private_entries(account_id,feed_id,item_id,first_seen_at) VALUES ('${account}','${feed}',repeat('b',64),now()-interval '75 days');
    BEGIN`);
  await storePrivateBatch(db, account, feed, []);
  await db.exec("COMMIT");
  assert.equal(
    (await db.query("SELECT count(*)::int n FROM private_entries")).rows[0].n,
    111,
  );
  await db.exec("RESET ROLE");
  const backup = await db.dumpDataDir("none");
  const restored = new PGlite({ extensions, loadDataDir: backup });
  t.after(() => restored.close());
  await restored.exec(`SET ROLE pro_worker; SET app.account_id='${account}'`);
  const row = (
    await restored.query("SELECT * FROM private_feeds WHERE id=$1", [feed])
  ).rows[0];
  delete process.env.FEED_KEYRING;
  await assert.rejects(decryptPrivateValues(account, feed, row));
  process.env.FEED_KEYRING = keyBackup;
  assert.equal((await decryptPrivateValues(account, feed, row)).url, url);
  await restored.exec("RESET ROLE; SET ROLE pro_app");
  const page = await libraryPage(restored, account, null);
  assert.equal(page.entries.length, 202);
  assert.equal(page.entries.filter((e) => e.starred).length, 2);
  assert.equal(
    page.entries.find((e) => e.feed_id === feed && e.starred).body,
    first.body,
  );
  assert.equal(page.storage.used, bytes + 110 * 66);
});
