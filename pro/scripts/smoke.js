// Start only a loopback server. Do not contact a database or create accounts.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { createServer } from "node:net";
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
  assert.match(await home.text(), /href="\/pro"/);
  assert.equal(home.headers.get("x-content-type-options"), "nosniff");
  for (const path of [
    "/style.css",
    "/privacy.html",
    "/browsers/chrome.png",
    "/demo",
    "/samples/blue-hour.svg",
    "/samples/last-train.mp3",
    "/samples/wave.mp4",
    "/samples/wave.webm",
    "/pro",
    "/pro/account",
    "/pro/sign-out",
  ]) {
    console.log("Checking", path);
    const response = await get(path);
    assert.equal(response.status, 200, path);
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
