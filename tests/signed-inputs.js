import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { unzipSync } from "fflate";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function verifyPair(from, to) {
  for (const v of [from, to])
    assert.match(v, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  assert(
    from.localeCompare(to, "en", { numeric: true }) < 0,
    "Expected an upgrade",
  );
  for (const version of [from, to]) {
    const dir = "release/staging/v" + version + "/";
    const sums = fs
      .readFileSync(dir + "SHA256SUMS.txt", "utf8")
      .trim()
      .split(/\r?\n/);
    assert.equal(sums.length, 4);
    for (const browser of ["chrome", "edge", "firefox", "safari"]) {
      const name = "rssfitness-" + version + "-staging-" + browser + ".zip";
      const blob = fs.readFileSync(dir + name);
      assert(
        sums.includes(hash(blob) + "  " + name),
        "Digest mismatch for " + name,
      );
      const entries = unzipSync(blob);
      for (const key of Object.keys(entries)) assert(/^[\w-]+\.\w+$/.test(key));
      const m = JSON.parse(Buffer.from(entries["manifest.json"]));
      assert.equal(m.name, "RSS fitness (Staging)");
      assert.equal(m.version, version);
      assert.equal(m.manifest_version, 3);
      assert.deepEqual(m.permissions, ["alarms"]);
      assert.deepEqual(m.optional_host_permissions, [
        "https://*/*",
        "http://*/*",
      ]);
      for (const key of [
        "key",
        "host_permissions",
        "content_scripts",
        "optional_permissions",
        "update_url",
      ])
        assert(!(key in m));
      if (browser === "firefox")
        assert.equal(
          m.browser_specific_settings.gecko.id,
          "staging@rss.fitness",
        );
      const script = Buffer.from(entries["reader.js"]).toString();
      assert(
        script.includes("https://rssfitness-22ma.vercel.app/pro/account") &&
          !script.includes("https://rss.fitness/pro"),
      );
      console.log(name, hash(blob));
    }
  }
}

export async function signedFile(url, digest, send = fetch) {
  assert(
    /^[0-9a-f]{64}$/.test(digest),
    "Missing or invalid approved XPI checksum",
  );
  let bytes;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password)
      throw Error();
    const r = await send(parsed, {
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
    if (!r.ok) throw Error();
    const chunks = [];
    let length = 0;
    for await (const chunk of r.body) {
      length += chunk.length;
      if (length > 16 * 1024 * 1024) throw Error();
      chunks.push(chunk);
    }
    bytes = Buffer.concat(chunks);
  } catch {
    throw Error("Unable to fetch protected XPI");
  }
  assert(bytes.length > 0 && hash(bytes) === digest, "XPI checksum mismatch");
  return bytes;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.argv[2] === "--firefox") {
    fs.mkdirSync("signed/firefox", { recursive: true });
    for (const role of ["FROM", "TO"]) {
      const bytes = await signedFile(
        process.env["FIREFOX_" + role + "_URL"],
        process.env["FIREFOX_" + role + "_SHA256"],
      );
      fs.writeFileSync("signed/firefox/" + role.toLowerCase() + ".xpi", bytes, {
        flag: "wx",
        mode: 0o600,
      });
    }
  } else verifyPair(process.argv[2], process.argv[3]);
}
