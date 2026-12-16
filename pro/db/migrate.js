import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import pg from "pg";

const files = readdirSync(new URL("./migrations/", import.meta.url))
  .filter((f) => /^\d{4}_\w+\.sql$/.test(f))
  .sort()
  .map((f) => "migrations/" + f);
files.splice(1, 0, "roles.sql");
const steps = files.map((name) => {
  const sql = readFileSync(new URL(name, import.meta.url), "utf8").replaceAll(
    "\r\n",
    "\n",
  );
  return { name, sql, hash: createHash("sha256").update(sql).digest("hex") };
});

// Use a direct owner connection for the release job only, never at app startup.
export async function migrate(
  db,
  { baseline = false, log = console.log, appLogin, workerLogin } = {},
) {
  const exec = (sql) => (db.exec ? db.exec(sql) : db.query(sql));
  await db.query("BEGIN");
  try {
    await db.query("SELECT pg_advisory_xact_lock(19276523)");
    await db.query("SET LOCAL lock_timeout='10s'");
    await db.query(
      "CREATE TABLE IF NOT EXISTS public.rss_migrations(name text primary key, checksum text not null, applied_at timestamptz not null default now())",
    );
    const done = new Map(
      (
        await db.query("SELECT name,checksum FROM public.rss_migrations")
      ).rows.map((r) => [r.name, r.checksum]),
    );
    for (const [name, hash] of done)
      if (!steps.some((s) => s.name === name && s.hash === hash))
        throw Error("Applied migration changed or missing");
    if (baseline) {
      if (done.size) throw Error("Database already tracked");
      const result = await db.query(`SELECT count(*)::int AS count FROM pg_class
        WHERE relnamespace='public'::regnamespace AND relrowsecurity AND relforcerowsecurity
          AND relname IN ('accounts','identity_links','private_feeds','device_access_tokens','public_feed_memberships','account_settings')`);
      if (result.rows[0].count !== 6)
        throw Error("Existing schema not recognized");
    }
    for (const step of steps) {
      if (done.has(step.name)) continue;
      if (!baseline || step !== steps[0]) await exec(step.sql);
      await db.query(
        "INSERT INTO public.rss_migrations(name,checksum) VALUES ($1,$2)",
        [step.name, step.hash],
      );
      log(step.name);
    }
    if (appLogin || workerLogin) {
      if (!appLogin || !workerLogin || appLogin === workerLogin)
        throw Error("Two distinct runtime logins required");
      for (const [login, group, other] of [
        [appLogin, "pro_app", "pro_worker"],
        [workerLogin, "pro_worker", "pro_app"],
      ]) {
        const role = await db.query(
          `SELECT quote_ident(rolname) AS identifier FROM pg_roles
          WHERE rolname=$1 AND rolcanlogin AND rolinherit AND NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb)
          AND NOT pg_has_role(rolname,$2,'member')
          AND NOT pg_has_role(rolname,current_user,'member')
          AND NOT EXISTS (SELECT FROM pg_class WHERE relnamespace='public'::regnamespace AND relowner=pg_roles.oid)`,
          [login, other],
        );
        if (!role.rows[0]) throw Error("Unsafe runtime login");
        await db.query(`GRANT ${group} TO ${role.rows[0].identifier}`);
      }
    }
    await db.query("COMMIT");
  } catch (e) {
    await db.query("ROLLBACK");
    throw e;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const connectionString = process.env.MIGRATION_DATABASE_URL;
  if (!connectionString)
    throw Error("Set MIGRATION_DATABASE_URL for the migration job only.");
  const db = new pg.Client({
    connectionString,
    connectionTimeoutMillis: 10000,
  });
  try {
    await db.connect();
    await migrate(db, {
      appLogin: process.env.APP_LOGIN_ROLE,
      workerLogin: process.env.WORKER_LOGIN_ROLE,
      baseline: process.argv.includes("--baseline-existing"),
    });
    console.log("Schema current.");
  } catch (e) {
    console.error("Migration failed", e.code || "check schema and credentials");
    process.exitCode = 1;
  } finally {
    await db.end();
  }
}
