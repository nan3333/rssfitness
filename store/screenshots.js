// Exercise the actual UI in a throwaway profile with fictional subscriptions.
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
const sources = [
  [
    "Field Notes",
    "Science",
    "A field guide to the sounds of spring",
    "Why kestrels hover along the highway",
  ],
  [
    "Type Journal",
    "Design",
    "The quiet craft of railway signage",
    "A new atlas of vernacular lettering",
  ],
  [
    "Open Shelf",
    "Culture",
    "Inside the last independent map shop",
    "A reading room above the station",
  ],
  [
    "Observatory",
    "Science",
    "A pocket atlas of the night sky",
    "Listening to the ocean floor",
  ],
  [
    "Form & Function",
    "Design",
    "What makes a good reading chair?",
    "The anatomy of a folding bicycle",
  ],
  [
    "The Long Read",
    "Culture",
    "An oral history of community radio",
    "The books people leave on trains",
  ],
  [
    "Slow Computing",
    "Technology",
    "Designing a calmer notification system",
    "Notes from a weekend without Wi-Fi",
  ],
  [
    "Trail Journal",
    "Outdoors",
    "Following the old canal path",
    "The path between two lighthouses",
  ],
];
const dir = path.resolve("chrome");
fs.mkdirSync("test-output", { recursive: true });
fs.mkdirSync("store/screenshots", { recursive: true });
const ctx = await chromium.launchPersistentContext(
  fs.mkdtempSync("test-output/preview-"),
  {
    channel: "chromium",
    viewport: { width: 1280, height: 800 },
    locale: "en-US",
    timezoneId: "UTC",
    colorScheme: "light",
    args: ["--disable-extensions-except=" + dir, "--load-extension=" + dir],
  },
);
try {
  const w =
    ctx.serviceWorkers()[0] || (await ctx.waitForEvent("serviceworker"));
  const p = await ctx.newPage();
  await p.goto(w.url().replace("background.js", "reader.html"));
  await p.click("#privateMode");
  await p.waitForSelector("#welcome", { state: "hidden" });
  await p.evaluate(async (sources) => {
    const db = await new Promise((resolve) => {
      const r = indexedDB.open("reader");
      r.onsuccess = () => resolve(r.result);
    });
    const tx = db.transaction(["feeds", "content"], "readwrite");
    sources.forEach(([title, folder, ...headlines], n) => {
      const url = "https://sample-" + n + ".invalid/feed";
      const items = headlines.map((headline, j) => {
        const index = j * sources.length + n,
          id = String(index);
        const markup =
          index === 0
            ? "<p>There is a moment just before sunrise when the woods seem to hold their breath. Then a single blackbird starts singing from the top of a hawthorn.</p><h3>Start with a familiar sound</h3><p>Choose a place you can return to each morning. Listen for five minutes before opening your notebook. Notice which birds sing from a fixed perch and which ones move through the canopy.</p><blockquote>Listen for the spaces between the calls. They make the pattern easier to remember.</blockquote><p>By the end of a week, the same stretch of path will sound entirely different.</p>"
            : "<p>Sample article.</p>";
        tx.objectStore("content").put({ body: headline, markup, images: [] }, [
          url,
          id,
        ]);
        return {
          title: headline,
          link: url + "/" + id,
          id,
          date: Date.UTC(2026, 4, 19) - index * 86400000,
          read: [2, 5, 6, 10, 13].includes(index),
          star: [0, 3, 8].includes(index),
          changed: 0,
          bytes: markup.length,
          cacheBytes: 0,
          received: Date.now(),
        };
      });
      tx.objectStore("feeds").put({
        url,
        title,
        folder,
        items,
        due: Date.now() + 86400000,
        modified: Date.now(),
      });
    });
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
  }, sources);
  await p.reload();
  await p.waitForSelector(".row");
  await p.screenshot({ path: "store/screenshots/inbox.png" });
  // The sample is a complete feed entry on a fictional domain.
  await p.click("#settings");
  await p.selectOption("#defaultreading", "feed");
  await p.keyboard.press("Escape");
  await p.click("#themeToggle");
  await p.click(".row");
  await p.waitForSelector(".storyText blockquote");
  await p.mouse.move(0, 0);
  await p.screenshot({ path: "store/screenshots/reading.png" });
  const tile = await ctx.newPage();
  const icon = fs.readFileSync("chrome/icon128.png").toString("base64");
  await tile.setViewportSize({ width: 440, height: 280 });
  await tile.setContent(`<!doctype html><style>
  body{background:#241914;color:#fff;margin:0;font:600 24px system-ui;padding:35px}
  header{display:flex;align-items:center;gap:11px;letter-spacing:-1px}
  h1{font-size:46px;letter-spacing:-2.2px;line-height:1.07;margin-top:37px}
  em{font:italic 44px Georgia,serif;color:#ff905e}
  </style><header><img width="36" src="data:image/png;base64,${icon}">RSS fitness</header>
  <h1>Your feeds,<br><em>without the bulk.</em></h1>`);
  await tile.screenshot({ path: "store/screenshots/promo.png" });
} finally {
  await ctx.close();
}
