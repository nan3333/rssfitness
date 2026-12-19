import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { migrate } from "../db/migrate.js";
import { libraryPage } from "../lib/server/library.js";
import { prepareRecovery, recover } from "../app/pro/recovery.js";

test("Pro public recovery restores 401 stars once, preserves later edits and refuses account switches", async t => {
  const db = new PGlite({ extensions: { pgcrypto } });
  t.after(() => db.close());
  await migrate(db, { log() {} });
  const accountId = randomUUID();
  await db.exec(`SET ROLE pro_app; SET app.account_id='${accountId}';
    INSERT INTO accounts(id) VALUES ('${accountId}')`);
  process.env.DATABASE_URL = "postgres://test:replace-me@fixture.invalid/db";
  t.mock.method(pg.Pool.prototype, "connect", async () => ({ query: db.query.bind(db), release() {} }));
  const hooks = registerHooks({ resolve(name, context, next) {
    if (name.endsWith("/server/auth.js") || name.endsWith("/server/collection.js")) {
      const source = `export const requireAccount=async()=>({accountId:"${accountId}"});
        export let count=0; export const scheduleCollection=()=>{count++};`;
      return { url: "data:text/javascript," + encodeURIComponent(source), shortCircuit: true };
    }
    return next(name, context);
  }});
  const { POST } = await import("../app/api/v1/feeds/public/import/route.js");
  const dispatch = await import("../lib/server/collection.js");
  hooks.deregister();

  const text = JSON.stringify({
    version:1, folders:[{id:"folder", name:"Saved"}],
    feeds:[{ kind:"public",url:"https://feeds.test/rss",title:"Reading",folderId:"folder",
      items:Array.from({length:401},(_,i)=>({
        id:i.toString(16).padStart(64,"0"),read:true,starred:true,body:"Do not publish me",
      })) }],
  });
  const form = new FormData();
  form.set("include-0","on");
  const request = async (path, body) => {
    if (path === "library?cursor=start") return libraryPage(db, accountId);
    assert.equal(path,"feeds/public/import");
    assert.doesNotMatch(JSON.stringify(body),/Do not publish me/);
    const response = await POST(new Request("https://reader.test/api/v1/" + path, {
      method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body),
    }));
    const result = await response.json();
    if (!response.ok) throw Error(result.error);
    return result;
  };
  const run = id => recover(prepareRecovery(text,id), form, request, () => {});
  await assert.rejects(run(randomUUID()),/ACCOUNT_CHANGED/);
  assert.equal((await db.query("SELECT * FROM public_feed_memberships")).rows.length, 0);
  await run(accountId);
  const stars = async () => (await db.query("SELECT * FROM public_entry_state WHERE is_read AND is_starred")).rows;
  assert.equal((await stars()).length, 401);
  await db.query("UPDATE public_entry_state SET is_starred=false WHERE item_id=$1",["0".repeat(64)]);
  await run(accountId);
  assert.equal((await stars()).length,400);
  assert.equal((await db.query("SELECT * FROM public_feed_memberships")).rows.length,1);
  assert.equal((await db.query("SELECT name FROM folders")).rows[0].name,"Saved");
  assert.equal((await db.query("SELECT * FROM public_entries")).rows.length,0);
  assert.equal(dispatch.count,1);
});
