import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { databaseGuard } from "../lib/server/database-target.js";
import { migrate } from "../db/migrate.js";

const logins = { app: "rssfitness_prod_app", worker: "rssfitness_prod_worker" };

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

// Submit a PostgreSQL SCRAM verifier, so the SQL text contains no plaintext password.
function verifier(password) {
  const salt = randomBytes(16),
    rounds = 4096;
  const salted = pbkdf2Sync(password, salt, rounds, 32, "sha256");
  const hmac = (label) => createHmac("sha256", salted).update(label).digest();
  const stored = createHash("sha256").update(hmac("Client Key")).digest("base64");
  return (
    "SCRAM-SHA-256$" +
    rounds +
    ":" +
    salt.toString("base64") +
    "$" +
    stored +
    ":" +
    hmac("Server Key").toString("base64")
  );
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

export async function initializeRoles(db, env) {
  for (const [role, login] of Object.entries(logins)) {
    const exists = await db.query("SELECT 1 FROM pg_roles WHERE rolname=$1", [login]);
    if (exists.rows.length) continue; // Never reset existing passwords on a retry.
    const password = role === "app" ? env.APP_DB_PASSWORD : env.WORKER_DB_PASSWORD;
    await db.query(
      "CREATE ROLE " + login + " LOGIN INHERIT NOCREATEDB NOCREATEROLE PASSWORD '" + verifier(password) + "'",
    );
  }
  await migrate(db, { appLogin: logins.app, workerLogin: logins.worker });
}

async function prepare(env) {
  checkContext(env);
  const u = directTarget(env.MIGRATION_DATABASE_URL);
  const db = new pg.Client({ connectionString: u.href, connectionTimeoutMillis: 15000 });
  try {
    await db.connect();
    await databaseGuard(u.href, "migration", env)(db);
    const {
      rows: [state],
    } = await db.query(`
      SELECT to_regclass('public.rss_migrations') IS NOT NULL AS tracked,
             EXISTS (SELECT FROM pg_tables WHERE schemaname='public') AS populated`);
    if (state.populated && !state.tracked) throw Error("Untracked production database");
    await initializeRoles(db, env);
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
    const client = new pg.Client({ connectionString, connectionTimeoutMillis: 15000 });
    try {
      await client.connect();
      await databaseGuard(connectionString, role, env)(client);
      await client.query("SELECT 1 FROM public.public_feed_jobs LIMIT 0");
      console.log("Verified restricted production login", role);
    } finally {
      await client.end();
    }
  }
  for (const [key, value] of Object.entries(scope))
    appendFileSync(env.GITHUB_OUTPUT, key + "=" + value + "\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await prepare(process.env);
  } catch (error) {
    console.error(
      "Production database setup stopped. Check the direct URL, target pins, grants and migrations.",
      /^[A-Z0-9]{5}$/.test(error.code || "") ? error.code : "",
    );
    process.exitCode = 1;
  }
}
