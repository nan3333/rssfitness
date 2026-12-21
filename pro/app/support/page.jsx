import { checkoutEnabled } from "../../lib/server/sales.js";
import { tiers } from "../../lib/plans.js";

export const dynamic = "force-dynamic";
export const metadata = { title: "Terms and private support | RSS fitness" };

export default function Support() {
  return <main className="shell">
    <section className="card narrow">
      <a href="/">RSS fitness</a>
      <h1>Terms and private support</h1>
      {!checkoutEnabled() && <p>New subscriptions are currently unavailable.</p>}
      <h2>Get private help</h2>
      <p>Email <a href="mailto:support@rss.fitness">support@rss.fitness</a> for billing, refunds,
          account recovery, data export or deletion. We need to verify account ownership before
          releasing or deleting personal data. You can request help after cancellation.</p>
      <p>Never send passwords, login codes, feed links, backups or card details.</p>
      <h2>Subscriptions and cancellation</h2>
      <p>The free extension works locally without an account or subscription.</p>
      {Object.values(tiers).map(plan => <p key={plan.name}>{plan.name} costs
        {" $"}{plan.monthly} monthly or {"$"}{plan.yearly} yearly in US dollars.</p>)}
      <p>You pay in advance for the monthly or yearly term you choose.
        Subscriptions renew automatically at that interval until canceled.
        Review the total in Checkout. Use <a href="/pro/account">Account and billing</a> to
        manage your subscription. When you cancel, access continues to the end of the paid period.
        A failed renewal can pause access after up to seven days. Cancellation does not erase your account.</p>
      <h2>Changing plans</h2>
      <p>If you change from Supporter to Pro with more than 100 feeds, we pause updates
        for excess feeds and keep your saved articles. Choose your 100 active feeds
        in Account and billing. Until you choose, the earliest subscriptions stay active.</p>
      <h2>Refunds</h2>
      <p>We do not refund the current subscription period or periods already provided,
        except where required by law.</p>
      <h2>Data after cancellation and deletion</h2>
      <p>We remove canceled accounts after six months of inactivity following the end of
        paid access. You can request deletion sooner. Backup copies may remain for up to
        30 days after deletion. Billing records may be retained separately where required by law.</p>
      <p>Local extension data and copies you export remain on your devices.
        See the <a href="/privacy.html">privacy policy</a> for details.</p>
      <a href="/pro">Back to Pro</a>
    </section>
  </main>;
}
