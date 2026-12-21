import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { prepareProject, verifyLookup } from "./safari-identity.js";

test("align Xcode settings and Swift lookup, fail closed on a new template", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "safari-lookup-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, "project.pbxproj");
  const swift = path.join(root, "ViewController.swift");
  fs.writeFileSync(
    project,
    "PRODUCT_BUNDLE_IDENTIFIER = fitness.rss.RSSFitnessStaging.Extension;",
  );
  assert.throws(() => prepareProject(root), /Swift extension identifier/);
  fs.writeFileSync(
    swift,
    'let identifier = "fitness.rss.RSSFitnessStaging.Extension"',
  );
  prepareProject(root);
  prepareProject(root);
  assert.equal(
    fs.readFileSync(swift, "utf8"),
    'let identifier = "fitness.rss.staging.Extension"',
  );
  assert.equal(
    fs.readFileSync(project, "utf8"),
    "PRODUCT_BUNDLE_IDENTIFIER = fitness.rss.staging.Extension;",
  );
});

test("correct bundle metadata cannot hide a stale compiled Safari lookup", () => {
  const bad = Buffer.from(
    "fitness.rss.RSSFitnessStaging.Extension\0fitness.rss.staging\0",
  );
  const good = Buffer.from("fitness.rss.staging.Extension\0");
  assert.throws(() => verifyLookup(bad), /Stale/);
  assert.throws(() => verifyLookup(Buffer.concat([good, bad])), /Stale/);
  assert.throws(
    () => verifyLookup(Buffer.from("fitness.rss.staging.Extension2\0")),
    /Missing/,
  );
  verifyLookup(good);
});
