import { feedKeyring } from "../lib/server/private-secrets.js";
import { refreshMinutes } from "../worker/schedule.js";
import { plans } from "../lib/plans.js";
const env = process.env;
const issues = [];
for (const k of [
  "PUBLIC_APP_URL",
  "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY",
  "CLERK_SECRET_KEY",
  "DATABASE_URL",
  "DATABASE_URL_WORKER",
  "RSS_NEON_PROJECT_ID",
  "FEED_KEYRING",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  ...plans.map(plan => plan.env),
  "CRON_SECRET",
])
  if (!env[k]?.trim()) issues.push("Missing " + k);
try {
  feedKeyring({ ...env, NODE_ENV: "production" });
} catch {
  issues.push("Invalid FEED_KEYRING or environment");
}
if (env.LOCAL_FEED_KEY || env.MIGRATION_DATABASE_URL || env.NEON_API_KEY ||
    env.VERCEL_TOKEN || env.VERCEL_APP_TOKEN || env.VERCEL_JOBS_TOKEN)
  issues.push("Remove development, provider or owner credentials from runtime");
if (env.CRON_SECRET?.length < 32) issues.push("Use a longer CRON_SECRET");
if (env.STRIPE_PORTAL_CONFIGURATION && !/^bpc_[a-zA-Z0-9]+$/.test(env.STRIPE_PORTAL_CONFIGURATION.trim()))
  issues.push("Invalid Stripe portal configuration ID");
if (
  env.PAGES_ORIGIN &&
  !/^https:\/\/[a-z0-9-]+\.github\.io\/(?:[a-z0-9._-]+\/)?$/i.test(
    env.PAGES_ORIGIN,
  )
)
  issues.push("Invalid Pages origin");
try {
  const origin = new URL(env.PUBLIC_APP_URL);
  if (origin.protocol !== "https:" || origin.origin !== env.PUBLIC_APP_URL)
    issues.push("Use an HTTPS origin without a trailing slash");
  const db = new URL(env.DATABASE_URL),
    worker = new URL(env.DATABASE_URL_WORKER);
  if (db.username === worker.username)
    issues.push("Use separate database logins");
  for (const u of [db, worker])
    if (
      !u.password ||
      u.hostname === "host" ||
      !["postgres:", "postgresql:"].includes(u.protocol) ||
      !["require", "verify-full"].includes(u.searchParams.get("sslmode"))
    )
      issues.push("Configure a secure database URL");
} catch {
  issues.push("Invalid deployment URL");
}
if (new Set(plans.map(plan => env[plan.env])).size !== plans.length)
  issues.push("Use distinct Stripe prices");
if (
  process.argv.includes("--live") &&
  (!(/^[rs]k_live_/.test(env.STRIPE_SECRET_KEY || "")) || env.STAGING_JOBS || env.VERCEL_ENV === "preview" ||
    !env.CLERK_SECRET_KEY?.startsWith("sk_live_") ||
    !env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.startsWith("pk_live_"))
)
  issues.push("Use live provider configuration");
refreshMinutes();
if (issues.length) {
  console.error(issues.join("\n"));
  process.exitCode = 1;
} else
  console.log(
    "Deployment configuration shape OK. Verify provider access in staging.",
  );
