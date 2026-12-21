// The Xcode packager substitutes the app name into both the project settings
// and the Swift string passed to SFSafariExtensionManager.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const generated = "fitness.rss.RSSFitnessStaging";
const host = "fitness.rss.staging";
const lookup = host + ".Extension";

export function prepareProject(root) {
  let found = false;
  for (const file of fs.readdirSync(root, { recursive: true })) {
    if (!file.endsWith(".swift") && path.basename(file) !== "project.pbxproj")
      continue;
    const src = path.join(root, file);
    const text = fs.readFileSync(src, "utf8");
    const fixed = text.replaceAll(generated, host);
    if (file.endsWith(".swift") && fixed.includes('"' + lookup + '"'))
      found = true;
    if (fixed !== text) fs.writeFileSync(src, fixed);
  }
  assert(found, "Review generated Swift extension identifier before building");
}

export function verifyLookup(bytes) {
  assert(
    !bytes.includes(generated + ".Extension"),
    "Stale native extension lookup",
  );
  assert(
    bytes.includes(lookup + "\0"),
    "Missing expected native extension lookup",
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [, , mode, input] = process.argv;
  if (mode === "prepare") prepareProject(input);
  else {
    assert.equal(mode, "verify");
    verifyLookup(fs.readFileSync(input));
    console.log("Verified compiled Safari host lookup", lookup);
  }
}
