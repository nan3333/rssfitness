import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import pg from "pg";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { migrate } from "../db/migrate.js";
import * as library from "../lib/server/library.js";

test("incremental library reuses unchanged collections, tracks visible revisions and isolates each partial page", async (t) => {
  const db = new PGlite({ extensions: { pgcrypto } });
  t.after(() => db.close());
  await migrate(db, { log() {} });
  const account = randomUUID(),
    device = randomUUID(),
    other = randomUUID();
  const pub = randomUUID(),
    priv = randomUUID(),
    outsider = randomUUID(),
    hidden = randomUUID();
  const bearer = randomBytes(32).toString("base64url");
  const hex = createHash("sha256").update(bearer).digest("hex");
  await db.exec(`
    INSERT INTO accounts(id) VALUES ('${account}'),('${other}');
    INSERT INTO entitlements(account_id,status,current_period_end) VALUES ('${account}','active',now()+interval '1 day');
    INSERT INTO devices(id,account_id,platform) VALUES ('${device}','${account}','chrome');
    INSERT INTO device_access_tokens(token_hash,account_id,device_id,expires_at)
      VALUES (decode('${hex}','hex'),'${account}','${device}',now()+interval '1 day');
    INSERT INTO public_feeds(id,normalized_url) VALUES ('${pub}','https://example.test/1'),('${outsider}','https://example.test/2');
    INSERT INTO public_feed_memberships(account_id,feed_id) VALUES ('${account}','${pub}'),('${other}','${outsider}');
    INSERT INTO private_feeds(account_id,id,encrypted_url,wrapped_data_key,kms_key_id)
      VALUES ('${account}','${priv}','private-url','key','preview:v1'),
             ('${account}','${hidden}','other-url','key','production:v1');
    INSERT INTO public_entries(feed_id,item_id,first_seen_at,body)
      SELECT '${pub}',lpad(to_hex(i),64,'0'),now()+make_interval(secs=>i),'public article' FROM generate_series(1,650) i;
    INSERT INTO public_entries(feed_id,item_id,body) VALUES ('${outsider}',repeat('a',64),'other article');
    INSERT INTO private_entries(account_id,feed_id,item_id,body)
      VALUES ('${account}','${priv}',repeat('b',64),'private article'),('${account}','${hidden}',repeat('c',64),'wrong namespace');
    SET ROLE pro_app;`);
  const hook = registerHooks({
    resolve(name, context, next) {
      if (name.endsWith("/server/collection.js"))
        return { shortCircuit: true, url: "data:text/javascript,export function scheduleCollection(){}" };
      if (name !== "@clerk/nextjs/server") return next(name, context);
      return {
        shortCircuit: true,
        url: "data:text/javascript,export const auth=async()=>({isAuthenticated:false})",
      };
    },
  });
  t.after(() => hook.deregister());
  const { GET } = await import("../app/api/v1/library/route.js");
  process.env.DATABASE_URL = "postgres://fixture:replace-me@localhost/test";
  process.env.VERCEL_ENV = "preview";
  t.mock.method(pg.Pool.prototype, "connect", async () => ({ query: db.query.bind(db), release() {} }));
  const get = async (query, status = 200, token = bearer) => {
    const res = await GET(
      new Request("https://example.test/api/v1/library?" + query, {
        headers: { authorization: "Bearer " + token },
      }),
    );
    const data = await res.json();
    assert.equal(res.status, status, data.error);
    assert.equal(res.headers.get("cache-control"), "no-store");
    return data;
  };
  const manifest = () => get("cursor=start&sync=1");
  const compact = "cursor=start&sync=1&compact=1";
  const first = await manifest();
  assert.equal(first.sync, 1);
  assert.equal(first.accountId, account);
  assert.deepEqual(Object.keys(first.versions).sort(), [pub, priv].sort());
  assert.deepEqual(first.counts, { [pub]: 100, [priv]: 1 });
  for (const version of Object.values(first.versions)) assert.match(version, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(first), /entries|private-url|other-url|article|b{64}/);
  const legacy = await get("cursor=start");
  assert.equal(legacy.entries.length, 101);
  assert.equal(legacy.versions, undefined);
  assert.equal(legacy.counts, undefined);
  for (const field of ["feeds", "storage", "sidebarOrder", "folders", "feedLimit"])
    assert.deepEqual(first[field], legacy[field]);
  // 101 items over just two feeds should keep using selective pages.
  assert.deepEqual(await get(compact), first);
  for (const query of [
    "sync=1",
    "cursor=start&sync=1&pending=1",
    "cursor=start&sync=1&cursor=start",
    "cursor=start&sync=1&sync=1",
    "cursor=start&sync=2",
    "cursor=start&feeds=",
    "cursor=start&feeds=bogus",
    "cursor=start&feeds=" + Array.from({ length: 41 }, randomUUID).join(","),
    "cursor=start&feeds=" + pub + "," + pub,
    "cursor=start&feeds=" + pub + "&sync=1",
    "cursor=start&feeds=" + pub + "&feeds=" + priv,
    "cursor=start&compact=1",
    "cursor=start&sync=1&known=" + "f".repeat(64),
    "cursor=start&sync=1&compact=0",
    compact + "&compact=1",
    compact + "&feeds=" + pub,
    compact + "&pending=1",
    compact + "&known=",
    compact + "&known=" + "F".repeat(64),
    compact + "&known=" + "f".repeat(63),
    compact + ("&known=" + "f".repeat(64)).repeat(2),
  ])
    await get(query, 400);
  await get("cursor=start&sync=1", 401, "x".repeat(43));
  await get(compact, 401, "x".repeat(43));

  // Source check time and metadata are already in the manifest. Neither
  // an invisible old article nor another tenant's state changes the version.
  await db.exec(`RESET ROLE;
    UPDATE public_feeds SET checked_at=now() WHERE id='${pub}';
    UPDATE public_entries SET body='not visible' WHERE item_id=lpad('1',64,'0');
    UPDATE public_feed_memberships SET display_title='renamed' WHERE account_id='${account}';
    INSERT INTO public_feed_memberships(account_id,feed_id) VALUES ('${other}','${pub}');
    INSERT INTO public_entry_state(account_id,feed_id,item_id,is_starred)
      VALUES ('${other}','${pub}',lpad('1',64,'0'),true);
    SET ROLE pro_app;`);
  const idle = await manifest();
  assert.deepEqual(idle.versions, first.versions);
  assert.equal(idle.feeds.find((f) => f.feed_id === pub).display_title, "renamed");
  await db.exec(`RESET ROLE;
    UPDATE public_entries SET body='changed' WHERE item_id=lpad(to_hex(650),64,'0');
    SET ROLE pro_app;`);
  const changed = await manifest();
  assert.notEqual(changed.versions[pub], first.versions[pub]);
  assert.equal(changed.versions[priv], first.versions[priv]);
  await db.exec(`RESET ROLE;
    INSERT INTO private_entry_state(account_id,feed_id,item_id,is_read)
      VALUES ('${account}','${priv}',repeat('b',64),true);
    INSERT INTO public_entry_state(account_id,feed_id,item_id,is_starred)
      SELECT '${account}',feed_id,item_id,true FROM public_entries WHERE feed_id='${pub}';
    SET ROLE pro_app;`);
  const starred = await manifest();
  assert.deepEqual(starred.counts, { [pub]: 650, [priv]: 1 });
  for (const id of [pub, priv]) assert.notEqual(starred.versions[id], changed.versions[id]);
  const slice = (ids, cursor = "start") => get("cursor=" + cursor + "&feeds=" + ids.join(","));
  const a = await slice([pub, hidden, outsider]);
  assert.equal(a.partial, true);
  assert.equal(a.entries.length, 500);
  assert.equal(a.feeds, undefined);
  const b = await slice([pub, hidden, outsider], a.next);
  assert.equal(b.entries.length, 150);
  assert.equal(b.next, undefined);
  assert.ok([...a.entries, ...b.entries].every((item) => item.feed_id === pub && item.starred));
  assert.equal(new Set([...a.entries, ...b.entries].map((item) => item.id)).size, 650);
  assert.equal((await slice([priv])).entries[0].read, true);
  // An edit can be reverted while an intermediate page is in flight.
  // The closing validator must still invalidate that page.
  await db.exec(`RESET ROLE;
    UPDATE public_entry_state SET is_read=true WHERE account_id='${account}' AND item_id=lpad('1',64,'0');
    UPDATE private_entry_state SET is_read=false WHERE account_id='${account}'; SET ROLE pro_app`);
  assert.equal((await slice([pub])).entries[0].read, true);
  assert.equal((await slice([priv])).entries[0].read, false);
  await db.exec(`RESET ROLE;
    UPDATE public_entry_state SET is_read=false WHERE account_id='${account}' AND item_id=lpad('1',64,'0');
    UPDATE private_entry_state SET is_read=true WHERE account_id='${account}'; SET ROLE pro_app`);
  const reverted = await manifest();
  for (const id of [pub, priv]) assert.notEqual(reverted.versions[id], starred.versions[id]);
  await db.exec(`RESET ROLE;
    DELETE FROM public_entries WHERE item_id=lpad('1',64,'0');
    DELETE FROM private_entries WHERE feed_id='${priv}';
    SET ROLE pro_app;`);
  const removed = await manifest();
  assert.deepEqual(removed.counts, { [pub]: 649, [priv]: 0 });
  for (const id of [pub, priv]) assert.notEqual(removed.versions[id], reverted.versions[id]);
  assert.deepEqual((await slice([priv])).entries, []);
  await db.exec(`RESET ROLE;
    UPDATE public_feed_memberships SET removed_at=now() WHERE account_id='${account}';
    SET ROLE pro_app;`);
  assert.deepEqual((await slice([pub], a.next)).entries, []);
  assert.deepEqual(Object.keys((await manifest()).versions), [priv]);
  assert.deepEqual((await manifest()).counts, { [priv]: 0 });
  const { POST } = await import("../app/api/v1/feeds/public/import/route.js");
  const rejoin = async () => {
    const res = await POST(
      new Request("https://example.test/api/v1/feeds/public/import", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + bearer },
        body: JSON.stringify({
          feeds: [{ url: "https://example.test/1", publicConfirmed: true, states: [] }],
        }),
      }),
    );
    assert.ok(res.ok);
    return (await manifest()).versions[pub];
  };
  const restored = await rejoin();
  assert.notEqual(restored, removed.versions[pub]);
  assert.equal(await rejoin(), restored);
  await t.test("compact reads match the scoped full reader and validate all metadata", async () => {
    await db.exec(`RESET ROLE;
      DELETE FROM public_entries WHERE feed_id='${pub}' AND item_id>lpad(to_hex(100),64,'0');
      INSERT INTO private_entries(account_id,feed_id,item_id,body)
        VALUES ('${account}','${priv}',repeat('b',64),'private article');
      SET ROLE pro_app;`);
    const snapshot = await get(compact);
    assert.equal(snapshot.compact, true);
    assert.match(snapshot.stamp, /^[a-f0-9]{64}$/);
    assert.deepEqual(snapshot.sizes, snapshot.feeds.map(f => f.items.length));
    assert.equal(snapshot.sizes.reduce((n,x) => n+x, 0), 100);
    const { compact: flag, sizes, sync, stamp, ...full } = snapshot;
    assert.equal(sync, 1);
    assert.deepEqual(full, await get(""));
    assert.doesNotMatch(JSON.stringify(snapshot), /private-url|other article|wrong namespace/);
    const check = compact + "&known=" + stamp;
    assert.deepEqual(await get(check), { sync: 1, accountId: account, unchanged: true, stamp });
    await get(check, 401, "x".repeat(43));
    assert.deepEqual(await get(compact + "&known=" + "0".repeat(64)), snapshot);
    let previous = snapshot;
    async function change(sql) {
      await db.exec("RESET ROLE; " + sql + "; SET ROLE pro_app");
      const next = await get(compact + "&known=" + previous.stamp);
      assert.equal(next.compact, true);
      assert.notEqual(next.stamp, previous.stamp);
      previous = next;
      return next;
    }
    await change(`UPDATE private_feeds SET display_title='new' WHERE id='${priv}'`);
    await change(`INSERT INTO folders(account_id,name) VALUES ('${account}','added')`);
    await change(`INSERT INTO account_settings(account_id,settings)
      VALUES ('${account}','{"sidebarOrder":["${priv}","${pub}"]}')`);
    const plus = await change(`INSERT INTO billing_subscriptions(stripe_subscription_id,account_id,status,current_period_end,tier)
      VALUES ('fixture','${account}','active',now()+interval '1 day','plus')`);
    assert.equal(plus.feedLimit, 500);
    const edited = await change(`UPDATE private_entry_state SET is_read=false WHERE feed_id='${priv}'`);
    assert.equal(edited.feeds.find(f => f.feed_id===priv).items[0].read, false);
    await change(`UPDATE public_entries SET body='visible edit' WHERE feed_id='${pub}'`);
    await change(`DELETE FROM public_entries WHERE feed_id='${pub}'`);
    // Escaped JSON can overflow the budget even when the raw body fits.
    for (const markup of ["repeat(chr(34),40000)", "repeat('x',90000)"]) {
      await db.exec(`RESET ROLE; UPDATE private_entries SET markup=${markup} WHERE feed_id='${priv}'; SET ROLE pro_app`);
      const fallback = await get(compact + "&known=" + previous.stamp);
      const { oversized, ...index } = fallback;
      assert.match(oversized, /^[a-f0-9]{64}$/);
      assert.deepEqual(index, await manifest());
      assert.deepEqual(await get(compact + "&known=" + oversized), fallback);
      // This client has no query method. Any repeat of the body probe fails.
      assert.deepEqual(await library.compactLibrary({}, index, oversized), fallback);
    }
    await change(`DELETE FROM private_entries WHERE feed_id='${priv}'`);
    const empty = await change(`DELETE FROM public_feed_memberships WHERE account_id='${account}';
      DELETE FROM private_feeds WHERE account_id='${account}'`);
    assert.deepEqual(empty.feeds, []);
    assert.deepEqual(empty.sizes, []);
  });
  await db.exec("RESET ROLE; UPDATE entitlements SET status='inactive'; SET ROLE pro_app");
  await get("cursor=start&sync=1", 402);
  await get("cursor=start&feeds=" + priv, 402);
  await get(compact, 402);
});

