import { test } from "node:test";
import assert from "node:assert/strict";
import { databaseGuard } from "../lib/server/database-target.js";
import { deployStaging } from "../scripts/deploy-staging.js";

const env = {
  GITHUB_REF: "refs/heads/codex/staging",
  GITHUB_EVENT_NAME: "push",
  VERCEL_APP_TOKEN: "web-key",
  VERCEL_JOBS_TOKEN: "worker-key",
  VERCEL_TEAM_ID: "team",
  STAGING_APP_ID: "web",
  STAGING_JOBS_ID: "worker",
  RSS_NEON_PROJECT_ID: "reader",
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
    assert.equal(f.deployments[1].env.PUBLIC_APP_URL, "https://rssfitness-22ma.vercel.app");
    assert(!("PUBLIC_APP_URL" in f.deployments[0].env));
    assert.equal(tokens[0], tokens[1]);
    assert.match(tokens[0], /^[a-f0-9]{64}$/);
  }
});

test("no deployment with broad, missing, swapped or duplicated grants or inconclusive probes", async () => {
  for (const changes of [
    { VERCEL_APP_TOKEN: "", VERCEL_TOKEN: "legacy" },
    { VERCEL_JOBS_TOKEN: env.VERCEL_APP_TOKEN },
    { VERCEL_APP_TOKEN: env.VERCEL_JOBS_TOKEN, VERCEL_JOBS_TOKEN: env.VERCEL_APP_TOKEN },
    { GITHUB_EVENT_NAME: "pull_request" },
    { RSS_NEON_PROJECT_ID: "" },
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
