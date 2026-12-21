// Exercise the browser's actual CRX installer and updater on a disposable
// GitHub Linux VM. No unpacked extensions, external hosting or store access.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { probe } from "./upgrade-probe.js";

export function policyPath(target, id, env = process.env) {
  assert(
    env.GITHUB_ACTIONS === "true" &&
      env.UPGRADE_RUNNER === "github-hosted" &&
      env.RUNNER_OS === "Linux" &&
      env.GITHUB_REPOSITORY === "nan3333/rssfitness",
    "Requires an isolated GitHub-hosted Linux runner",
  );
  assert(["chrome", "edge"].includes(target) && /^[a-p]{32}$/.test(id));
  const base = target === "edge" ? "/etc/opt/edge" : "/etc/opt/chrome";
  return base + "/policies/managed/rssfitness-" + id + ".json";
}

export async function installedUpgrade({ root, builds, target, extensionId }) {
  const dest = policyPath(target, extensionId);
  assert.equal(process.platform, "linux");
  assert(!fs.existsSync(dest));
  const channel = target === "chrome" ? "chrome" : "msedge";
  const profile = path.join(root, "installed");
  const packages = builds.map(({ dir, manifest }) => ({
    version: manifest.version,
    bytes: fs.readFileSync(dir + ".crx"),
    downloads: 0,
  }));
  const [prior, next] = packages;
  const installed = path.join(profile, "Default", "Extensions", extensionId);
  const staged = () =>
    fs.existsSync(installed) &&
    fs
      .readdirSync(installed)
      .some((name) => name.startsWith(next.version + "_"));
  let current = prior;
  let origin;
  const server = createServer((req, res) => {
    const url = new URL(req.url, origin);
    if (req.headers.host !== new URL(origin).host || req.method !== "GET") {
      res.writeHead(400).end();
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    if (url.pathname === "/updates.xml") {
      console.log("Update manifest requested for", current.version);
      res.setHeader("Content-Type", "text/xml");
      res.end(
        '<?xml version="1.0" encoding="UTF-8"?>' +
          '<gupdate xmlns="http://www.google.com/update2/response" protocol="2.0">' +
          '<app appid="' +
          extensionId +
          '"><updatecheck codebase="' +
          origin +
          "/" +
          current.version +
          '.crx" version="' +
          current.version +
          '" /></app></gupdate>',
      );
    } else if (url.pathname === "/" + current.version + ".crx") {
      current.downloads++;
      console.log("Signed package requested", current.version);
      res.setHeader("Content-Type", "application/x-chrome-extension");
      res.end(current.bytes);
    } else res.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = "http://127.0.0.1:" + server.address().port;
  const file = path.join(root, "policy.json");
  const policy = {
    // Allow the automation client to inspect policy-installed pages/workers
    // for this disposable VM. The default detaches their DevTools targets.
    DeveloperToolsAvailability: 1,
    ExtensionSettings: {
      [extensionId]: {
        installation_mode: "force_installed",
        update_url: origin + "/updates.xml",
        override_update_url: true,
      },
    },
  };
  let added = false;
  try {
    fs.writeFileSync(file, JSON.stringify(policy));
    execFileSync("sudo", ["-n", "install", "-D", "-m", "0644", file, dest]);
    added = true;
    const reader = "chrome-extension://" + extensionId + "/reader.html";
    let grants;
    for (const phase of ["seed", "upgrade", "restart"]) {
      const diagnostic = path.join(root, phase + ".log");
      const ctx = await chromium.launchPersistentContext(profile, {
        headless: false,
        channel,
        chromiumSandbox: true,
        ignoreDefaultArgs: [
          "--disable-extensions",
          "--disable-background-networking",
          "--disable-component-update",
        ],
        args: [
          "--extensions-update-frequency=5",
          "--no-first-run",
          "--enable-logging",
          "--log-file=" + diagnostic,
          "--vmodule=extension_service=1,crx_installer=1,extension_downloader=1,extension_updater=1",
        ],
      });
      try {
        let page;
        const deadline = Date.now() + 45000;
        let info;
        let message;
        while (Date.now() < deadline) {
          try {
            if (phase === "seed" && !current.downloads) {
              await delay(500);
              continue;
            }
            if (!page || page.isClosed()) page = await ctx.newPage();
            await page.goto(reader, { timeout: 5000 });
            info = await page.evaluate(async () => ({
              id: chrome.runtime.id,
              version: chrome.runtime.getManifest().version,
              permissions: await chrome.permissions.getAll(),
              type: (await chrome.management.getSelf()).installType,
            }));
          } catch (err) {
            if (message !== err.message.split("\n")[0]) {
              message = err.message.split("\n")[0];
              console.log("Waiting for " + phase, message.slice(0, 160));
            }
            info = null;
            if (ctx.browser()?.isConnected() === false) break;
          }
          if (info?.version === current.version) break;
          if (phase === "upgrade" && info?.version === prior.version) {
            // An attached worker may keep a pending update from becoming idle.
            await page.evaluate(() => chrome.runtime.reload()).catch(() => {});
            await page.close().catch(() => {});
            page = undefined;
            await delay(2000);
          }
          await delay(1000);
        }
        if (info?.version !== current.version) {
          console.log(
            "Installed directories",
            fs.existsSync(installed) ? fs.readdirSync(installed) : [],
          );
          if (fs.existsSync(diagnostic)) {
            const lines = fs
              .readFileSync(diagnostic, "utf8")
              .split("\n")
              .filter((l) =>
                /crx_installer|extension_downloader|extension_updater|extension_service|FATAL:|ERROR:|Check failed/.test(
                  l,
                ),
              );
            for (const line of lines.slice(-15))
              console.log(line.replace(/https?:\S+/g, "[url]").slice(0, 320));
          }
        }
        assert.equal(
          info?.version,
          current.version,
          "Signed " + phase + " failed, downloads=" + current.downloads,
        );
        assert.equal(info.id, extensionId);
        assert.equal(info.type, "admin");
        assert(current.downloads > 0);
        if (phase === "seed") grants = info.permissions;
        assert.deepEqual(info.permissions, grants);
        assert.deepEqual(info.permissions.origins, []);
        await page.evaluate(probe, {
          version: current.version,
          seed: phase === "seed",
          restarted: phase === "restart",
        });
        console.log(
          target,
          phase,
          extensionId,
          current.version,
          "policy-installed CRX, permissions and reader state verified",
        );
        if (phase === "seed") {
          current = next;
          // Start an update check while the previous signed version is still running.
          const result = await page
            .evaluate(() => chrome.runtime.requestUpdateCheck())
            .catch(() => null);
          console.log("Update check", result?.status);
          // requestUpdateCheck can resolve before the new CRX has been
          // unpacked and committed. Don't tear down the profile mid-install.
          for (let i = 0; i < 40 && !staged(); i++) await delay(500);
          console.log("Candidate package on disk", staged());
          if (staged())
            await page.evaluate(() => chrome.runtime.reload()).catch(() => {});
          await page.close().catch(() => {});
          await delay(3500);
        }
      } finally {
        await ctx.close();
      }
    }
    assert(prior.downloads && next.downloads);
  } finally {
    server.close();
    server.closeAllConnections();
    if (added) execFileSync("sudo", ["-n", "unlink", dest]);
  }
  const out = path.resolve("signed", target);
  fs.mkdirSync(out, { recursive: true });
  for (const p of packages)
    fs.writeFileSync(path.join(out, p.version + ".crx"), p.bytes);
  fs.writeFileSync(path.join(out, "identity.txt"), extensionId + "\n");
}
