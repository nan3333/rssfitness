import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { migrate } from "../db/migrate.js";
import { checkRestore } from "../scripts/check-restore.js";
import { eraseAccount } from "../scripts/erase-account.js";

test("a pre-erasure backup stays isolated until the independent case is replayed", async t => {
  const options = { extensions: { pgcrypto } };
  const source = new PGlite(options);
  t.after(() => source.close());
  await migrate(source, { log() {} });
  const subject = "synthetic", accountId = randomUUID(), other = randomUUID();
  const record = { subject, accountId, subjectDigest: createHash("sha256").update(subject).digest("hex") };
  const ledger = { expectedCount: 1, cases: [record] };
  const request = { subject, accountId, reason: "requested", confirmAccountId: accountId,
    identityVerified: true, exportResolved: true, checkoutAndBillingClosed: true,
    sessionsAndIdentityRemoved: true, recoverySuppressionRecorded: true };
  await source.exec(`INSERT INTO accounts(id) VALUES ('${accountId}'),('${other}');
    INSERT INTO identity_links VALUES ('clerk','synthetic','${accountId}');
    INSERT INTO entitlements(account_id,status) VALUES ('${accountId}','inactive')`);
  const backup = await source.dumpDataDir("gzip");
  await assert.rejects(eraseAccount(source, { ...request, sessionsAndIdentityRemoved: false }, true), /INCOMPLETE_CHECKS/);
  assert.equal(await eraseAccount(source, request, true), "erased");
  assert.deepEqual(await checkRestore(source, ledger), { verified: 1 });
  const recovered = await PGlite.create({ ...options, loadDataDir: backup });
  t.after(() => recovered.close());
  await assert.rejects(checkRestore(recovered, ledger), /KEEP_ISOLATED/);
  assert.equal(await eraseAccount(recovered, request, true), "erased");
  assert.deepEqual(await checkRestore(recovered, ledger), { verified: 1 });
  for (const input of [{ cases: [], expectedCount: 0 }, { ...ledger, expectedCount: 2 },
    { cases: [record, record], expectedCount: 2 }, { cases: [{ ...record, subject: "wrong" }], expectedCount: 1 }])
    await assert.rejects(checkRestore(recovered, input), /INCOMPLETE_LEDGER|INVALID_BINDING/);
  await recovered.query("INSERT INTO identity_links VALUES ('clerk','synthetic',$1)", [other]);
  await assert.rejects(checkRestore(recovered, ledger), /KEEP_ISOLATED/);
  await recovered.exec("DELETE FROM identity_links; DELETE FROM erasure_receipts");
  await assert.rejects(checkRestore(recovered, ledger), /KEEP_ISOLATED/);
});
