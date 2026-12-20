// Real MV3 pages, service worker, storage and restarts. Only the loopback
// publisher may receive a request. Keep the packaged extension untouched.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { chromium } from "playwright";

let hits = 0;
const publisher = http.createServer((req, res) => {
  hits++;
  res.writeHead(304);
  res.end();
});
await new Promise(resolve => publisher.listen(0, "127.0.0.1", resolve));
const url = "http://127.0.0.1:" + publisher.address().port + "/private?token=fixture";
fs.mkdirSync("test-output", { recursive: true });
const root = path.resolve(fs.mkdtempSync("test-output/reader-access-"));
const extension = root + "/extension";
fs.cpSync("chrome", extension, {recursive:true});
const manifest = JSON.parse(fs.readFileSync(extension + "/manifest.json"));
manifest.host_permissions = ["http://127.0.0.1/*"];
fs.writeFileSync(extension + "/manifest.json", JSON.stringify(manifest));
const workerFile = extension + "/background.js";
fs.writeFileSync(workerFile, `
  const publisherFetch = globalThis.fetch.bind(globalThis);
  globalThis.polls = 0;
  globalThis.fetch = (input, init) => {
    if (input === ${JSON.stringify(url)}) return publisherFetch(input, init);
    if (new URL(input).pathname === "/api/v1/library") {
      globalThis.polls++;
      return Promise.resolve(Response.json({accountId:"user", feeds:[], entries:[], folders:[]}));
    }
    throw Error("Unexpected service worker request");
  };
` + fs.readFileSync(workerFile, "utf8"));

