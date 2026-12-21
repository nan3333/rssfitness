import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { checkedInputs, chromeBeta } from "./prepare-upgrade-inputs.js";

test("a substituted ZIP and matching local checksum cannot replace the reviewed pair", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "staging-pin-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const v of ["0.5.5", "0.5.6"]) {
    const file = "rssfitness-" + v + "-staging-chrome.zip";
    const bad = Buffer.from("changed");
    fs.writeFileSync(path.join(dir, file), bad);
    fs.writeFileSync(
      path.join(dir, "SHA256SUMS.txt"),
      createHash("sha256").update(bad).digest("hex") + "  " + file + "\n",
    );
    assert.throws(() => checkedInputs(dir, v), /Unexpected staging bytes/);
    assert.throws(() => chromeBeta(bad, v), /reviewed Chrome ZIP/);
  }
});
