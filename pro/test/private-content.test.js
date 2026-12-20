import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { randomBytes, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { EventEmitter } from "node:events";
import dns from "node:dns/promises";
import https from "node:https";
import pg from "pg";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { migrate } from "../db/migrate.js";
import { fetchAndParseFeed } from "../lib/server/safe-feed-fetch.js";
import { libraryManifest, libraryPage } from "../lib/server/library.js";
import { maintainPrivateFeed, maintenanceOptions, scopedJobs } from "../scripts/private-maintenance.js";
import { privateContentFilter } from "../lib/server/private-content.js";
import { saveEntries } from "../worker/entries.js";
import { webHost } from "../app/pro/web-host.js";

test("worker maintenance requires matching target, keyring and inventory", () => {
  const env = { VERCEL_ENV:"production", NODE_ENV:"production", RSS_NEON_PROJECT_ID:"test",
    RSS_NEON_BRANCH_ID:"branch", FEED_KEYRING: JSON.stringify({current:"v1",keys:{v1:"a".repeat(64)}}) };
  const args = ["--production", "--expected=12"];
  for (const key of Object.keys(env)) assert.throws(() => maintenanceOptions(args, {...env,[key]:""}));
  for (const invalid of [[],["--apply"],["--preview",args[1]],[args[0],"--expected=-1"],[...args,"apply"]])
    assert.throws(() => maintenanceOptions(invalid, env));
  assert.equal(maintenanceOptions(args,env).write,false);
  assert.equal(maintenanceOptions([...args,"--apply"],env).write,true);
  assert.equal(maintenanceOptions(["--preview",args[1]],{...env,STAGING_JOBS:"1",STRIPE_SECRET_KEY:"rk_test_fixture"}).scope,"preview");
});

test("a root subscription and short tokens leave unrelated articles intact", () => {
  const entry = { title:"A great article", body:"A story with a cat", link:"https://news.test/articles/123",
    images:["https://news.test/images.jpg"], markup:"<p>Article</p>" };
  for (const source of ["https://news.test/", "https://news.test/rss?token=a"]) {
    const filter = privateContentFilter([source], {token:"a"});
    assert.deepEqual(filter.item(entry),entry);
    assert.equal(filter.clean(source + "#item"),"");
    assert.equal(filter.clean('<a href="' + source + '">private</a>'),"");
    assert.equal(filter.clean("Bearer a"),"");
  }
});

test("private retry, collection, repair and export preserve identity without the source address", async t => {
  const db = new PGlite({ extensions: { pgcrypto } });
  t.after(() => db.close());
  await migrate(db, { log() {} });
  const id = randomUUID();
  await db.exec(`SET ROLE pro_app; SET app.account_id='${id}'; INSERT INTO accounts(id) VALUES ('${id}')`);
  const keys = { v1: randomBytes(32).toString("hex") };
  delete process.env.LOCAL_FEED_KEY;
  Object.assign(process.env, {
    DATABASE_URL: "postgres://test:replace-me@fixture.invalid/db",
    VERCEL_ENV: "preview", FEED_KEYRING: JSON.stringify({ keys, current: "v1" }),
  });
  t.mock.method(pg.Pool.prototype, "connect", async () => ({ query: db.query.bind(db), release() {} }));
  t.mock.method(dns, "lookup", async () => [{ address: "1.1.1.1", family: 4 }]);
  const hooks = registerHooks({ resolve(name, context, next) {
    if (name.endsWith("/server/auth.js") || name.endsWith("/server/collection.js")) {
      const source = `export const requireAccount=async()=>({accountId:"${id}"});
        export let count=0; export const scheduleCollection=()=>{count++};`;
      return { url: "data:text/javascript," + encodeURIComponent(source), shortCircuit: true };
    }
    return next(name, context);
  }});
  const { POST } = await import("../app/api/v1/feeds/private/route.js");
  const dispatch = await import("../lib/server/collection.js");
  hooks.deregister();
  const secret = "fixturePrivateValue";
  const url = "https://publisher.test/channel?token=" + secret;
  const auth = { type: "bearer", token: "fixtureBearer" };
  const submit = async extra => POST(new Request("https://reader.test/api/v1/feeds/private", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ url, auth, title: url, ...extra }),
  }));
  const first = await submit();
  assert.equal(first.status, 201);
  const feed = (await first.json()).id;
  keys.v2 = randomBytes(32).toString("hex");
  process.env.FEED_KEYRING = JSON.stringify({ keys, current: "v2" });
  const retry = await submit();
  assert.equal(retry.status, 200);
  assert.equal((await retry.json()).id, feed);
  const states = Array.from({ length: 401 }, (_, i) => ({
    itemId: i.toString(16).padStart(64, "0"), read: true, starred: true,
  }));
  assert.equal((await submit({expectedAccountId:randomUUID(),states})).status,409);
  for (const batch of [states.slice(0,400), states.slice(400), states.slice(400)])
    assert.equal((await submit({expectedAccountId:id, states:batch})).status,200);
  assert.equal((await db.query("SELECT * FROM private_entry_state WHERE is_starred")).rows.length,401);
  assert.equal(dispatch.count, 1);
  for (const table of ["private_feeds","private_feed_jobs"])
    assert.equal((await db.query("SELECT * FROM " + table)).rows.length, 1);
  const body = `<rss><channel><title>${url}</title>
    <item><title>One</title><link>#item-1</link><description>${secret}</description></item>
    <item><title>Two</title><link>/safe</link><description>fixtureBearer</description>
      <enclosure type="audio/mpeg" url="/audio?token=${secret}"/></item></channel></rss>`;
  t.mock.method(https,"get",(_,opts,cb) => {
    cb(Object.assign(Readable.from([Buffer.from(body)]), {statusCode:200,headers:{etag:secret}}));
    return new EventEmitter();
  });
  const data = await fetchAndParseFeed(url,auth);
  assert.equal(data.items.length,2);
  assert.equal(data.items[0].link,"");
  assert.equal(data.items[1].link,"https://publisher.test/safe");
  const safe = obj => assert.doesNotMatch(JSON.stringify(obj), /fixturePrivateValue|fixtureBearer/);
  safe(data);
  await saveEntries(db,id,feed,[data.items[0],...data.items],true);
  const dates = (await db.query("SELECT published_at FROM private_entries ORDER BY title")).rows;
  assert.ok(dates[0].published_at > dates[1].published_at);
  // The staging rehearsal replaces credentials on a feed without pubDate.
  // The same GUID must not move or invalidate its slice on every refresh.
  const version = async () => (await libraryManifest(db,id)).versions[feed];
  const original = await version();
  assert.ok(original);
  const published = async () => (await db.query(
    "SELECT published_at FROM private_entries WHERE account_id=$1 AND feed_id=$2 AND item_id=$3",
    [id,feed,data.items[0].id])).rows[0].published_at;
  const initialDate = await published();
  assert.ok(initialDate);
  await saveEntries(db,id,feed,(await fetchAndParseFeed(url,auth)).items,true);
  assert.deepEqual(await published(),initialDate);
  assert.equal(await version(),original);
  const dated = { ...data.items[0], date: Date.UTC(2020,1,3) };
  await saveEntries(db,id,feed,[dated],true);
  assert.deepEqual(await published(),new Date(dated.date));
  assert.notEqual(await version(),original);
  await saveEntries(db,id,feed,[{...data.items[0],body:"Edited"}],true);
  assert.deepEqual(await published(),new Date(dated.date));
  assert.equal((await db.query("SELECT body FROM private_entries WHERE item_id=$1",[dated.id])).rows[0].body,"Edited");
  safe((await db.query("SELECT * FROM private_entries")).rows);
  await db.query("UPDATE private_entries SET link=$1 WHERE title='One'",[url]);
  await db.exec("RESET ROLE; SET ROLE pro_worker");
  await db.exec("BEGIN");
  await assert.rejects(scopedJobs(db,0), /INVENTORY_MISMATCH/);
  assert.deepEqual(await scopedJobs(db,1),[{account_id:id,feed_id:feed}]);
  await db.exec("COMMIT");
  assert.equal(await maintainPrivateFeed(db,id,feed),2);
  assert.equal(await maintainPrivateFeed(db,id,feed),0);
  await db.exec("RESET ROLE; SET ROLE pro_app");
  const page = await libraryPage(db,id);
  assert.equal(page.entries.length,2);
  safe(page);
  t.mock.method(globalThis,"fetch",async () => Response.json(page));
  safe(await webHost().backup());
});
