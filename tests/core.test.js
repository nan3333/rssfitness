import { test } from "node:test";
import assert from "node:assert/strict";
import { readIncremental } from "../src/library.js";
import { day, plan } from "../src/retention.js";
import {
  parse,
  merge,
  opml,
  outlines,
  url,
  restore,
  discover,
  youtubeVideoId,
} from "../src/core.js";
const base = "https://test.invalid/news/";
test("compact sync takes one request on cold, idle, changed and empty libraries", async () => {
  const id = crypto.randomUUID();
  const first = "a".repeat(64), second = "b".repeat(64);
  const initial = { accountId: "one", feedLimit: 100, sync: 1, compact: true, stamp: first,
    folders: [], sidebarOrder: [id], sizes: [1], feeds: [{ feed_id: id, kind: "private",
      items: [{ id: first, title: "First" }] }] };
  const queries = [];
  const get = (reply, prior) => readIncremental(async (cursor, query) => {
    assert.equal(cursor, "start");
    queries.push(query);
    return structuredClone(reply);
  }, prior, "one");
  const cold = await get(initial);
  assert.deepEqual(cold.feeds, initial.feeds);
  assert.deepEqual(cold.counts, { [id]: 1 });
  assert.deepEqual(cold.versions, { [id]: first });
  const unchanged = { accountId: "one", sync: 1, stamp: first, unchanged: true };
  const idle = await get(unchanged, cold);
  assert.equal(idle.feeds[0].items, undefined);
  assert.deepEqual(idle.sidebarOrder, [id]);
  assert.equal(cold.feeds[0].items.length, 1);
  const changed = await get({ ...initial, stamp: second, sizes: [0],
    feeds: [{ ...initial.feeds[0], items: [] }] }, idle);
  assert.deepEqual(changed.feeds[0].items, []);
  const empty = await get({ ...initial, feeds: [], sizes: [], sidebarOrder: [] }, changed);
  assert.deepEqual(empty.feeds, []);
  const opt = "&sync=1&compact=1";
  assert.deepEqual(queries, [opt, opt + "&known=" + first, opt + "&known=" + first, opt + "&known=" + second]);
  await assert.rejects(get(unchanged), /Invalid/);
  await assert.rejects(get(unchanged, { ...cold, versions: {} }), /Invalid/);
  assert.equal(queries.at(-1), opt);
  await assert.rejects(get(unchanged, { ...cold, accountId: "other" }), /Invalid/);
  assert.equal(queries.at(-1), opt);
  await assert.rejects(get({ ...unchanged, stamp: second }, cold), /Invalid/);
  await assert.rejects(get({ ...unchanged, feeds: [] }, cold), /Invalid/);
  for (const corrupt of [{folders:[null]}, {sidebarOrder:"stale"}, {feeds:[null]}, {counts:{}}]) {
    const repaired = await get(initial, {...cold, ...corrupt});
    assert.equal(queries.at(-1), opt);
    assert.deepEqual(repaired.feeds, initial.feeds);
  }
  const feed = initial.feeds[0];
  for (const invalid of [
    { stamp: "broken" }, { sizes: [2] }, { sizes: [] }, { folders: null },
    { stamp: [first] }, { feeds: [{ ...feed, feed_id: [id] }] },
    { feeds: [{ ...feed, items: [{ id: [first] }] }] },
    { sizes: [1,1], feeds: [feed,feed] }, { next: "more" }, { partial: true },
    { feeds: [{ ...feed, items: [{ id: "missing" }] }] },
    { sizes: [2], feeds: [{ ...feed, items: [...feed.items, ...feed.items] }] },
  ]) await assert.rejects(get({ ...initial, ...invalid }), /Invalid/);
  // An older host can ignore the new options and serve an ordinary index.
  const v1 = { accountId: "one", sync: 1, folders: [], versions: { [id]: second },
    counts: { [id]: 1 }, feeds: [{ feed_id:id, kind:"private" }] };
  const requests = [];
  const rolled = await readIncremental(async (_, q) => {
    requests.push(q);
    return q.startsWith("&feeds=") ? { accountId: "one", partial:true,
      entries:[{feed_id:id,id:first,title:"Rolled back"}] } : v1;
  }, cold, "one");
  assert.deepEqual(requests, [opt + "&known=" + first, "&feeds=" + id, "&sync=1"]);
  assert.equal(rolled.feeds[0].items[0].title,"Rolled back");
  assert.equal(rolled.stamp, undefined);
  // An oversized page should not trigger another speculative body query
  // on idle, even after the closing v1 index has replaced the first index.
  const hint = "f".repeat(64);
  const heavy = await readIncremental(async (_, q) => q.includes("compact")
    ? { ...v1, oversized: hint } : q.includes("feeds=")
      ? { accountId: "one", partial: true, entries: [{feed_id:id, id:first}] } : v1, null, "one");
  assert.equal(heavy.oversized, hint);
  const check = await readIncremental(async (_, q) => {
    assert.equal(q, opt + "&known=" + hint);
    return { ...v1, oversized: hint };
  }, heavy, "one");
  assert.equal(check.feeds[0].items, undefined);
  await assert.rejects(get({ ...unchanged,stamp:hint }, heavy), /Invalid/);
});
test("incremental paging recovers concurrent rewrites, batches changed feeds and handles server rollback", async () => {
  const ids = Array.from({ length: 42 }, () => crypto.randomUUID()).sort();
  const [changed, stable] = ids;
  const index = { accountId: "test", sync: 1, folders: [],
    feeds: ids.map(feed_id => ({ feed_id, kind: "public" })),
    counts: Object.fromEntries(ids.map(id => [id, id === changed || id === ids.at(-1) ? 2 : 0])),
    versions: Object.fromEntries(ids.map(id => [id, "a".repeat(64)])) };
  let reads = 0;
  const groups = [];
  const result = await readIncremental(async (cursor, query) => {
    if (query.startsWith("&sync=1")) {
      if (++reads === 2) index.versions[changed] = "b".repeat(64);
      return structuredClone(index);
    }
    const batch = query.slice(7).split(",");
    groups.push(batch);
    const first = cursor === "start";
    const id = (first ? "1" : "2").repeat(64);
    return { accountId: "test", partial: true, entries: [{ feed_id: batch[0], id, title: String(reads) }],
      next: first ? batch[0] + "." + id : undefined };
  }, { accountId: "test", versions: { [stable]: index.versions[stable] } });
  assert.deepEqual(groups.map(g => g.length), [40,40,1,1,1,1]);
  assert.ok(groups.every(g => !g.includes(stable)));
  assert.deepEqual(groups.at(-1), [changed]);
  assert.deepEqual(result.feeds[0].items.map(i => i.title), ["2", "2"]);
  assert.equal(result.feeds[1].items, undefined);
  const old = await readIncremental(async () => ({ accountId: "test", feeds: [], entries: [], folders: [] }), index);
  assert.deepEqual(old.feeds, []);
  assert.equal(old.versions, undefined);
});

