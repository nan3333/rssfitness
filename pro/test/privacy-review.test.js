import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { migrate } from "../db/migrate.js";
import { privacyTarget } from "../scripts/privacy-target.js";

test("privacy tools require independent project and branch confirmations", () => {
  const input = { project: "review", branch: "isolated" };
  const env = { RSS_NEON_PROJECT_ID: input.project, RSS_NEON_BRANCH_ID: input.branch,
    MIGRATION_DATABASE_URL: "postgres://operator@direct.invalid/db?channel_binding=require&sslmode=verify-full" };
  assert.equal(privacyTarget(input, env), env.MIGRATION_DATABASE_URL);
  for (const patch of [{ branch: "other" }, { project: "other" }, { branch: "" }])
    assert.throws(() => privacyTarget({ ...input, ...patch }, env), /INVALID_TARGET/);
});

test("erasure CLI refuses pooled, ambiguous and non-verifying owner targets before connection", () => {
  const direct = "postgresql://owner@127.0.0.1:1/test?sslmode=verify-full";
  for (const url of [
    "postgresql://owner@test-pooler.localhost:1/test?sslmode=verify-full",
    direct.replace("verify-full", "require"), direct + "&sslmode=disable", direct + "&host=other",
    direct + "&ssl=false",
  ]) {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("../scripts/erase-account.js", import.meta.url))], {
      input: JSON.stringify({ project: "staging", branch: "sandbox" }), encoding: "utf8", windowsHide: true,
      env: { ...process.env, MIGRATION_DATABASE_URL: url, RSS_NEON_PROJECT_ID: "staging", RSS_NEON_BRANCH_ID: "sandbox" },
    });
    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), "INVALID_TARGET");
    assert.equal(result.stdout, "");
  }
});

