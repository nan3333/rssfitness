// Run after building the site with node store/share-cards.js.
import { chromium } from "playwright";
import { pathToFileURL } from "node:url";

const browser = await chromium.launch();
try {
  for (const pro of [false, true]) {
    const page = await browser.newPage({
      viewport: { width: 1200, height: 630 },
      colorScheme: pro ? "dark" : "light",
      offline: true,
    });
    await page.goto(pathToFileURL("site/index.html").href);
    await page.locator(".story").first().waitFor();
    await page.evaluate((pro) => {
      const mark = document.querySelector(".wordmark");
      const title = document.querySelector("h1");
      const preview = document.querySelector(".preview");
      if (pro) mark.append(" Pro");
      title.innerHTML = pro
        ? "Your RSS feeds, <em>always in sync.</em>"
        : "A free RSS reader. <em>No account required.</em>";
      preview.querySelector(".top").remove();
      document.body.replaceChildren(mark, title, preview);
    }, pro);
    await page.addStyleTag({ content: `
      body.landing { padding: 52px 72px 0; text-align: center; }
      .landing .wordmark { justify-content: center; font-size: 36px; gap: 16px; }
      .landing .wordmark img { width: 48px; }
      .landing h1 { font-size: 60px; margin: 25px 0 50px; }
      .landing .preview { text-align: left; border-radius: 18px; }
      .landing .panel { grid-template-columns: 23% 77%; }
      .landing .inbox, .landing button { font-size: 20px; }
      .landing .story { grid-template-columns: 24% 1fr 92px; padding-block: 17px; }
      .landing .tools { padding-block: 20px; }
      .landing .tools button, .landing time, .landing h4 { font-size: 16px; }
      .landing .tools strong, .landing .star { font-size: 24px; }
      .landing article { grid-template-columns: 58px 1fr; }
    ` });
    await page.screenshot({ path: pro ? "site/pro-reader.png" : "site/reader.png" });
    await page.close();
  }
} finally {
  await browser.close();
}
