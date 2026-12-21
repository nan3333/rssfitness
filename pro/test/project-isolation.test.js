import { test } from "node:test";
import assert from "node:assert/strict";
import { databaseGuard } from "../lib/server/database-target.js";
import { deployStaging } from "../scripts/deploy-staging.js";

const catalog = {
  STRIPE_PRICE_MONTHLY: "price_pro_month", STRIPE_PRICE_YEARLY: "price_pro_year",
  STRIPE_PRICE_PLUS_MONTHLY: "price_supporter_month", STRIPE_PRICE_PLUS_YEARLY: "price_supporter_year",
  STRIPE_LEGACY_PRICE_PLUS_MONTHLY: "price_old_month", STRIPE_LEGACY_PRICE_PLUS_YEARLY: "price_old_year",
  STRIPE_PORTAL_CONFIGURATION: "bpc_fixture",
};
const env = {
  STAGING_STRIPE_CATALOG: JSON.stringify(catalog),
  GITHUB_REF: "refs/heads/codex/staging",
  GITHUB_EVENT_NAME: "push",
  VERCEL_APP_TOKEN: "web-key",
  VERCEL_JOBS_TOKEN: "worker-key",
  VERCEL_TEAM_ID: "team",
  STAGING_APP_ID: "web",
  STAGING_JOBS_ID: "worker",
  RSS_NEON_PROJECT_ID: "reader",
  MONITOR_RESEND_KEY: "re_sender_fixture",
  MONITOR_FROM: "alerts@notify.rss.fitness",
  MONITOR_BRANCH_ID: "br-staging-only",
};

function fixture(denied = 403) {
  const calls = [],
    deployments = [];
  async function send(url, options) {
    assert.equal(url.origin, "https://api.vercel.com");
    assert.equal(options.redirect, "error");
    assert.equal(url.searchParams.get("teamId"), "team");
    const auth = options.headers.Authorization;
    calls.push([url.pathname, auth]);
    if (url.pathname.startsWith("/v9/projects/")) {
      const id = url.pathname.split("/").at(-1);
      if (auth !== "Bearer " + id + "-key") return new Response(null, { status: denied });
      return Response.json({
        id,
        accountId: "team",
        name: id === "web" ? "rssfitness" : "rssfitness-staging-jobs",
        ssoProtection: { deploymentType: id === "web" ? "all" : "preview" },
      });
    }
    if (options.method === "POST") {
      assert.equal(url.pathname, "/v13/deployments");
      const body = JSON.parse(options.body);
      assert.equal(auth, "Bearer " + body.project + "-key");
      assert.doesNotMatch(options.body, /web-key|worker-key/);
      if (body.project === "web")
        assert.doesNotMatch(options.body, /RSS_NEON_BRANCH_ID|br-staging-only|MONITOR_|re_sender_fixture|inbox-fixture|alerts@notify/);
      assert.equal(body.env.RSS_NEON_PROJECT_ID, "reader");
      deployments.push(body);
      return Response.json({ id: "dpl_" + body.project, target: body.target });
    }
    assert.equal(auth, "Bearer " + url.pathname.split("dpl_")[1] + "-key");
    return Response.json({ readyState: "READY" });
  }
  return { calls, deployments, send, wait: async () => {}, files: () => ({ files: [] }) };
}

test("both Vercel tokens must pass their own checks and be denied on the other project", async () => {
  for (const status of [403, 404]) {
    const f = fixture(status);
    await deployStaging(env, f);
    assert.equal(f.calls.length, 8);
    assert.deepEqual(
      f.deployments.map((d) => [d.project, d.target]),
      [
        ["worker", "production"],
        ["web", "staging"],
      ],
    );
    const tokens = f.deployments.map((d) => d.env.STAGING_COLLECTION_TOKEN);
    for (const d of f.deployments) {
      for (const [key, value] of Object.entries(catalog)) {
        if (key === "STRIPE_PORTAL_CONFIGURATION" && d.project === "worker")
          assert(!(key in d.env));
        else assert.equal(d.env[key], value);
      }
      assert(!("STAGING_STRIPE_CATALOG" in d.env));
    }
    assert.equal(f.deployments[1].env.PUBLIC_APP_URL, "https://rssfitness-22ma.vercel.app");
    assert(!("PUBLIC_APP_URL" in f.deployments[0].env));
    assert.equal(f.deployments[0].env.MONITOR_RESEND_KEY, env.MONITOR_RESEND_KEY);
    assert.equal(f.deployments[0].env.MONITOR_FROM, env.MONITOR_FROM);
    assert.equal(f.deployments[0].env.RSS_NEON_BRANCH_ID, env.MONITOR_BRANCH_ID);
    assert(!("MONITOR_BRANCH_ID" in f.deployments[0].env));
    assert(!("MONITOR_INBOX_KEY" in f.deployments[0].env));
    assert.equal(tokens[0], tokens[1]);
    assert.match(tokens[0], /^[a-f0-9]{64}$/);
  }
});

