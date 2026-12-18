// No production Stripe integration during private commissioning.
export function paymentsDisabled(env = process.env) {
  return (
    env.RSS_PRIVATE_PRODUCTION === "1" ||
    (env.VERCEL_ENV === "production" &&
      !(env.STAGING_JOBS === "1" && env.STRIPE_SECRET_KEY?.startsWith("rk_test_"))) ||
    /^[rs]k_live_/.test(env.STRIPE_SECRET_KEY ?? "")
  );
}
