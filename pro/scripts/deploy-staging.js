import { stagingFiles } from "./staging-files.js";
import manifest from "../../package.json" with { type: "json" };
import { randomBytes } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { plans } from "../lib/plans.js";
import { configuredPrices } from "../lib/server/entitlements.js";

// Supply both deployments from one reviewed sandbox catalog. Never forward
// arbitrary JSON properties or a Stripe credential through this variable.
function stagingCatalog(raw) {
  const keys = [...plans.map(p => p.env), "STRIPE_LEGACY_PRICE_PLUS_MONTHLY", "STRIPE_LEGACY_PRICE_PLUS_YEARLY"];
  try {
    const data = JSON.parse(raw);
    if (Object.keys(data).length === keys.length + 1 &&
        keys.every(key => typeof data[key] === "string" && /^price_[a-zA-Z0-9_]+$/.test(data[key])) &&
        configuredPrices(data).size === keys.length &&
        typeof data.STRIPE_PORTAL_CONFIGURATION === "string" && /^bpc_[a-zA-Z0-9]+$/.test(data.STRIPE_PORTAL_CONFIGURATION))
      return data;
  } catch { /* Keep configuration values out of workflow logs. */ }
  throw Error("Invalid staging Stripe catalog");
}

export async function deployStaging(env, { send = fetch, files = stagingFiles, wait = pause } = {}) {
  const {
    VERCEL_APP_TOKEN,
    VERCEL_JOBS_TOKEN,
    VERCEL_TEAM_ID,
    STAGING_APP_ID,
    STAGING_JOBS_ID,
    RSS_NEON_PROJECT_ID,
    MONITOR_RESEND_KEY,
    MONITOR_INBOX_KEY,
    MONITOR_FROM,
    MONITOR_BRANCH_ID,
  } = env;
  if (env.GITHUB_REF !== "refs/heads/codex/staging" || env.GITHUB_EVENT_NAME !== "push")
    throw Error("Deploy only on a staging branch push");
  if (
    !VERCEL_APP_TOKEN?.trim() ||
    !VERCEL_JOBS_TOKEN?.trim() ||
    VERCEL_APP_TOKEN.trim() === VERCEL_JOBS_TOKEN.trim()
  )
    throw Error("Set distinct project-scoped VERCEL_APP_TOKEN and VERCEL_JOBS_TOKEN in pro-staging");
  if (!RSS_NEON_PROJECT_ID?.trim()) throw Error("Set RSS_NEON_PROJECT_ID in pro-staging");
  if (!/^br-[a-z0-9-]+$/.test(MONITOR_BRANCH_ID))
    throw Error("Set MONITOR_BRANCH_ID to the verified staging branch in pro-staging");
  if (!VERCEL_TEAM_ID || !STAGING_APP_ID || !STAGING_JOBS_ID || STAGING_APP_ID === STAGING_JOBS_ID)
    throw Error("Configure distinct staging projects and their team in pro-staging");
  const grants = [VERCEL_APP_TOKEN.trim(), VERCEL_JOBS_TOKEN.trim(), MONITOR_RESEND_KEY];
  if (MONITOR_INBOX_KEY) grants.push(MONITOR_INBOX_KEY);
  if (MONITOR_FROM !== "alerts@notify.rss.fitness" || !/^re_\S+$/.test(MONITOR_RESEND_KEY) ||
      (MONITOR_INBOX_KEY && /\s/.test(MONITOR_INBOX_KEY)) || new Set(grants).size !== grants.length)
    throw Error("Configure distinct staging monitor credentials and the verified sender in pro-staging");

  const { STRIPE_PORTAL_CONFIGURATION, ...prices } = stagingCatalog(env.STAGING_STRIPE_CATALOG);

  async function request(token, path, data) {
    const url = new URL(path, "https://api.vercel.com");
    url.searchParams.set("teamId", VERCEL_TEAM_ID);
    return send(url, {
      method: data ? "POST" : "GET",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: data ? JSON.stringify(data) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(45000),
    });
  }

  async function api(token, operation, path, data) {
    const response = await request(token, path, data);
    if (!response.ok) throw Error(operation + " failed with Vercel HTTP " + response.status);
    return response.json();
  }

  const projects = [
    {
      name: "rssfitness-staging-jobs",
      id: STAGING_JOBS_ID,
      target: "production",
      jobs: true,
      token: VERCEL_JOBS_TOKEN,
    },
    { name: "rssfitness", id: STAGING_APP_ID, target: "staging", jobs: false, token: VERCEL_APP_TOKEN },
  ];
  for (const { name, id, jobs, token } of projects) {
    const project = await api(token, "Look up " + name, "/v9/projects/" + id);
    if (
      project.accountId !== VERCEL_TEAM_ID ||
      project.id !== id ||
      project.name !== name ||
      project.ssoProtection?.deploymentType !== (jobs ? "preview" : "all")
    )
      throw Error("Unexpected project or protection level for " + name);
  }

  // Both IDs exist. Reject broader grants, even if their token strings differ.
  for (const { name, jobs, token } of projects) {
    const other = await request(token, "/v9/projects/" + (jobs ? STAGING_APP_ID : STAGING_JOBS_ID));
    await other.body?.cancel();
    if (![403, 404].includes(other.status))
      throw Error("Could not verify project isolation for " + name + " (HTTP " + other.status + ")");
  }

  // Only this pair of staging deployments can request an immediate collection.
  // The web project never receives the worker database login or cron secret.
  const dispatchToken = randomBytes(32).toString("hex");
  for (const { name, id, jobs, target, token } of projects) {
    const created = await api(token, "Deploy " + name, "/v13/deployments", {
      name,
      project: id,
      target,
      ...files(jobs),
      env: {
        ...prices,
        STAGING_COLLECTION_TOKEN: dispatchToken,
        RSS_NEON_PROJECT_ID,
        ...(jobs ? {
          RSS_NEON_BRANCH_ID: MONITOR_BRANCH_ID,
          MONITOR_RESEND_KEY, MONITOR_FROM, ...(MONITOR_INBOX_KEY && { MONITOR_INBOX_KEY }),
        } : { PUBLIC_APP_URL: manifest.stagingOrigin, STRIPE_PORTAL_CONFIGURATION }),
      },
      meta: { stagingCommit: env.GITHUB_SHA },
    });
    if (!created.id || created.target !== target) throw Error("Unexpected Vercel target");
    for (let attempt = 0; ; attempt++) {
      await wait(5000);
      const build = await api(token, "Check " + name, "/v13/deployments/" + encodeURIComponent(created.id));
      if (build.readyState === "READY") break;
      if (attempt >= 60 || ["ERROR", "CANCELED"].includes(build.readyState))
        throw Error(name + " deployment failed or timed out");
    }
    console.log(name + " is ready");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await deployStaging(process.env);
