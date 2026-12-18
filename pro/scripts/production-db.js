import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { databaseGuard } from "../lib/server/database-target.js";
import { migrate } from "../db/migrate.js";

const logins = { app: "rssfitness_prod_app", worker: "rssfitness_prod_worker" };

// GitHub secrets pasted from a terminal can have a trailing newline. The
// generated passwords are strictly hex, and both jobs must use identical bytes.
export function releaseEnvironment(env) {
  const clean = { ...env };
  for (const key of ["APP_DB_PASSWORD", "WORKER_DB_PASSWORD", "CRON_SECRET",
    "CLERK_SECRET_KEY", "VERCEL_PRODUCTION_TOKEN", "FEED_KEYRING"]) {
    if (clean[key]) clean[key] = clean[key].trim();
  }
  return clean;
}

export function checkContext(env) {
  if (
    env.GITHUB_REPOSITORY !== "nan3333/rssfitness" ||
    env.GITHUB_REF !== "refs/heads/codex/production" ||
    env.GITHUB_EVENT_NAME !== "workflow_dispatch"
  )
    throw Error("Manual production release required");
  if (
    !/^[a-z0-9-]+$/.test(env.RSS_NEON_PROJECT_ID || "") ||
    !env.STAGING_NEON_PROJECT_ID ||
    env.RSS_NEON_PROJECT_ID === env.STAGING_NEON_PROJECT_ID ||
    !/^br-[a-z0-9-]+$/.test(env.RSS_NEON_BRANCH_ID || "")
  )
    throw Error("Missing or shared database target");
  if (
    ![env.APP_DB_PASSWORD, env.WORKER_DB_PASSWORD].every((p) => /^[a-f0-9]{64}$/.test(p || "")) ||
    env.APP_DB_PASSWORD === env.WORKER_DB_PASSWORD
  )
    throw Error("Two independent login secrets required");
}

export function directTarget(raw) {
  const u = new URL(raw);
  if (
    !["postgresql:", "postgres:"].includes(u.protocol) ||
    !u.username ||
    !u.password ||
    !/^ep-[a-z0-9-]+\.[a-z0-9.-]+\.neon\.tech$/.test(u.hostname) ||
    u.hostname.includes("..") ||
    u.hostname.includes("-pooler.") ||
    !/^\/[a-zA-Z0-9_-]+$/.test(u.pathname) ||
    (u.port && u.port !== "5432")
  )
    throw Error("Supply the direct Neon owner URL");
  // Do not allow URL query options to override the host, TLS, user or database.
  u.search = "?sslmode=verify-full";
  u.hash = "";
  return u;
}

