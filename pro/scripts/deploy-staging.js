import { stagingFiles } from "./staging-files.js";
import { setTimeout as pause } from "node:timers/promises";

const { VERCEL_TOKEN, VERCEL_TEAM_ID, STAGING_APP_ID, STAGING_JOBS_ID } = process.env;
if (process.env.GITHUB_REF !== "refs/heads/codex/staging" || process.env.GITHUB_EVENT_NAME !== "push")
  throw Error("Deploy only on a staging branch push");
if (!VERCEL_TOKEN) {
  console.log("::warning::No VERCEL_TOKEN in pro-staging. No projects deployed.");
  process.exit(0);
}
if (!VERCEL_TEAM_ID || !STAGING_APP_ID || !STAGING_JOBS_ID || STAGING_APP_ID === STAGING_JOBS_ID)
  throw Error("Configure distinct staging projects and their team in pro-staging");

async function api(path, data) {
  const url = new URL(path, "https://api.vercel.com");
  url.searchParams.set("teamId", VERCEL_TEAM_ID);
  const response = await fetch(url, {
    method: data ? "POST" : "GET",
    headers: { Authorization: "Bearer " + VERCEL_TOKEN, "Content-Type": "application/json" },
    body: data ? JSON.stringify(data) : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(45000),
  });
  if (!response.ok) throw Error("Vercel returned HTTP " + response.status);
  return response.json();
}

for (const jobs of [true, false]) {
  const id = jobs ? STAGING_JOBS_ID : STAGING_APP_ID;
  const name = jobs ? "rssfitness-staging-jobs" : "rssfitness";
  const target = jobs ? "production" : "staging";
  const project = await api("/v9/projects/" + encodeURIComponent(id));
  if (project.accountId !== VERCEL_TEAM_ID || project.id !== id || project.name !== name ||
      project.ssoProtection?.deploymentType !== (jobs ? "preview" : "all"))
    throw Error("Unexpected staging project or protection level");
  const created = await api("/v13/deployments", {
    name, project: id, target, ...stagingFiles(jobs),
    meta: { stagingCommit: process.env.GITHUB_SHA },
  });
  if (!created.id || created.target !== target) throw Error("Unexpected Vercel target");
  for (let attempt = 0; ; attempt++) {
    await pause(5000);
    const build = await api("/v13/deployments/" + encodeURIComponent(created.id));
    if (build.readyState === "READY") break;
    if (attempt >= 60 || ["ERROR", "CANCELED"].includes(build.readyState))
      throw Error(name + " deployment failed or timed out");
  }
  console.log(name + " is ready");
}
