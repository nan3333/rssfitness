import { chromium, firefox } from "playwright";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import fs from "node:fs";
import { unzipSync } from "fflate";
fs.mkdirSync("test-output", { recursive: true });
for (const file of ["chrome", "firefox", "source"]) {
  const files = unzipSync(fs.readFileSync("site/" + file + ".zip"));
  if (file !== "source")
    assert.equal(
      JSON.parse(Buffer.from(files["manifest.json"])).name,
      "RSS fitness",
    );
  for (const [name, buf] of Object.entries(files))
    assert.deepEqual(
      Buffer.from(buf),
      fs.readFileSync((file === "source" ? "" : file + "/") + name),
    );
}
for (const engine of [chromium, firefox]) {
  const b = await engine.launch();
  try {
    for (const width of [390, 1280]) {
      const page = await b.newPage({ viewport: { width, height: 900 } });
      await page.goto(pathToFileURL("site/index.html").href);
      assert.equal(
        await page.locator("h1 em").textContent(),
        "without the bulk.",
      );
      assert.equal(await page.locator("#how ol > li").count(), 3);
      assert.equal(
        await page.locator('.hero a[href="/demo"]').textContent(),
        "Open full-screen demo ↗",
      );
      assert.equal(await page.locator("#how h2").count(), 1);
      assert.equal(
        await page.locator(".privacy h2").textContent(),
        "Offline reading and privacy",
      );
      assert.equal(
        (await page.locator(".wordmark").textContent()).trim(),
        "RSS fitness",
      );
      await page.emulateMedia({ colorScheme: "dark" });
      await page.waitForFunction(
        () =>
          getComputedStyle(document.body).backgroundColor === "rgb(25, 22, 21)",
        null,
        { timeout: 4000 },
      );
      await page.click("#themeToggle");
      await page.reload();
      assert.equal(await page.inputValue("#theme"), "light");
      await page.selectOption("#theme", "system");
      assert.equal(
        await page.evaluate(() => document.documentElement.style.colorScheme),
        "dark",
      );
      await page.evaluate(() => scrollTo(0, 0));
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      if (engine === chromium)
        await page.screenshot({
          path: "test-output/site" + width + ".png",
          fullPage: true,
        });
      if (width > 700) {
        await page.click('[data-view="Design"]');
        assert.equal(await page.locator(".story").count(), 2);
        await page.click('[data-view="All items"]');
      }
      await page.locator(".story").first().click();
      assert.equal(await page.locator("small").textContent(), "4 unread");
      await page.click("#unread");
      assert.equal(await page.locator(".story").count(), 4);
      await page.click("#all");
      assert.equal(await page.locator(".story").count(), 0);
      await page.click(".cta");
      assert.ok(page.url().endsWith("#install"));
      assert.deepEqual(
        await page.locator(".pending").allTextContents(),
        Array(4).fill("Pending"),
      );
      for (const card of await page.locator(".store").all()) {
        const visible = (await card.textContent()).replace("↗", "").trim().replace(/\s+/g, " ");
        assert.equal(await card.getByText("↗", { exact: true }).getAttribute("aria-hidden"), "true");
        assert.ok(await page.getByRole("link", { name: visible, exact: true }).and(card).isVisible(), visible);
      }
      await page.evaluate(fs.readFileSync("node_modules/axe-core/axe.min.js", "utf8"));
      assert.deepEqual(await page.evaluate(async () =>
        (await window.axe.run(document.querySelector(".stores"), { runOnly: ["label-content-name-mismatch"] }))
          .violations.map(rule => rule.id)), []);
      assert.deepEqual(
        await page
          .locator(".store")
          .evaluateAll((links) => links.map((a) => a.hostname)),
        [
          "chromewebstore.google.com",
          "addons.mozilla.org",
          "microsoftedge.microsoft.com",
          "apps.apple.com",
        ],
      );
      assert.ok(
        await page.locator(".store img").evaluateAll(
          (images) =>
            images.length === 4 &&
            images.every((img) => {
              const card = img.closest(".store").getBoundingClientRect();
              const icon = img.getBoundingClientRect();
              return (
                img.naturalWidth > 0 &&
                icon.width >= 56 &&
                Math.abs(icon.x + icon.width / 2 - card.x - card.width / 2) < 1
              );
            }),
        ),
      );
      assert.equal(
        await page.locator(".previewLink a").getAttribute("href"),
        "https://github.com/nan3333/rssfitness#run-locally",
      );
      assert.equal(await page.locator('a[href$=".zip"]').count(), 0);
      await page.click('#how a[href="import-opml.html"]');
      assert.match(await page.locator("h1").textContent(), /import RSS feeds/);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.goBack();
      await page.click('a[href="privacy.html"]');
      assert.equal(await page.locator("h1").textContent(), "Privacy");
      await page.click("#themeToggle");
      assert.equal(await page.inputValue("#theme"), "light");
      await page.click("footer a");
      assert.equal(await page.locator(".wordmark").innerText(), "RSS fitness");
    }
    console.log(engine.name(), "desktop and mobile site passed");
  } finally {
    await b.close();
  }
}
