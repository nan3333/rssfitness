import { stagingFiles } from "./staging-files.js";
import { randomBytes } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";

const { VERCEL_TOKEN, VERCEL_TEAM_ID, STAGING_APP_ID, STAGING_JOBS_ID } = process.env;
if (process.env.GITHUB_REF !== "refs/heads/codex/staging" || process.env.GITHUB_EVENT_NAME !== "push")
  throw Error("Deploy only on a staging branch push");
if (!VERCEL_TOKEN) throw Error("Missing VERCEL_TOKEN secret in pro-staging");
if (!VERCEL_TEAM_ID || !STAGING_APP_ID || !STAGING_JOBS_ID || STAGING_APP_ID === STAGING_JOBS_ID)
  throw Error("Configure distinct staging projects and their team in pro-staging");

async function api(operation, path, data) {
  const url = new URL(path, "https://api.vercel.com");
  url.searchParams.set("teamId", VERCEL_TEAM_ID);
  const response = await fetch(url, {
    method: data ? "POST" : "GET",
    headers: { Authorization: "Bearer " + VERCEL_TOKEN, "Content-Type": "application/json" },
    body: data ? JSON.stringify(data) : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(45000),
  });
  if (!response.ok) throw Error(operation + " failed with Vercel HTTP " + response.status);
  return response.json();
}

const projects = [
  { name: "rssfitness-staging-jobs", id: STAGING_JOBS_ID, target: "production", jobs: true },
  { name: "rssfitness", id: STAGING_APP_ID, target: "staging", jobs: false },
];
for (const { name, id, jobs } of projects) {
  const project = await api("Look up " + name, "/v9/projects/" + name);
  if (project.accountId !== VERCEL_TEAM_ID || project.id !== id || project.name !== name ||
      project.ssoProtection?.deploymentType !== (jobs ? "preview" : "all"))
    throw Error("Unexpected project or protection level for " + name);
}

// Only this pair of staging deployments can request an immediate collection.
// The web project never receives the worker database login or cron secret.
const dispatchToken = randomBytes(32).toString("hex");
for (const { name, id, jobs, target } of projects) {
  const created = await api("Deploy " + name, "/v13/deployments", {
    name, project: id, target, ...stagingFiles(jobs),
    env: { STAGING_COLLECTION_TOKEN: dispatchToken },
    meta: { stagingCommit: process.env.GITHUB_SHA },
  });
  if (!created.id || created.target !== target) throw Error("Unexpected Vercel target");
  for (let attempt = 0; ; attempt++) {
    await pause(5000);
    const build = await api("Check " + name, "/v13/deployments/" + encodeURIComponent(created.id));
    if (build.readyState === "READY") break;
    if (attempt >= 60 || ["ERROR", "CANCELED"].includes(build.readyState))
      throw Error(name + " deployment failed or timed out");
  }
  console.log(name + " is ready");
}
