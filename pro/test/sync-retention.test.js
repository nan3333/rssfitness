import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import pg from "pg";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { migrate } from "../db/migrate.js";
import { libraryPage } from "../lib/server/library.js";

test("device and web state survive pruning, stale replay skips removed articles without leaking their history", async t => {
  const hook = registerHooks({
    resolve(name, context, next) {
      if (name !== "@clerk/nextjs/server") return next(name, context);
      return { shortCircuit: true, url: "data:text/javascript,export async function auth(){return {isAuthenticated:true,userId:'fixture'}}" };
    },
  });
  t.after(() => hook.deregister());
  const { POST: push } = await import("../app/api/v1/operations/route.js");
  const { POST: web } = await import("../app/api/v1/library/state/route.js");
  const { DELETE: removePublic } = await import("../app/api/v1/feeds/public/[id]/route.js");
  const { DELETE: removePrivate } = await import("../app/api/v1/feeds/private/[id]/route.js");
  const { GET: changes } = await import("../app/api/v1/changes/route.js");
  const db = new PGlite({ extensions: { pgcrypto } });
  t.after(() => db.close());
  await migrate(db, { log() {} });
  const account = randomUUID(), other = randomUUID(), device = randomUUID();
  const pub = randomUUID(), priv = randomUUID(), kept = randomUUID();
  const token = randomBytes(32).toString("base64url");
  const hash = createHash("sha256").update(token).digest("hex");
  await db.exec(`
    INSERT INTO accounts(id) VALUES ('${account}'),('${other}');
    INSERT INTO identity_links VALUES ('clerk','fixture','${account}');
    INSERT INTO entitlements(account_id,status,current_period_end) VALUES ('${account}','active',now()+interval '1 day');
    INSERT INTO devices(account_id,id,platform) VALUES ('${account}','${device}','firefox');
    INSERT INTO device_access_tokens(token_hash,account_id,device_id,expires_at)
      VALUES (decode('${hash}','hex'),'${account}','${device}',now()+interval '15 minutes');
    INSERT INTO public_feeds(id,normalized_url) VALUES ('${pub}','https://example.test/a'),('${kept}','https://example.test/b');
    INSERT INTO public_feed_memberships(account_id,feed_id) VALUES
      ('${account}','${pub}'),('${account}','${kept}'),('${other}','${pub}');
    INSERT INTO public_entries(feed_id,item_id,first_seen_at) VALUES
      ('${pub}','device',now()-interval '61 days'),('${pub}','web',now()-interval '61 days'),
      ('${pub}','old',now()-interval '61 days'),('${kept}','retained',now());
    INSERT INTO private_feeds(account_id,id,encrypted_url,wrapped_data_key,kms_key_id)
      VALUES ('${account}','${priv}','test','test','localhost-aes-gcm-v1');
    INSERT INTO private_entries(account_id,feed_id,item_id) VALUES ('${account}','${priv}','personal');
    SET ROLE pro_app`);
  Object.assign(process.env, {
    DATABASE_URL: "postgres://fixture:replace-me@localhost/fixture",
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "fixture", CLERK_SECRET_KEY: "fixture",
    NODE_ENV: "test", VERCEL_ENV: "", STAGING_JOBS: "",
  });
  const queries = [];
  t.mock.method(pg.Pool.prototype, "connect", async () => ({
    async query(sql, params) {
      queries.push(sql);
      const result = await db.query(sql, params);
      return { ...result, rowCount: result.affectedRows || result.rows.length };
    },
    release() {},
  }));
  const request = (body) => new Request("https://example.test/api/v1/", {
    ...(body && { method: "POST", body: JSON.stringify(body) }),
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
  });
  const op = (sequence, feedId, itemId) => ({
    id: randomUUID(), sequence, feedKind: feedId === priv ? "private" : "public",
    feedId, itemId, field: "star", value: true,
  });
  const first = op(1, pub, "device");
  const personal = op(2, priv, "personal");
  const submit = (...operations) => push(request({ operations }));
  const edit = itemId => web(request(op(0, pub, itemId)));
  const checkLock = () => {
    const accountLock = queries.findIndex(q => /FROM accounts WHERE id=\$1 AND deleted_at IS NULL FOR UPDATE/.test(q));
    const lock = queries.findIndex(q => q.includes("FOR SHARE OF f"));
    const write = queries.findIndex(q => q.includes("INSERT INTO sync_operations"));
    const commit = queries.indexOf("COMMIT", accountLock);
    assert.ok(accountLock >= 0 && accountLock < lock && lock < write && write < commit);
    queries.length = 0;
  };
  assert.equal((await submit(first, personal)).status, 200);
  checkLock();
  assert.equal((await edit("web")).status, 200);
  checkLock();
  const pageAfter = after => changes(new Request("https://example.test/api/v1/changes?after=" + after,
    { headers: request().headers }));
  assert.equal((await pageAfter("9223372036854775808")).status,400);
  const page = await (await pageAfter("0")).json();
  assert.equal(page.changes.length,3);
  const next = await (await pageAfter(page.changes[1].account_sequence)).json();
  assert.deepEqual(next.changes,[page.changes[2]]);
  assert.equal(next.cursor,page.cursor);
  await db.exec("RESET ROLE; SET ROLE pro_worker");
  await db.query("SELECT prune_public_feed_entries($1)", [pub]);
  await db.exec(`RESET ROLE; SET ROLE pro_app; SET app.account_id='${account}'`);
  const visible = async () => (await libraryPage(db, account, null)).entries.filter(e => e.starred).map(e => e.id).sort();
  assert.deepEqual(await visible(), ["device", "personal", "web"]);
  assert.equal((await edit("old")).status, 404);
  assert.equal((await removePublic(request(), { params: { id: pub } })).status, 200);
  assert.equal((await removePrivate(request(), { params: { id: priv } })).status, 200);
  const history = async () => (await (await changes(request())).json()).changes;
  const removed = await history();
  assert.equal(removed.length, 3);
  for (const row of removed) assert.deepEqual(row.operation, { kind: "article_unavailable" });
  const valid = op(3, kept, "retained"), stale = op(4, pub, "device");
  const result = await (await submit(valid, stale)).json();
  assert.equal(result.lastDeviceSequence, 4);
  assert.equal(result.changes[0].conflict, undefined);
  assert.equal(result.changes[1].conflict, "ARTICLE_NOT_IN_LIBRARY");
  assert.deepEqual(await visible(), ["retained"]);
  const replay = await (await submit(valid, stale)).json();
  assert.deepEqual(replay.changes, result.changes.map(change => ({ ...change, duplicate: true })));
  assert.equal((await history()).length, 5);
  assert.equal((await submit({ ...first, sequence: 5 })).status, 409);
  assert.equal((await submit(op(6, kept, "retained"))).status, 409);
  assert.equal((await submit({ ...op(5, kept, "retained"), value: false })).status, 200);
  assert.deepEqual(await visible(), []);
  await db.exec(`UPDATE public_feed_memberships SET removed_at=NULL WHERE feed_id='${pub}'`);
  assert.equal((await (await submit(first)).json()).changes[0].conflict, "ARTICLE_NOT_IN_LIBRARY");
  assert.deepEqual(await visible(), []);
  await db.exec(`UPDATE devices SET revoked_at=now() WHERE id='${device}'`);
  assert.equal((await db.query("SELECT 1 FROM sync_operations WHERE device_id=$1", [device])).rows.length, 2);
  assert.equal((await submit(first)).status, 401);
});

