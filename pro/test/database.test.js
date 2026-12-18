import { claimPrivateJobs } from "../worker/collect.js";
import { feedCapacity } from "../lib/server/membership.js";
import { libraryPage } from "../lib/server/library.js";
import { readLibrary } from "../../src/library.js";
import { saveEntries } from "../worker/entries.js";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { migrate } from "../db/migrate.js";

test("migration bounds legacy grace with forced RLS and a non-superuser owner", async t => {
  const db = new PGlite({ extensions: { pgcrypto } });
  t.after(() => db.close());
  const sql = name => readFileSync(new URL("../db/migrations/" + name + ".sql", import.meta.url), "utf8");
  await db.exec(`CREATE EXTENSION pgcrypto;
    CREATE ROLE pro_worker; CREATE ROLE billing_owner;
    GRANT CREATE ON SCHEMA public TO billing_owner;
    SET ROLE billing_owner`);
  await db.exec(sql("0001_initial"));
  await db.exec(sql("0004_pro_plus"));
  const account = crypto.randomUUID();
  const feed = crypto.randomUUID();
  await db.exec(`SET app.account_id='${account}';
    INSERT INTO accounts(id) VALUES ('${account}');
    INSERT INTO public_feeds(id,normalized_url) VALUES ('${feed}','https://example.test/legacy');
    INSERT INTO public_feed_memberships(account_id, feed_id) VALUES ('${account}','${feed}');
    INSERT INTO billing_subscriptions(stripe_subscription_id,account_id,status,current_period_end,updated_at)
      VALUES ('s1','${account}','past_due',now()+interval '1 year',now()-interval '8 days');
    INSERT INTO entitlements(account_id,status,current_period_end)
      VALUES ('${account}','grace',now()+interval '1 year');
    RESET app.account_id`);
  await db.exec(sql("0006_billing_collection"));
  assert.equal((await db.query("SELECT status FROM entitlements")).rows[0].status, "expired");
  const eligible = async () => (await db.query(
    "SELECT can_collect_account($1) AS private, can_collect_public($2) AS shared", [account, feed],
  )).rows[0];
  await db.exec("RESET ROLE; SET ROLE pro_worker");
  assert.deepEqual(await eligible(), { private: false, shared: false });
  await db.exec(`RESET ROLE; SET ROLE billing_owner; SET app.account_id='${account}';
    UPDATE entitlements SET status='active',current_period_end=now()+interval '1 day';
    RESET app.account_id; RESET ROLE; SET ROLE pro_worker`);
  assert.deepEqual(await eligible(), { private: true, shared: true });
});

