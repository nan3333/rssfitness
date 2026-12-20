// Read only. Compare a quarantined recovery target to independently retained
// approvals, including any subject now linked to a different account under RLS.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { databaseGuard } from "../lib/server/database-target.js";
import { privacyTarget, requirePrivacyOwner } from "./privacy-target.js";

export async function checkRestore(client, { cases, expectedCount }) {
  if (!Array.isArray(cases) || !cases.length || expectedCount !== cases.length)
    throw Error("INCOMPLETE_LEDGER");
  const accounts = new Set(), subjects = new Set();
  for (const { accountId, subject, subjectDigest } of cases) {
    if (typeof accountId !== "string" || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/.test(accountId)
      || typeof subject !== "string" || !subject.trim()
      || createHash("sha256").update(subject).digest("hex") !== subjectDigest
      || accounts.has(accountId) || subjects.has(subjectDigest)) throw Error("INVALID_BINDING");
    accounts.add(accountId);
    subjects.add(subjectDigest);
  }
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    await client.query("SET LOCAL statement_timeout='10s'");
    for (const { accountId, subject, subjectDigest } of cases) {
      await client.query("SELECT set_config('app.account_id',$1,true), set_config('app.identity_subject',$2,true)",
        [accountId, subject]);
      const { rows: [state] } = await client.query(
        `SELECT EXISTS (SELECT FROM public.erasure_receipts
                  WHERE account_id=$1 AND subject_digest=decode($3,'hex')) AS receipt,
                EXISTS (SELECT FROM public.accounts WHERE id=$1) AS present,
                EXISTS (SELECT FROM public.identity_links
                  WHERE account_id=$1 OR (provider='clerk' AND subject=$2)) AS linked`,
        [accountId, subject, subjectDigest]);
      if (!state.receipt || state.present || state.linked) throw Error("KEEP_ISOLATED");
    }
    return { verified: cases.length };
  } finally {
    await client.query("ROLLBACK");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let client;
  try {
    if (process.argv.length !== 2) throw Error("INVALID_OPTION");
    const input = JSON.parse(readFileSync(0, "utf8"));
    const connectionString = privacyTarget(input);
    client = new pg.Client({ connectionString, connectionTimeoutMillis: 5000 });
    await client.connect();
    await databaseGuard(connectionString, "migration")(client);
    await requirePrivacyOwner(client);
    console.log(JSON.stringify(await checkRestore(client, input)));
  } catch {
    console.error("Suppression unconfirmed. Keep the target isolated and review the ledger and target.");
    process.exitCode = 1;
  } finally {
    await client?.end();
  }
}
