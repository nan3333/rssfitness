import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { verifyPair, signedFile } from "./signed-inputs.js";
import { policyPath } from "./signed-chromium.js";

test("require a real version increase", () => {
  for (const v of ["0.5.5", "0.4.9", "0.5.05", "../0.7.0"])
    assert.throws(() => verifyPair("0.5.5", v), assert.AssertionError);
});
test("managed installs are confined to ephemeral GitHub Linux runners", () => {
  const env = {
    GITHUB_ACTIONS: "true",
    UPGRADE_RUNNER: "github-hosted",
    RUNNER_OS: "Linux",
    GITHUB_REPOSITORY: "nan3333/rssfitness",
  };
  const id = "a".repeat(32);
  assert.match(
    policyPath("edge", id, env),
    /^\/etc\/opt\/edge\/policies\/managed\//,
  );
  for (const key of Object.keys(env))
    assert.throws(() => policyPath("chrome", id, { ...env, [key]: "other" }));
  assert.throws(() => policyPath("chrome", "../outside", env));
});
test("Firefox inputs require pinned bytes over HTTPS without redirects or URL logging", async () => {
  const digest = createHash("sha256").update("signed").digest("hex");
  const url = "https://example.invalid/fixture?private=value";
  const mock = async (u, o) => {
    assert.equal(o.redirect, "error");
    return new Response("signed");
  };
  assert.equal((await signedFile(url, digest, mock)).toString(), "signed");
  await assert.rejects(signedFile(url, "", mock), /checksum/);
  await assert.rejects(
    signedFile(url, digest, async () => new Response("changed")),
    /checksum/,
  );
  await assert.rejects(
    signedFile("http://localhost/file", digest, mock),
    /protected XPI/,
  );
  await assert.rejects(
    signedFile(url, digest, async () => {
      throw Error(url);
    }),
    (e) => !e.message.includes("private"),
  );
});
