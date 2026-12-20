import assert from "node:assert/strict";
import fs from "node:fs";
import { build } from "esbuild";
import { chromium, firefox } from "playwright";

// Exercise the shared React UI with real browser storage. No external requests.
const bundle = await build({
  stdin: {
    contents: `
      import { createRoot } from "react-dom/client";
      import { ReaderApp } from "./src/reader-app.jsx";
      import { ThemeProvider } from "./src/reader-theme.jsx";
      import { webHost } from "./pro/app/pro/web-host.js";
      import * as db from "./src/store.js";
      const local = {
        list: db.list,
        content: (feed, item) => db.content(feed.url, item.id),
        change: db.changeItems,
      };
      window.db = db;
      window.webHost = webHost;
      window.mount = (offline) => {
        const host = offline ? local : webHost();
        createRoot(document.body).render(<ThemeProvider><ReaderApp host={host} /></ThemeProvider>);
      };
    `,
    loader: "jsx", resolveDir: process.cwd(),
  },
  jsx: "automatic", bundle: true, write: false,
});

function sample(kind, n) {
  return {
    kind, feed_id: crypto.randomUUID(),
    source_url: kind === "public" ? "https://news.test/feed" : null,
    display_title: "Source " + n, folder_id: "folder",
    items: [{
      id: String(n).repeat(64), title: "Story " + n,
      publishedAt: "2026-11-10T12:00:00Z", body: "Bird migration " + n,
      read: n === 1, starred: n === 1,
      link: kind === "public" ? "" : "https://private.test/?token=neverExport",
      markup: "", images: [],
    }],
  };
}

