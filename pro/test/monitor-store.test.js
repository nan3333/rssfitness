import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { migrate } from "../db/migrate.js";
import { createStore } from "../monitor/store.js";

const setup = readFileSync(new URL("../monitor/setup.sql", import.meta.url), "utf8");
const forecast = { monthlyUsdCents: 6143, asOf: "2026-12-19T00:00:00Z" };
const seed = "INSERT INTO public.staging_monitor(name,forecast) VALUES ($1,$2::jsonb)";

test("staging-only monitor setup is additive and its worker is restricted", async t => {
  const db = new PGlite({ extensions: { pgcrypto } });
  t.after(() => db.close());
  await migrate(db, { log() {} });
  await db.exec("CREATE ROLE monitor_outsider");
  const install = () => db.transaction(tx => tx.exec(setup));
  const role = (name, action) => db.transaction(async tx => {
    await tx.query("SET LOCAL ROLE " + name);
    return action(tx);
  });
  const store = createStore(fn => role("pro_worker", fn));
  const primary = async () => (await db.query("SELECT * FROM public.staging_monitor WHERE name = 'primary'")).rows[0];

  await t.test("isolated setup rejects another table, rolls back and safely repeats", async () => {
    await db.exec("CREATE TABLE staging_monitor(other text)");
    await assert.rejects(install(), /Unexpected staging monitor table/);
    await db.exec("DROP TABLE staging_monitor");
    await assert.rejects(db.transaction(async tx => {
      await tx.exec(setup);
      throw Error("interrupted");
    }), /interrupted/);
    assert.equal((await db.query("SELECT to_regclass('public.staging_monitor') AS tab")).rows[0].tab, null);
    await install();
    await assert.rejects(store.claim("primary"), /not initialized/);
    await db.query(seed, ["primary", forecast]);
    await assert.rejects(store.claim("drill"), /not initialized/);
    await db.query(seed, ["drill", { ...forecast, monthlyUsdCents: 4900 }]);
    await assert.rejects(db.query(seed, ["primary", forecast]), { code: "23505" });
    await assert.rejects(db.query(seed, ["other", forecast]), { code: "23514" });
    await assert.rejects(db.query(seed, [null, forecast]), { code: "23502" });
    for (const edit of ["forecast = 'null'", "checkpoint = '[]'", "lease_id = gen_random_uuid()",
      "lease_until = now()", "scheduled_at = now()"]) {
      await assert.rejects(db.query("UPDATE staging_monitor SET " + edit + " WHERE name='drill'"), { code: "23514" });
    }
    await install();
    await migrate(db, { log: () => assert.fail("reapplied application migration") });
    assert.deepEqual((await primary()).forecast, forecast);
  });

  await t.test("forecast review checks scope, freshness and prior revision and leaves drill and incidents intact", async () => {
    const update = readFileSync(new URL("../monitor/update-forecast.sql", import.meta.url), "utf8");
    await db.transaction(async tx => {
      await tx.exec("SET LOCAL neon.project_id='sandbox'; SET LOCAL neon.branch_id='staging'");
      const before = (await tx.query("SELECT * FROM staging_monitor ORDER BY name")).rows;
      const now = (await tx.query("SELECT now() AS instant")).rows[0].instant;
      const asOf = now.toISOString();
      const args = ["sandbox", "staging", forecast.asOf, asOf, 6300];
      await tx.query("UPDATE staging_monitor SET forecast=jsonb_set(forecast,'{asOf}',to_jsonb(now()-interval '1 day')) WHERE name='primary'");
      args[2] = (await tx.query("SELECT forecast->>'asOf' AS previous FROM staging_monitor WHERE name='primary'")).rows[0].previous;
      for (const [index, bad] of [[0,"unknown"],[1,"other"],[2,"old"],[3,new Date(+now+60000)],
        [3,new Date(+now-8*86400000)],[4,-1]]) {
        const invalid = [...args];
        invalid[index] = bad;
        assert.equal((await tx.query(update, invalid)).rows.length, 0);
      }
      const reviewed = { asOf, monthlyUsdCents: 6300 };
      assert.deepEqual((await tx.query(update, args)).rows, [{ name: "primary", forecast: reviewed }]);
      assert.equal((await tx.query(update, args)).rows.length, 0);
      const after = (await tx.query("SELECT * FROM staging_monitor ORDER BY name")).rows;
      assert.deepEqual(after, [before[0], { ...before[1], forecast: reviewed }]);
      await tx.rollback();
    });
  });

  await t.test("web and public have no access, worker cannot change names, forecasts or membership", async () => {
    for (const name of ["pro_app", "monitor_outsider", "pro_worker"]) {
      const denied = [
        "UPDATE staging_monitor SET forecast = '{}'",
        "UPDATE staging_monitor SET name = 'primary'",
        "DELETE FROM staging_monitor",
        "INSERT INTO staging_monitor(name,forecast) VALUES ('primary','{}')",
      ];
      if (name !== "pro_worker") denied.push("SELECT * FROM staging_monitor", "UPDATE staging_monitor SET checkpoint = '{}'");
      for (const sql of denied)
        await assert.rejects(role(name, tx => tx.query(sql)), { code: "42501" });
    }
  });

  await t.test("only the current unexpired lease can checkpoint, finish and mark scheduling", async () => {
    await assert.rejects(store.claim("PRIMARY"), /Invalid monitor name/);
    const claims = await Promise.all([store.claim("primary"), store.claim("primary")]);
    assert.equal(claims.filter(Boolean).length, 1);
    const first = claims.find(Boolean);
    assert.deepEqual(first.forecast, forecast);
    assert.deepEqual(first.checkpoint, {});
    assert.equal(first.checkedAt, null);
    assert.equal(first.scheduledAt, null);
    const { rows: [timing] } = await db.query(
      "SELECT lease_until BETWEEN now()+interval '170 seconds' AND now()+interval '180 seconds' AS ok FROM staging_monitor WHERE name='primary'");
    assert.equal(timing.ok, true);
    const drill = await store.claim("drill");
    assert.equal(drill.forecast.monthlyUsdCents, 4900);
    await assert.rejects(store.save({ ...drill, name: "primary" }, {}), /lease lost/);
    await store.finish(drill, { status: "healthy" }, true);
    const manual = (await db.query("SELECT * FROM staging_monitor WHERE name='drill'")).rows[0];
    assert.equal(manual.scheduled_at, null);
    assert.ok(manual.checked_at);

    const queued = { pending: [{ id: "synthetic" }] };
    await store.save(first, queued);
    await assert.rejects(store.save(first, []), { code: "23514" });
    const afterSave = await primary();
    assert.equal(afterSave.checked_at, null);
    await install();
    assert.deepEqual(await primary(), afterSave);
    assert.equal(await store.claim("primary"), null);
    await db.query("UPDATE staging_monitor SET lease_until = now() WHERE name = 'primary'");
    await assert.rejects(store.finish(first, {}, true), /lease lost/);
    const retry = await store.claim("primary");
    assert.deepEqual(retry.checkpoint, queued);
    assert.notEqual(retry.leaseId, first.leaseId);
    await assert.rejects(store.save(first, {}), /lease lost/);
    await store.finish(retry, { pending: [] }, true);
    await assert.rejects(store.finish(retry, {}, true), /lease lost/);
    const done = await primary();
    assert.deepEqual(done.checkpoint, { pending: [] });
    assert.equal(done.lease_id, null);
    assert.equal(done.lease_until, null);
    assert.ok(done.scheduled_at);
    assert.deepEqual(done.scheduled_at, done.checked_at);
    const next = await store.claim("primary");
    await store.finish(next, next.checkpoint, false);
    assert.deepEqual((await primary()).scheduled_at, done.scheduled_at);
    assert.deepEqual((await primary()).forecast, forecast);
  });
});
