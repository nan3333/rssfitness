import Link from "next/link";
import { auth } from "@clerk/nextjs/server";
import BillingControls from "./billing-controls.jsx";
import { SwitchAccount } from "../switch-account.jsx";

const configured = Boolean(
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY && process.env.CLERK_SECRET_KEY,
);

export default async function AccountPage() {
  if (!configured)
    return (
      <main className="shell">
        <section className="card narrow">
          <h1>Account settings</h1>
          <p>
            Identity and billing are disabled until server configuration is
            provided.
          </p>
          <Link href="/pro">Back</Link>
        </section>
      </main>
    );
  const session = await auth();
  if (!session.isAuthenticated || !session.userId)
    return (
      <main className="shell">
        <section className="card narrow">
          <h1>Sign in required</h1>
          <Link href="/pro" prefetch={false}>
            Continue
          </Link>
        </section>
      </main>
    );
  const billingConfigured = Boolean(
    process.env.STRIPE_SECRET_KEY &&
    process.env.STRIPE_PRICE_MONTHLY &&
    process.env.STRIPE_PRICE_YEARLY &&
    process.env.PUBLIC_APP_URL,
  );
  return (
    <main className="shell">
      <header className="masthead">
        <Link className="brand" href="/pro">
          RSS fitness Pro
        </Link>
        <Link href="/pro" prefetch={false}>
          Reader
        </Link>
      </header>
      <section className="card narrow">
        <h1>Account</h1>
        <p className="muted">
          {/^[rs]k_test_/.test(process.env.STRIPE_SECRET_KEY || "")
            ? "Stripe test mode. Use test payment details only."
            : "Manage your RSS fitness Pro subscription."}
        </p>
        <BillingControls configured={billingConfigured} />
        <p><Link href="/support">Private help, data requests and subscription terms</Link></p>
        <SwitchAccount />
      </section>
    </main>
  );
}
