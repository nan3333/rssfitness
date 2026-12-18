import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { initializeRoles, runtimeURLs, directTarget, migrationTarget, releaseEnvironment } from "../scripts/production-db.js";
import { deployProduction, productionVariables } from "../scripts/deploy-production.js";
import { POST as webhook } from "../app/api/webhooks/stripe/route.js";
import { paymentsDisabled } from "../lib/server/production.js";
import { stripeClient } from "../lib/server/stripe.js";

const env = {
  GITHUB_REF: "refs/heads/codex/production",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REPOSITORY: "nan3333/rssfitness",
  APP_DB_PASSWORD: "a".repeat(64),
  WORKER_DB_PASSWORD: "b".repeat(64),
  RSS_NEON_PROJECT_ID: "live",
  RSS_NEON_BRANCH_ID: "br-live",
  STAGING_NEON_PROJECT_ID: "sandbox",
  PG_DIRECT_HOST: "ep-production.us-east-1.aws.neon.tech",
  PG_DATABASE: "neondb",
  VERCEL_PRODUCTION_TOKEN: "fixture",
  PRODUCTION_APP_ID: "prj_prod",
  VERCEL_TEAM_ID: "team",
  STAGING_APP_ID: "prj_app",
  STAGING_JOBS_ID: "prj_jobs",
  CRON_SECRET: "c".repeat(64),
  FEED_KEYRING: JSON.stringify({ current: "v1", keys: { v1: "d".repeat(64) } }),
  CLERK_SECRET_KEY: "sk_live_fixture",
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_fixture",
};

test("production blocks the Stripe client and webhooks even if configured", async () => {
  process.env.VERCEL_ENV = "production";
  process.env.STRIPE_SECRET_KEY = "rk_live_fixture";
  {
    const r = await webhook(new Request("https://example.test", { method: "POST" }));
    assert.equal(r.status, 503);
    assert.equal((await r.json()).error, "PAYMENTS_DISABLED");
  }
  assert.throws(() => stripeClient(), /PAYMENTS_DISABLED/);
  assert.equal(
    paymentsDisabled({ VERCEL_ENV: "production", STAGING_JOBS: "1", STRIPE_SECRET_KEY: "rk_test_fixture" }),
    false,
  );
  assert.equal(paymentsDisabled({ RSS_PRIVATE_PRODUCTION: "1", VERCEL_ENV: "preview" }), true);
});

test("role setup stops before sending credentials when nested statements are recorded", async () => {
  const db = { query: async (sql, args) => {
    assert.match(sql, /pg_stat_statements\.track/);
    assert.equal(args, undefined);
    return { rows: [{ mode: "all" }] };
  } };
  await assert.rejects(initializeRoles(db, env), /Nested SQL tracking/);
});

test("fresh production database installs all migrations and repeat runs preserve roles", async (t) => {
  const db = new PGlite({ extensions: { pgcrypto } });
  t.after(() => db.close());
  const bound = [];
  const checked = {
    exec: db.exec.bind(db),
    query(sql, args) {
      assert.ok(!sql.includes(env.APP_DB_PASSWORD) && !sql.includes(env.WORKER_DB_PASSWORD));
      if (sql.startsWith("SELECT pg_temp.rss_create_login")) bound.push(args);
      return db.query(sql, args);
    },
  };
  await initializeRoles(checked, env);
  await initializeRoles(checked, env);
  assert.deepEqual(bound, [
    ["rssfitness_prod_app", env.APP_DB_PASSWORD],
    ["rssfitness_prod_worker", env.WORKER_DB_PASSWORD],
  ]);
  const result =
    await db.query(`SELECT rolname, rolcreatedb OR rolcreaterole OR rolbypassrls OR rolsuper AS privileged,
 pg_has_role(rolname,'pro_app','member') AS app,pg_has_role(rolname,'pro_worker','member') AS worker
 FROM pg_roles WHERE rolname LIKE 'rssfitness_prod_%' ORDER BY rolname`);
  assert.deepEqual(result.rows, [
    { rolname: "rssfitness_prod_app", privileged: false, app: true, worker: false },
    { rolname: "rssfitness_prod_worker", privileged: false, app: false, worker: true },
  ]);
  assert.equal((await db.query("select count(*)::int as n from rss_migrations")).rows[0].n, 7);
});

