import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

// An isolated extension profile and synthetic device API. No real sign-in,
// network requests or publisher data are needed for this journey.
const staging = process.argv.includes("--staging");
const { version, stagingOrigin } = JSON.parse(fs.readFileSync("package.json"));
if (staging && process.env.GITHUB_ACTIONS)
  assert.equal(process.env.PRO_ORIGIN, stagingOrigin, "Snapshot and server staging origins must match");
const dir = path.resolve(staging ? "release/staging/v" + version + "/chrome" : "chrome");
fs.mkdirSync("test-output", { recursive: true });
const context = await chromium.launchPersistentContext(
  fs.mkdtempSync("test-output/import-"),
  {
    channel: "chromium",
    args: ["--disable-extensions-except=" + dir, "--load-extension=" + dir],
  },
);
try {
  const worker =
    context.serviceWorkers()[0] ||
    (await context.waitForEvent("serviceworker"));
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.on("pageerror", console.error);
  const accountId = "test-account";
  const remote = [];
  const uploads = [];
  let protectedPreview = staging;
  let mismatchedPreview = staging;
  let layout;
  let active = false,
    failPrivate = true;
  await page.exposeFunction("mockPro", (origin, endpoint, body, credentials) => {
    if (staging) assert.equal(origin, process.env.PRO_ORIGIN);
    assert.equal(credentials, staging ? "include" : "omit");
    switch (endpoint) {
      case "devices/authorize":
        if (protectedPreview) return [401, { error: "Unauthorized" }];
        return [
          200,
          {
            verificationUrl: mismatchedPreview ? "https://other-team.vercel.app/pro" : origin + "/pro",
            deviceCode: "test",
            userCode: "AAAAA-BBBBB",
            expiresIn: 60,
            pollInterval: 0,
          },
        ];
      case "devices/poll":
        return [
          200,
          {
            accountId,
            deviceId: "test-device",
            accessToken: "test",
            accessExpiresIn: 900,
            refreshExpiresIn: 3600,
          },
        ];
      case "account/profile":
        return [200, { displayName: "Test Reader" }];
      case "library":
        if (body?.layout) {
          layout = body.layout;
          return [200, { ok: true }];
        }
        return active
          ? [
              200,
              {
                accountId,
                feeds: remote.map(feed => ({ ...feed, paused: true })),
                folders: [{ id: "news", name: "News" }],
                entries: [],
              },
            ]
          : [402, { error: "PRO_ENTITLEMENT_REQUIRED" }];
      case "feeds/public/import":
      case "feeds/private": {
        uploads.push({ endpoint, body });
        if (endpoint === "feeds/private" && failPrivate) {
          failPrivate = false;
          return [503, { error: "Temporary outage" }];
        }
        const feeds = (body.feeds || [body]).map((feed) => {
          const feedId = crypto.randomUUID();
          remote.push({
            kind: body.feeds ? "public" : "private",
            feed_id: feedId,
            source_url: body.feeds ? feed.url : null,
            display_title: feed.title,
            folder_id: "news",
          });
          return { feedId, url: feed.url };
        });
        return [201, body.feeds ? { feeds } : { id: feeds[0].feedId }];
      }
      case "devices/revoke":
        return [200, { revoked: true }];
      default:
        throw Error("Unexpected request " + endpoint);
    }
  });
  await page.addInitScript(() => {
    chrome.permissions.request = async () => true;
    chrome.tabs.create = async () => ({});
    window.fetch = async (input, options) => {
      const url = new URL(input);
      const [status, result] = await window.mockPro(
        url.origin,
        url.pathname.replace("/api/v1/", ""),
        JSON.parse(options.body || "null"),
        options.credentials,
      );
      return Response.json(result, { status });
    };
    localStorage.onboarded = "yes";
  });
  await page.goto(worker.url().replace("background.js", "reader.html"));
  await page.locator(".empty").waitFor();
  await page.evaluate(async () => {
    const db = await new Promise((resolve) => {
      const request = indexedDB.open("reader");
      request.onsuccess = () => resolve(request.result);
    });
    const tx = db.transaction("feeds", "readwrite");
    const items = Array.from({ length: 501 }, (_, i) => ({
      id: i.toString(16).padStart(64, "0"),
      date: Date.now() - i * 1000,
      title: "Local article " + i,
      read: true,
      star: i === 500,
    }));
    for (const feed of [
      { title: "Field Notes", url: "https://news.example/rss", items },
      {
        title: "Members",
        url: "https://private.example/rss?token=synthetic",
        sidebarIndex: 0,
      },
      {
        title: "Keep here",
        url: "https://other.example/feed",
        privateFeed: true,
      },
    ])
      tx.objectStore("feeds").put({ folder: "News", items: [], ...feed });
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
  });
  await page.reload();
  const review = page.locator(".proReviewDialog");
  const selectAll = review.getByLabel("Select all");
  const submit = review.getByRole("button", { name: "Import selected feeds" });
  if (staging) {
    await page.click("#proAccount");
    await page.locator("#proNotice").filter({ hasText: "Sign in to Vercel" }).waitFor();
    protectedPreview = false;
    await page.click("#proAccount");
    await page.locator("#proNotice").filter({ hasText: "Unexpected Pro sign-in address" }).waitFor();
    mismatchedPreview = false;
  }
  await page.click("#proAccount");
  await page
    .locator("#proNotice")
    .filter({ hasText: "Choose Pro or Supporter" })
    .waitFor();
  assert.equal(await review.count(), 0);
  active = true;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await review.waitFor();
  assert.match(await review.innerText(), /Test Reader/);
  assert.doesNotMatch(await review.innerText(), /synthetic/);
  assert.equal(await review.locator(".proReviewRow").count(), 3);
  assert.equal(await review.locator("input:checked").count(), 0);
  await review.getByText("Not now").click();
  await page.reload();
  await page.waitForFunction(() =>
    document.querySelector("#proStatus").textContent.includes("synced"),
  );
  assert.equal(await review.count(), 0);
  assert.deepEqual(uploads, []);
  await assert.rejects(
    page.evaluate(() =>
      window.rssProSync.syncSelected([], "different-account", () => {}),
    ),
    /Account changed/,
  );
  await page.click("#proAccount");
  await page.getByRole("menuitem", { name: "Import local library" }).click();
  await selectAll.check();
  for (const title of ["Members", "Keep here"]) {
    const kind = review.getByLabel("Storage type for " + title);
    assert.equal(await kind.inputValue(), "private");
    assert(await kind.isDisabled());
  }
  await review.getByRole("checkbox", { name: /Keep here/ }).uncheck();
  assert(await submit.isDisabled());
  await review.locator(".proReviewConfirm input").check();
  await review.getByRole("checkbox", { name: /Keep here/ }).check();
  assert(await submit.isDisabled());
  await review.getByRole("checkbox", { name: /Keep here/ }).uncheck();
  await review.locator(".proReviewConfirm input").check();
  await review.screenshot({ path: "test-output/pro-import.png" });
  await submit.click();
  await review.getByText(/1 of 2 imported/).waitFor();
  await submit.click();
  await page
    .locator("#proNotice")
    .filter({ hasText: "Imported 2 feeds" })
    .waitFor();
  assert.deepEqual(
    uploads.map((entry) => entry.endpoint),
    ["feeds/public/import", "feeds/private", "feeds/private"],
  );
  const [feed] = uploads[0].body.feeds;
  assert.equal(feed.title, "Field Notes");
  assert.equal(feed.folder, "News");
  assert.equal(feed.publicConfirmed, true);
  assert.equal(feed.states.length, 500);
  assert.deepEqual(feed.states[0], {
    itemId: (500).toString(16).padStart(64, "0"),
    read: true,
    starred: true,
  });
  assert.doesNotMatch(JSON.stringify(uploads[0]), /synthetic|Local article/);
  assert.doesNotMatch(JSON.stringify(uploads), /other.example/);
  assert.equal(
    uploads[2].body.url,
    "https://private.example/rss?token=synthetic",
  );
  assert.deepEqual(layout, [
    { id: remote[1].feed_id, kind: "private" },
    { id: remote[0].feed_id, kind: "public" },
  ]);
  await page.locator("nav .child").first().click();
  const accountLink = page.getByRole("link", {name:"Account and billing"});
  assert.equal(await accountLink.getAttribute("href"),
    (staging ? process.env.PRO_ORIGIN : "https://rss.fitness") + "/pro/account");
  await page.click("#settings");
  await page.click("#proReview");
  await review.waitFor();
  assert.equal(await review.locator(".proReviewRow").count(), 1);
  assert.match(await review.innerText(), /Keep here/);
  await page.keyboard.press("Escape");
  await review.waitFor({ state: "detached" });
  page.once("dialog", (dialog) => dialog.accept());
  await page.click("#proDisconnect");
  await page.waitForSelector("#proAccount:not(.proConnected)");
  await page.locator("nav button").filter({ hasText: "Starred" }).click();
  await page.locator(".star[aria-pressed=true]").waitFor();
  assert.equal(await page.locator("nav .child").count(), 3);
  console.log("Pro import, privacy, retry and local recovery passed");
} finally {
  await context.close();
}