test("fresh database, repeat run, tenant separation, worker grants and migration drift", async (t) => {
  const db = new PGlite({ extensions: { pgcrypto } });
  t.after(() => db.close());
  await db.exec("CREATE ROLE web_login LOGIN; CREATE ROLE job_login LOGIN");
  const applied = [];
  await migrate(db, { log: (n) => applied.push(n) });
  assert.ok(applied.length >= 3);
  await migrate(db, { appLogin: "web_login", workerLogin: "job_login" });
  assert.equal(
    (await db.query("SELECT pg_has_role('web_login','pro_app','member') AS ok"))
      .rows[0].ok,
    true,
  );
  await assert.rejects(
    migrate(db, { appLogin: "job_login", workerLogin: "web_login" }),
    /Unsafe runtime login/,
  );
  await migrate(db, { log: () => assert.fail("ran twice") });
  const id = crypto.randomUUID(),
    other = crypto.randomUUID();
  await db.exec(`SET ROLE pro_app; SET app.account_id='${id}';
 INSERT INTO accounts(id) VALUES ('${id}');
 INSERT INTO entitlements(account_id,status,current_period_end) VALUES ('${id}','active',now()+interval '1 day');
 INSERT INTO folders(account_id,name) VALUES ('${id}','Books');`);
  assert.equal((await db.query("SELECT * FROM folders")).rows.length, 1);
  await db.exec(`SET app.account_id='${other}'`);
  assert.equal((await db.query("SELECT * FROM folders")).rows.length, 0);
  await assert.rejects(
    db.query("INSERT INTO folders(account_id,name) VALUES ($1,'Other')", [id]),
    { code: "42501" },
  );
  await db.exec("RESET ROLE; SET ROLE pro_worker");
  await assert.rejects(db.query("SELECT * FROM accounts"), { code: "42501" });
  const publicId = crypto.randomUUID();
  await db.query(
    "INSERT INTO public_feeds(id,normalized_url) VALUES ($1,'https://example.test/feed')",
    [publicId],
  );
  const item = { id: "a".repeat(64), title: "Test", date: 1, body: "Hello" };
  await saveEntries(db, null, publicId, [item, item], false);
  await saveEntries(db, null, publicId, [{ ...item, title: "New" }], false);
  assert.deepEqual((await db.query("SELECT title FROM public_entries")).rows, [
    { title: "New" },
  ]);
  await db.exec(`RESET ROLE; SET ROLE pro_app; SET app.account_id='${id}'`);
  const privateId = crypto.randomUUID();
  await db.query(
    "INSERT INTO private_feeds(account_id,id,encrypted_url,wrapped_data_key,kms_key_id) VALUES ($1,$2,'test','test','localhost-aes-gcm-v1')",
    [id, privateId],
  );
  const previewId = crypto.randomUUID();
  await db.query("INSERT INTO private_feeds(account_id,id,encrypted_url,wrapped_data_key,kms_key_id) VALUES ($1,$2,'test','test','preview:v1')", [id, previewId]);
  await db.query("INSERT INTO private_feed_jobs(account_id, feed_id) VALUES ($1,$2),($1,$3)", [id, privateId, previewId]);
  await db.exec("RESET ROLE; SET ROLE pro_worker; BEGIN");
  process.env.VERCEL_ENV = "preview";
  assert.deepEqual((await claimPrivateJobs(db)).map(r => r.feed_id), [previewId]);
  delete process.env.VERCEL_ENV;
  assert.deepEqual((await claimPrivateJobs(db)).map(r => r.feed_id), [privateId]);
  await db.exec("COMMIT");
  await saveEntries(db, id, privateId, [item], true);
  assert.equal(
    (await db.query("SELECT * FROM private_entries")).rows.length,
    1,
  );
  await db.exec(`SET app.account_id='${other}'`);
  assert.equal(
    (await db.query("SELECT * FROM private_entries")).rows.length,
    0,
  );
  await db.exec(`SET app.account_id='${id}'`);
  const many = Array.from({ length: 30 }, (_, n) => ({
    ...item,
    id: n.toString(16).padStart(64, "0"),
    markup: "x".repeat(150000),
  }));
  await saveEntries(db, id, privateId, many, true);
  await db.exec("RESET ROLE; SET ROLE pro_app");
  await db.query(
    "INSERT INTO public_feed_memberships(account_id,feed_id) VALUES ($1,$2)",
    [id, publicId],
  );
  // Two private feeds (including the other key scope) and one public feed.
  assert.deepEqual(await feedCapacity(db, id), { remaining: 97, privateCount: 2 });
  await db.query(
    "INSERT INTO billing_subscriptions(stripe_subscription_id,account_id,status,current_period_end,tier) VALUES ('s1',$1,'active',now()+interval '1 day','plus')",
    [id],
  );
  assert.equal((await feedCapacity(db, id)).remaining, 497);
  await db.exec("BEGIN");
  await db.query(
    `WITH added AS (
       INSERT INTO public_feeds(normalized_url)
       SELECT 'https://example.test/' || n FROM generate_series(1,497) n RETURNING id
     )
     INSERT INTO public_feed_memberships(account_id,feed_id) SELECT $1,id FROM added`, [id],
  );
  assert.equal((await feedCapacity(db, id)).remaining, 0);
  await db.exec("ROLLBACK");
  await db.exec("UPDATE billing_subscriptions SET current_period_end=now()-interval '1 day'");
  assert.equal((await feedCapacity(db, id)).remaining, 97);
  await db.exec("UPDATE billing_subscriptions SET status='canceled', current_period_end=now()+interval '1 day'");
  assert.equal((await feedCapacity(db, id)).remaining, 97);
  let pages = 0;
  const library = await readLibrary(async (cursor) => {
    pages++;
    const page = await libraryPage(db, id, cursor === "start" ? null : cursor);
    assert.ok(Buffer.byteLength(JSON.stringify(page)) < 4000000);
    return page;
  });
  assert.equal(pages, 2);
  assert.equal(library.feeds.length, 2);
  process.env.VERCEL_ENV = "preview";
  const preview = await libraryPage(db, id, null);
  assert.equal(preview.feeds.find(f => f.kind === "private").feed_id, previewId);
  assert.ok(!preview.entries.some(e => e.feed_id === privateId));
  delete process.env.VERCEL_ENV;
  assert.equal(
    library.feeds.find((f) => f.kind === "private").items.length,
    31,
  );
  assert.equal(library.feeds.find((f) => f.kind === "public").items.length, 1);
  await db.query("INSERT INTO public_entry_state(account_id,feed_id,item_id,is_starred) VALUES($1,$2,$3,true)",[id,publicId,item.id]);
  await db.exec(`RESET ROLE; SET ROLE pro_worker; SET app.account_id='${other}'`);
  await saveEntries(db,null,publicId,[{...item,id:"b".repeat(64)}],false);
  await db.exec("UPDATE public_entries SET first_seen_at=now()-interval '90 days'");
  await db.query("SELECT prune_public_feed_entries($1)",[publicId]);
  assert.deepEqual((await db.query("SELECT item_id FROM public_entries")).rows,[{item_id:item.id}]);
  await db.exec("RESET ROLE; UPDATE rss_migrations SET checksum='changed'");
  await assert.rejects(migrate(db), /changed/);
});
