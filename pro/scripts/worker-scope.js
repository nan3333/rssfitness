import { feedKeyring, feedScope } from "../lib/server/private-secrets.js";

// Operator commands must never silently inspect the local key namespace.
export function workerScope(env = process.env) {
  const scope = feedScope(env);
  if (scope === "local" || !env.RSS_NEON_PROJECT_ID?.trim() ||
      !env.RSS_NEON_BRANCH_ID?.trim() || env.NODE_ENV !== "production" ||
      (env.STAGING_JOBS ? env.STAGING_JOBS !== "1" || env.VERCEL_ENV !== "production"
        : env.VERCEL_ENV !== scope)) throw new Error("WORKER_SCOPE_INVALID");
  feedKeyring(env);
  return scope;
}
