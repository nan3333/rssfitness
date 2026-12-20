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
    const writes = [], errors = [];
    await context.route("**/*", route => {
      const req = route.request();
      const { pathname, hostname } = new URL(req.url());
      if (hostname !== "reader.invalid") return route.abort();
      if (pathname === "/") return route.fulfill({contentType:"text/html",
        body:'<!doctype html><html><head><meta name="viewport" content="width=device-width"></head><body></body></html>'});
      if (pathname === "/api/v1/library") return route.fulfill({json:library});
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
    let page = await open(320);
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