test("manifest tracks paused public stars, resumption, retention and same-transaction replacements", async (t) => {
  const db = new PGlite({ extensions: { pgcrypto } });
  t.after(() => db.close());
  await migrate(db, { log() {} });
  const account = randomUUID(),
    pub = randomUUID();
  await db.exec(`
    INSERT INTO accounts(id) VALUES ('${account}');
    INSERT INTO public_feeds(id,normalized_url) VALUES ('${pub}','https://example.test/paused');
    INSERT INTO public_feeds(normalized_url) SELECT 'https://example.test/'||i FROM generate_series(1,499) i;
    INSERT INTO public_feed_memberships(account_id,feed_id,created_at)
      SELECT '${account}',id,CASE WHEN id='${pub}' THEN now() ELSE now()-interval '1 day' END FROM public_feeds;
    INSERT INTO public_entries(feed_id,item_id,body) VALUES
      ('${pub}',repeat('d',64),'first'), ('${pub}',repeat('e',64),'second');
    INSERT INTO public_entry_state(account_id,feed_id,item_id,is_starred)
      VALUES ('${account}','${pub}',repeat('d',64),true);
    SET ROLE pro_app; SET app.account_id='${account}';`);
  let calls = 0;
  const instrumented = {
    query(sql, params) {
      calls++;
      return db.query(sql, params);
    },
  };
  const manifest = () => library.libraryManifest(instrumented, account);
  const version = async () => (await manifest()).versions[pub];
  const entries = async () => (await library.libraryPage(db, account, null, [pub])).entries.length;
  const paused = await manifest();
  assert.equal(calls, 4);
  assert.equal(Object.keys(paused.versions).length, 500);
  assert.equal(Object.keys(paused.counts).length, 500);
  assert.equal(paused.counts[pub], 1);
  assert.equal(paused.feeds.filter((f) => f.paused).length, 400);
  assert.equal(await entries(), 1);
  await db.exec(`RESET ROLE;
    UPDATE public_entries SET body='invisible' WHERE item_id=repeat('e',64);
    SET ROLE pro_app;`);
  assert.equal(await version(), paused.versions[pub]);
  await db.exec(`UPDATE public_feed_memberships SET preferred=true WHERE feed_id='${pub}'`);
  const resumed = await version();
  assert.equal((await manifest()).counts[pub], 2);
  assert.notEqual(resumed, paused.versions[pub]);
  assert.equal(await entries(), 2);
  await db.exec(`BEGIN; RESET ROLE;
    UPDATE public_entries SET body='replacement' WHERE item_id=repeat('e',64); SET ROLE pro_app`);
  const replaced = await version();
  assert.notEqual(replaced, resumed);
  await db.exec(`RESET ROLE;
    UPDATE public_entries SET body='again' WHERE item_id=repeat('e',64); SET ROLE pro_app`);
  assert.notEqual(await version(), replaced);
  await db.exec("ROLLBACK");
  assert.equal(await version(), resumed);
  await db.exec(`UPDATE public_feed_memberships SET preferred=false WHERE feed_id='${pub}';
    INSERT INTO billing_subscriptions(stripe_subscription_id,account_id,status,current_period_end,tier)
    VALUES ('fixture-plus','${account}','active',now()+interval '1 day','plus')`);
  assert.equal((await manifest()).feeds.filter((f) => f.paused).length, 0);
  assert.equal(await entries(), 2);
  await db.exec("UPDATE billing_subscriptions SET current_period_end=now()-interval '1 minute'");
  assert.equal(await entries(), 1);
  assert.equal(await version(), paused.versions[pub]);
  await t.test("500 thin feeds use one bounded projection, idle skips it, and 501 entries use paging", async () => {
    await db.exec(`RESET ROLE;
      UPDATE billing_subscriptions SET current_period_end=now()+interval '1 day';
      UPDATE public_feeds SET title='Scheduled trial',normalized_url=
        'https://example.test/qa-feed.xml?run='||id::text||'&n=500';
      DELETE FROM public_entries WHERE item_id=repeat('e',64);
      INSERT INTO public_entries(feed_id,item_id,title,body,markup)
        SELECT id,repeat('c',64),'Scheduled test','One item','One item'
        FROM public_feeds WHERE id!='${pub}';
      SET ROLE pro_app;`);
    const index = { ...await manifest(), feedLimit: 500 };
    assert.equal(Object.values(index.counts).filter(n => n===1).length, 500);
    calls = 0;
    const result = await library.compactLibrary(instrumented, index);
    assert.equal(calls, 1);
    assert.equal(result.compact, true);
    assert.ok(result.feeds.every(f => f.items.length === 1));
    assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 64 * 1024 + 640 * 500);
    const reordered = { ...index, feeds: [...index.feeds].reverse() };
    const idle = await library.compactLibrary(instrumented, reordered, result.stamp);
    assert.deepEqual(idle, { sync: 1, accountId: account, unchanged: true, stamp: result.stamp });
    assert.equal(calls, 1);
    await db.exec(`RESET ROLE;
      INSERT INTO public_entries(feed_id,item_id) VALUES ('${pub}',repeat('e',64));
      SET ROLE pro_app;`);
    const grown = { ...await manifest(), feedLimit: 500 };
    calls = 0;
    assert.equal(await library.compactLibrary(instrumented, grown, result.stamp), grown);
    assert.equal(calls, 0);
  });
});