for (const engine of [chromium, firefox]) {
  const browser = await engine.launch();
  try {
    const context = await browser.newContext({ reducedMotion: "reduce" });
    const folders = [{ id: "folder", name: "Travel" }];
    let library = { accountId: "original", folders, feeds: [sample("public", 1), sample("private", 2)] };
    let lost = true;
    let releaseCheck;
    const checking = new Promise(resolve => { releaseCheck = resolve; });
    const writes = [], errors = [], replacements = [];
    await context.route("**/*", async route => {
      const req = route.request();
      const { pathname, hostname } = new URL(req.url());
      if (hostname !== "reader.invalid") return route.abort();
      if (pathname === "/") return route.fulfill({contentType:"text/html",
        body:'<!doctype html><html><head><meta name="viewport" content="width=device-width"></head><body></body></html>'});
      if (pathname === "/api/v1/library") return route.fulfill({json:library});
      if (pathname === "/api/v1/feeds/private/" + library.feeds[1]?.feed_id && req.method() === "PUT") {
        replacements.push(req.postDataJSON());
        assert.equal(new URL(req.url()).search, "");
        if (replacements.length === 1) {
          await checking;
          return route.fulfill({ status: 422, json: { error: "PRIVATE_FEED_CHECK_FAILED" } });
        }
        if (replacements.length === 2)
          return route.fulfill({ status: 500, json: { error: "dummy-link" } });
        return route.fulfill({json:{updated:true, id:library.feeds[1].feed_id}});
      }
      if (pathname === "/api/v1/feeds/public/import" || pathname === "/api/v1/feeds/private") {
        const body = req.postDataJSON();
        writes.push(body);
        const data = body.feeds?.[0] || body;
        const kind = body.feeds ? "public" : "private";
        let feed = library.feeds.find(f => f.kind === kind);
        if (!feed) {
          feed = sample(kind, kind === "public" ? 1 : 2);
          const state = data.states[0];
          feed.items[0].read = state.read;
          feed.items[0].starred = state.starred;
          library.feeds.push(feed);
        }
        if (lost) { lost = false; return route.fulfill({json:{}}); }
        return route.fulfill({json: body.feeds
          ? {feeds:[{feedId:feed.feed_id,url:feed.source_url}]} : {id:feed.feed_id}});
      }
      return route.abort();
    });
    async function open(width) {
      const p = await context.newPage();
      p.setDefaultTimeout(5000);
      p.on("pageerror", error => errors.push(error.message));
      await p.setViewportSize({ width, height: 760 });
      await p.goto("https://reader.invalid/");
      await p.addStyleTag({ path: "src/reader.css" });
      await p.addScriptTag({ content: bundle.outputFiles[0].text });
      return p;
    }
    // The web host keeps a raw snapshot in memory. A confirmation needs
    // to rebuild a reader model even when no articles came over the wire.
    let page = await open(1280);
    const requests = await page.evaluate(async library => {
      const host = window.webHost(), calls = [];
      let stamp = "a".repeat(64);
      window.fetch = async url => {
        const query = new URL(url, location.href).searchParams;
        if (query.get("compact") !== "1" || query.get("sync") !== "1")
          throw Error("Expected compact library");
        const known = query.get("known");
        calls.push(known);
        const header = { accountId:library.accountId, sync:1, stamp };
        return Response.json(known === stamp ? {...header, unchanged:true} : {
          ...library, ...header, compact:true, feedLimit:100, sizes:library.feeds.map(f=>f.items.length),
        });
      };
      const first = await host.list();
      first[0].items[0].title = "Temporary local change";
      const idle = await host.list();
      if (idle[0].items[0].title !== "Story 1" || !idle[0].items[0].star)
        throw Error("Lost the last good snapshot");
      library.feeds.shift();
      library.feeds[0].items[0].read = true;
      stamp = "b".repeat(64);
      const next = await host.list();
      if (next.length !== 1 || !next[0].items[0].read) throw Error("Stale web library");
      if ((await host.list())[0].items[0].title !== "Story 2") throw Error("Stale article");
      return calls;
    }, library);
    assert.deepEqual(requests, [null, "a".repeat(64), "a".repeat(64), "b".repeat(64)]);
    await page.close();
    // Exercise the private access form independently of ordinary feed edits.
    page = await open(1280);
    await page.evaluate(() => {
      const send = window.fetch;
      window.fetch = (url, options) => {
        if (options?.method === "PUT" && options.redirect !== "error")
          throw Error("Unsafe credential redirect policy");
        return send(url, options);
      };
    });
    await page.evaluate(() => mount(false));
    const editAccess = page.getByRole("button", { name: "Replace private access" });
    await page.locator("#sidebar").getByText("Source 1").click();
    await page.click("#edit");
    await page.locator("#editor").waitFor();
    assert.equal(await editAccess.count(), 0);
    await page.keyboard.press("Escape");
    await page.locator("#sidebar").getByText("Source 2").click();
    await page.click("#edit");
    await page.fill("#title", "Pending edit");
    await editAccess.click();
    const address = page.getByLabel("New private feed URL");
    const token = page.getByLabel("Bearer token (optional)");
    const confirm = page.getByLabel("I confirm these credentials are for the same feed.");
    const submit = page.getByRole("button", { name: "Replace access", exact: true });
    const url = "https://publisher.invalid/feed?auth=dummy-link";
    assert.equal(await address.inputValue(), "");
    assert.equal(await token.inputValue(), "");
    assert.equal(await address.getAttribute("type"), "password");
    assert.equal(await token.getAttribute("type"), "password");
    await address.fill(url);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.activeElement.textContent === "Replace private access");
    assert.equal(await page.inputValue("#title"), "Pending edit");
    await page.keyboard.press("Enter");
    assert.equal(await address.inputValue(), "");
    await page.setViewportSize({ width: 320, height: 640 });
    assert(await page.locator("#editor").evaluate(d => d.scrollWidth <= d.clientWidth));
    await address.fill("http://publisher.invalid/feed");
    await confirm.check();
    await submit.click();
    await page.getByText(/HTTPS feed link/).waitFor();
    assert.equal(replacements.length, 0);
    await address.fill(url + "x".repeat(4096));
    await confirm.check();
    await submit.click();
    await page.getByText(/at most 4,096/).waitFor();
    assert.equal(replacements.length, 0);
    await address.fill(url);
    await confirm.check();
    await token.fill("synthetic-bearer");
    assert(await submit.isDisabled());
    await confirm.check();
    await submit.click();
    await page.getByText(/Checking private access/).waitFor();
    await page.keyboard.press("Escape");
    assert(await submit.isDisabled() && await address.isDisabled());
    releaseCheck();
    await page.getByText(/publisher check failed/).waitFor();
    assert.equal(await address.inputValue(), "");
    assert.equal(await token.inputValue(), "");
    assert(await submit.isDisabled());
    for (const message of [/Could not confirm the replacement/, /Only revoke credentials.*different/]) {
      await address.fill(url);
      await confirm.check();
      await submit.click();
      await page.getByText(message).waitFor();
      assert.doesNotMatch(await page.innerText("#editor"), /dummy-link|synthetic-bearer/);
    }
    assert.equal(await page.inputValue("#title"), "Pending edit");
    assert.deepEqual(replacements.map(r => r.auth), [{type:"bearer",token:"synthetic-bearer"}, null, null]);
    assert(replacements.every(r => r.expectedAccountId === "original" && r.url === url));
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /dummy-link|synthetic-bearer/);
    await page.close();
    page = await open(320);
    await page.evaluate(() => mount(false));
    await page.click("#search");
    assert.equal(await page.evaluate(() => document.activeElement.name), "term");
    await page.fill('[name="term"]',"MIGRATION");
    await page.selectOption('[name="status"]',"read");
    await page.fill('[name="from"]',"2026-11-09");
    await page.fill('[name="through"]',"2026-11-11");
    await page.getByText("Show results").click();
    assert.deepEqual(await page.locator(".row strong").allTextContents(),["Story 1"]);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.click("#search");
    await page.selectOption('[name="source"]',{label:"Travel / Source 2"});
    await page.getByText("Show results").click();
    await page.getByText("No matching articles").waitFor();
    await page.getByText("Clear search").click();
    assert.equal(await page.locator(".row").count(),2);
    await page.click("#settings");
    const download = page.waitForEvent("download");
    await page.click("#backup");
    const buffer = fs.readFileSync(await (await download).path());
    assert.doesNotMatch(buffer.toString(), /neverExport/);
    await page.close();
    library = { accountId:"clean", folders, feeds:[] };
    page = await open(1280);
    await page.evaluate(() => mount(false));
    await page.locator(".empty").waitFor();
    await page.click("#settings");
    const upload = async bytes => {
      const input = page.waitForEvent("filechooser");
      await page.click("#restore");
      await (await input).setFiles({ name:"pro.json",mimeType:"application/json",buffer:bytes });
    };
    const invalid = JSON.parse(buffer);
    invalid.feeds[0].url += "?token=private";
    await upload(Buffer.from(JSON.stringify(invalid)));
    await page.getByText(/Choose an RSS fitness Pro export/).waitFor();
    await upload(buffer);
    await page.getByText("Read exported text on this device").last().click();
    await page.getByText("Bird migration 2").waitFor();
    assert.equal(await page.locator(".recoveryReview input:checked").count(),0);
    await page.check('[name="include-0"]');
    await page.check('[name="include-1"]');
    await page.fill('[name="url-1"]',"https://private.test/rss?token=fixture");
    assert.equal(writes.length,0);
    await page.getByText("Restore selected feeds").click();
    await page.getByText(/Could not verify the restored subscription/).waitFor();
    await page.getByText("Restore selected feeds").click();
    await page.locator("#options").waitFor({state:"hidden"});
    await page.getByText("Story 2").waitFor();
    assert.equal(library.feeds.length,2);
    assert.equal(writes.length,3);
    assert.ok(writes.every(b => b.expectedAccountId === "clean"));
    assert.equal(writes[0].feeds[0].folder,"Travel");
    assert.equal(writes[0].feeds[0].states[0].starred,true);
    assert.equal(writes[0].feeds[0].states[0].read,true);
    assert.ok(!JSON.stringify(writes).includes("Bird migration"));
    assert.ok(!JSON.stringify(writes[0]).includes("private.test"));
    await page.close();
    // Reopen the extension mirror without fetching from any remote service.
    const local = sample("private",2);
    local.items[0].link = "";
    page = await open(1280);
    await page.evaluate(async ({ local, folders }) => {
      const session = {accountId:"clean",deviceId:"d",accessToken:"fixture"};
      await db.saveProSession(session);
      await db.replaceProLibrary(session,{accountId:"clean",feeds:[local],folders});
      mount(true);
    }, { local, folders });
    await page.click(".row");
    await page.getByText("Star for offline reading").click();
    // Wait for the specific IndexedDB write, not the optimistic button state.
    // A promise returned to waitForFunction can be truthy before it resolves.
    const persisted = await page.evaluate(async ({ feed_id, items }) => {
      const deadline = performance.now() + 5000;
      do {
        const edits = await db.getProOperations("clean");
        if (edits.some(op => op.feedId === feed_id && op.itemId === items[0].id &&
            op.field === "star" && op.value === true)) return true;
        await new Promise(resolve => setTimeout(resolve, 25));
      } while (performance.now() < deadline);
      return false;
    }, local);
    assert.equal(persisted, true, "Offline star must commit before closing the reader");
    await page.close();
    page = await open(320);
    await page.evaluate(() => mount(true));
    await page.locator(".star[aria-pressed=true]").waitFor();
    await page.click(".row");
    await page.getByText("Bird migration 2").waitFor();
    assert.deepEqual(errors,[]);
    console.log(engine.name(), "Pro search, account recovery, retry and offline reopen passed");
    await context.close();
  } finally { await browser.close(); }
}
