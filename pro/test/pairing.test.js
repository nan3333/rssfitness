import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { registerHooks } from "node:module";
import pg from "pg";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { migrate } from "../db/migrate.js";
import { POST as start } from "../app/api/v1/devices/authorize/route.js";
import { POST as poll } from "../app/api/v1/devices/poll/route.js";

test("pairing needs explicit matching consent and issues a device only once", async t => {
  const db = new PGlite({ extensions: { pgcrypto } });
  t.after(() => db.close());
  await migrate(db, { log() {} });
  const account = crypto.randomUUID();
  await db.exec(`SET ROLE pro_app; SET app.account_id='${account}';
    SET app.identity_subject='test-person';
    INSERT INTO accounts(id) VALUES ('${account}');
    INSERT INTO identity_links(provider,subject,account_id) VALUES ('clerk','test-person','${account}');
    INSERT INTO entitlements(account_id,status,current_period_end) VALUES ('${account}','active',now()+interval '1 day');
    RESET app.identity_subject; RESET app.account_id`);
  t.mock.method(pg.Pool.prototype, "connect", async () => ({
    query: db.query.bind(db), release() {},
  }));
  Object.assign(process.env, {
    DATABASE_URL: "postgres://fixture:replace-me@localhost/fixture",
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "test", CLERK_SECRET_KEY: "fixture",
  });
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "@clerk/nextjs/server")
        return { shortCircuit: true, url: "data:text/javascript,export const auth=async()=>({userId:'test-person',isAuthenticated:true})" };
      return next(specifier, context);
    },
  });
  t.after(() => hook.deregister());
  const { POST: review } = await import("../app/api/v1/devices/review/route.js");
  const { POST: approve } = await import("../app/api/v1/devices/approve/route.js");
  const send = (handler, body) => handler(new Request("https://fixture.test/", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }));
  const verifier = randomBytes(32).toString("base64url");
  const request = {
    pkceChallenge: createHash("sha256").update(verifier).digest("base64url"),
    platform: "firefox",
  };
  const { userCode, deviceCode } = await (await send(start, request)).json();
  const pending = { userCode, userId: "test-person" };
  const valid = { ...pending, confirmed: true };
  assert.equal((await (await send(review, pending)).json()).platform, "firefox");
  for (const invalid of [{ userCode }, pending, { ...valid, userId: "other" }, { ...valid, userCode: "" }])
    assert.equal((await send(approve, invalid)).status, 400);
  assert.equal((await send(poll, { verifier, deviceCode })).status, 202);
  assert.equal((await db.query("SELECT approved_account_id FROM device_authorization_requests")).rows[0].approved_account_id, null);
  assert.equal((await send(approve, valid)).status, 200);
  assert.equal((await send(approve, valid)).status, 400);
  assert.equal((await send(poll, { verifier, deviceCode })).status, 200);
  assert.equal((await send(poll, { verifier, deviceCode })).status, 400);
  const expiring = await (await send(start, request)).json();
  await db.exec("UPDATE device_authorization_requests SET expires_at=now() - interval '1 second'");
  const expired = { ...valid, userCode: expiring.userCode };
  assert.equal((await send(review, expired)).status, 400);
  assert.equal((await send(approve, expired)).status, 400);
  await db.exec(`SET app.account_id='${account}'`);
  assert.equal((await db.query("SELECT id FROM devices")).rows.length, 1);
  assert.equal((await db.query("SELECT device_id FROM device_access_tokens")).rows.length, 1);
});
