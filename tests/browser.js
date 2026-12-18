import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import assert from "node:assert/strict";
let resend = false,
  conditional = 0,
  articleRequests = 0,
  photos = 0,
  trackers = 0,
  offline = false;
const missingArticle = Promise.withResolvers();
const server = http.createServer((req, res) => {
  if (req.url === "/tracker") trackers++;
  if (offline) {
    res.writeHead(503);
    return res.end();
  }
  if (req.url === "/photo.png") {
    photos++;
    res.setHeader("Content-Type", "image/png");
    return res.end(fs.readFileSync("chrome/icon128.png"));
  }
  if (req.url === "/original") {
    articleRequests++;
    res.setHeader("Content-Type", "text/html");
    return res.end(
      "<!DOCTYPE html><html><body><article><h1>First story</h1><p>Inside the original article</p><p>" +
        "We visited the research station, explored its gardens and mapped the surrounding forests. ".repeat(
          3, // Exercise Readability's short-article retry path.
        ) +
        '</p><a href="/related">Related report</a><img src="/photo.png" alt="Photograph"><script>evil()</script><iframe src="/tracker"></iframe></article></body></html>',
    );
  }
  if (req.url === "/missing") {
    return missingArticle.promise.then(() => res.writeHead(404).end());
  }
  if (req.url.startsWith("/bulk/")) {
    const n = Number(req.url.split("/").pop());
    const headlines = [
      "A closer look at the morning sky",
      "Mapping a changing coastline",
      "How type travels through the city",
      "On the trail of migratory birds",
      "A history of public parks",
      "The shapes of everyday tools",
    ];
    return res.end(
      "<rss><channel><title>Feed " +
        n +
        "</title>" +
        Array.from(
          { length: 100 },
          (_, i) =>
            "<item><title>" +
            headlines[(n + i) % 6] +
            " · " +
            (i + 1) +
            "</title><guid>" +
            i +
            "</guid><pubDate>" +
            new Date(
              Date.UTC(2026, 10, 22) - 60000 * (i * 100 + n),
            ).toUTCString() +
            "</pubDate></item>",
        ).join("") +
        "</channel></rss>",
    );
  }
  if (req.url === "/")
    return res.end(
      '<html><link rel="alternate" type="application/rss+xml" href="/rss"></html>',
    );
  if (req.url === "/broken") return res.end("<rss>");
  if (!resend && req.headers["if-none-match"] === '"v1"') {
    conditional++;
    res.writeHead(304);
    return res.end();
  }
  res.setHeader("etag", '"v1"');
  res.end(
    '<rss><channel><title>Field Notes</title><item><guid>1</guid><title>First story</title><link>/original</link><description><![CDATA[<p><strong>First paragraph</strong></p><img src="/tracker" width="1"><img src="/photo.png" onerror="evil()"><a href="javascript:alert(1)">Unsafe</a>]]></description></item><item><title>Second story</title><link>/missing</link><description>Short entry</description></item></channel></rss>',
  );
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + server.address().port;
const edge = process.argv.includes("--edge");
const d = path.resolve("test-output/extension");
fs.mkdirSync("test-output", { recursive: true });
fs.cpSync(edge ? "edge" : "chrome", d, { recursive: true });
const manifest = JSON.parse(fs.readFileSync(d + "/manifest.json"));
manifest.host_permissions = ["http://127.0.0.1/*"];
fs.writeFileSync(d + "/manifest.json", JSON.stringify(manifest));
const ctx = await chromium.launchPersistentContext(
  fs.mkdtempSync("test-output/p"),
  {
    channel: edge ? "msedge" : "chromium",
    args: ["--disable-extensions-except=" + d, "--load-extension=" + d],
  },
);
try {
  const findings = [];
  async function audit(label) {
    if (!(await p.evaluate(() => !!window.axe)))
      await p.evaluate(
        fs.readFileSync("node_modules/axe-core/axe.min.js", "utf8"),
      );
    const issues = await p.evaluate(async () => {
      const { violations } = await window.axe.run(document, {
        runOnly: {
          type: "tag",
          values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
        },
      });
      return violations.map((v) => [
        v.id,
        v.nodes[0].target,
        v.nodes[0].failureSummary,
      ]);
    });
    if (issues.length) {
      console.log(label, issues);
      findings.push(label);
    }
  }
  const w =
    ctx.serviceWorkers()[0] || (await ctx.waitForEvent("serviceworker"));
  const p = await ctx.newPage();
  p.setDefaultTimeout(4000);
  p.on("pageerror", (e) => console.error(e));
  const click = (s) => p.locator(s).first().click();
  const check = async (s, t) =>
    await p.locator(s).getByText(t, { exact: true }).first().waitFor();
  await p.goto(w.url().replace("background.js", "reader.html"));
  assert.equal(await p.title(), "RSS fitness");
  assert.equal(await p.locator(".brand").textContent(), "RSS fitness");
  await p.waitForSelector("#welcome[open]");
  await audit("welcome");
  await p.evaluate(() => {
    let origins = [];
    chrome.permissions.request = async (opts) => {
      origins = opts.origins;
      return true;
    };
    chrome.permissions.getAll = async () => ({ origins });
    chrome.permissions.contains = async () => true;
  });
  await click("#standard");
  await click("#settings");
  await p.waitForSelector("#access[aria-checked=true]");
  await audit("settings");
  assert.equal(await p.inputValue("#defaultphotos"), "always");
  await p.selectOption("#defaultphotos", "mode");
  await p.selectOption("#defaultreading", "ask");
  await p.evaluate(() => localStorage.removeItem("onboarded"));
  await p.reload();
  await click("#privateMode");
  await p.waitForSelector("#welcome", { state: "hidden" });
  await audit("empty library");
  assert.equal(
    (await w.evaluate(() => chrome.alarms.get("poll"))).periodInMinutes,
    10,
  );
  // Simulate a rejected permission without accepted host access for that site.
  await p.evaluate(() => {
    const original = chrome.permissions.request.bind(chrome.permissions);
    chrome.permissions.request = (options) =>
      options.origins.includes("https://denied.invalid/*")
        ? Promise.resolve(false)
        : original(options);
  });
  await click("#add");
  await p.fill("#url", "https://www.patreon.com/rss/example?auth=fixture");
  assert.equal(await p.inputValue("#subscription [name=kind]"), "private");
  assert.equal(await p.isDisabled("#subscription option[value=public]"), true);
  await p.fill("#url", "https://denied.invalid/feed");
  await click("#subscription .primary");
  await check("#subscription", "Permission declined. No changes made.");
  await click("#subscription .close");
  await click("#add");
  await p.fill("#url", base);
  await p.selectOption("#folder", { label: "＋ New folder…" });
  await p.fill("#folderName", "News");
  await audit("subscribe");
  await click("#subscription .primary");
  await check("#list", "First story");
  await audit("inbox");
  await click(".row");
  await check(".body", "First paragraph");
  await audit("article");
  assert.equal(await p.locator(".storyText strong").count(), 1);
  assert.equal(await p.locator(".storyText a[href],.storyText img").count(), 0);
  assert.equal(photos, 0);
  const loadArticle = p.getByRole("button", { name: "Load full article", exact: true });
  const showArticle = p.getByRole("button", { name: "Show article", exact: true });
  assert.equal(await showArticle.count(), 1);
  await click(".extract");
  await check(".storyText", "Inside the original article");
  assert.equal(await loadArticle.count(), 0);
  assert.equal(
    await p.locator(".storyText a").first().getAttribute("href"),
    base + "/related",
  );
  assert.equal(
    await p
      .locator(".storyText script,.storyText iframe,.storyText img")
      .count(),
    0,
  );
  assert.equal(photos, 0);
  await click(".showImages");
  await p.waitForFunction(
    () => document.querySelector(".storyText img")?.naturalWidth > 0,
  );
  assert.ok(photos > 0);
  assert.equal(await p.locator(".extract").count(), 0);
  await click(".row");
  await click(".row");
  await check(".body", "First paragraph");
  assert.equal(await p.locator(".storyText img").count(), 0);
  await click(".extract");
  await check(".storyText", "Inside the original article");
  assert.equal(trackers, 0);
  await p.emulateMedia({ colorScheme: "dark" });
  await p.waitForFunction(
    () => getComputedStyle(document.body).backgroundColor === "rgb(25, 22, 21)",
  );
  await p.screenshot({ path: "test-output/dark-article.png" });
  await audit("dark article");
  await click("#themeToggle");
  assert.equal(await p.inputValue("#theme"), "light");
  await click("#settings");
  await p.selectOption("#theme", "dark");
  await p.emulateMedia({ colorScheme: "light" });
  assert.equal(
    await p
      .locator("#options")
      .evaluate((n) => getComputedStyle(n).backgroundColor),
    "rgb(36, 31, 29)",
  );
  await p.screenshot({ path: "test-output/dark-settings.png" });
  await audit("dark settings");
  await click("#options .close");
  await check(".storyText", "Inside the original article");
  const opened = ctx.waitForEvent("page");
  await click(".body > a");
  const original = await opened;
  await original.waitForURL(base + "/original");
  await original.close();
  await click("#settings");
  await click("#shortcuts");
  await click("#options .close");
  await p.keyboard.press("s");
  assert.equal(await p.locator(".star[aria-pressed=true]").count(), 0);
  await click("#settings");
  await click("#shortcuts");
  await click("#options .close");
  await p.keyboard.press("s");
  await p.waitForSelector(".star[aria-pressed=true]");
  await click("#refresh");
  await p.waitForSelector("#refresh:enabled");
  assert.ok(conditional > 0);

  offline = true;
  await click("#refresh");
  await p.waitForSelector("#warning:not(:empty)");
  await check("#list", "First story");
  await p.reload();
  await click(".row");
  await showArticle.click();
  await check(".storyText", "Inside the original article");
  assert.equal(articleRequests, 2);
  assert.equal(await p.inputValue("#theme"), "dark");
  await click("#settings");
  await p.selectOption("#theme", "system");
  await click("#options .close");
  assert.equal(
    await p.evaluate(() => document.documentElement.style.colorScheme),
    "light",
  );
  offline = false;
  await click("#refresh");
  await p.waitForSelector("#warning:empty", { state: "attached" });
  // Make the feed overdue and fire the real alarm without waiting one hour.
  await p.evaluate(async () => {
    const db = await new Promise((resolve) => {
      const r = indexedDB.open("reader");
      r.onsuccess = () => resolve(r.result);
    });
    const tx = db.transaction("feeds", "readwrite"),
      store = tx.objectStore("feeds"),
      r = store.getAll();
    r.onsuccess = () => store.put({ ...r.result[0], due: 0 });
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
  });
  const before = conditional;
  await w.evaluate(() =>
    chrome.alarms.create("poll", { when: Date.now() + 100 }),
  );
  for (let n = 0; n < 30 && conditional === before; n++)
    await p.waitForTimeout(100);
  assert.ok(conditional > before);
  await p.reload();
  await check("#count", "1 unread");
  assert.equal(await p.locator("article").count(), 2);
  await click("#mark");
  await check("#count", "0 unread");
  await click("#toast button");
  await check("#count", "1 unread");
  await click("#filter");
  assert.equal(await p.locator("article").count(), 1);
  await click("#filter");
  await click("#settings");
  const dl = p.waitForEvent("download");
  await click("#backup");
  const backup = await (await dl).path();
  await click("#options .close");
  await click("nav .child");
  await click("#edit");
  p.once("dialog", (d) => d.accept());
  await click("#delete");
  await check("#list", "Your first subscription");
  async function upload(sel, file) {
    await click("#settings");
    const chooser = p.waitForEvent("filechooser");
    await click(sel);
    await (await chooser).setFiles(file);
    await click("#approve");
    await p.waitForSelector("#options", { state: "hidden" });
  }
  await upload("#restore", {
    name: "reader.json",
    mimeType: "application/json",
    buffer: fs.readFileSync(backup),
  });
  await check("#count", "1 unread");
  await p.waitForSelector(".star[aria-pressed=true]");
  await upload("#import", {
    name: "reader.opml",
    mimeType: "text/xml",
    buffer: Buffer.from(
      '<opml><body><outline text="Bad" xmlUrl="' +
        base +
        '/broken"/></body></opml>',
    ),
  });
  await p.waitForSelector("#warning:not(:empty)");
  await click("nav button");
  await p.keyboard.press("j");
  await p.keyboard.press("Enter");
  await p.waitForSelector(".body");
  await p.keyboard.press("m");
  await check("#count", "2 unread");
  await p.keyboard.press("k");
  await p.waitForSelector(".body", { state: "hidden" });
  await click("nav .child");
  await click("#edit");
  assert.equal(await p.inputValue("#move"), "News");
  await p.selectOption("#move", { label: "＋ New folder…" });
  await p.fill("#moveName", "Reading");
  await click("#editor .primary");
  await check("nav", "Reading");
  await click(".disclosure");
  assert.equal(await p.locator(".child:visible").count(), 0);
  await click(".group");
  await check("h1", "Reading");
  await p.reload();
  await p.waitForSelector(".disclosure[aria-expanded=false]");
  await p.locator(".disclosure").press("Enter");
  await p.waitForSelector(".child:visible");
  await p.setViewportSize({ width: 390, height: 820 });
  await click("#menu");
  await p.keyboard.press("Escape");
  assert.equal(await p.isVisible("nav"), false);
  assert.equal(await p.locator("#menu:focus").count(), 1);
  await click("#menu");
  await click("nav .group");
  assert.equal(await p.isVisible("nav"), false);
  await p.setViewportSize({ width: 1280, height: 720 });
  await click("#add");
  await p.selectOption("#folder", "Reading");
  assert.equal(await p.isVisible("#folderName"), false);
  await click("#subscription .close");
  await click("nav .child");
  await click("#edit");
  await p.selectOption("#move", "");
  await p.selectOption("#move", "Reading");
  await click("#editor .primary");
  await click("#settings");
  const exportEvent = p.waitForEvent("download");
  await click("#export");
  assert.match(
    fs.readFileSync(await (await exportEvent).path(), "utf8"),
    /Reading/,
  );
  await click("#options .close");
  const data = Array.from(
    { length: 100 },
    (_, i) =>
      '<outline text="Journal ' +
      (i + 1) +
      '" xmlUrl="' +
      base +
      "/bulk/" +
      i +
      '"/>',
  ).join("");
  await upload("#import", {
    name: "bulk.opml",
    mimeType: "text/xml",
    buffer: Buffer.from(
      '<opml><body><outline text="Journals">' +
        data +
        "</outline></body></opml>",
    ),
  });
  await p.waitForSelector("#refresh:enabled", { timeout: 30000 });
  await p.locator("nav .group").filter({ hasText: "Journals" }).click();
  await check("#count", "10000 unread");
  await click("nav .child:has-text('Field Notes')");
  await click("#edit");
  await p.selectOption("#overridereading", "auto");
  await p.selectOption("#overridephotos", "never");
  await click("#editor .primary");
  await p.locator(".row").nth(1).click();
  await check(".storyText", "Short entry");
  await p.locator(".storyStatus").filter({ hasText: "Loading article" }).waitFor();
  assert.equal(await loadArticle.count(), 0);
  missingArticle.resolve();
  await p.locator(".storyStatus").filter({ hasText: "404" }).waitFor();
  assert.equal(await loadArticle.count(), 1);
  await click(".row");
  await check(".storyText", "Inside the original article");
  assert.equal(await p.locator(".extract").count(), 0);
  assert.equal(await p.locator(".showImages,.storyText img").count(), 0);
  await click("#edit");
  await p.selectOption("#overridereading", "feed");
  await p.selectOption("#overridephotos", "");
  await click("#editor .primary");
  await check(".storyText", "First paragraph");
  assert.equal(await showArticle.count(), 1);
  await click("#settings");
  await p.selectOption("#defaultphotos", "always");
  await click("#options .close");
  await p.waitForFunction(
    () => document.querySelector(".storyText img")?.naturalWidth > 0,
  );
  assert.equal(await p.locator(".storyText img").count(), 1);
  assert.equal(await p.locator(".storyText img[onerror]").count(), 0);
  await click("#settings");
  await p.selectOption("#defaultphotos", "mode");
  await click("#options .close");
  assert.equal(await p.locator(".storyText img").count(), 0);
  await p.locator("nav .group").filter({ hasText: "Journals" }).click();
  await p.evaluate(() => {
    // Native host consent dialogs are outside the test runner. Model a browser
    // that merges grants under a wildcard, then drops them when revoked.
    let grants = new Set(),
      accept = false;
    window.promptBatches = [];
    window.allow = () => (accept = true);
    const api = chrome.permissions;
    const has = (o) => grants.has(o) || grants.has(o.split("//")[0] + "//*/*");
    api.getAll = async () => ({ origins: [...grants] });
    api.contains = async ({ origins }) => origins.every(has);
    api.request = async ({ origins }) => {
      const missing = origins.filter((o) => !has(o));
      if (missing.length) window.promptBatches.push(missing);
      if (!accept) return false;
      missing.forEach((o) => grants.add(o));
      return true;
    };
    api.remove = async ({ origins }) => {
      origins.forEach((o) => grants.delete(o));
      return true;
    };
  });
  await click("#settings");
  await click("#access");
  await p.waitForSelector("#accessError:not(:empty)");
  await p.evaluate(() => window.allow());
  await click("#access");
  await p.waitForSelector("#access[aria-checked=true]:enabled");
  await click("#access");
  await p.waitForSelector("#access[aria-checked=false]:enabled");
  assert.deepEqual(await p.evaluate(() => window.promptBatches.at(-1)), [
    "http://127.0.0.1/*",
  ]);
  await click("#options .close");
  await click(".more");
  assert.equal(await p.locator("article").count(), 200);
  await p.screenshot({ path: "test-output/inbox.png" });
  await click("#mark");
  await check("#count", "0 unread");
  await click("#toast button");
  await check("#count", "10000 unread");
  assert.equal(
    (await w.evaluate(() => chrome.alarms.get("cleanup"))).periodInMinutes,
    1440,
  );
  await click("#settings");
  await click("#storage");
  await p.waitForSelector("#storageDialog[open]");
  await p.screenshot({ path: "test-output/storage.png" });
  await audit("storage");
  await p.selectOption("#keep-unread", "30");
  await click("#storageDialog .close");
  await click("#options .close");
  // Simulate a library with an old unread item and a protected article.
  const saved = JSON.parse(fs.readFileSync(backup, "utf8"));
  for (const item of saved.feeds[0].items) {
    item.received = 1;
    item.changed = 1;
    item.cached = 1;
  }
  await upload("#restore", {
    name: "old.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(saved)),
  });
  await p.waitForSelector("#refresh:enabled");
  await click("#settings");
  await click("#storage");
  assert.equal(await p.inputValue("#keep-unread"), "30");
  await p.waitForSelector("#storageDialog[open]");
  p.once("dialog", (d) => d.accept());
  await click("#clean");
  await check(
    "#cleanupResult",
    "Removed 1 articles and cleared 0 cached copies.",
  );
  await click("#storageDialog .close");
  await click("#options .close");
  resend = true;
  await click("#refresh");
  await p.waitForSelector("#refresh:enabled");
  assert.equal(await p.locator("article").count(), 1);
  await click(".row");
  await showArticle.click();
  await check(".storyText", "Inside the original article");
  await upload("#restore", {
    name: "old.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(saved)),
  });
  await p.waitForSelector("#refresh:enabled");
  assert.equal(await p.locator("article").count(), 2);
  await w.evaluate(() =>
    chrome.alarms.create("cleanup", { when: Date.now() + 100 }),
  );
  await p.waitForFunction(
    () => document.querySelectorAll("article").length === 1,
  );
  await p.waitForSelector('.star[aria-pressed="true"]');
  assert.deepEqual(findings, []);
  // A saved Patreon sign-up page must not displace the actual feed entry.
  offline = true; // Keep the automatic post-restore refresh from replacing the fixture.
  const episode = saved.feeds[0].items[0];
  saved.feeds[0].items = [episode];
  saved.feeds[0].reading = "auto";
  episode.title = "Patreon episode";
  episode.received = Date.now();
  episode.cached = Date.now();
  episode.link = "https://www.patreon.com/posts/episode-123";
  episode.body = "Member episode notes";
  episode.markup = '<p>Member episode notes</p><audio src="/track.mp3"></audio>';
  episode.full = "<p>To access this whole post, join Patreon today.</p>";
  await upload("#restore", {
    name: "episode.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(saved)),
  });
  await p.waitForSelector("#refresh:enabled");
  await p.locator(".row").filter({ hasText: "Patreon episode" }).click();
  await check(".storyText", "Member episode notes");
  await p.waitForSelector(".storyMedia audio[controls]");
  assert.equal(await p.locator(".extract").count(), 0);
  assert.doesNotMatch(await p.innerText(".body"), /join Patreon|Saved on this device/);
  saved.feeds = ["Alpha", "Beta", "Charlie"].map((title, index) => ({
    ...saved.feeds[0], title, url: base + "/layout/" + index,
    items: [], folder: index === 2 ? "" : "Podcasts",
  }));
  await upload("#restore", {
    name: "layout.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(saved)),
  });
  const nav = p.locator("nav");
  const navItem = name => nav.locator('button[title$="' + name + '"]' + ':not(.disclosure)');
  await navItem("Charlie").dragTo(navItem("Podcasts"));
  await p.waitForSelector("nav .child[title$=Charlie]");
  await navItem("Charlie").dragTo(navItem("Alpha"), {targetPosition:{x:35,y:3}});
  await p.waitForSelector("nav .child:first-child[title$=Charlie]");
  await click("#settings");
  await click(".organize summary");
  await p.fill(".organize [name=rename]", "Interviews");
  await p.getByRole("button",{name:"Rename folder"}).click();
  await p.locator(".organize [role=status]").filter({hasText:"Saved."}).waitFor();
  await p.reload();
  await navItem("Interviews").waitFor();
  assert.deepEqual((await nav.locator(".child span").allTextContents()).map(t=>t.replace(/^⚠ /,"")), ["Charlie","Alpha","Beta"]);
  console.log(
    edge
      ? "Edge extension workflows passed"
      : "Chrome extension workflows passed",
  );
} finally {
  missingArticle.resolve();
  await ctx.close();
  server.close();
}