test("Neon console formats resolve to one direct TLS target and never execute commands", () => {
  const direct = "postgresql://fixture:replace-me@ep-test.c-2.us-east-1.aws.neon.tech/neondb";
  const pool = direct.replace("ep-test.", "ep-test-pooler.");
  for (const raw of [direct, pool, "psql '" + pool + "?sslmode=require&channel_binding=require'",
    'DATABASE_URL="' + direct + '"\r\n', pool + "?host=example.org&sslmode=disable"]) {
    assert.equal(migrationTarget(raw).href, direct + "?sslmode=verify-full");
  }
  for (const bad of ["", "psql '" + direct + "' -c 'select 1'", direct.replace(".tech/", ".tech.invalid/"),
    direct.replace("ep-test.", "ep-test-pooler-pooler."), direct + "\n" + pool]) {
    assert.throws(() => migrationTarget(bad));
  }
  assert.throws(() => directTarget(pool));
  const pasted = releaseEnvironment({ ...env, APP_DB_PASSWORD: env.APP_DB_PASSWORD + "\r\n" });
  assert.deepEqual(productionVariables(pasted), productionVariables(env));
});

test("production rejects shared targets, ambiguous URLs, owner or billing secrets", () => {
  for (const patch of [
    { RSS_NEON_PROJECT_ID: "sandbox" },
    { GITHUB_REF: "refs/heads/codex/staging" },
    { GITHUB_EVENT_NAME: "push" },
    { PG_DIRECT_HOST: "ep-foo.a.neon.tech.invalid" },
    { PG_DIRECT_HOST: "ep-one-pooler.aws.neon.tech" },
    { STRIPE_SECRET_KEY: "unexpected" },
    { MIGRATION_DATABASE_URL: "unexpected" },
    { CRON_SECRET: env.APP_DB_PASSWORD },
  ])
    assert.throws(() => productionVariables({ ...env, ...patch }));
  const urls = runtimeURLs(env);
  assert.equal(new URL(urls.app).hostname, "ep-production-pooler.us-east-1.aws.neon.tech");
  assert.equal(new URL(urls.worker).username, "rssfitness_prod_worker");
  assert.equal(
    directTarget("postgres://fixture:replace-me@ep-test.a.neon.tech/test?host=example.org").search,
    "?sslmode=verify-full",
  );
});

function fixture(fault) {
  let saved = [],
    deploys = 0;
  async function send(url, options) {
    if (typeof url === "string") {
      assert.equal(options.headers, undefined);
      return new Response(null, { status: 302, headers: { location: "https://vercel.com/login" } });
    }
    assert.equal(url.origin, "https://api.vercel.com");
    assert.equal(options.redirect, "error");
    const path = url.pathname;
    if (path.endsWith("/prj_prod"))
      return Response.json({
        id: "prj_prod",
        name: "rssfitness-production",
        accountId: "team",
        ssoProtection: { deploymentType: fault === "public" ? "preview" : "all" },
      });
    if (path.endsWith("/domains"))
      return Response.json({ domains: fault === "domain" ? [{ name: "rss.fitness" }] : [] });
    if (path.endsWith("/env")) {
      if (options.method === "POST") {
        saved = JSON.parse(options.body);
        assert.ok(saved.every((e) => e.target.join() === "production"));
        assert.equal(saved.filter((e) => e.type === "sensitive").length, 5);
        return Response.json({ failed: [] });
      }
      return Response.json({ envs: fault === "stripe" ? [{ key: "STRIPE_SECRET_KEY" }] : saved });
    }
    if (path.startsWith("/v9/projects/"))
      return new Response(null, { status: fault === "broad" ? 200 : 403 });
    if (path === "/v13/deployments") {
      deploys++;
      const body = JSON.parse(options.body);
      assert.equal(body.target, "production");
      assert.equal(body.project, env.PRODUCTION_APP_ID);
      assert.ok(!options.body.includes(env.APP_DB_PASSWORD));
      return Response.json({ id: "dpl_fixture", projectId: body.project, target: body.target });
    }
    return Response.json({
      projectId: env.PRODUCTION_APP_ID,
      readyState: "READY",
      url: "private.vercel.app",
    });
  }
  return { send, wait: async () => {}, files: () => ({ files: [] }), writes: () => [saved.length, deploys] };
}
test("production checks the credential, protection, domain and configuration before writing", async () => {
  for (const fault of ["broad", "public", "stripe", "domain"]) {
    const f = fixture(fault);
    await assert.rejects(deployProduction(env, f));
    assert.deepEqual(f.writes(), [0, 0]);
  }
  const f = fixture();
  await deployProduction(env, f);
  assert.deepEqual(f.writes(), [10, 1]);
});
