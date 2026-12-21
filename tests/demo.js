// After the Pro build, run npm --prefix pro run test:smoke -- --demo.
import assert from "node:assert/strict";
import { chromium, firefox } from "playwright";

export async function checkDemo(origin) {
  for (const engine of [chromium, firefox]) {
    const browser = await engine.launch();
    try {
      for (const width of [390, 1280]) {
        const page = await browser.newPage({
          viewport: { width, height: 850 },
        });
        page.setDefaultTimeout(7000);
        const errors = [];
        const external = [];
        // Collect only directive/category. Never export URLs, samples or policy contents.
        const violations = [];
        await page.exposeFunction("recordDirective", (directive, disposition) =>
          violations.push([directive, disposition]));
        await page.addInitScript(() => document.addEventListener("securitypolicyviolation",
          event => window.recordDirective(event.effectiveDirective, event.disposition)));
        page.on("pageerror", (error) => errors.push(error.message));
        page.on("request", (request) => {
          const url = new URL(request.url());
          if (url.origin !== origin || url.pathname.startsWith("/api/"))
            external.push(url.pathname);
        });
        const screenshot = async (name) => {
          if (engine === chromium)
            await page.screenshot({
              path: "../test-output/" + name + width + ".png",
              fullPage: true,
            });
        };
        for (const path of ["/", "/pro"]) {
          await page.goto(origin + path);
          await page.locator("sample-inbox .story").first().waitFor();
          assert.equal(await page.locator("sample-inbox .story").count(), 6);
          assert.equal(await page.locator('#demo a[href="/demo"]').count(), 1);
          assert.ok(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          );
          const comparison = page.locator(path === "/" ? ".proIntro" : "#pricing");
          assert.deepEqual(await comparison.locator("h3").allTextContents(), ["Free", "Pro", "Supporter"]);
          const pricing = (await comparison.innerText()).replace(/\s+/g, " ");
          assert.match(pricing, /Free.*\$0.*No account/);
          assert.match(pricing, /Pro.*\$2\.99.*\$29\.99.*100 (?:active )?feeds/);
          assert.match(pricing, /Supporter.*\$7\.99.*\$79\.99.*500 active feeds/);
          assert.doesNotMatch(pricing, /Pro Plus|\$(?:5\.99|59\.99)/);
          if (path === "/pro") {
            await screenshot("pro-landing");
            assert.match(pricing, /500 active feeds for personal use/);
            assert.equal(await comparison.locator('.store').first().locator('a[href="/#install"]').count(), 1);
            const data = JSON.parse(await page.locator('script[type="application/ld+json"]').textContent());
            assert.deepEqual(
              data.offers.map(o => [o.name, o.price, o.priceCurrency, o.priceSpecification.billingDuration]),
              [
                ["RSS fitness Pro (monthly)", "2.99", "USD", "P1M"],
                ["RSS fitness Pro (yearly)", "29.99", "USD", "P1Y"],
                ["RSS fitness Supporter (monthly)", "7.99", "USD", "P1M"],
                ["RSS fitness Supporter (yearly)", "79.99", "USD", "P1Y"],
              ],
            );
          }
          await page.locator("sample-inbox .story").first().click();
          await page.locator(".sampleBody").waitFor();
        }
        await page.evaluate(() => {
          localStorage.filter = "unread";
          localStorage.collapsed = '["Outdoors"]';
          localStorage.photos = "never";
        });
        await page.click('#demo a[href="/demo"]');
        await page.waitForURL(origin + "/demo");
        await page.waitForFunction(
          () => document.querySelector(".storyText img")?.naturalWidth > 0,
        );
        assert.ok(
          await page
            .locator(".demoLinks")
            .evaluate(
              (links) =>
                links.offsetHeight < 32 &&
                links.getBoundingClientRect().right <= innerWidth,
            ),
        );
        await screenshot("reader-demo");
        assert.equal(await page.locator("article").count(), 12);
        assert.equal(
          await page
            .locator(
              '#add,#refresh,#settings,#mark,#transfer,#edit,[draggable="true"],dialog,.body button',
            )
            .count(),
          0,
        );
        const state = () =>
          page
            .locator("article")
            .evaluateAll((rows) =>
              rows.map((row) => [
                row.classList.contains("read"),
                row.querySelector(".star").getAttribute("aria-pressed"),
              ]),
            );
        const initial = await state();
        for (const [title, kind] of [
          ["Audio ·", "audio"],
          ["Video ·", "video"],
        ]) {
          await page.locator(".row").filter({ hasText: title }).click();
          await page.keyboard.press("s");
          await page.keyboard.press("m");
          await page.locator(kind).evaluate((player) => {
            player.muted = true;
            return player.play();
          });
          await page.waitForFunction(
            (tag) => document.querySelector(tag)?.currentTime > 0.1,
            kind,
          );
        }
        assert.deepEqual(await state(), initial);
        await page.click("#filter");
        assert.equal(await page.locator("article").count(), 7);
        await page.click("#filter");
        if (width < 760) await page.click("#menu");
        await page.getByRole("button", { name: "Collapse Outdoors" }).click();
        await page
          .locator("#sidebar button")
          .filter({ hasText: "Starred" })
          .click();
        assert.equal(await page.locator("article").count(), 3);
        assert.deepEqual(
          await page.evaluate(() => [
            localStorage.filter,
            localStorage.collapsed,
          ]),
          ["unread", '["Outdoors"]'],
        );
        await page.goto(origin + "/support");
        const terms = (await page.locator("main").innerText()).replace(/\s+/g, " ");
        assert.match(terms, /Pro costs \$2\.99 monthly or \$29\.99 yearly/);
        assert.match(terms, /Supporter costs \$7\.99 monthly or \$79\.99 yearly/);
        assert.match(terms, /from Supporter to Pro.*keep your saved articles.*Choose your 100 active feeds/);
        assert.deepEqual(external, []);
        assert.deepEqual(errors, []);
        assert.deepEqual(violations, []);
        // Use a parser-inserted script, since strict-dynamic trusts scripts
        // created by the page loader. This test changes only loopback HTML.
        await page.route(origin + "/demo", async route => {
          const response = await route.fetch();
          const body = (await response.text()).replace("<head>",
            "<head><script>window.trialExecuted = true</script>");
          await route.fulfill({ response, body });
        });
        await page.goto(origin + "/demo");
        assert.equal(await page.evaluate(() => window.trialExecuted), true);
        for (let attempt = 0; attempt < 40 && !violations.length; attempt++)
          await new Promise(resolve => setTimeout(resolve, 50));
        assert.ok(violations.some(([directive, mode]) => /^script-src(-elem)?$/.test(directive) && mode === "report"),
          "Missing report-only positive control in " + engine.name());
        console.log(
          engine.name(),
          width,
          "landing previews, read-only navigation and media playback passed",
        );
        await page.close();
      }
    } finally {
      await browser.close();
    }
  }
}
