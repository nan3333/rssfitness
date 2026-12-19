// Use the same unpacked path and browser profile so the extension ID stays stable.
import { chromium } from "playwright";
import { unzipSync } from "fflate";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
const { version } = JSON.parse(fs.readFileSync("package.json"));
const target = process.argv.includes("--edge") ? "edge" : "chrome";
fs.mkdirSync("test-output", { recursive: true });
const root = path.resolve(fs.mkdtempSync("test-output/upgrade-"));
const dir = path.join(root, "extension");
fs.mkdirSync(dir);
let url;
for (const build of ["0.1.0", version]) {
  const archived = "release/v" + build + "/rssfitness-" + build + "-" + target + ".zip";
  // Chrome and Edge 0.1.0 shipped identical bytes. Pin the fallback too.
  const bytes = fs.readFileSync(build === "0.1.0" && !fs.existsSync(archived)
    ? "tests/fixtures/rssfitness-0.1.0-chromium.zip" : archived);
  if (build === "0.1.0")
    assert.equal(createHash("sha256").update(bytes).digest("hex"),
      "ff1b7a1bd58f0a0767dfc62c59e09c5dfa54f0a8f409fd4852f8646ba74840af");
  const files = unzipSync(bytes);
  for (const [name, data] of Object.entries(files)) {
    assert(/^[\w-]+\.\w+$/.test(name));
    fs.writeFileSync(path.join(dir, name), data);
  }
  const ctx = await chromium.launchPersistentContext(
    path.join(root, "profile"),
    {
      channel: target === "edge" ? "msedge" : "chromium",
      args: ["--disable-extensions-except=" + dir, "--load-extension=" + dir],
    },
  );
  try {
    const p = await ctx.newPage();
    p.setDefaultTimeout(8000);
    if (!url)
      url = (
        ctx.serviceWorkers()[0] || (await ctx.waitForEvent("serviceworker"))
      )
        .url()
        .replace("background.js", "reader.html");
    await p.goto(url);
    assert.equal(
      await p.evaluate(() => chrome.runtime.getManifest().version),
      build,
    );
    if (build === "0.1.0") {
      await p.click("#privateMode");
      await p.waitForSelector("#welcome", { state: "hidden" });
      await p.evaluate(
        () =>
          new Promise((resolve, reject) => {
            localStorage.setItem("reader.theme", "dark");
            const r = indexedDB.open("reader");
            r.onerror = () => reject(r.error);
            r.onsuccess = () => {
              const db = r.result,
                tx = db.transaction(["feeds", "content", "cache"], "readwrite");
              const url = "https://news.invalid/feed",
                id = "story",
                now = Date.now();
              tx.objectStore("feeds").put({
                url,
                title: "Notes",
                folder: "Research",
                modified: now,
                due: now + 86400000,
                items: [
                  {
                    id,
                    title: "Existing article",
                    read: true,
                    star: true,
                    date: now,
                    changed: now,
                    link: url + "/1",
                    bytes: 20,
                    cacheBytes: 20,
                    cached: now,
                    received: now,
                  },
                ],
              });
              tx.objectStore("content").put(
                {
                  body: "Saved excerpt",
                  markup: "<p>Saved excerpt</p>",
                  images: [],
                },
                [url, id],
              );
              tx.objectStore("cache").put("<p>Saved full story</p>", [url, id]);
              tx.oncomplete = () => {
                db.close();
                resolve();
              };
              tx.onabort = () => reject(tx.error);
            };
          }),
      );
      await p.reload();
    }
    await p.getByText("Research", { exact: false }).first().waitFor();
    await p.waitForSelector(".star[aria-pressed=true]");
    assert.equal(
      await p.evaluate(() => document.documentElement.style.colorScheme),
      "dark",
    );
    await p.click(".row");
    await p.getByText("Saved full story", { exact: true }).waitFor();
    if (build === "0.1.0") {
      await p.click(".extract");
      await p.click("#settings");
    } else {
      assert.equal(await p.locator(".extract").count(), 0);
      await p.click("#settings");
      await p.selectOption("#defaultreading", "ask");
    }
    await p.getByText("Saved excerpt", { exact: true }).waitFor();
    const download = p.waitForEvent("download");
    await p.click("#backup");
    const data = fs.readFileSync(await (await download).path(), "utf8");
    assert.match(data, /Existing article/);
    assert.match(data, /Saved full story/);
  } finally {
    await ctx.close();
  }
}
console.log(target, "profile upgrade and backup export passed", version);
