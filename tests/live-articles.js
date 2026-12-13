// Optional integration test. Only fetch articles on the listed publisher hosts.
import { chromium } from "playwright";
import { build } from "esbuild";
import { parse } from "../src/core.js";
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const bundle = await build({
    entryPoints: ["src/article.js"],
    bundle: true,
    write: false,
    globalName: "readerTest",
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  let success = 0;
  for (const feed of [
    "https://www.nasa.gov/feed/",
    "https://github.blog/feed/",
    "https://blog.mozilla.org/en/feed/",
  ]) {
    try {
      const response = await fetch(feed, {
        signal: AbortSignal.timeout(15000),
      });
      const { items } = await parse(await response.text(), feed);
      const hosts = [new URL(feed).origin];
      if (feed === "https://github.blog/feed/")
        hosts.push("https://blog.github.com");
      let link = items.find(
        (i) => i.link && hosts.includes(new URL(i.link).origin),
      )?.link;
      if (!link)
        throw Error(
          "No same-site link " +
            items
              .slice(0, 1)
              .map((i) => (i.link ? new URL(i.link).origin : "missing")),
        );
      let res;
      for (let n = 0; n < 4; n++) {
        res = await fetch(link, {
          signal: AbortSignal.timeout(20000),
          redirect: "manual",
        });
        if (res.status < 300 || res.status >= 400) break;
        link = new URL(res.headers.get("location"), link).href;
        if (!hosts.includes(new URL(link).origin))
          throw Error("Off-site redirect");
      }
      if (!res.ok) throw Error("HTTP " + res.status);
      const length = await page.evaluate(
        async ({ link, html }) => {
          const original = window.fetch;
          try {
            window.fetch = async () =>
              Object.defineProperty(
                new Response(html, {
                  headers: { "content-type": "text/html" },
                }),
                "url",
                { value: link },
              );
            const full = await readerTest.extractArticle(link);
            const section = document.createElement("div");
            readerTest.renderStory(
              section,
              { full, link },
              {},
              true,
              "never",
              false,
            );
            if (section.querySelector("img,iframe,script"))
              throw Error("Unexpected content");
            return section.textContent.trim().length;
          } finally {
            window.fetch = original;
          }
        },
        { link, html: await res.text() },
      );
      console.log(feed, length, "characters");
      if (length > 120) success++;
    } catch (e) {
      console.log(feed, e.message);
    }
  }
  console.log("Extracted", success, "of 3");
} finally {
  await browser.close();
}
