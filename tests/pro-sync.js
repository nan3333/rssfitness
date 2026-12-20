// Run the production modules against real cross-tab Web Locks and IndexedDB.
// Synthetic responses never leave the browser. No extension permissions needed.
import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium, firefox } from "playwright";

const bundle = await build({
  stdin: {
    contents: `
      import * as db from "./src/store.js";
      import * as pro from "./src/pro-sync.js";
      Object.assign(window, {db, pro});
    `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  define: { __RSS_STAGING__: "false", __RSS_PRO_ORIGIN__: '"https://sync.invalid"' },
});

async function tab(context) {
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.goto("https://sync.invalid/");
  await page.evaluate(() => {
    window.browser = { runtime: { getManifest: () => ({}), sendMessage: async () => {} } };
    window.fetch = async () => { throw Error("Unexpected request"); };
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  return page;
}

for (const engine of [chromium, firefox]) {
  const browser = await engine.launch();
  try {
    const context = await browser.newContext();
    await context.route("**/*", route => route.fulfill({ contentType: "text/html", body: '<div id="proStatus"></div>' }));
    const a = await tab(context);
    const b = await tab(context);
    const session = { accountId: "one", deviceId: "device", accessToken: "old", refreshToken: "once", accessExpiresAt: 0 };
    await a.evaluate(session => db.saveProSession(session), session);
    let rotations = 0;
    for (const page of [a, b]) {
      await page.exposeFunction("rotate", async () => {
        rotations++;
        await new Promise(resolve => setTimeout(resolve, 30));
      });
      await page.evaluate(() => {
        window.fetch = async url => {
          if (url.endsWith("/refresh")) {
            await window.rotate();
            return Response.json({
              accountId: "one", deviceId: "device", accessToken: "new", refreshToken: "next",
              accessExpiresIn: 900, refreshExpiresIn: 3600,
            });
          }
          return Response.json({ displayName: "User One" });
        };
      });
    }
    await Promise.all([a, b].map(page => page.evaluate(() => pro.loadProfile())));
    assert.equal(rotations, 1);
    assert.equal(await b.evaluate(async () => (await db.getProSession()).accessToken), "new");

    // Delayed profile and session failures must not overwrite a newer device.
    for (const invalid of [true, false]) {
      await a.evaluate(invalid => {
        window.waiting = false;
        window.fetch = () => new Promise(resolve => {
          window.release = () => resolve(invalid
            ? Response.json({error:"DEVICE_SESSION_INVALID"}, {status:401})
            : Response.json({displayName:"Stale"}));
          window.waiting = true;
        });
        window.inflight = pro.loadProfile().then(() => "unexpected success", e => e.message);
      }, invalid);
      await a.waitForFunction(() => window.waiting);
      const next = await b.evaluate(async () => {
        const current = await db.getProSession();
        const next = { ...current, deviceId: crypto.randomUUID(), accountId: crypto.randomUUID() };
        await db.clearProLocal(current);
        await db.saveProSession(next);
        return next;
      });
      assert.match(await a.evaluate(() => { window.release(); return window.inflight; }), /session changed/);
      assert.deepEqual(await b.evaluate(() => db.getProSession()), next);
    }
    const state = await a.evaluate(async () => {
      const session = await db.getProSession();
      const { accountId } = session;
      const library = {
        accountId, folders: [], feeds: [1,2].map(n => ({
          feed_id: crypto.randomUUID(), display_title: "Feed " + n, kind: "private",
          items: [{ id: "entry", read: false, starred: false }],
        })),
      };
      await db.replaceProLibrary(session, library);
      window.change = async (value, count = 2) => {
        const changes = (await db.list()).slice(0,count).map(feed => ({feed, i:feed.items[0]}));
        await db.changeItems(changes, "star", value, Date.now());
      };
      window.inspect = async () => ({
        pending: (await db.getProOperations(accountId)).map(op => op.sequence),
        stars: (await db.list()).map(feed => feed.items[0].star),
        sequence: (await db.getProState(accountId)).deviceSequence,
      });
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function(...args) {
        const result = put.apply(this, args);
        if (this.name === "proOutbox") result.onsuccess = () => this.transaction.abort();
        return result;
      };
      try {
        if (await window.change(true).then(() => true, () => false)) throw Error("Abort ignored");
      } finally { IDBObjectStore.prototype.put = put; }
      window.library = library;
      return window.inspect();
    });
    assert.deepEqual(state, { pending: [], stars: [false,false], sequence: 0 });
    await a.evaluate(async () => {
      await window.change(true);
      await db.replaceProLibrary(await db.getProSession(), window.library);
    });
    const queued = { pending: [1,2], stars: [true,true], sequence: 2 };
    assert.deepEqual(await a.evaluate(() => window.inspect()), queued);
    const pending = await b.evaluate(async () => db.getProOperations((await db.getProSession()).accountId));
    const changes = pending.map(({id,sequence}) => ({ id, cursor: String(sequence), duplicate: false }));
    for (const result of [
      "html", {}, { changes:changes.slice(0,1), lastDeviceSequence:2 },
      { changes:changes.slice().reverse(), lastDeviceSequence:2 },
      { changes, lastDeviceSequence:1 },
      { changes:[changes[0], {...changes[1],cursor:""}], lastDeviceSequence:2 },
      { changes:[changes[0], {...changes[1],cursor:"1"}], lastDeviceSequence:2 },
      { changes:[changes[0], {...changes[1],cursor:"9223372036854775808"}], lastDeviceSequence:2 },
    ]) {
      await a.evaluate(result => {
        window.fetch = async () => result === "html" ? new Response("<p>login</p>") : Response.json(result);
      }, result);
      await assert.rejects(a.evaluate(() => pro.syncNow()), /Unexpected response|did not confirm/);
      assert.deepEqual(await a.evaluate(() => window.inspect()), queued);
    }
    await a.evaluate(() => {
      window.conflicts = 0;
      window.addEventListener("rss-pro-conflict", () => window.conflicts++);
      window.receipts = new Map();
      window.replay = [];
      window.fetch = async (url, options) => {
        if (url.includes("/library")) return Response.json(window.library);
        if (url.endsWith("/revoke")) return Response.json({revoked:true});
        const { operations } = JSON.parse(options.body);
        const changes = [];
        for (const {id, sequence, value, feedId} of operations) {
          if (window.receipts.has(id)) {
            window.replay.push(id);
            changes.push({...window.receipts.get(id), duplicate:true});
            continue;
          }
          if (sequence !== window.receipts.size + 1) throw Error("Sequence gap");
          const change = {id, cursor:String(9007199254740990n + BigInt(sequence)), duplicate:false};
          if (sequence === 2) {
            change.conflict = "ARTICLE_NOT_IN_LIBRARY";
            window.library.feeds = window.library.feeds.filter(f => f.feed_id !== feedId);
          } else window.library.feeds.find(f=>f.feed_id===feedId).items[0].starred = value;
          changes.push(change);
          window.receipts.set(id, change);
        }
        if (window.receipts.size === 2 && !window.replay.length) throw Error("Response lost");
        return Response.json({changes, lastDeviceSequence:window.receipts.size});
      };
    });
    await assert.rejects(a.evaluate(() => pro.syncNow()), /Response lost/);
    assert.deepEqual(await a.evaluate(() => window.inspect()), queued);
    await a.evaluate(() => pro.syncNow());
    assert.deepEqual(await a.evaluate(() => window.replay), pending.map(op => op.id));
    assert.deepEqual(await a.evaluate(() => window.inspect()), { pending: [], stars: [true], sequence: 2 });
    assert.equal(await a.evaluate(() => window.conflicts), 1);
    // After a committed batch the next receipt must advance the persisted
    // cursor, even in another tab and even if the server claims a replay.
    await a.evaluate(() => window.change(false));
    for (const cursor of ["9007199254740991", "9007199254740992"]) {
      await b.evaluate(cursor => {
        window.fetch = async (url, options) => {
          if (!url.endsWith("/operations")) throw Error("Unexpected pull");
          const [op] = JSON.parse(options.body).operations;
          return Response.json({
            changes: [{ id: op.id, cursor, duplicate: true }],
            lastDeviceSequence: op.sequence,
          });
        };
      }, cursor);
      await assert.rejects(b.evaluate(() => pro.syncNow()), /did not confirm/);
      assert.deepEqual(await a.evaluate(() => window.inspect()), { pending: [3], stars: [false], sequence: 3 });
    }
    await a.evaluate(() => pro.syncNow());
    assert.deepEqual(await a.evaluate(() => window.inspect()), { pending: [], stars: [false], sequence: 3 });
    assert.equal(await a.evaluate(() => window.conflicts), 1);

    // Cancellation preserves the exact pending operation. Successful sign-out
    // flushes it before revocation. Explicit discard is the only fallback.
    for (const discard of [false, true]) {
      const result = await a.evaluate(async discard => {
        const session = await db.getProSession();
        const original = window.fetch;
        let revoked = 0;
        let acknowledged = 0;
        await window.change(true);
        window.fetch = async (url, opts) => {
          if (url.endsWith("/revoke")) { revoked++; return original(url,opts); }
          return new Response("outage", {status:503});
        };
        const cancel = await pro.revoke(session, () => false);
        if (revoked || cancel || !(await db.getProSession()) || (await window.inspect()).pending.length !== 1)
          throw Error("Cancel lost edits");
        if (!discard) window.fetch = async (url,opts) => {
          if (url.endsWith("/revoke")) {
            revoked++;
            if ((await window.inspect()).pending.length) throw Error("Revoked before flush");
          }
          return original(url, opts);
        };
        await pro.revoke(session, count => { acknowledged = count; return discard; });
        if (await db.getProSession() || (await window.inspect()).pending.length) throw Error("Sign-out incomplete");
        if (!discard) {
          await db.saveProSession(session);
          await db.replaceProLibrary(session, window.library);
        }
        window.fetch = original;
        return {revoked, acknowledged, committed:window.receipts.size};
      }, discard);
      assert.deepEqual(result, {revoked:1, acknowledged:discard ? 1 : 0, committed:4});
    }
    // A web removal must also pause direct polling of a linked free copy.
    const retained = await a.evaluate(async () => {
      const session = {accountId:"retained", deviceId:"d", accessToken:"t", accessExpiresAt:Date.now()+300000};
      const url = "https://news.invalid/retained";
      const feedId = crypto.randomUUID();
      const library = {
        accountId:session.accountId, folders:[],
        feeds:[{source_url:url,feed_id:feedId,kind:"public",items:[]}],
      };
      await db.saveProSession(session);
      await db.subscribe([{url,title:"My copy",folder:""}]);
      await db.replaceProLibrary(session, library);
      const linked = (await db.list()).find(feed => feed.pro?.feedId === feedId);
      window.fetch = async () => Response.json({});
      let refused = false;
      try { await pro.unsubscribe(linked); } catch { refused = true; }
      const stillLinked = (await db.list()).some(feed => feed.pro?.feedId === feedId && feed.retainedLocal);
      await db.replaceProLibrary(session, {...library, feeds:[]});
      const paused = (await db.list()).find(feed => feed.url===url).localPaused;
      await db.replaceProLibrary(session, library);
      window.fetch = async () => Response.json({removed:true});
      await pro.unsubscribe(linked, false);
      const resumed = (await db.list()).find(feed => feed.url===url).localPaused === false;
      return {refused,stillLinked,paused,resumed};
    });
    assert.deepEqual(retained, {refused:true, stillLinked:true, paused:true, resumed:true});
    const replacement = await a.evaluate(async () => {
      const { accountId } = await db.getProSession();
      const feedId = crypto.randomUUID();
      const link = "https://publisher.invalid/show?auth=test-secret";
      const feed = { pro: { kind:"private", accountId, feedId } };
      const requests = [];
      window.fetch = async (path, options) => {
        requests.push({ path, method: options.method, ...JSON.parse(options.body) });
        return Response.json({ id: requests.length === 1 ? "wrong" : feedId, updated:true });
      };
      const submit = window.rssProSync.replacePrivateAccess;
      const invalid = await Promise.allSettled([
        submit({ pro: { ...feed.pro, accountId: "other" } }, link),
        submit({ pro: { ...feed.pro, kind: "public" } }, link),
        submit(feed, link),
      ]);
      await submit(feed, link, "fixture-bearer");
      const expected = "https://sync.invalid/api/v1/feeds/private/" + feedId;
      return {
        failed: invalid.every(r => r.status === "rejected"),
        valid: requests.length === 2 && requests.every(r => r.method === "PUT" && r.path === expected &&
          r.url === link && r.expectedAccountId === accountId) && requests[0].auth === null &&
          requests[1].auth?.type === "bearer" && requests[1].auth.token === "fixture-bearer",
        saved: (await db.getProSources(accountId)).some(row => row.sourceUrl === link),
      };
    });
    assert.deepEqual(replacement, {failed:true, valid:true, saved:false});
    // Reuse the same database across tabs to exercise alarm/surface handoff.
    const manifest = await a.evaluate(async () => {
      const {accountId} = await db.getProSession();
      const ids = [crypto.randomUUID(),crypto.randomUUID()].sort();
      const head = {sync:1, accountId, folders:[], feedLimit:500,
        counts:Object.fromEntries(ids.map(id=>[id,1])),
        feeds:ids.map(feed_id => ({feed_id,kind:"private",display_title:"Old"})),
        versions:Object.fromEntries(ids.map(id=>[id,"a".repeat(64)]))};
      window.fetch = async url => Response.json(new URL(url).searchParams.has("sync") ? head : {
        partial:true, accountId, entries:ids.map(feed_id=>({feed_id,id:"1".repeat(64),title:"Initial"})),
      });
      await pro.syncNow();
      return head;
    });
    const delta = await b.evaluate(async head => {
      const { accountId } = head;
      const [one,two] = head.feeds.map(f=>f.feed_id);
      let calls = [], fail = false, edit = false, rename = false;
      const snapshot = async () => (await db.list()).filter(f=>f.pro);
      window.fetch = async (url, opts) => {
        const query = new URL(url).searchParams;
        if (url.endsWith("/operations")) {
          const [op] = JSON.parse(opts.body).operations;
          return Response.json({changes:[{id:op.id,cursor:"1",duplicate:false,conflict:"ARTICLE_NOT_IN_LIBRARY"}],
            lastDeviceSequence:op.sequence});
        }
        if (query.has("sync")) {
          if (rename) {
            rename = false;
            await db.update(["pro:private:" + one], f => ({...f, title:"Temporary", photos:false}));
          }
          calls.push("index");
          return Response.json(head);
        }
        const ids = query.get("feeds").split(",");
        calls.push(ids.map(id=>id===one?"one":id===two?"two":"unexpected").join(","));
        if (fail) throw Error("Interrupted");
        if (edit) {
          edit = false;
          const [feed] = await snapshot();
          await db.changeItems([{feed,i:feed.items[0]}],"star",true,7);
        }
        return Response.json({accountId,partial:true,entries:ids.map(feed_id=>({feed_id,id:"1".repeat(64),title:"Updated"}))});
      };
      const sync = async () => { calls=[]; await pro.syncNow(); return calls; };
      const idle = await sync();
      rename = true;
      const reverted = await sync();
      const [restored] = await snapshot();
      if (restored.title !== "Old" || restored.photos !== false || restored.items[0].title !== "Initial" ||
          reverted.join() !== "index") throw Error("Concurrent title reversion lost");
      head.feeds[1].display_title="Renamed";
      const meta = await sync();
      const renamed = (await snapshot())[1];
      head.versions[two]="b".repeat(64);
      fail = true;
      const refused = await sync().then(()=>false,e=>e.message==="Interrupted");
      const before = (await snapshot())[1].items[0].title;
      fail = false;
      const retried = await sync();
      const after = (await snapshot())[1].items[0].title;
      head.versions[two]="c".repeat(64);
      edit = true;
      await sync();
      const optimistic = (await snapshot())[0].items[0].star;
      const reconciled = await sync();
      const corrected = (await snapshot())[0].items[0].star;
      head.feeds.pop();
      delete head.versions[two];
      delete head.counts[two];
      const removal = await sync();
      const remaining = (await snapshot()).length;
      await db.remove("pro:private:"+one);
      const repaired = await sync();
      return {idle,meta,name:renamed.title,retained:renamed.items[0].title,refused,before,retried,after,
        optimistic,reconciled,corrected,removal,remaining,repaired};
    }, manifest);
    assert.deepEqual(delta,{idle:["index"],meta:["index"],name:"Renamed",retained:"Initial",
      refused:true,before:"Initial",retried:["index","two","index"],after:"Updated",optimistic:true,
      reconciled:["index","one,two","index"],corrected:false,removal:["index"],remaining:1,
      repaired:["index","one","index"]});

    // A compact handoff must survive switching surfaces without storing article
    // bodies in the manifest or treating an optimistic mirror as authoritative.
    const compact = await a.evaluate(async () => {
      const session = await db.getProSession();
      const id = crypto.randomUUID(), stamp = "d".repeat(64);
      const data = {
        accountId:session.accountId, sync:1, compact:true, stamp, feedLimit:100,
        folders:[{id:"folder",name:"News"}], sidebarOrder:[id], storage:{used:34},
        sizes:[1], feeds:[{feed_id:id, kind:"private", folder_id:"folder", display_title:"Local news",
          items:[{id:"9".repeat(64), title:"Post", body:"Offline body", starred:false}]}],
      };
      window.fetch = async url => {
        const query = new URL(url).searchParams;
        if (query.get("compact") !== "1" || query.has("known")) throw Error("Unexpected upgrade request");
        return Response.json(data);
      };
      await pro.syncNow();
      return data;
    });
    const header = await b.evaluate(id => db.proManifest(id), compact.accountId);
    assert.equal(header.stamp, compact.stamp);
    assert.deepEqual(header.sidebarOrder, compact.sidebarOrder);
    assert.deepEqual(header.storage, compact.storage);
    assert(!("items" in header.feeds[0]));
    assert.doesNotMatch(JSON.stringify(header), /Offline body/);
    const handoff = await b.evaluate(async data => {
      const { accountId, stamp } = data;
      const id = data.feeds[0].feed_id, url = "pro:private:" + id;
      const current = async () => (await db.list()).find(f => f.url === url);
      const calls = [];
      let race;
      window.fetch = async (path, options) => {
        if (path.endsWith("/operations")) {
          const [op] = JSON.parse(options.body).operations;
          calls.push("conflict");
          return Response.json({changes:[{id:op.id, cursor:String(op.sequence),
            duplicate:false, conflict:"ARTICLE_NOT_IN_LIBRARY"}], lastDeviceSequence:op.sequence});
        }
        const query = new URL(path).searchParams;
        if (query.get("compact") !== "1") throw Error("Unexpected page request");
        if (!query.has("known")) {
          calls.push("snapshot");
          return Response.json(data);
        }
        if (query.get("known") !== stamp) throw Error("Stale validator");
        calls.push("idle");
        if (race === "rename")
          await db.update([url], f => ({...f,title:"Temporary",reading:"full"}));
        if (race === "remove") await db.remove(url);
        if (race === "star") {
          const feed = await current();
          await db.changeItems([{feed,i:feed.items[0]}],"star",true,11);
        }
        race = null;
        return Response.json({sync:1, accountId, unchanged:true, stamp});
      };
      race = "rename";
      await pro.syncNow();
      const restored = await current();
      race = "star";
      await pro.syncNow();
      const optimistic = (await current()).items[0].star;
      if ((await db.proManifest(accountId))?.stamp) throw Error("Dirty article authorized reuse");
      await pro.syncNow();
      const corrected = (await current()).items[0].star;
      race = "remove";
      const aborted = await pro.syncNow().then(() => false, () => true);
      if (await current() || (await db.proManifest(accountId))?.stamp) throw Error("Missing cache authorized reuse");
      await pro.syncNow();
      const repaired = (await current()).items[0].body;
      window.fetch = async () => Response.json({accountId, feeds:[], entries:[], folders:[]});
      await pro.syncNow();
      const rolledBack = !(await db.proManifest(accountId)) && !(await current());
      return {calls, title:restored.title, folder:restored.folder, reading:restored.reading,
        body:restored.items[0].body, optimistic, corrected, aborted, repaired, rolledBack};
    }, compact);
    assert.deepEqual(handoff, {
      calls:["idle","idle","conflict","snapshot","idle","snapshot"],
      title:"Local news", folder:"News", reading:"full", body:"Offline body",
      optimistic:true, corrected:false, aborted:true, repaired:"Offline body", rolledBack:true,
    });
    console.log(engine.name(), "compact cross-tab handoff, metadata, optimistic conflict, cache repair and rollback passed");
    console.log(engine.name(), "session rotation, atomic edits, acknowledgment, conflict, replay, sign-out and local pause passed");
  } finally {
    await browser.close();
  }
}
