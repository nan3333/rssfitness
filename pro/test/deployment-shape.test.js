import test from "node:test";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { stagingFiles } from "../scripts/staging-files.js";
import { deploymentIssues } from "../scripts/check-deploy.js";
import { configuredPrices } from "../lib/server/entitlements.js";

const secret = () => randomBytes(32).toString("hex");
const common = {
  DATABASE_URL: "postgres://app:replace-me@db.invalid/rss?sslmode=require",
  RSS_NEON_PROJECT_ID: "fixture",
  FEED_KEYRING: JSON.stringify({ current: "v1", keys: { v1: secret() } }),
  STRIPE_PRICE_MONTHLY: "price_monthly",
  STRIPE_PRICE_YEARLY: "price_yearly",
  STRIPE_PRICE_PLUS_MONTHLY: "price_plus_monthly",
  STRIPE_PRICE_PLUS_YEARLY: "price_plus_yearly",
};
const worker = {
  DATABASE_URL_WORKER: "postgres://worker:replace-me@db.invalid/rss?sslmode=require",
  STRIPE_WEBHOOK_SECRET: "whsec_fixture",
  CRON_SECRET: secret(),
};
const live = {
  ...common, ...worker, VERCEL_ENV: "production", PUBLIC_APP_URL: "https://rss.fitness",
  STRIPE_SECRET_KEY: "rk_live_fixture", CLERK_SECRET_KEY: "sk_live_fixture",
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_fixture",
};
const staging = { ...common, STAGING_COLLECTION_TOKEN: secret(), STRIPE_SECRET_KEY: "rk_test_fixture" };
const web = {
  ...staging, VERCEL_ENV: "preview", PUBLIC_APP_URL: "https://rssfitness-22ma.vercel.app",
  CLERK_SECRET_KEY: "sk_test_fixture", NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_fixture",
};
const jobs = { ...staging, ...worker, STAGING_JOBS: "1", VERCEL_ENV: "production" };

test("only the dedicated staging jobs deployment schedules minute collection", () => {
  const cwd = process.cwd();
  try {
    process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
    const config = jobs => JSON.parse(stagingFiles(jobs).files.find(f => f.file === "pro/vercel.json").data);
    assert.equal(config(false).crons, undefined);
    assert.deepEqual(config(true).crons, [{ path: "/api/cron/collect", schedule: "* * * * *" }]);
      const fixtures = jobs => stagingFiles(jobs).files.filter(f => f.file === "pro/public/qa-feed.xml");
      assert.deepEqual(fixtures(false), []);
      assert.equal(fixtures(true).length, 1);
      assert.match(fixtures(true)[0].data, /<title>Scheduled test<\/title>/);
  } finally {
    process.chdir(cwd);
  }
});

test("production preflight pins the app and checks runtime prices and exact role", () => {
  assert.deepEqual(deploymentIssues(live, "--live"), []);
  const open = { ...live, LIVE_CHECKOUT:"enabled" };
  for (const limit of [undefined,"0","3"])
    assert.match(deploymentIssues({...open, COLLECTION_ACCOUNT_LIMIT:limit},"--live").join(), /COLLECTION_ACCOUNT_LIMIT/);
  assert.deepEqual(deploymentIssues({...open, COLLECTION_ACCOUNT_LIMIT:"2"},"--live"),[]);
  assert.match(deploymentIssues({...open, COLLECTION_ACCOUNT_LIMIT:"2", FEED_REFRESH_MINUTES:"15"},"--live").join(), /COLLECTION_ACCOUNT_LIMIT/);
  const duplicate = { ...live, STRIPE_PRICE_MONTHLY: " price_yearly " };
  assert.throws(() => configuredPrices(duplicate), /STRIPE_NOT_CONFIGURED/);
  assert.ok(deploymentIssues(duplicate, "--live").includes("Use distinct Stripe prices"));
  for (const overrides of [
    { PUBLIC_APP_URL: "https://staging.invalid" }, { PUBLIC_APP_URL: "https://rss.fitness/" },
    { PUBLIC_APP_URL: "https://rss.fitness.evil.invalid" }, { PAGES_ORIGIN: "https://old.github.io/" },
    { STAGING_COLLECTION_TOKEN: secret() }, { STAGING_JOBS: "1" }, { STRIPE_SECRET_KEY: "rk_test_fixture" },
    { VERCEL_ENV: "preview" }, { NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_fixture" },
    { DATABASE_URL_WORKER: live.DATABASE_URL }, { CRON_SECRET: "short" }, { FEED_REFRESH_MINUTES: "14" },
    { MIGRATION_DATABASE_URL: live.DATABASE_URL }, { DATABASE_URL: live.DATABASE_URL + "&sslmode=disable" },
  ]) assert.ok(deploymentIssues({ ...live, ...overrides }, "--live").length, Object.keys(overrides)[0]);
});

test("staging services validate independently and reject excess privileges", () => {
  assert.deepEqual(deploymentIssues(web, "--staging-web"), []);
  assert.match(deploymentIssues({ ...web, PUBLIC_APP_URL: "https://other-team.vercel.app" }, "--staging-web").join(), /Wrong application origin/);
  assert.deepEqual(deploymentIssues(jobs, "--staging-jobs"), []);
  assert.ok(deploymentIssues({ ...jobs, CLERK_SECRET_KEY: web.CLERK_SECRET_KEY }, "--staging-jobs").length);
  assert.ok(deploymentIssues({ ...web, DATABASE_URL_WORKER: worker.DATABASE_URL_WORKER }, "--staging-web").length);
  assert.ok(deploymentIssues({ ...web, STRIPE_SECRET_KEY: live.STRIPE_SECRET_KEY }, "--staging-web").length);
  assert.ok(deploymentIssues({ ...jobs, CRON_SECRET: staging.STAGING_COLLECTION_TOKEN }, "--staging-jobs").length);
  assert.ok(deploymentIssues({ ...jobs, STAGING_JOBS: "" }, "--staging-jobs").length);
  assert.ok(deploymentIssues(web, "--live").length);
  assert.ok(deploymentIssues(live, "--unknown").length);
});
