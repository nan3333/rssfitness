import { build } from "esbuild";
import { chromium, firefox } from "playwright";
import assert from "node:assert/strict";
const bundle = await build({
  entryPoints: ["src/store.js"],
  bundle: true,
  globalName: "storeTest",
  write: false,
});
for (const engine of [chromium, firefox]) {
  const browser = await engine.launch();
  try {
    const p = await browser.newPage();
    await p.route("https://reader.invalid/**", (route) =>
      route.fulfill({ contentType: "text/html", body: "<html></html>" }),
    );
    await p.goto("https://reader.invalid/");
    await p.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const r = indexedDB.open("reader", 1);
          r.onupgradeneeded = () => {
            const db = r.result.createObjectStore("feeds", { keyPath: "url" });
            for (const url of [
              "https://one.invalid/",
              "https://two.invalid/",
            ]) {
              const old = {
                date: 1,
                read: true,
                changed: 0,
                title: "Old entry",
                body: "Saved body",
                markup: "<p>Saved body</p>",
                full: "Extracted " + url,
                link: url,
              };
              db.put({
                url,
                items: [
                  { ...old, id: "1", star: true },
                  { ...old, id: "2", star: false },
                ],
                folder: "Old",
                title: "Test",
                modified: 1,
              });
            }
          };
          r.onsuccess = () => {
            r.result.close();
            resolve();
          };
          r.onerror = () => reject(r.error);
        }),
    );
    await p.addScriptTag({ content: bundle.outputFiles[0].text });
    const report = await p.evaluate(async () => {
      const db = storeTest,
        feeds = await db.list(),
        url = feeds[0].url;
      const original = await db.snapshot();
      const text = await db.content(url, "1");
      const preview = await db.clean("cachePreview");
      const cached = (await db.content(url, "2")).full;
      const cleared = await db.clean("cache");
      const protectedText = (await db.content(url, "1")).full;
      const empty = (await db.content(url, "2")).full;
      await db.remove(url);
      const gone = await db.content(url, "1");
      await db.replace(original);
      const restored = (await db.content(url, "2")).full;
      await db.update([url], (f) => {
        for (const i of f.items) i.received = 1;
        return f;
      });
      const cleaned = await db.clean("daily");
      return {
        light: feeds.every((f) =>
          f.items.every((i) => !("body" in i || "full" in i || "markup" in i)),
        ),
        text,
        preview,
        cached,
        cleared,
        protectedText,
        empty,
        gone,
        restored,
        cleaned,
        info: await db.info(),
      };
    });
    assert.ok(report.light);
    assert.equal(report.text.body, "Saved body");
    assert.equal(report.text.full, "Extracted https://one.invalid/");
    assert.equal(report.preview.cleared, 2);
    assert.equal(report.cleared.cleared, 2);
    assert.equal(report.cached, report.protectedText);
    assert.equal(report.empty, undefined);
    assert.equal(report.gone, null);
    assert.equal(report.restored, report.cached);
    assert.equal(report.cleaned.removed, 1);
    assert.equal(report.info.articles, 3);
    assert.equal(report.info.stars, 2);
    console.log(
      engine.name(),
      "v1 migration, lazy bodies, starred protection, cleanup and restore passed",
    );
  } finally {
    await browser.close();
  }
}