let context;
const feedId = "11111111-2222-4333-a444-555555555555";
let subscribed = true;
let deleted = 0;
async function launch() {
  context = await chromium.launchPersistentContext(root + "/profile", {
    channel: "chromium",
    args: ["--disable-extensions-except=" + extension, "--load-extension=" + extension],
    reducedMotion: "reduce",
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.exposeFunction("mockPro", (pathname, method) => {
    if (pathname === "/api/v1/account/profile") return {displayName:"Reader"};
    if (pathname === "/api/v1/library") return {
      accountId:"user", folders:[], entries:[], feeds:subscribed ?
        [{kind:"private",feed_id:feedId,display_title:"Remote feed"}] : [],
    };
    if (pathname === "/api/v1/feeds/private/" + feedId && method === "DELETE") {
      deleted++;
      subscribed = false;
      return {deleted:true};
    }
    throw Error("Unexpected reader request");
  });
  await page.addInitScript(() => {
    localStorage.onboarded = "yes";
    window.fetch = async (input, init) => Response.json(await window.mockPro(new URL(input).pathname, init.method));
  });
  await page.goto(worker.url().replace("background.js", "reader.html"));
  await page.locator("nav").waitFor();
  return page;
}

async function focus(page, key, selector) {
  await page.keyboard.press(key);
  await page.locator(selector + ":focus").first().waitFor();
  assert.ok(await page.evaluate(() => {
    const element = document.activeElement;
    const rect = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  }), "focus must be visible and unobscured after " + key);
}

async function drawer(page) {
  const zoom = value => context.serviceWorkers()[0].evaluate(async value => {
    const tab = (await chrome.tabs.query({})).find(t => t.url?.endsWith("/reader.html"));
    await chrome.tabs.setZoom(tab.id, value);
    return chrome.tabs.getZoom(tab.id);
  }, value);
  for (const width of [320, 390, 760, 1280]) {
    await page.setViewportSize({width, height:width === 1280 ? 1000 : 740});
    if (width === 1280) assert.equal(await zoom(2), 2);
    const menu = page.locator("#menu");
    await menu.waitFor();
    await menu.focus();
    await focus(page, "Enter", "nav button:first-child");
    await focus(page, "Tab", "nav button:nth-child(2)");
    await focus(page, "Tab", "#transfer");
    await focus(page, "Tab", "#menu");
    assert.equal(await menu.getAttribute("aria-expanded"), "false");
    await focus(page, "Enter", "nav button:first-child");
    await focus(page, "Shift+Tab", "#menu");
    await focus(page, "Enter", "nav button:first-child");
    await focus(page, "Escape", "#menu");
    await focus(page, "Enter", "nav button:first-child");
    await focus(page, "Enter", "h1");
    await menu.click();
    if (width === 1280) assert.equal(await zoom(1), 1);
    await page.setViewportSize({width:761, height:740});
    await page.locator("section:not([inert]) #filter").waitFor();
    await page.locator("#transfer").focus();
    await focus(page, "Tab", "#filter");
  }
}

async function refresh(page) {
  const response = await page.evaluate(() => chrome.runtime.sendMessage({action:"refresh"}));
  assert.equal(response.ok, true);
}

try {
  let page = await launch();
  await drawer(page);
  await page.evaluate(async ({url,feedId}) => {
    const db = await new Promise(resolve => {
      const req = indexedDB.open("reader");
      req.onsuccess = () => resolve(req.result);
    });
    const tx = db.transaction(["feeds","proCache","proAuth"],"readwrite");
    tx.objectStore("feeds").put({
      url, privateFeed:true, title:"Retained", folder:"", mediaParsed:true, modified:Date.now(),
      items:[{id:"1", date:Date.now(), title:"Saved article", star:true, read:true}],
    });
    tx.objectStore("proAuth").put({
      accountId:"user", deviceId:"test", accessToken:"fixture", accessExpiresAt:Date.now()+600000,
    }, "session");
    tx.objectStore("proCache").put({sourceUrl:url, feedId, kind:"private"}, ["user","source",url]);
    await new Promise(resolve => {tx.oncomplete = resolve;});
    db.close();
  }, {url,feedId});
  await page.reload();
  await page.locator("nav").getByText("Remote feed").click();
  await page.click("#edit");
  const pause = page.getByLabel("Pause local updates if I unsubscribe from Pro");
  assert.ok(await pause.isChecked());
  assert.doesNotMatch(await page.locator("#editor").innerText(), /token=fixture/);
  page.once("dialog", async dialog => {
    assert.match(dialog.message(), /check|contact the publisher directly/);
    await dialog.dismiss();
  });
  await pause.uncheck();
  await page.click("#delete");
  assert.equal(deleted,0);
  await pause.check();
  page.once("dialog", async dialog => {
    assert.match(dialog.message(), /Local feed updates will be paused/);
    await dialog.accept();
  });
  await page.click("#delete");
  await page.locator("nav").getByText("Paused · Retained").waitFor();
  assert.equal(deleted,1);
  await refresh(page);
  assert.equal(hits,0);
  await context.close();
  page = await launch();
  await page.locator("nav").getByText("Paused · Retained").click();
  await page.locator(".star[aria-pressed=true]").waitFor();
  // Require a scheduled pass to reach Pro sync after its local feed queue.
  await context.serviceWorkers()[0].evaluate(async () => {
    const before = globalThis.polls;
    await chrome.alarms.create("poll", {when:Date.now()+50});
    for (let i = 0; i < 100 && before === globalThis.polls; i++)
      await new Promise(resolve => setTimeout(resolve,50));
    if (globalThis.polls === before) throw Error("Scheduled refresh did not finish");
  });
  await refresh(page);
  assert.equal(hits,0);
  await page.click("#edit");
  await page.getByLabel("Pause local feed updates").uncheck();
  await page.getByRole("button", {name:"Save",exact:true}).click();
  await page.locator("nav").getByText("Retained",{exact:true}).waitFor();
  await refresh(page);
  assert.equal(hits,1);
  await page.locator(".star[aria-pressed=true]").waitFor();
  console.log("Drawer focus, retained local pause after restart and explicit resume passed");
} finally {
  await context?.close();
  publisher.close();
}
