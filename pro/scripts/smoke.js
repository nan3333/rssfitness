// Start only a loopback server. Do not contact a database or create accounts.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { createServer } from "node:net";
import { parseDocument, DomUtils } from "htmlparser2";
import { tiers } from "../lib/plans.js";
const listener = createServer().listen(0, "127.0.0.1");
await once(listener, "listening");
const port = listener.address().port;
listener.close();
await once(listener, "close");
const server = spawn(
  process.execPath,
  [
    "node_modules/next/dist/bin/next",
    "start",
    "-H",
    "127.0.0.1",
    "-p",
    String(port),
  ],
  {
    env: {
      ...process.env,
      CLERK_SECRET_KEY: "",
      VERCEL: "1",
      CLERK_TELEMETRY_DISABLED: "1",
    },
    windowsHide: true,
    stdio: "inherit",
  },
);
const get = (path) =>
  fetch("http://127.0.0.1:" + port + path, {
    signal: AbortSignal.timeout(8000),
    redirect: "manual",
    headers: {
      accept: path.startsWith("/api/") ? "application/json" : "text/html",
    },
  });
try {
  let home;
  for (let i = 0; i < 80 && !home; i++) {
    if (server.exitCode !== null) throw Error("Server failed to start");
    try {
      home = await get("/");
    } catch {
      await sleep(150);
    }
  }
  assert.equal(home?.status, 200);
  assert.equal(home.headers.get("x-content-type-options"), "nosniff");
  const reportOnly = "content-security-policy-report-only";
  assert.match(home.headers.get(reportOnly), /script-src 'self'/);
  const nonces = new Set();
  for (const path of ["/pro", "/pro", "/demo", "/support", "/pro/account", "/pro/connect", "/pro/sign-out"]) {
    const response = await fetch("http://127.0.0.1:" + port + path, {
      headers: nonces.size === 0 ? {} : {
        "x-nonce": "untrusted",
        "x-rss-script-policy": "script-src 'nonce-untrusted'",
        "content-security-policy": "script-src 'nonce-untrusted'",
        [reportOnly]: "script-src 'nonce-untrusted'",
      },
      redirect: "manual",
    });
    assert.equal(response.status, 200, path);
    const policy = response.headers.get(reportOnly) || "";
    const nonce = policy.match(/'nonce-([A-Za-z0-9+/]{32})'/)?.[1];
    assert.ok(nonce && !nonces.has(nonce), "Missing or reused nonce " + path);
    nonces.add(nonce);
    assert.match(policy, /'strict-dynamic'/);
    assert.match(policy, /script-src-attr 'none'/);
    assert.doesNotMatch(policy, /untrusted|unsafe-|report-uri|report-sample/);
    assert.match(response.headers.get("content-security-policy"), /frame-ancestors 'none'/);
    assert.doesNotMatch(response.headers.get("content-security-policy"), /script-src/);
    assert.match(response.headers.get("cache-control"), /no-store/);
    const scripts = DomUtils.getElementsByTagName("script", parseDocument(await response.text()));
    assert.ok(scripts.length > 1 && scripts.every(s => s.attribs.nonce === nonce), "Script nonce mismatch " + path);
  }
  console.log("Fresh per-document nonces and separate report-only policy passed.");
  const support = await get("/support");
  assert.equal(support.status, 200);
  const supportPage = await support.text();
  for (const phrase of ["Terms and private support", "mailto:support@rss.fitness",
      "pay in advance", "do not refund", "six months", "30 days", "100 active feeds"])
    assert.ok(supportPage.includes(phrase), phrase);
  // Check the HTML before any JavaScript runs, including on the authenticated app route.
  const robots = await get("/robots.txt");
  assert.equal(robots.status, 200);
  assert.match(await robots.text(), /Sitemap: https:\/\/rss\.fitness\/sitemap\.xml/);
  const sitemap = await get("/sitemap.xml");
  assert.equal(sitemap.status, 200);
  const urls = Array.from((await sitemap.text()).matchAll(/<loc>([^<]+)<\/loc>/g), m => m[1]);
  const origin = "https://rss.fitness";
  assert.deepEqual(urls.sort(), ["/", "/pro", "/privacy.html", "/import-opml.html"].map(path => origin + path).sort());
  for (const url of urls) {
    const path = new URL(url).pathname;
    const response = path === "/" ? home : await get(path);
    assert.equal(response.status, 200, path);
    if (process.env.VERCEL_ENV !== "preview")
      assert.doesNotMatch(response.headers.get("x-robots-tag") || "", /noindex/i, path);
    const doc = parseDocument(await response.text());
    const tags = name => DomUtils.getElementsByTagName(name, doc);
    assert.equal(tags("h1").length, 1, path);
    assert.deepEqual(tags("link").filter(e => e.attribs.rel === "canonical").map(e => e.attribs.href), [url]);
    if (path !== "/" && path !== "/pro") continue;
    assert.match(DomUtils.textContent(tags("title")), /RSS reader/i);
    const meta = key => tags("meta").find(e => e.attribs.property === key)?.attribs.content;
    assert.equal(meta("og:url"), url);
    const card = new URL(meta("og:image"));
    assert.equal(card.origin, origin);
    const image = await get(card.pathname);
    assert.equal(image.headers.get("content-type"), "image/png");
    const png = Buffer.from(await image.arrayBuffer());
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
    const data = JSON.parse(DomUtils.textContent(tags("script").find(e => e.attribs.type === "application/ld+json")));
    if (path === "/") {
      assert.ok(tags("a").some(e => e.attribs.href === "/pro"));
      assert.equal(data["@graph"].find(e => e["@type"] === "SoftwareApplication").offers.price, 0);
    } else {
      assert.equal(data.url, url);
      assert.deepEqual(data.offers.map(o => o.price).sort(), Object.values(tiers).flatMap(t => [t.monthly, t.yearly]).sort());
    }
  }
  for (const path of [
    "/style.css",
    "/browsers/chrome.png",
    "/demo",
    "/samples/blue-hour.svg",
    "/samples/last-train.mp3",
    "/samples/wave.mp4",
    "/samples/wave.webm",
    "/pro/account",
    "/pro/connect",
    "/pro/sign-out",
  ]) {
    console.log("Checking", path);
    const response = await get(path);
    assert.equal(response.status, 200, path);
    if (path === "/demo" || path.startsWith("/pro/"))
      assert.match(response.headers.get("x-robots-tag") || "", /noindex/i, path);
    await response.arrayBuffer();
  }
  assert.equal((await get("/api/cron/collect")).status, 401);
  assert.ok([401, 503].includes((await get("/api/v1/library")).status));
  assert.equal((await get("/.env.local")).status, 404);
  console.log("Landing, Pro, static assets and unauthenticated checks passed.");
  if (process.argv.includes("--demo")) {
    const { checkDemo } = await import("../../tests/demo.js");
    await checkDemo("http://127.0.0.1:" + port);
  }
} finally {
  server.kill();
}
