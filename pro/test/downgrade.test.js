import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { migrate } from "../db/migrate.js";
import { activeSelection } from "../lib/server/active-feeds.js";
import { libraryPage } from "../lib/server/library.js";
import { checkoutEnabled } from "../lib/server/sales.js";

test("new live checkout stays paused until explicitly enabled on the production origin", () => {
  const env = { PUBLIC_APP_URL: "https://rss.fitness", STRIPE_SECRET_KEY: "rk_live_fixture" };
  assert.equal(checkoutEnabled(env),false);
  env.LIVE_CHECKOUT="enabled";
  assert.equal(checkoutEnabled(env),true);
  assert.equal(checkoutEnabled({ ...env, VERCEL_ENV:"preview" }),false);
  assert.equal(checkoutEnabled({ ...env, PUBLIC_APP_URL:"https://other.invalid" }),false);
});

test("downgrade pauses excess feeds, selection survives reload and Plus restores them", async t => {
  const db = new PGlite({extensions:{pgcrypto}});
  t.after(()=>db.close());
  await migrate(db,{log(){}});
  const id=crypto.randomUUID(), other=crypto.randomUUID(), priv=crypto.randomUUID();
  process.env.VERCEL_ENV="preview";
  await db.exec(`SET ROLE pro_app; SET app.account_id='${id}';
    INSERT INTO accounts(id) VALUES ('${id}');
    INSERT INTO entitlements(account_id,status,current_period_end) VALUES ('${id}','active',now()+interval '2 days');
    INSERT INTO billing_subscriptions(stripe_subscription_id,account_id,status,current_period_end,tier)
      VALUES ('sub_fixture','${id}','active',now()+interval '1 day','plus');
    WITH feeds AS (INSERT INTO public_feeds(normalized_url)
      SELECT 'https://fixture.invalid/'||n FROM generate_series(1,100) n RETURNING id)
      INSERT INTO public_feed_memberships(account_id,feed_id,created_at) SELECT '${id}',id,now()-interval '1 day' FROM feeds;
    INSERT INTO private_feeds(account_id,id,encrypted_url,wrapped_data_key,kms_key_id)
      VALUES ('${id}','${priv}','a','b','preview:v1');`);
  const count = async () => (await db.query("SELECT * FROM active_feed_ids($1)",[id])).rows.length;
  assert.equal(await count(),101);
  await db.exec("UPDATE billing_subscriptions SET tier='pro'");
  assert.equal(await count(),100);
  const {feeds}=await activeSelection(db,id,100);
  assert.deepEqual(feeds.filter(f=>f.paused).map(f=>f.id),[priv]);
  const chosen=feeds.filter(f=>!f.paused).map(f=>f.id);
  const paused=chosen.pop();
  await assert.rejects(activeSelection(db,id,100,[...chosen,chosen[0]]),/INVALID_ACTIVE_SELECTION/);
  await assert.rejects(activeSelection(db,id,100,[...chosen,other]),/INVALID_ACTIVE_SELECTION/);
  const eligibility = async () => {
    await db.exec("RESET ROLE; SET ROLE pro_worker; RESET app.account_id");
    const {rows:[flags]}=await db.query("SELECT can_collect_private($1,$2) AS priv,can_collect_public($3) AS pub",[id,priv,paused]);
    await db.exec(`RESET ROLE; SET ROLE pro_app; SET app.account_id='${id}'`);
    return flags;
  };
  assert.deepEqual(await eligibility(),{priv:false,pub:true});
  await activeSelection(db,id,100,[...chosen,priv]);
  assert.deepEqual((await activeSelection(db,id,100)).feeds.filter(f=>f.paused).map(f=>f.id),[paused]);
  assert.deepEqual(await eligibility(),{priv:true,pub:false});
  await db.exec(`RESET ROLE; SET ROLE pro_worker;
    INSERT INTO public_entries(feed_id,item_id,title)
      VALUES ('${paused}','saved','A'),('${paused}','new','B');
    RESET ROLE; SET ROLE pro_app;
    INSERT INTO public_entry_state(account_id,feed_id,item_id,is_starred)
      VALUES ('${id}','${paused}','saved',true);
    SET app.account_id='${other}';
    INSERT INTO accounts(id) VALUES ('${other}');
    INSERT INTO entitlements(account_id,status,current_period_end) VALUES ('${other}','active',now()+interval '2 days');
    INSERT INTO public_feed_memberships(account_id,feed_id) VALUES ('${other}','${paused}');`);
  assert.deepEqual(await eligibility(),{priv:true,pub:true});
  assert.deepEqual((await libraryPage(db,id)).entries.map(e=>e.id),["saved"]);
  await db.exec(`WITH feeds AS (INSERT INTO public_feeds(normalized_url)
    SELECT 'https://more.invalid/'||n FROM generate_series(1,399) n RETURNING id)
    INSERT INTO public_feed_memberships(account_id,feed_id) SELECT '${id}',id FROM feeds;
    UPDATE billing_subscriptions SET tier='plus'`);
  assert.equal(await count(),500);
  assert.equal((await libraryPage(db,id)).entries.length,2);
  await db.exec("UPDATE billing_subscriptions SET current_period_end=now()-interval '1 minute'");
  assert.equal(await count(),100);
  assert.deepEqual((await libraryPage(db,id)).entries.map(e=>e.id),["saved"]);
});