test("incremental sync rejects malformed, out-of-scope, cross-account or unstable pages", async () => {
  const id = crypto.randomUUID();
  const head = { sync: 1, accountId: "a", folders: [], feeds: [{ feed_id: id, kind: "private" }],
    counts: { [id]: 1 }, versions: { [id]: "a".repeat(64) } };
  for (const change of [
    { accountId: "other" }, { partial: false }, { next: "loop" },
    { entries: [{ feed_id: crypto.randomUUID(), id: "a".repeat(64) }] },
    { entries: [{ feed_id: id, id: "bad" }] },
    { entries: Array(2).fill({ feed_id: id, id: "a".repeat(64) }) },
  ]) {
    await assert.rejects(readIncremental(async (_, query) => query.startsWith("&sync=1") ? head :
      { accountId: "a", partial: true, entries: [], ...change }), /Account changed|Invalid/);
  }
  await assert.rejects(readIncremental(async () => ({ ...head, versions: {} })), /Invalid/);
  await assert.rejects(readIncremental(async (_, q) => q.startsWith("&sync=1") ? head :
    { accountId: "a", partial: true, entries: [] }), /Library changed/);
  let serial = 0;
  await assert.rejects(readIncremental(async (_, q) => q.startsWith("&sync=1")
    ? { ...head, versions: { [id]: String(++serial).repeat(64) } }
    : { accountId: "a", partial: true, entries: [] }), /Library changed/);
  assert.equal(serial, 4);
});
test("YouTube feed links and Shorts resolve only to validated video IDs", async () => {
  const id = "Abc_12-xy89";
  for (const path of ["www.youtube.com/watch?v=" + id + "&list=ignored",
    "youtube.com/shorts/" + id + "?feature=share", "m.youtube.com/live/" + id,
    "youtu.be/" + id, "www.youtube.com/embed/" + id])
    assert.equal(youtubeVideoId("https://" + path), id);
  for (const path of ["youtube.com.evil.test/watch?v=" + id, "youtube.com@" + "evil.test/watch?v=" + id,
    "www.youtube.com/watch?v=invalid", "www.youtube.com/shorts/" + id + "/extra",
    "youtube.com/channel/" + id, "youtu.be/" + id + "%2F"])
    assert.equal(youtubeVideoId("https://" + path), "");
  const { items: [entry] } = await parse(
    `<feed xmlns:media="http://search.yahoo.com/mrss/"><entry>
       <title>News</title><link rel="alternate" href="https://www.youtube.com/shorts/${id}"/>
       <media:group><media:content url="https://www.youtube.com/v/${id}" type="application/x-shockwave-flash"/>
         <media:description>Stocks &amp; bonds &lt;iframe&gt;</media:description>
       </media:group></entry></feed>`, base);
  assert.equal(entry.body, "Stocks & bonds <iframe>");
  assert.equal(entry.markup, "");
});
test("RSS media, Atom XHTML and full article cache identity", async () => {
  const {
    items: [rss],
  } = await parse(
    '<rss xmlns:media="urn:media"><channel><item><link>story</link><media:content medium="image" url="/banner"/><media:thumbnail url="/thumb"/><enclosure type="image/jpeg" url="/photo"/><description><![CDATA[<b>Summary</b>]]></description></item></channel></rss>',
    base,
  );
  assert.equal(rss.body, "Summary");
  assert.equal(rss.markup, "<b>Summary</b>");
  assert.deepEqual(
    rss.images,
    ["banner", "thumb", "photo"].map((s) => "https://test.invalid/" + s),
  );
  const {
    items: [atom],
  } = await parse(
    '<feed><entry><content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>Hello <strong>world</strong></p><img src="cover.png"/></div></content></entry></feed>',
    base,
  );
  assert.match(atom.markup, /<strong>world/);
  assert.match(atom.markup, /cover.png/);
  const cache = { ...rss, full: "Saved text" };
  assert.equal(merge([cache], [rss])[0].full, "Saved text");
  assert.equal(
    merge([cache], [{ ...rss, link: base + "new" }])[0].full,
    undefined,
  );
});
test("Atom, relative links and untrusted markup", async () => {
  const {
    items: [item],
  } = await parse(
    '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><id>1</id><title>Test</title><link href="../a"/><content type="html"><![CDATA[<p>Hello</p><script>evil</script><img src="test">World]]></content></entry></feed>',
    base,
  );
  assert.equal(item.link, "https://test.invalid/a");
  assert.equal(item.body, "Hello\nWorld");
  assert.equal(url("javascript:alert(1)"), "");
  assert.equal(
    discover(
      '<link rel="alternate" type="application/rss+xml" href="feed">',
      base,
    ),
    base + "feed",
  );
});
test("Reject malformed, empty and entity documents", async () => {
  for (const xml of [
    "<rss><channel></rss>",
    "<error/>",
    "<!DOCTYPE rss><rss/>",
    "",
  ])
    await assert.rejects(parse(xml, base));
});
test("100 feeds, 10000 articles, stable IDs and OPML escaping", async () => {
  const feeds = [];
  for (let j = 0; j < 100; j++) {
    const link = base + j;
    const xml =
      "<rss><channel>" +
      Array.from(
        { length: 100 },
        (_, i) =>
          "<item><guid>" + i + "</guid><title>Entry " + i + "</title></item>",
      ).join("") +
      "</channel></rss>";
    const { items } = await parse(xml, link);
    items[1].star = items[1].read = true;
    const again = merge(items, (await parse(xml, link)).items);
    assert.equal(again.length, 100);
    assert.equal(again[1].read && again[1].star, true);
    feeds.push({ url: link, title: '"News" & ' + j, folder: "Test & <more>" });
  }
  assert.deepEqual(outlines(opml(feeds)), feeds);
});
test("refresh preserves old records until scheduled cleanup and rejects malicious backups", () => {
  const retained = { url: base, title: "Kept", folder: "", items: [], modified: 1, localPaused: true };
  assert.equal(restore(JSON.stringify({ version: 1, feeds: [retained] }))[0].localPaused, true);
  const i = { date: 1, changed: 0, read: true, id: "1" };
  assert.deepEqual(merge([i], []), [i]);
  assert.equal(merge([{ ...i, star: true }], []).length, 1);
  assert.throws(() =>
    restore(
      JSON.stringify({ version: 1, feeds: [{ url: "javascript:alert(1)" }] }),
    ),
  );
});
test("age cleanup, cache-only cleanup, starred protection and custom policy", () => {
  const now = Date.now();
  const make = (days, read = false) => ({
    received: now - days * day,
    changed: 0,
    cached: now - days * day,
    cacheBytes: 300,
    read,
    bytes: 250,
  });
  const read = make(14, true),
    unread = make(60),
    recent = make(8),
    star = { ...make(120, true), star: true },
    touched = { ...make(120, true), changed: now };
  const feeds = [{ items: [read, unread, recent, star, touched] }];
  const { remove, drop } = plan(feeds, {}, "daily", now);
  assert.deepEqual([...remove], [read, unread]);
  assert.deepEqual([...drop], [recent, touched]);
  assert.equal(plan(feeds, {}, "cache", now).drop.size, 4);
  assert.equal(
    plan(feeds, { unread: 0, read: 0 }, "daily", now).remove.size,
    0,
  );
  assert.equal(plan(feeds, {}, "limits", now).drop.size, 0);
});
test("storage pressure drops caches, then read, then unread and never stars", () => {
  const now = Date.now();
  const make = (mb, read = false) => ({
    received: now,
    changed: 0,
    cached: now,
    cacheBytes: 0,
    bytes: mb * 1000000,
    read,
  });
  const read = make(10, true),
    unread = make(15),
    star = { ...make(20), star: true },
    cached = { ...make(1), cacheBytes: 7000000 };
  const feeds = [{ items: [star, unread, read, cached] }];
  const pressure = () => plan(feeds, { limit: 50 }, "limits");
  assert.equal(pressure().remove.size, 0);
  assert.ok(pressure().drop.has(cached));
  star.bytes += 10000000;
  assert.deepEqual([...pressure().remove], [read]);
  star.bytes += 30000000;
  assert.equal(pressure().remove.size, 3);
  assert.ok(!pressure().remove.has(star));
  const batch = Array.from({ length: 101 }, (_, date) => ({
    ...make(0),
    date,
  }));
  const capped = plan(
    [{ items: [star, ...batch] }],
    { perFeed: 100 },
    "limits",
  );
  assert.deepEqual([...capped.remove], [batch[0]]);
});
