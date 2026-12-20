import { pathToFileURL } from "node:url";
import manifest from "../../package.json" with { type: "json" };
import { feedKeyring } from "../lib/server/private-secrets.js";
import { configuredPrices } from "../lib/server/entitlements.js";
import { refreshMinutes } from "../worker/schedule.js";
import { collectionLimit } from "../lib/server/checkout.js";
import { plans } from "../lib/plans.js";

// Inspect only the current service's configuration. Do not pool the two
// staging environments just to satisfy a production check.
export function deploymentIssues(env, target) {
  const live = target === "--live";
  const web = target === "--staging-web";
  const jobs = target === "--staging-jobs";
  if (!live && !web && !jobs)
    return ["Choose --live, --staging-web or --staging-jobs"];
  const issues = [];
  const auth = ["PUBLIC_APP_URL", "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "CLERK_SECRET_KEY"];
  const worker = ["DATABASE_URL_WORKER", "STRIPE_WEBHOOK_SECRET", "CRON_SECRET"];
  const staging = ["STAGING_COLLECTION_TOKEN"];
  const required = [
    "DATABASE_URL", "RSS_NEON_PROJECT_ID", "FEED_KEYRING", "STRIPE_SECRET_KEY",
    ...plans.map(plan => plan.env),
    ...(jobs ? [] : auth), ...(web ? [] : worker), ...(live ? [] : staging),
  ];
  for (const key of required)
    if (!env[key]?.trim()) issues.push("Missing " + key);

  const forbidden = [
    "LOCAL_FEED_KEY", "MIGRATION_DATABASE_URL", "NEON_API_KEY",
    "VERCEL_TOKEN", "VERCEL_APP_TOKEN", "VERCEL_JOBS_TOKEN",
    ...(jobs ? [...auth, "STRIPE_PORTAL_CONFIGURATION", "STRIPE_PAYMENT_METHOD_CONFIGURATION"] : ["STAGING_JOBS"]),
    ...(web ? worker : []), ...(live ? staging : []),
  ];
  for (const key of forbidden)
    if (env[key]) issues.push("Remove " + key + " from this runtime");
  if (env.PAGES_ORIGIN) issues.push("Use the bundled website assets");
  if (jobs && env.STAGING_JOBS !== "1") issues.push("Expected the staging jobs service");
  if ((web && env.VERCEL_ENV !== "preview") ||
      (!web && env.VERCEL_ENV && env.VERCEL_ENV !== "production"))
    issues.push("Wrong Vercel environment for this target");
  if (!live && env.LIVE_CHECKOUT === "enabled") issues.push("Disable live checkout in staging");

  try {
    feedKeyring({ ...env, NODE_ENV: "production" });
  } catch {
    issues.push("Invalid FEED_KEYRING or environment");
  }
  for (const key of ["CRON_SECRET", "STAGING_COLLECTION_TOKEN"]) {
    if (env[key] && (env[key].length < 32 || /\s/.test(env[key])))
      issues.push("Invalid " + key);
  }
  if (jobs && env.CRON_SECRET && env.CRON_SECRET === env.STAGING_COLLECTION_TOKEN)
    issues.push("Use independent dispatch and schedule credentials");

  if (!jobs) {
    if (!env.CLERK_SECRET_KEY?.startsWith(live ? "sk_live_" : "sk_test_") ||
        !env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.startsWith(live ? "pk_live_" : "pk_test_"))
      issues.push("Wrong identity environment");
    try {
      const url = new URL(env.PUBLIC_APP_URL);
      if (url.origin !== (live ? "https://rss.fitness" : manifest.stagingOrigin))
        issues.push("Wrong application origin for this target");
      if (url.origin !== env.PUBLIC_APP_URL)
        issues.push("Use an exact origin without a trailing slash");
    } catch {
      issues.push("Invalid application origin");
    }
  }

  try {
    const databases = [new URL(env.DATABASE_URL)];
    if (!web) databases.push(new URL(env.DATABASE_URL_WORKER));
    if (new Set(databases.map(u => decodeURIComponent(u.username))).size !== databases.length)
      issues.push("Use separate database logins");
    for (const u of databases)
      if (!u.username || !u.password || !u.hostname || u.hostname === "host" || u.pathname.length <= 1 ||
          !["postgres:", "postgresql:"].includes(u.protocol) ||
          u.searchParams.getAll("sslmode").length !== 1 ||
          !["require", "verify-full"].includes(u.searchParams.get("sslmode")))
        issues.push("Configure a secure database URL");
  } catch {
    issues.push("Invalid database URL");
  }

  if (!(live ? /^[rs]k_live_/ : jobs ? /^rk_test_/ : /^[rs]k_test_/).test(env.STRIPE_SECRET_KEY || ""))
    issues.push("Wrong Stripe key for this target");
  if (!web && !env.STRIPE_WEBHOOK_SECRET?.startsWith("whsec_"))
    issues.push("Invalid webhook configuration");
  if (env.STRIPE_PORTAL_CONFIGURATION && !/^bpc_[a-zA-Z0-9]+$/.test(env.STRIPE_PORTAL_CONFIGURATION))
    issues.push("Invalid Stripe portal configuration ID");
  try {
    const prices = configuredPrices(env);
    if (prices.size !== plans.length || [...prices.keys()].some(id => !/^price_[a-zA-Z0-9_]+$/.test(id)))
      issues.push("Use four valid Stripe price IDs");
  } catch {
    issues.push("Use distinct Stripe prices");
  }
  try {
    refreshMinutes(env.FEED_REFRESH_MINUTES ?? "60");
    if (((live && env.LIVE_CHECKOUT === "enabled") || env.COLLECTION_ACCOUNT_LIMIT !== undefined)
        && !collectionLimit(env))
      issues.push("Set COLLECTION_ACCOUNT_LIMIT within the collection budget");
  } catch {
    issues.push("Invalid refresh interval");
  }
  return issues;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const target = process.argv[2] ?? (process.env.STAGING_JOBS === "1" ? "--staging-jobs" : "--staging-web");
  const issues = deploymentIssues(process.env, process.argv.length > 3 ? "" : target);
  if (issues.length) {
    console.error(issues.join("\n"));
    process.exitCode = 1;
  } else {
    console.log("Deployment configuration shape OK. Verify connectivity and service outcomes separately.");
  }
}