test("reject incomplete, mixed or duplicate sandbox catalog entries before staging deployment", async () => {
  for (const raw of [undefined, "invalid", "null", ...[
    { STRIPE_PRICE_YEARLY: undefined }, { STRIPE_PRICE_PLUS_MONTHLY: catalog.STRIPE_LEGACY_PRICE_PLUS_MONTHLY },
    { STRIPE_LEGACY_PRICE_PLUS_MONTHLY: "" }, { STRIPE_PORTAL_CONFIGURATION: "not-a-portal" },
    { STRIPE_SECRET_KEY: "unexpected" }, { STAGING_JOBS: "1" },
  ].map(overrides => JSON.stringify({ ...catalog, ...overrides }))]) {
    const f = fixture();
    await assert.rejects(deployStaging({ ...env, STAGING_STRIPE_CATALOG: raw }, f), /Invalid staging Stripe catalog/);
    assert.equal(f.calls.length, 0);
  }
});

test("only the staging jobs runtime receives a configured inbox key", async () => {
  for (const key of ["", "inbox-fixture"]) {
    const f = fixture();
    await deployStaging({ ...env, MONITOR_INBOX_KEY: key, FOUNDERMAIL_KEY: "unrelated" }, f);
    const [jobs, web] = f.deployments;
    assert.equal(jobs.env.MONITOR_INBOX_KEY, key || undefined);
    assert.equal("MONITOR_INBOX_KEY" in jobs.env, !!key);
    assert.equal("MONITOR_INBOX_KEY" in web.env, false);
    assert.doesNotMatch(JSON.stringify(f.deployments), /unrelated/);
    assert.doesNotMatch(JSON.stringify({ ...jobs, env: undefined }), /MONITOR_|re_sender_fixture|inbox-fixture/);
  }
});

test("missing or mixed monitor configuration is refused before any provider call", async () => {
  for (const changes of [
    { MONITOR_FROM: undefined }, { MONITOR_FROM: "other@notify.rss.fitness" },
    { MONITOR_RESEND_KEY: undefined }, { MONITOR_RESEND_KEY: "" }, { MONITOR_RESEND_KEY: "re_ " },
    { MONITOR_INBOX_KEY: " " }, { MONITOR_INBOX_KEY: env.MONITOR_RESEND_KEY },
    { MONITOR_INBOX_KEY: env.VERCEL_APP_TOKEN }, { VERCEL_JOBS_TOKEN: env.MONITOR_RESEND_KEY },
  ]) {
    const f = fixture();
    await assert.rejects(deployStaging({ ...env, ...changes }, f), /staging monitor credentials/);
    assert.equal(f.calls.length, 0);
  }
});

test("no deployment with broad, missing, swapped or duplicated grants or inconclusive probes", async () => {
  for (const changes of [
    { VERCEL_APP_TOKEN: "", VERCEL_TOKEN: "legacy" },
    { VERCEL_JOBS_TOKEN: env.VERCEL_APP_TOKEN },
    { VERCEL_APP_TOKEN: env.VERCEL_JOBS_TOKEN, VERCEL_JOBS_TOKEN: env.VERCEL_APP_TOKEN },
    { GITHUB_EVENT_NAME: "pull_request" },
    { RSS_NEON_PROJECT_ID: "" },
    { MONITOR_BRANCH_ID: undefined, RSS_NEON_BRANCH_ID: "br-other" },
    { MONITOR_BRANCH_ID: "production" },
  ]) {
    const f = fixture();
    await assert.rejects(deployStaging({ ...env, ...changes }, f));
    assert.equal(f.deployments.length, 0);
  }
  for (const status of [200, 401, 429, 503]) {
    const f = fixture(status);
    await assert.rejects(deployStaging(env, f), /verify project isolation/);
    assert.equal(f.deployments.length, 0);
  }
});

test("Neon pins are independent of the supplied connection string and role", async () => {
  const url = "postgres://fixture.neon.tech/db";
  const config = { ...env, RSS_NEON_BRANCH_ID: "test" };
  const target = { project: "reader", branch: "test" };
  const login = { app: true, worker: false, privileged: false };
  const client = {
    async query(sql) {
      return { rows: [sql.includes("current_setting") ? target : login] };
    },
  };
  assert.throws(() => databaseGuard(url, "app", {}), /Missing/);
  assert.throws(() => databaseGuard(url, "migration", env), /Missing/);
  assert.equal(databaseGuard("postgres://localhost/db", "app", {}), undefined);
  const guard = databaseGuard(url, "app", config);
  await guard(client);
  await assert.rejects(databaseGuard(url, "worker", config)(client), /privileges/);
  login.privileged = true;
  await assert.rejects(guard(client), /privileges/);
  const migrate = databaseGuard(url, "migration", config);
  await migrate(client);
  target.branch = "another";
  await assert.rejects(migrate(client), /project or branch/);
  target.branch = "test";
  target.project = "another";
  await assert.rejects(guard(client), /project or branch/);
  await assert.rejects(migrate(client), /project or branch/);
});
