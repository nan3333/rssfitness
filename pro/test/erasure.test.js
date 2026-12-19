import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash, randomBytes } from "node:crypto";
import { registerHooks } from "node:module";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import pg from "pg";
import { migrate } from "../db/migrate.js";
import { eraseAccount, exportActivity } from "../scripts/erase-account.js";

test("erasure requires a matched inactive cancellation or verified request, excludes polling and blocks resurrection", async t => {
  const db = new PGlite({ extensions: { pgcrypto } });
  t.after(() => db.close());
  await migrate(db, { log() {} });
  const account = randomUUID(), other = randomUUID(), shared = randomUUID(), sole = randomUUID();
  const device = randomUUID(), priv = randomUUID();
  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const ticket = {
    accountId: account, subject: "fixture", confirmAccountId: account, reason: "inactive",
    identityVerified: true, exportResolved: true, checkoutAndBillingClosed: true,
    sessionsAndIdentityRemoved: true, recoverySuppressionRecorded: true,
  };
  const clean = (update = {}, apply = true) => eraseAccount(db, { ...ticket, ...update }, apply);
  await db.exec(`
    INSERT INTO accounts(id,created_at,last_interaction_at)
      VALUES ('${account}',now()-interval '2 years',now()-interval '7 months'),
             ('${other}',now(),now());
    INSERT INTO identity_links VALUES ('clerk','fixture','${account}'),('clerk','other','${other}');
    INSERT INTO entitlements(account_id,status,current_period_end)
      VALUES ('${account}','active',now()+interval '1 day'),('${other}','active',now()+interval '1 day');
    INSERT INTO billing_subscriptions(account_id,stripe_subscription_id,status)
      VALUES ('${account}','sub_fixture','active');
    INSERT INTO billing_customers VALUES ('${account}','cus_fixture');
    INSERT INTO stripe_customer_account_map VALUES ('cus_fixture','${account}');
    INSERT INTO devices(account_id,id,platform) VALUES ('${account}','${device}','edge');
    INSERT INTO device_access_tokens(token_hash,account_id,device_id,expires_at)
      VALUES (decode('${tokenHash}','hex'),'${account}','${device}',now()+interval '1 day');
    INSERT INTO device_authorization_requests(device_code_hash,user_code_hash,pkce_challenge,platform,expires_at,approved_account_id)
      VALUES ('x','y','test','edge',now()+interval '1 hour','${account}');
    INSERT INTO sync_operations(account_id,device_id,operation_id,device_sequence,operation)
      VALUES ('${account}','${device}',gen_random_uuid(),1,'{"kind":"article_unavailable"}');
    INSERT INTO public_feeds(id,normalized_url) VALUES ('${shared}','https://example.test/shared'),('${sole}','https://example.test/sole');
    INSERT INTO public_feed_memberships(account_id,feed_id) VALUES
      ('${account}','${shared}'),('${other}','${shared}'),('${account}','${sole}');
    INSERT INTO public_feed_jobs(feed_id) VALUES ('${shared}'),('${sole}');
    INSERT INTO public_entries(feed_id,item_id) VALUES ('${shared}','story');
    INSERT INTO public_entry_state(account_id,feed_id,item_id,is_starred)
      VALUES ('${account}','${shared}','story',true),('${other}','${shared}','story',true);
    INSERT INTO private_feeds(account_id,id,encrypted_url,wrapped_data_key,kms_key_id)
      VALUES ('${account}','${priv}','fixture','key','production:v1');
    INSERT INTO private_entries(account_id,feed_id,item_id) VALUES ('${account}','${priv}','secret');
    INSERT INTO private_entry_state(account_id,feed_id,item_id,is_starred)
      VALUES ('${account}','${priv}',repeat('a',64),true);
    INSERT INTO private_feed_jobs(account_id,feed_id) VALUES ('${account}','${priv}')`);
  await assert.rejects(clean({ subject: "other" }), /IDENTITY_MISMATCH/);
  await assert.rejects(clean({ confirmAccountId: other }), /INCOMPLETE_CHECKS/);
  await assert.rejects(clean({ recoverySuppressionRecorded: false }), /INCOMPLETE_CHECKS/);
  await assert.rejects(clean({ reason: "requested" }), /BILLING_REVIEW_REQUIRED/);
  const access = async () => (await db.query(
    "SELECT can_collect_private($1,$2) AS private, can_collect_public($3) AS sole, can_collect_public($4) AS shared",
    [account, priv, sole, shared],
  )).rows[0];
  assert.deepEqual(await access(), { private: true, sole: true, shared: true });
  await db.exec(`UPDATE accounts SET deleted_at=now() WHERE id='${account}'; SET ROLE pro_worker`);
  assert.deepEqual(await access(), { private: false, sole: false, shared: true });
  await db.exec("RESET ROLE; SET ROLE pro_app");
  const hook = registerHooks({
    resolve(name, context, next) {
      if (name !== "@clerk/nextjs/server") return next(name, context);
      return { shortCircuit: true, url: "data:text/javascript,export const auth=async()=>({isAuthenticated:true,userId:'fixture'})" };
    },
  });
  t.after(() => hook.deregister());
  const { requireDeviceAccount, resolveAccount } = await import("../lib/server/auth.js");
  t.mock.method(pg.Pool.prototype, "connect", async () => ({ query: db.query.bind(db), release() {} }));
  process.env.DATABASE_URL = "postgres://fixture:replace-me@localhost/fixture";
  const poll = (method = "GET") => requireDeviceAccount(
    new Request("https://example.test/api/v1/library", { method, headers: { authorization: "Bearer " + token } }),
  );
  await assert.rejects(resolveAccount("fixture"), /ACCOUNT_UNAVAILABLE/);
  await assert.rejects(poll(), /DEVICE_SESSION_INVALID/);
  await db.exec(`RESET ROLE;
    UPDATE accounts SET deleted_at=NULL;
    UPDATE entitlements SET status='cancelled', current_period_end=NULL, updated_at=now()-interval '7 months'
      WHERE account_id='${account}'`);
  await assert.rejects(clean(), /BILLING_REVIEW_REQUIRED/);
  await db.exec("UPDATE billing_subscriptions SET status='canceled',updated_at=now()-interval '7 months'");
  await db.exec(`INSERT INTO billing_checkout_attempts(account_id,price_id,customer_id)
    VALUES ('${account}','price_fixture','cus_fixture')`);
  await assert.rejects(clean(), /BILLING_REVIEW_REQUIRED/);
  await db.exec("DELETE FROM billing_checkout_attempts; SET ROLE pro_app");
  assert.equal((await poll()).accountId, account);
  await db.exec("RESET ROLE");
  assert.equal(await clean({}, false), "eligible");
  await assert.rejects(exportActivity(db, { ...ticket, accountId: other }), /IDENTITY_MISMATCH/);
  const activity = await exportActivity(db, ticket);
  assert.equal(activity.feeds.length, 3);
  assert.equal(activity.states[0].is_starred, true);
  assert.equal(activity.states[0].feed_id, priv);
  assert.doesNotMatch(JSON.stringify(activity), /secret|fixture|https:|example\.test/);
  await db.exec("SET ROLE pro_app");
  assert.equal((await poll("PATCH")).accountId, account);
  await db.exec("RESET ROLE");
  await assert.rejects(clean(), /NOT_INACTIVE/);
  await db.exec(`UPDATE accounts SET last_interaction_at=now()-interval '7 months' WHERE id='${account}'; SET ROLE pro_app`);
  assert.equal(await resolveAccount("fixture"), account);
  await db.exec("RESET ROLE");
  await assert.rejects(clean(), /NOT_INACTIVE/);
  assert.equal(await clean({ reason: "requested" }, false), "eligible");
  await db.exec(`UPDATE accounts SET last_interaction_at=now()-interval '6 months'+interval '1 day' WHERE id='${account}'`);
  await assert.rejects(clean(), /NOT_INACTIVE/);
  await db.exec(`UPDATE accounts SET last_interaction_at=now()-interval '6 months'-interval '1 day' WHERE id='${account}'`);
  // A late failure must roll back both the receipt and tenant deletion.
  await db.exec(`CREATE FUNCTION interrupted() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'fixture interrupted'; END $$;
    CREATE TRIGGER interrupted AFTER DELETE ON accounts FOR EACH ROW EXECUTE FUNCTION interrupted()`);
  await assert.rejects(clean(), /fixture interrupted/);
  assert.equal((await db.query("SELECT 1 FROM erasure_receipts")).rows.length, 0);
  assert.equal((await db.query("SELECT 1 FROM private_feed_jobs")).rows.length, 1);
  await db.exec("DROP TRIGGER interrupted ON accounts");
  assert.equal(await clean(), "erased");
  assert.equal(await clean(), "already-erased");
  await assert.rejects(exportActivity(db, ticket), /IDENTITY_MISMATCH/);
  for (const table of ["devices","device_access_tokens","device_authorization_requests","private_feeds","private_entries",
    "private_feed_jobs","sync_operations","billing_customers","billing_subscriptions","stripe_customer_account_map"])
    assert.equal((await db.query("SELECT 1 FROM " + table)).rows.length, 0, table);
  assert.deepEqual((await db.query("SELECT feed_id FROM public_feed_jobs")).rows, [{ feed_id: shared }]);
  assert.deepEqual((await db.query("SELECT account_id FROM public_entry_state")).rows, [{ account_id: other }]);
  await db.exec("SET ROLE pro_app");
  await assert.rejects(resolveAccount("fixture"), /ACCOUNT_UNAVAILABLE/);
  assert.equal(await resolveAccount("other"), other);
  await assert.rejects(poll(), /DEVICE_SESSION_INVALID/);
  assert.equal((await db.query("SELECT subject_digest FROM erasure_receipts")).rows.length, 0);
  await assert.rejects(db.query("DELETE FROM erasure_receipts"), { code: "42501" });
  // Simulate a recovery point containing the old identity before the receipt
  // existed. During isolated recovery use the independently retained case.
  await db.exec(`RESET ROLE;
    DELETE FROM erasure_receipts;
    INSERT INTO accounts(id,created_at,last_interaction_at)
      VALUES ('${account}',now()-interval '2 years',now()-interval '7 months');
    INSERT INTO identity_links VALUES ('clerk','fixture','${account}');
    INSERT INTO billing_subscriptions(account_id,stripe_subscription_id,status,updated_at)
      VALUES ('${account}','sub_fixture','canceled',now()-interval '7 months');
    INSERT INTO entitlements(account_id,status,updated_at)
      VALUES ('${account}','cancelled',now()-interval '7 months')`);
  assert.equal(await clean(), "erased");
  await db.exec("SET ROLE pro_app");
  await assert.rejects(resolveAccount("fixture"), /ACCOUNT_UNAVAILABLE/);
});
