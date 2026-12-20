import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { migrate } from "../db/migrate.js";
import {
  checkoutUrl,
  collectionLimit,
  reserveCollectionSeat,
} from "../lib/server/checkout.js";
import { libraryPage } from "../lib/server/library.js";
import { claimJobs } from "../worker/collect.js";
import { saveEntries } from "../worker/entries.js";

test("live capacity requires an explicit safe ceiling even when checkout is enabled", () => {
  const live = {
    STRIPE_SECRET_KEY: "rk_live_fixture",
    LIVE_CHECKOUT: "enabled",
  };
  for (const bad of [undefined, "", "0", "3", "-1", "1.5", " 2", "2x"])
    assert.equal(
      collectionLimit({ ...live, COLLECTION_ACCOUNT_LIMIT: bad }),
      0,
    );
  assert.equal(collectionLimit({ ...live, COLLECTION_ACCOUNT_LIMIT: "2" }), 2);
  assert.equal(
    collectionLimit({
      ...live,
      COLLECTION_ACCOUNT_LIMIT: "2",
      FEED_REFRESH_MINUTES: "30",
    }),
    0,
  );
  assert.equal(
    collectionLimit({
      ...live,
      COLLECTION_ACCOUNT_LIMIT: "1",
      FEED_REFRESH_MINUTES: "30",
    }),
    1,
  );
  assert.equal(collectionLimit({ STRIPE_SECRET_KEY: "rk_test_fixture" }), null);
});

test("occupied accounts include in-flight sessions, renewals and grace without double counting", async (t) => {
  const db = new PGlite({ extensions: { pgcrypto } });
  t.after(() => db.close());
  const a = crypto.randomUUID(),
    b = crypto.randomUUID();
  const old = process.env.COLLECTION_ACCOUNT_LIMIT;
  t.after(() => {
    if (old === undefined) delete process.env.COLLECTION_ACCOUNT_LIMIT;
    else process.env.COLLECTION_ACCOUNT_LIMIT = old;
  });
  process.env.COLLECTION_ACCOUNT_LIMIT = "1";
  await db.exec(
    "CREATE EXTENSION pgcrypto; CREATE ROLE fixture_owner CREATEROLE; GRANT CREATE ON SCHEMA public TO fixture_owner; SET ROLE fixture_owner",
  );
  await migrate(db, { log() {} });
  await db.exec(`RESET ROLE; SET ROLE pro_app; SET app.account_id='${a}';
    INSERT INTO accounts(id) VALUES ('${a}');
    INSERT INTO billing_checkout_attempts(account_id,price_id,customer_id) VALUES ('${a}','one','fixture');
    SET app.account_id='${b}'; INSERT INTO accounts(id) VALUES ('${b}')`);
  const check = () => reserveCollectionSeat(db, b);
  const refused = () =>
    assert.rejects(check(), { status: 503, code: "CHECKOUT_CAPACITY_REACHED" });
  await refused();
  process.env.DATABASE_URL = "postgres://fixture:replace-me@fixture.invalid/db";
  t.mock.method(pg.Pool.prototype, "connect", async () => ({
    query: db.query.bind(db),
    release() {},
  }));
  await db.query(
    "INSERT INTO billing_customers(account_id,stripe_customer_id) VALUES ($1,'fixtureB')",
    [b],
  );
  await assert.rejects(checkoutUrl({}, b, "fixtureB", "price"), {
    status: 503,
    code: "CHECKOUT_CAPACITY_REACHED",
  });
  assert.equal(
    (await db.query("SELECT * FROM billing_checkout_attempts")).rows.length,
    0,
  );
  await db.exec(`SET app.account_id='${a}'`);
  await reserveCollectionSeat(db, a);
  await db.exec(`INSERT INTO billing_subscriptions(stripe_subscription_id,account_id,status,current_period_end)
    VALUES ('one','${a}','active',now()+interval '1 day');
    INSERT INTO entitlements(account_id,status,current_period_end) VALUES ('${a}','grace',now()+interval '1 day');
    SET app.account_id='${b}'`);
  process.env.COLLECTION_ACCOUNT_LIMIT = "2";
  await check();
  process.env.COLLECTION_ACCOUNT_LIMIT = "1";
  await db.exec(`SET app.account_id='${a}'; DELETE FROM billing_checkout_attempts;
    UPDATE entitlements SET status='inactive'; SET app.account_id='${b}'`);
  await refused();
  await db.exec(`SET app.account_id='${a}'; UPDATE billing_subscriptions SET status='canceled';
    UPDATE entitlements SET status='grace'; SET app.account_id='${b}'`);
  await refused();
  await db.exec(
    `SET app.account_id='${a}'; UPDATE entitlements SET current_period_end=now()-interval '1 day'; SET app.account_id='${b}'`,
  );
  await check();
  await db.exec("RESET ROLE; SET ROLE pro_worker");
  await assert.rejects(db.query("SELECT collection_seat_available(1)"), {
    code: "42501",
  });
});