test("0007 redacts existing removed history under forced RLS and preserves active accounts", async t => {
  const db = new PGlite({ extensions: { pgcrypto } });
  t.after(() => db.close());
  const sql = name => readFileSync(new URL("../db/migrations/" + name + ".sql", import.meta.url), "utf8");
  await db.exec(`CREATE EXTENSION pgcrypto; CREATE ROLE pro_worker; CREATE ROLE data_owner;
    GRANT CREATE ON SCHEMA public TO data_owner; SET ROLE data_owner`);
  await db.exec(sql("0001_initial"));
  await db.exec(sql("0002_worker_public_entry_cleanup"));
  await db.exec(sql("0003_retention_and_collection"));
  const feed = randomUUID();
  await db.query("INSERT INTO public_feeds(id,normalized_url) VALUES($1,'https://example.test')", [feed]);
  const accounts = [randomUUID(), randomUUID()];
  for (const account of accounts) {
    const device = randomUUID();
    await db.exec(`SET app.account_id='${account}';
      INSERT INTO accounts(id) VALUES ('${account}');
      INSERT INTO devices(id,account_id,platform) VALUES ('${device}','${account}','chrome');
      INSERT INTO public_feed_memberships(account_id,feed_id) VALUES ('${account}','${feed}');
      INSERT INTO sync_operations(account_id,device_id,operation_id,device_sequence,operation)
      VALUES ('${account}','${device}',gen_random_uuid(),1,
        '{"kind":"set_entry_state","feedKind":"public","feedId":"${feed.toUpperCase()}","itemId":"old","value":true}')`);
    if (account === accounts[0]) await db.exec("UPDATE public_feed_memberships SET removed_at=now()");
  }
  await db.exec("RESET app.account_id");
  await db.exec(sql("0007_sync_retention"));
  assert.deepEqual((await db.query("SELECT * FROM sync_operations")).rows, []);
  for (const account of accounts) {
    await db.exec(`SET app.account_id='${account}'`);
    const { rows } = await db.query("SELECT operation FROM sync_operations");
    assert.equal(rows.length, 1);
    if (account === accounts[0]) assert.deepEqual(rows[0].operation, { kind: "article_unavailable" });
    else assert.equal(rows[0].operation.itemId, "old");
  }
});