test("operator review reports only aggregates, observes billing and activity windows and leaves data unchanged", async t => {
  const { reviewPrivacy } = await import("../scripts/privacy-review.js");
  const db = new PGlite({ extensions: { pgcrypto } });
  t.after(() => db.close());
  await migrate(db, { log() {} });
  const setup = readFileSync(new URL("../monitor/setup.sql", import.meta.url), "utf8");
  const privacy = readFileSync(new URL("../monitor/privacy.sql", import.meta.url), "utf8");
  const install = () => db.transaction(tx => tx.exec(privacy));
  const sample = (role = "pro_worker") => db.transaction(async tx => {
    await tx.exec("SET TRANSACTION READ ONLY; SET LOCAL ROLE " + role);
    return (await tx.query("SELECT * FROM public.staging_privacy_review()")).rows;
  });
  await t.test("staging function needs the setup marker and exposes only aggregates to the worker", async () => {
    await assert.rejects(install(), /Unexpected staging monitor table/);
    await db.transaction(tx => tx.exec(setup));
    await db.exec("CREATE ROLE privacy_outsider");
    await assert.rejects(db.transaction(async tx => {
      await tx.exec(privacy);
      throw Error("interrupted");
    }), /interrupted/);
    await assert.rejects(sample(), { code: "42883" });
    await install();
    await install();
    await assert.rejects(sample("pro_app"), { code: "42501" });
    await assert.rejects(sample("privacy_outsider"), { code: "42501" });
    await assert.rejects(db.transaction(tx => tx.exec(
      "SET LOCAL ROLE pro_worker; SELECT * FROM public.erasure_receipts"
    )), { code: "42501" });
    assert.deepEqual(await sample(), [{ cancelled: 0, reviewCandidates: 0, receipts: 0,
      deadlinesWithin48Hours: 0, deadlinesPassed: 0, recentDeadlines: 0, staleCheckouts: 0 }]);
    await assert.rejects(db.transaction(tx => tx.exec(
      "GRANT EXECUTE ON FUNCTION public.staging_privacy_review() TO privacy_outsider;" + privacy
    )), /Unexpected staging privacy access/);
    await assert.rejects(db.transaction(tx => tx.exec(
      "GRANT pro_worker TO pro_app;" + privacy
    )), /Unexpected staging privacy access/);
    await assert.rejects(sample("privacy_outsider"), { code: "42501" });
  });
  await db.exec(`
    INSERT INTO accounts(id,created_at,last_interaction_at)
      SELECT md5(n::text)::uuid,now()-interval '1 year',
        CASE WHEN n=2 THEN now() ELSE now()-interval '7 months' END
      FROM generate_series(1,6) n;
    INSERT INTO entitlements(account_id,status,updated_at)
      SELECT id,CASE WHEN id=md5('3')::uuid THEN 'expired' ELSE 'cancelled' END,now()-interval '7 months'
      FROM accounts;
    INSERT INTO billing_subscriptions(account_id,stripe_subscription_id,status,updated_at)
      SELECT id,'fixture-'||id,CASE WHEN id=md5('4')::uuid THEN 'active' ELSE 'canceled' END,
        CASE WHEN id=md5('5')::uuid THEN now() ELSE now()-interval '7 months' END
      FROM accounts WHERE id<>md5('6')::uuid;
    INSERT INTO erasure_receipts(account_id,subject_digest,erased_at)
      SELECT gen_random_uuid(),sha256(convert_to(n::text,'UTF8')),now()-n*interval '1 day'
      FROM unnest(ARRAY[1,28,31,33]) n;
  `);
  const expected = { cancelled: 5, reviewCandidates: 1, receipts: 4, deadlinesWithin48Hours: 1,
    deadlinesPassed: 2, recentDeadlines: 1, staleCheckouts: 0 };
  assert.deepEqual(await sample(), [expected]);
  assert.deepEqual(await reviewPrivacy(db), expected);
  assert.deepEqual(await reviewPrivacy(db), expected);
  assert.equal((await db.query("SELECT count(*)::int AS total FROM accounts")).rows[0].total, 6);
  await db.exec("SET ROLE pro_app");
  await assert.rejects(reviewPrivacy(db), /OWNER_REQUIRED/);
  await db.exec("RESET ROLE");
  assert.deepEqual(await reviewPrivacy(db), expected);
  await db.exec(`INSERT INTO billing_checkout_attempts(account_id,price_id,customer_id)
    VALUES (md5('1')::uuid,'price_fixture','cus_fixture')`);
  assert.deepEqual(await reviewPrivacy(db), { ...expected, reviewCandidates: 0 });
  assert.deepEqual(await sample(), [{ ...expected, reviewCandidates: 0 }]);
  await t.test("checkout alarms include exact six and twelve hour boundaries and never clear a reservation", async () => {
    await db.transaction(async tx => {
      await tx.exec(`
        INSERT INTO public.billing_checkout_attempts(account_id,price_id,customer_id,session_id,created_at)
        SELECT md5(n::text)::uuid,'price_fixture','cus_fixture',session,now()-age FROM (VALUES
          (2,NULL,interval '5 hours 59 minutes'),
          (3,NULL,interval '6 hours'),
          (4,'cs_fixture',interval '11 hours 59 minutes'),
          (5,'cs_fixture',interval '12 hours'),
          (6,'',interval '6 hours')
        ) AS cases(n,session,age);
        SET LOCAL ROLE pro_worker;
      `);
      const result = await tx.query("SELECT * FROM public.staging_privacy_review()");
      assert.deepEqual(result.rows, [{ ...expected, reviewCandidates: 0, staleCheckouts: 3 }]);
    });
    assert.deepEqual(await reviewPrivacy(db), { ...expected, reviewCandidates: 0, staleCheckouts: 3 });
    assert.equal((await db.query("SELECT count(*)::int AS total FROM billing_checkout_attempts")).rows[0].total, 6);
  });
  await t.test("RLS drift cannot look like a clean worker sample", async () => {
    for (const edit of [
      "ALTER TABLE public.entitlements NO FORCE ROW LEVEL SECURITY",
      "CREATE POLICY hidden ON public.accounts AS RESTRICTIVE FOR SELECT USING (false)",
      "ALTER POLICY erasure_owner ON public.erasure_receipts USING (false)",
      "ALTER TABLE public.billing_subscriptions OWNER TO privacy_outsider",
    ]) {
      await assert.rejects(db.transaction(tx => tx.exec(
        edit + "; SET LOCAL ROLE pro_worker; SELECT * FROM public.staging_privacy_review()"
      )), /INCOMPLETE_VISIBILITY/);
    }
    await db.exec("CREATE TEMP TABLE erasure_receipts(other text); CREATE TEMP TABLE accounts(other text)");
    assert.deepEqual(await sample(), [{ ...expected, reviewCandidates: 0, staleCheckouts: 3 }]);
  });
  await db.exec("DROP POLICY enrollment_attempts ON billing_checkout_attempts");
  await assert.rejects(sample(), /INCOMPLETE_VISIBILITY/);
  await assert.rejects(install(), /INCOMPLETE_VISIBILITY/);
  await assert.rejects(reviewPrivacy(db), /INCOMPLETE_VISIBILITY/);
});