test("bounded windows preserve old stars across page breaks and sparse Plus libraries", async (t) => {
  const db = new PGlite({ extensions: { pgcrypto } });
  t.after(() => db.close());
  await migrate(db, { log() {} });
  const account = crypto.randomUUID();
  await db.exec(`INSERT INTO accounts(id) VALUES ('${account}');
    INSERT INTO billing_subscriptions(stripe_subscription_id,account_id,status,current_period_end,tier)
      VALUES ('one','${account}','active',now()+interval '1 day','plus');
    INSERT INTO entitlements(account_id,status,current_period_end) VALUES ('${account}','active',now()+interval '1 day');
    INSERT INTO public_feeds(normalized_url) SELECT 'https://feeds.invalid/'||i FROM generate_series(1,5001) i;
    INSERT INTO public_feed_jobs(feed_id,available_at) SELECT id,now()+interval '1 day' FROM public_feeds;
    INSERT INTO public_feed_memberships(account_id,feed_id) SELECT '${account}',id FROM public_feeds ORDER BY id LIMIT 500;
    ANALYZE public_feed_jobs; ANALYZE public_feed_active_counts; SET ROLE pro_worker;`);
  let idleIndex = false;
  const idle = await claimJobs({
    async query(sql, args) {
      if (sql.includes("FROM public_feed_jobs")) {
        const plan = await db.query(
          "EXPLAIN (ANALYZE,FORMAT JSON) " + sql,
          args,
        );
        idleIndex = JSON.stringify(plan.rows).includes("public_jobs_due_idx");
      }
      return db.query(sql, args);
    },
  });
  assert.equal(idle.public.length, 0);
  assert.ok(idleIndex);
  await db.exec(`RESET ROLE;
    INSERT INTO public_entries(feed_id,item_id,first_seen_at)
      SELECT f.feed_id,lpad(to_hex(i),64,'0'),now()+make_interval(secs=>i)
      FROM (SELECT feed_id FROM public_feed_memberships ORDER BY feed_id LIMIT 1) f CROSS JOIN generate_series(1,1151) i;
    INSERT INTO public_entry_state(account_id,feed_id,item_id,is_starred)
      SELECT '${account}',feed_id,item_id,true FROM public_entries WHERE item_id<=lpad(to_hex(1050),64,'0');
    INSERT INTO public_entries(feed_id,item_id)
      SELECT feed_id,repeat('0',64) FROM public_feed_memberships ORDER BY feed_id DESC LIMIT 1;
    SET ROLE pro_app; SET app.account_id='${account}'`);
  const queries = [];
  const observed = {
    query(sql, params) {
      if (sql.includes("CROSS JOIN LATERAL")) queries.push(params[3].length);
      return db.query(sql, params);
    },
  };
  const first = await libraryPage(observed, account);
  assert.deepEqual(queries, [8]);
  const second = await libraryPage(observed, account, first.next);
  assert.deepEqual(queries, [8, 8]);
  const final = await libraryPage(observed, account, second.next);
  const rows = [...first.entries, ...second.entries, ...final.entries];
  assert.equal(final.next, undefined);
  assert.ok(Math.max(...queries) <= 32);
  assert.equal(rows.length, 1151);
  assert.equal(new Set(rows.map((e) => e.id)).size, 1151);
  assert.equal(rows.filter((e) => e.starred).length, 1050);
  assert.equal(rows.at(-1).id, "0".repeat(64));
  // Replacing a page of markup-heavy stories must bound bytes crossing the
  // database connection, even though the item cap alone permits 501 rows.
  await db.exec(`RESET ROLE; UPDATE public_entries SET markup=repeat('a',150000)
    WHERE item_id<=lpad(to_hex(40),64,'0'); SET ROLE pro_app`);
  let largest = 0;
  const heavy = await libraryPage(
    {
      async query(sql, params) {
        const result = await db.query(sql, params);
        largest = Math.max(
          largest,
          Buffer.byteLength(JSON.stringify(result.rows)),
        );
        return result;
      },
    },
    account,
  );
  assert.ok(largest < 4200000);
  assert.ok(Buffer.byteLength(JSON.stringify(heavy)) < 4000000);
  // The first page also carries the full 500-feed directory.
  assert.equal(heavy.entries.length, 25);
  assert.equal(heavy.entries.at(-1).markup.length, 150000);
  const more = await libraryPage(db, account, heavy.next);
  assert.equal(more.entries[0].id, rows[25].id);
  assert.equal(more.entries[0].markup.length, 150000);
});

