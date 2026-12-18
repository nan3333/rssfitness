import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { productionFiles } from "./staging-files.js";
import { runtimeURLs, releaseEnvironment } from "./production-db.js";
import { feedKeyring } from "../lib/server/private-secrets.js";

const name = "rssfitness-production";
class ReleaseError extends Error {}
const fail = (message) => {
  throw new ReleaseError(message);
};
const idPattern = /^prj_[a-zA-Z0-9]+$/;

export function productionVariables(env) {
  const urls = runtimeURLs(env);
  if (
    env.MIGRATION_DATABASE_URL ||
    env.NEON_API_KEY ||
    env.STAGING_JOBS ||
    Object.keys(env).some((k) => k.startsWith("STRIPE_") && env[k])
  )
    fail("Unexpected production credentials");
  if (
    !env.CLERK_SECRET_KEY?.startsWith("sk_live_") ||
    !env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.startsWith("pk_live_") ||
    !/^[a-f0-9]{64}$/.test(env.CRON_SECRET || "")
  )
    fail("Missing production credentials");
  const { current, keys } = feedKeyring({ VERCEL_ENV: "production", FEED_KEYRING: env.FEED_KEYRING });
  if (new Set([keys.get(current), env.APP_DB_PASSWORD, env.WORKER_DB_PASSWORD, env.CRON_SECRET]).size !== 4)
    fail("Shared production secrets");
  const secrets = {
    DATABASE_URL: urls.app,
    DATABASE_URL_WORKER: urls.worker,
    CLERK_SECRET_KEY: env.CLERK_SECRET_KEY,
    FEED_KEYRING: env.FEED_KEYRING,
    CRON_SECRET: env.CRON_SECRET,
  };
  const settings = {
    PUBLIC_APP_URL: "https://rss.fitness",
    RSS_PRIVATE_PRODUCTION: "1",
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
    RSS_NEON_PROJECT_ID: env.RSS_NEON_PROJECT_ID,
    RSS_NEON_BRANCH_ID: env.RSS_NEON_BRANCH_ID,
  };
  return Object.entries({ ...settings, ...secrets }).map(([key, value]) => ({
    key,
    value,
    target: ["production"],
    type: Object.hasOwn(secrets, key) ? "sensitive" : "encrypted",
  }));
}

export async function deployProduction(env, { send = fetch, files = productionFiles, wait = delay } = {}) {
  const {
    VERCEL_PRODUCTION_TOKEN: token,
    VERCEL_TEAM_ID: team,
    PRODUCTION_APP_ID: id,
    STAGING_APP_ID: web,
    STAGING_JOBS_ID: jobs,
  } = env;
  if (
    !token ||
    !team ||
    ![id, web, jobs].every((s) => idPattern.test(s)) ||
    new Set([id, web, jobs]).size !== 3
  )
    fail("Missing or shared Vercel target");
  const variables = productionVariables(env);
  async function call(path, body, deny = false) {
    const url = new URL(path, "https://api.vercel.com");
    url.searchParams.set("teamId", team);
    const response = await send(url, {
      method: body ? "POST" : "GET",
      redirect: "error",
      signal: AbortSignal.timeout(45000),
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (deny) {
      await response.body?.cancel();
      if (![403, 404].includes(response.status))
        fail("Production credential can reach staging or denial is inconclusive");
      return;
    }
    if (!response.ok) fail("Vercel " + path.split("?")[0] + " HTTP " + response.status);
    return response.json();
  }
  const projectPath = "/v9/projects/" + id;
  const envPath = "/v10/projects/" + id + "/env";
  async function verifyProject() {
    const p = await call(projectPath);
    if (
      p.name !== name ||
      p.id !== id ||
      p.accountId !== team ||
      p.link ||
      p.ssoProtection?.deploymentType !== "all" ||
      p.publicSource
    )
      fail("Check exact production project, all-deployment protection and absence of a Git link");
    const domains = await call(projectPath + "/domains");
    if (
      !Array.isArray(domains.domains) ||
      domains.pagination?.next ||
      domains.domains.some((d) => !d.name.endsWith(".vercel.app"))
    )
      fail("Custom domains must remain disconnected");
  }
  await verifyProject();
  for (const other of [web, jobs]) await call("/v9/projects/" + other, undefined, true);
  const readVars = async () => {
    const state = await call(envPath + "?decrypt=false");
    if (
      state.hiddenProductionEnvCount ||
      !Array.isArray(state.envs) ||
      state.envs.some(
        (v) =>
          !variables.some((e) => e.key === v.key && e.type === v.type) ||
          v.target?.length !== 1 ||
          v.target[0] !== "production" ||
          v.gitBranch ||
          v.customEnvironmentIds?.length,
      )
    )
      fail("Unexpected, hidden or shared Vercel variable");
    return state.envs;
  };
  await readVars();
  const saved = await call(envPath + "?upsert=true", variables);
  if (saved.failed?.length) fail("Vercel rejected production variables");
  const actual = await readVars();
  if (!variables.every((e) => actual.some((v) => v.key === e.key)))
    fail("Incomplete production configuration");
  await verifyProject();
  const created = await call("/v13/deployments", {
    name,
    project: id,
    target: "production",
    ...files(),
    meta: { productionCommit: env.GITHUB_SHA },
  });
  if (!created.id || created.target !== "production" || created.projectId !== id)
    fail("Unexpected deployment target");
  for (let attempt = 0; attempt < 80; attempt++) {
    await wait(5000);
    const deployment = await call("/v13/deployments/" + encodeURIComponent(created.id));
    if (deployment.projectId !== id) fail("Deployment project mismatch");
    if (["ERROR", "CANCELED"].includes(deployment.readyState)) fail("Production build failed");
    if (deployment.readyState !== "READY") continue;
    await verifyProject();
    if (!/^[a-z0-9-]+\.vercel\.app$/.test(deployment.url)) fail("Unexpected production hostname");
    const check = await send("https://" + deployment.url + "/pro", {
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
    });
    await check.body?.cancel();
    if (check.status !== 302 || !check.headers.get("location")?.startsWith("https://vercel.com/"))
      fail("Verify deployment protection before proceeding");
    console.log("Private release ready. Authentication required. No live domain or payments.");
    return;
  }
  fail("Timed out waiting for Vercel");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await deployProduction(releaseEnvironment(process.env));
  } catch (error) {
    console.error(
      error instanceof ReleaseError
        ? error.message
        : "Private release failed. Check access, pins and required configuration.",
    );
    process.exitCode = 1;
  }
}
