// Check the server's identity before any application queries or migrations.
// The expected IDs come from deployment configuration, independently of the URL.
export function databaseGuard(connectionString, role, env = process.env) {
  const host = new URL(connectionString).hostname;
  const project = env.RSS_NEON_PROJECT_ID?.trim();
  const branch = env.RSS_NEON_BRANCH_ID?.trim();
  if (
    !project &&
    !branch &&
    !env.VERCEL &&
    !(env.GITHUB_ACTIONS && role === "migration") &&
    !host.endsWith(".neon.tech")
  )
    return undefined; // Standalone local PostgreSQL
  if (!project || (role === "migration" && !branch))
    throw Error("Missing expected Neon project or migration branch");

  return async (client) => {
    const {
      rows: [target],
    } = await client.query(
      "SELECT current_setting('neon.project_id', true) AS project, current_setting('neon.branch_id', true) AS branch",
    );
    if (target?.project !== project || (branch && target.branch !== branch))
      throw Error("Unexpected Neon project or branch");
    if (role === "migration") return;

    const {
      rows: [login],
    } = await client.query(`
      SELECT pg_has_role(current_user, 'pro_app', 'member') AS app,
             pg_has_role(current_user, 'pro_worker', 'member') AS worker,
             rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication
               OR pg_has_role(current_user, 'neon_superuser', 'member')
               OR EXISTS (SELECT FROM pg_class WHERE relnamespace='public'::regnamespace
                            AND relowner=pg_roles.oid) AS privileged
      FROM pg_roles WHERE rolname=current_user`);
    if (
      !login ||
      login.privileged ||
      login.app !== (role === "app") ||
      login.worker !== (role === "worker")
    )
      throw Error("Unexpected database login privileges");
  };
}
