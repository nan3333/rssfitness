// Pausing new checkout leaves portal access and callback processing intact.
export function checkoutEnabled(env = process.env) {
  if (/^[rs]k_test_/.test(env.STRIPE_SECRET_KEY || "") && env.VERCEL_ENV !== "production") return true;
  return env.LIVE_CHECKOUT === "enabled" &&
    /^[rs]k_live_/.test(env.STRIPE_SECRET_KEY || "") && env.PUBLIC_APP_URL === "https://rss.fitness" &&
    !env.STAGING_JOBS && env.VERCEL_ENV !== "preview";
}