// Accept only one connection string. Never execute a copied Neon CLI command.
export function migrationTarget(raw) {
  const text = (raw ?? "").trim().replace(/^(?:psql\s+|(?:MIGRATION_)?DATABASE_URL\s*=\s*)/, "");
  const value = text.match(/^(['"])([^'"\s]+)\1$/)?.[2] ?? text;
  if (!/^postgres(?:ql)?:\/\/[^\s'"]+$/.test(value)) throw Error("Expected one PostgreSQL URL");
  const u = new URL(value);
  // Neon offers pooled URLs by default. Connect directly for schema changes.
  u.hostname = u.hostname.replace(/^(ep-[a-z0-9-]+)-pooler\./, "$1.");
  return directTarget(u.href);
}

export function runtimeURLs(env) {
  checkContext(env);
  const result = {};
  for (const [role, user] of Object.entries(logins)) {
    const u = directTarget("postgresql://unused:replace-me@" + env.PG_DIRECT_HOST + "/" + env.PG_DATABASE);
    if (u.hostname !== env.PG_DIRECT_HOST || u.pathname !== "/" + env.PG_DATABASE)
      throw Error("Invalid target");
    u.hostname = u.hostname.replace(".", "-pooler.");
    u.username = user;
    u.password = role === "app" ? env.APP_DB_PASSWORD : env.WORKER_DB_PASSWORD;
    result[role] = u.href;
  }
  return result;
}

export async function initializeRoles(db, env, stage = () => {}) {
  // Neon rejects precomputed SCRAM hashes. Pass the password as a bind
  // parameter over verified TLS, never in client SQL or a persistent function.
  stage("checking statement tracking before provisioning production logins");
  const tracking = await db.query("SELECT current_setting('pg_stat_statements.track', true) AS mode");
  if (tracking.rows[0].mode === "all") throw Error("Nested SQL tracking is enabled");
  await db.query(`
    CREATE OR REPLACE FUNCTION pg_temp.rss_create_login(login_name name, secret text)
    RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $fn$
    BEGIN
      EXECUTE format('CREATE ROLE %I LOGIN INHERIT NOCREATEDB NOCREATEROLE PASSWORD %L', login_name, secret);
    END
    $fn$`);
  for (const [role, login] of Object.entries(logins)) {
    stage("provisioning the restricted " + role + " login");
    const exists = await db.query("SELECT 1 FROM pg_roles WHERE rolname=$1", [login]);
    if (exists.rows.length) continue; // Never reset existing passwords on a retry.
    const password = role === "app" ? env.APP_DB_PASSWORD : env.WORKER_DB_PASSWORD;
    await db.query("SELECT pg_temp.rss_create_login($1, $2)", [login, password]);
  }
  stage("applying the migration chain and role grants");
  await migrate(db, { appLogin: logins.app, workerLogin: logins.worker });
}

async function prepare(env, stage) {
  stage("checking workflow, project pins and generated login credentials");
  checkContext(env);
  stage("validating MIGRATION_DATABASE_URL as a Neon owner connection string");
  const u = migrationTarget(env.MIGRATION_DATABASE_URL);
  stage("connecting directly to Neon with TLS");
  const db = new pg.Client({ connectionString: u.href, connectionTimeoutMillis: 15000 });
  try {
    await db.connect();
    stage("verifying the Neon project and branch before writes");
    await databaseGuard(u.href, "migration", env)(db);
    stage("checking the existing migration history");
    const {
      rows: [state],
    } = await db.query(`
      SELECT to_regclass('public.rss_migrations') IS NOT NULL AS tracked,
             EXISTS (SELECT FROM pg_tables WHERE schemaname='public') AS populated`);
    if (state.populated && !state.tracked) throw Error("Untracked production database");
    await initializeRoles(db, env, stage);
    console.log("Production migrations committed and checksums verified");
  } finally {
    await db.end();
  }

  const scope = {
    PG_DIRECT_HOST: u.hostname,
    PG_DATABASE: u.pathname.slice(1),
    VERIFIED_PROJECT: env.RSS_NEON_PROJECT_ID,
    VERIFIED_BRANCH: env.RSS_NEON_BRANCH_ID,
  };
  for (const [role, connectionString] of Object.entries(runtimeURLs({ ...env, ...scope }))) {
    stage("connecting as the restricted " + role + " login");
    const client = new pg.Client({ connectionString, connectionTimeoutMillis: 15000 });
    try {
      await client.connect();
      stage("verifying " + role + " project, branch and privileges");
      await databaseGuard(connectionString, role, env)(client);
      await client.query("SELECT 1 FROM public.public_feed_jobs LIMIT 0");
      console.log("Verified restricted production login", role);
    } finally {
      await client.end();
    }
  }
  stage("passing verified database metadata to the deployment job");
  for (const [key, value] of Object.entries(scope))
    appendFileSync(env.GITHUB_OUTPUT, key + "=" + value + "\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let phase = "reading configuration";
  try {
    await prepare(releaseEnvironment(process.env), (step) => { phase = step; });
  } catch (error) {
    console.error(
      "Production database setup stopped while " + phase + ".",
      /^[A-Z0-9]{5}$|^(?:ERR_INVALID_URL|ENOTFOUND|ECONNRESET|ETIMEDOUT|ECONNREFUSED)$/.test(error.code || "") ? error.code : "",
    );
    process.exitCode = 1;
  }
}
