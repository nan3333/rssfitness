import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "playwright";

// Exercise the shared UI and Pro host with a delayed collector and a publisher
// that declines full-text access. No network or logged-in account is needed.
const bundle = await build({
  stdin: {
    contents: `
      import { createRoot } from "react-dom/client";
      import { ReaderApp } from "./src/reader-app.jsx";
      import { ThemeProvider } from "./src/reader-theme.jsx";
      import { webHost } from "./pro/app/pro/web-host.js";
      const extras = { account: <><h3>RSS fitness Pro</h3><a href="/pro/account">Account and billing</a></> };
      createRoot(document.body).render(<ThemeProvider><ReaderApp host={webHost()} extras={extras} /></ThemeProvider>);
    `,
    loader: "jsx", resolveDir: process.cwd(),
  },
  jsx: "automatic", bundle: true, write: false,
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(9000);
  const errors = [], feeds = [], names = [], embeds = [];
  let refreshes = 0, articles = 0, polls = 0;
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", route => {
    const req = route.request();
    const { hostname, pathname, search } = new URL(req.url());
    const json = data => route.fulfill({ json: data });
    if (hostname === "www.youtube-nocookie.com") {
      embeds.push([pathname, search, req.headers().referer]);
      return route.fulfill({ contentType: "text/html", body: "<body>Player</body>" });
    }
    if (pathname === "/") return route.fulfill({ contentType: "text/html", body: "<body></body>",
      headers: { "Referrer-Policy": "no-referrer" } });
    if (pathname === "/api/v1/feeds/public/import") {
      const imported = req.postDataJSON().feeds.map(f => {
        const feedId = String(feeds.length + 1);
        names.push(f.title);
        feeds.push({ feed_id: feedId, kind: "public", source_url: f.url,
          display_title: f.title, initial: true, pending: true, items: [] });
        return { feedId };
      });
      return json({ feeds: imported });
    }
    if (pathname === "/api/v1/feeds/public/1") {
      feeds[0].display_title = req.postDataJSON().title;
      return json({ updated: true });
    }
    if (pathname === "/api/v1/library" && search === "?pending=1") {
      if (++polls === 1) return json({ pending: ["1"] });
      for (const f of feeds) Object.assign(f, {
        pending: false, initial: false, source_title: "Publisher " + f.feed_id,
        items: [{ id: "abc", title: "Story", body: "Short entry", link: "https://news.test/story" }],
      });
      return json({ pending: [] });
    }
    if (pathname === "/api/v1/library") return json({ accountId: "one", feeds, folders: [] });
    if (pathname === "/api/v1/library/refresh") return json({ queued: ++refreshes });
    if (pathname === "/api/v1/library/article") {
      articles++;
      return json({ available: false });
    }
    return json({});
  });
  await page.goto("https://reader.test/");
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.locator(".empty").waitFor();
  await page.click("#add");
  await page.fill("#url", "https://news.test/rss");
  await page.click("#subscription .primary");
  await page.getByText(/Subscription saved/).waitFor();
  await page.locator("h1").getByText("Publisher 1").waitFor();
  for (const name of ["My news", ""]) {
    await page.click("#edit");
    await page.fill("#title", name);
    await page.click("#editor .primary");
    await page.locator("h1").getByText(name || "Publisher 1").waitFor();
  }
  for (let i = 0; i < 2; i++) {
    await page.click(".row");
    await page.locator(".storyStatus").getByText(/Open original/).waitFor();
    assert.match(await page.innerText(".storyText"), /Short entry/);
    await page.click(".row");
  }
  assert.equal(articles, 1);
  feeds[0].items[0].full = "<p>Full saved text</p>";
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.click(".row");
  await page.getByText("Full saved text").waitFor();
  assert.equal(await page.locator(".extract").count(), 0);
  for (const mode of ["ask", "feed"]) {
    await page.click("#settings");
    assert.equal(await page.locator("#options h2 + h3").innerText(), "RSS fitness Pro");
    await page.selectOption("#defaultreading", mode);
    await page.click("#options .close");
    await page.getByText("Short entry").waitFor();
    await page.getByRole("button", { name: "Show article", exact: true }).click();
    await page.getByText("Full saved text").waitFor();
    assert.equal(await page.locator(".extract").count(), 0);
  }
  assert.equal(articles, 1);
  await page.click(".row");
  await page.click("#settings");
  await page.selectOption("#defaultreading", "auto");
  await page.setInputFiles("#file", {
    name: "feeds.opml", mimeType: "text/xml",
    buffer: Buffer.from('<opml><body><outline xmlUrl="https://two.test/rss"/><outline text="Mine" xmlUrl="https://three.test/rss"/></body></opml>'),
  });
  await page.click("#approve");
  await page.locator("#sidebar").getByText("Publisher 2").waitFor();
  assert.deepEqual(names, ["", "", "Mine"]);
  assert.equal(refreshes, 0);
  await page.click("#refresh");
  await page.click("#refresh");
  await page.getByText(/once a minute/).waitFor();
  assert.equal(refreshes, 1);
  // Previously synced videos may have no body and an already cached footer.
  const videoId = "ABC123_xy-Z";
  feeds[0].items = [
    { id: "old", title: "News video", link: "https://www.youtube.com/watch?v=" + videoId + "&autoplay=1",
      full: "<footer>YouTube footer</footer>", images: ["https://example.test/thumbnail.jpg"], markup: "", body: "" },
    { id: "short", title: "News short", link: "https://www.youtube.com/shorts/" + videoId,
      body: "News description <iframe>", markup: "" },
  ];
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  for (const title of ["News video", "News short"]) {
    const row = page.locator(".row").filter({ hasText: title });
    await row.click();
    await page.frameLocator(".storyMedia iframe").getByText("Player").waitFor();
    assert.equal(await page.locator(".storyText img, .storyText iframe, .extract").count(), 0);
    assert.equal(await page.innerText(".storyText"), title === "News video" ? "" : "News description <iframe>");
    assert.equal(await page.getByText("Watch on YouTube").getAttribute("href"), "https://www.youtube.com/watch?v=" + videoId);
    await row.click();
  }
  assert.deepEqual(embeds, Array(2).fill(["/embed/" + videoId, "", "https://reader.test/"]));
  assert.equal(articles, 1);
  await page.click("#settings");
  await page.selectOption("#defaultphotos", "never");
  await page.click("#options .close");
  await page.locator(".row").filter({ hasText: "News video" }).click();
  await page.getByText("Load YouTube video").waitFor();
  assert.equal(await page.locator("iframe").count(), 0);
  await page.getByText("Load YouTube video").click();
  await page.frameLocator(".storyMedia iframe").getByText("Player").waitFor();
  assert.deepEqual(errors, []);
  console.log("Pro reader first sync, titles, OPML, refresh cooldown, article fallback and YouTube players passed.");
} finally {
  await browser.close();
}
