// Offline privacy operations require a direct, independently pinned owner target.
// Keep the general migration and application connection contracts separate.
export function privacyTarget(input, env = process.env) {
  const { MIGRATION_DATABASE_URL: connection, RSS_NEON_PROJECT_ID: project, RSS_NEON_BRANCH_ID: branch } = env;
  let url;
  try { url = new URL(connection); }
  catch { throw Error("INVALID_TARGET"); }
  const options = url.searchParams;
  if (!project?.trim() || !branch?.trim() || input?.project !== project || input?.branch !== branch ||
      !["postgresql:", "postgres:"].includes(url.protocol) || !url.hostname ||
      url.hostname.toLowerCase().includes("-pooler.") ||
      options.getAll("sslmode").length !== 1 || options.get("sslmode") !== "verify-full" ||
      [...options.keys()].some(k => !["sslmode", "channel_binding", "application_name"].includes(k)))
    throw Error("INVALID_TARGET");
  return connection;
}

export async function requirePrivacyOwner(client) {
  // A tenant login can see one valid case or a misleading empty queue.
  const { rows: [owner] } = await client.query(`
    SELECT count(*)=5 AND bool_and(relowner=current_user::regrole) AS ok
    FROM pg_catalog.pg_class WHERE relnamespace='public'::regnamespace AND relkind='r'
      AND relname IN ('accounts','entitlements','billing_subscriptions',
                      'billing_checkout_attempts','erasure_receipts')`);
  if (!owner?.ok) throw Error("OWNER_REQUIRED");
}
