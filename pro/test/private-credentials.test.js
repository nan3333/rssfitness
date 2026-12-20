import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { Readable } from "node:stream";
import { EventEmitter } from "node:events";
import dns from "node:dns/promises";
import https from "node:https";
import pg from "pg";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { migrate } from "../db/migrate.js";
import { encryptPrivateValues, decryptPrivateValues } from "../lib/server/private-secrets.js";
import { enrollmentKeys } from "../lib/server/private-content.js";
import { collectBatch } from "../worker/collect.js";

test("private feed credential replacement validates before committing and fences stale workers", async t => {
  const hooks = registerHooks({ resolve(name, context, next) {
    if (name === "@clerk/nextjs/server") return { shortCircuit: true,
      url: "data:text/javascript,export async function auth(){return {isAuthenticated:true,userId:'fixture'}}" };
    if (name.endsWith("/server/collection.js")) return { shortCircuit: true,
      url: "data:text/javascript,export const calls=[];export const scheduleCollection=(...args)=>calls.push(args)" };
    return next(name, context);
  } });
  t.after(() => hooks.deregister());
  const { PUT } = await import("../app/api/v1/feeds/private/[id]/route.js");
  const { calls } = await import("../lib/server/collection.js");
  const db = new PGlite({ extensions: { pgcrypto } });
  t.after(() => db.close());
  await migrate(db, { log() {} });
  delete process.env.LOCAL_FEED_KEY;
  Object.assign(process.env, {
    VERCEL_ENV: "preview", STAGING_JOBS: "", NODE_ENV: "production",
    CLERK_SECRET_KEY: "fixture", NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "fixture",
    DATABASE_URL: "postgres://test:replace-me@fixture.invalid/fixture",
    DATABASE_URL_WORKER: "postgres://test:replace-me@fixture.invalid/worker",
    FEED_KEYRING: JSON.stringify({ current: "v1", keys: { v1: randomBytes(32).toString("hex") } }),
  });
  const account = randomUUID(), other = randomUUID(), device = randomUUID(), folder = randomUUID();
  const id = randomUUID(), second = randomUUID(), foreign = randomUUID(), wrongScope = randomUUID();
  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const address = suffix => "https://publisher.test/private?auth=fixtureSecret" + suffix;
  const bearer = { type: "bearer", token: "fixtureBearer" };
  await db.exec(`
    INSERT INTO accounts(id) VALUES ('${account}'),('${other}');
    INSERT INTO identity_links VALUES ('clerk','fixture','${account}');
    INSERT INTO entitlements(account_id,status,current_period_end) VALUES ('${account}','active',now()+interval '1 day');
    INSERT INTO devices(account_id,id,platform) VALUES ('${account}','${device}','edge');
    INSERT INTO device_access_tokens(token_hash,account_id,device_id,expires_at)
      VALUES (decode('${tokenHash}','hex'),'${account}','${device}',now()+interval '1 day');
    INSERT INTO folders(account_id,id,name) VALUES ('${account}','${folder}','Folder');
    INSERT INTO private_feeds(account_id,id,encrypted_url,wrapped_data_key,kms_key_id)
      VALUES ('${other}','${foreign}','fixture','key','preview:v1'),
             ('${account}','${wrongScope}','fixture','key','production:v1');`);
  for (const [feed, url] of [[id, address("old")], [second, address("existing")]]) {
    const enc = await encryptPrivateValues(account, feed, url, null);
    await db.query(`INSERT INTO private_feeds(account_id,id,encrypted_url,wrapped_data_key,kms_key_id,
        enrollment_key,etag,last_modified,failures,last_error_code,folder_id,preferred,display_title)
      VALUES ($1,$2,$3,$4,$5,$6,'old','old',2,'FEED_HTTP_ERROR',$7,true,'Saved')`,
      [account,feed,enc.encryptedUrl,enc.wrappedKey,enc.keyId,enrollmentKeys(account,url,null)[0],folder]);
  }
  await db.exec(`
    INSERT INTO private_feed_jobs(account_id,feed_id,attempts) VALUES ('${account}','${id}',2);
    INSERT INTO private_entries(account_id,feed_id,item_id,title) VALUES ('${account}','${id}',repeat('a',64),'Archive');
    INSERT INTO private_entry_state(account_id,feed_id,item_id,is_read,is_starred)
      VALUES ('${account}','${id}',repeat('a',64),true,true);
    SET ROLE pro_app; SET app.account_id='${account}'`);
  t.mock.method(pg.Pool.prototype, "connect", async () => ({
    async query(sql, params) {
      const result = await db.query(sql, params);
      return { ...result, rowCount: result.affectedRows || result.rows.length };
    },
    release() {},
  }));
  t.mock.method(dns, "lookup", async () => [{ address: "1.1.1.1", family: 4 }]);
  let waitForResponse;
  const upstream = t.mock.method(https, "get", (url, options, cb) => {
    const send = (status = 200) => {
      const key = url.searchParams.get("auth");
      const title = key.endsWith("stale") ? "fixtureSecretold" : key;
      const xml = `<rss><channel><title>News</title><item><title>${title}</title></item></channel></rss>`;
      cb(Object.assign(Readable.from([Buffer.from(key.endsWith("html") ? "<html/>" : xml)]), {
        statusCode: key.endsWith("redirect") ? 302 : status, headers: { location: "https://different.test/" },
      }));
    };
    if (waitForResponse) {
      waitForResponse(send);
      waitForResponse = null;
    } else send();
    return new EventEmitter();
  });
  const put = (body, feedId = id, deviceToken) => PUT(new Request("https://reader.test/", {
    method: "PUT", body: JSON.stringify({ expectedAccountId: account, url: address("new"), ...body }),
    headers: { "content-type": "application/json", ...(deviceToken && { authorization: "Bearer " + deviceToken }) },
  }), { params: Promise.resolve({ id: feedId }) });
  async function check(response, status, error) {
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), error ? { error } : { id, updated: true });
  }
  const feed = async () => (await db.query("SELECT * FROM private_feeds WHERE id=$1", [id])).rows[0];
  const original = await feed();
  await check(await put({}, id, "invalid"), 401, "DEVICE_SESSION_REQUIRED");
  await check(await put({ expectedAccountId: other }), 409, "ACCOUNT_CHANGED");
  await check(await put({ expectedAccountId: undefined }), 409, "ACCOUNT_CHANGED");
  await check(await put({ password: "forbidden" }), 400, "INVALID_FEED_AUTH");
  await check(await put({}, foreign), 404, "FEED_NOT_FOUND");
  await check(await put({}, wrongScope), 404, "FEED_NOT_FOUND");
  await check(await put({ url: "http://publisher.test" }), 400, "HTTPS_FEED_REQUIRED");
  await check(await put({ auth: { ...bearer, token: "oops\n" } }), 400, "INVALID_FEED_AUTH");
  await check(await put({ url: "https://different.test/" }), 400, "PRIVATE_FEED_ORIGIN_CHANGED");
  await check(await put({ url: address("existing") }), 409, "PRIVATE_FEED_DUPLICATE");
  await db.query("UPDATE private_feeds SET enrollment_key=NULL WHERE id=$1", [second]);
  await check(await put({ url: address("existing") }), 409, "PRIVATE_FEED_DUPLICATE");
  await db.exec("UPDATE entitlements SET status='inactive'");
  await check(await put({}), 402, "PRO_ENTITLEMENT_REQUIRED");
  // Explicit device edits count toward account retention even when the
  // subscription has expired. An unrecognized token must never count.
  await db.query("UPDATE accounts SET last_interaction_at=now()-interval '7 months' WHERE id=$1", [account]);
  const recentActivity = async () => (await db.query(
    "SELECT last_interaction_at > now()-interval '1 minute' AS recent FROM accounts WHERE id=$1", [account],
  )).rows[0].recent;
  await check(await put({}, id, randomBytes(32).toString("base64url")), 401, "DEVICE_SESSION_INVALID");
  assert.equal(await recentActivity(), false);
  await check(await put({}, id, token), 402, "PRO_ENTITLEMENT_REQUIRED");
  assert.equal(await recentActivity(), true);
  await db.exec("UPDATE entitlements SET status='active'");
  assert.equal(upstream.mock.callCount(), 0);
  dns.lookup.mock.mockImplementationOnce(async () => [{ address: "127.0.0.1", family: 4 }]);
  await check(await put({}), 400, "FEED_DESTINATION_BLOCKED");
  assert.equal(upstream.mock.callCount(), 0);
  for (const suffix of ["redirect", "html", "stale"])
    await check(await put({ url: address(suffix) }), 422, "PRIVATE_FEED_CHECK_FAILED");
  const pendingEntitlement = Promise.withResolvers();
  waitForResponse = pendingEntitlement.resolve;
  const expiring = put({});
  const complete = await pendingEntitlement.promise;
  await db.exec("UPDATE entitlements SET status='inactive'");
  complete();
  await check(await expiring, 402, "PRO_ENTITLEMENT_REQUIRED");
  await db.exec("UPDATE entitlements SET status='active'");

  // Failure to queue collection must also roll back encrypted storage.
  await db.exec(`RESET ROLE; CREATE FUNCTION fail_queue() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'fixtureSecret'; END $$;
    CREATE TRIGGER fail_queue BEFORE UPDATE ON private_feed_jobs FOR EACH ROW EXECUTE FUNCTION fail_queue();
    SET ROLE pro_app`);
  await check(await put({}), 500, "REQUEST_FAILED");
  await db.exec("RESET ROLE; DROP TRIGGER fail_queue ON private_feed_jobs; SET ROLE pro_app");
  assert.deepEqual(await feed(), original);
  assert.equal(calls.length, 0);

  // Two callers validate outside a transaction. The earlier slow request
  // cannot replace the winner after that winner's credential commits.
  const slow = Promise.withResolvers();
  waitForResponse = slow.resolve;
  const older = put({ url: address("slower") });
  const release = await slow.promise;
  await check(await put({ auth: bearer }, id, token), 200);
  release();
  await check(await older, 409, "SUBSCRIPTION_CHANGED");
  const saved = await feed();
  assert.deepEqual(await decryptPrivateValues(account, id, saved), { url: address("new"), auth: bearer });
  assert.equal(saved.folder_id, folder);
  assert.equal(saved.display_title, "Saved");
  assert(saved.preferred && !saved.etag && !saved.last_modified && !saved.failures && !saved.last_error_code);
  assert.deepEqual(Buffer.from(saved.enrollment_key), enrollmentKeys(account, address("new"), bearer)[0]);
  await check(await put({ auth: bearer }), 200);
  assert.deepEqual(await feed(), saved);
  assert.deepEqual(calls, [[account, [id]]]);

  // Hold an old worker fetch across another PUT, then return either an old
  // document or an error. The replacement must stay due in both cases.
  for (const status of [200, 503]) {
    const pending = Promise.withResolvers();
    waitForResponse = pending.resolve;
    await db.exec("RESET ROLE; SET ROLE pro_worker");
    const processing = collectBatch({ accountId: account, ids: [id] });
    const respond = await pending.promise;
    await db.exec("RESET ROLE; SET ROLE pro_app");
    await check(await put({ url: address(status) }), 200);
    assert.equal(upstream.mock.calls.at(-1).arguments[1].headers.authorization, undefined);
    await db.exec("RESET ROLE; SET ROLE pro_worker");
    respond(status);
    assert.deepEqual(await processing, { count: 1, skipped: 1, succeeded: 0, failed: 0 });
    await db.exec("RESET ROLE; SET ROLE pro_app");
    const next = await feed();
    assert.deepEqual(await decryptPrivateValues(account,id,next), { url: address(status), auth: null });
    const { rows } = await db.query(`SELECT lease_until IS NULL AND attempts=0 AND available_at<=now() AS due
      FROM private_feed_jobs WHERE feed_id=$1`, [id]);
    assert.deepEqual(rows, [{ due: true }]);
    assert.equal(next.failures, 0);
    assert.deepEqual((await db.query("SELECT title FROM private_entries")).rows, [{ title: "Archive" }]);
    assert.deepEqual((await db.query("SELECT is_read,is_starred FROM private_entry_state")).rows,
      [{ is_read: true, is_starred: true }]);
  }
  await db.exec("RESET ROLE; SET ROLE pro_worker");
  assert.equal((await collectBatch({ accountId: account, ids: [id] })).succeeded, 1);
  assert.equal(upstream.mock.calls.at(-1).arguments[0].href, address(503));
  assert.equal(upstream.mock.calls.at(-1).arguments[1].headers["if-none-match"], undefined);
  assert.doesNotMatch(JSON.stringify((await db.query("SELECT * FROM private_entries")).rows), /fixtureSecret|fixtureBearer/);
});