test("oversized legacy sources do not strand starred entries or later items", async (t) => {
  const db = new PGlite({ extensions: { pgcrypto } });
  t.after(() => db.close());
  await migrate(db, { log() {} });
  const account = crypto.randomUUID(),
    pub = crypto.randomUUID(),
    priv = crypto.randomUUID();
  const first = "a".repeat(64),
    second = "b".repeat(64);
  process.env.VERCEL_ENV = "preview";
  await db.exec(`INSERT INTO accounts(id) VALUES ('${account}');
    INSERT INTO public_feeds(id,normalized_url) VALUES ('${pub}','https://feeds.invalid/rss');
    INSERT INTO public_feed_memberships(account_id,feed_id) VALUES ('${account}','${pub}');
    INSERT INTO private_feeds(account_id,id,encrypted_url,wrapped_data_key,kms_key_id)
      VALUES ('${account}','${priv}','test','test','preview:v1');
    SET app.account_id='${account}'; SET ROLE pro_worker;`);
  const huge = "https://feeds.invalid/" + "x".repeat(4050000);
  const ok = "https://feeds.invalid/image.jpg";
  for (const [kind, feed] of [
    ["public", pub],
    ["private", priv],
  ]) {
    await saveEntries(
      db,
      account,
      feed,
      [
        {
          id: first,
          title: "Saved",
          body: "Article body",
          link: huge,
          images: [huge, ok],
        },
        { id: second, title: "Next", link: ok, images: [ok] },
      ],
      kind === "private",
    );
    const {
      rows: [stored],
    } = await db.query(
      `SELECT octet_length(link) AS n,octet_length(images::text) AS m FROM ${kind}_entries WHERE feed_id=$1 AND item_id=$2`,
      [feed, first],
    );
    assert.equal(stored.n, 0);
    assert.equal(stored.m, JSON.stringify([ok]).length);
    await db.exec(`UPDATE ${kind}_entries SET link=repeat('x',4050000),images=jsonb_build_array(repeat('z',4050000)) WHERE item_id='${first}';
      RESET ROLE; SET ROLE pro_app;
      INSERT INTO ${kind}_entry_state(account_id,feed_id,item_id,is_read,is_starred)
      VALUES ('${account}','${feed}','${first}',true,true);
      RESET ROLE; SET ROLE pro_worker;`);
  }
  await db.exec("RESET ROLE; SET ROLE pro_app");
  const page = await libraryPage(db, account);
  assert.equal(page.entries.length, 4);
  for (const feed of [pub, priv]) {
    const [saved, next] = page.entries.filter((e) => e.feed_id === feed);
    assert.equal(saved.id, first);
    assert.ok(saved.read && saved.starred);
    assert.equal(saved.title, "Saved");
    assert.equal(saved.body, "Article body");
    assert.equal(saved.link, "");
    assert.deepEqual(saved.images, []);
    assert.equal(next.id, second);
    assert.equal(next.link, ok);
    assert.deepEqual(next.images, [ok]);
  }
  assert.ok(Buffer.byteLength(JSON.stringify(page)) < 4000000);
});
