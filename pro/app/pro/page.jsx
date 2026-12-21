import Script from "next/script";
import { headers } from "next/headers";
import { plans as billingPlans, tiers } from "../../lib/plans.js";
import { checkoutEnabled } from "../../lib/server/sales.js";
import { refreshMinutes } from "../../worker/schedule.js";
import "../../../site/style.css";
import "./landing.css";
import { ProWordmark } from "./wordmark.jsx";
import { ThemeSelect, ThemeToggle } from "../../../src/reader-theme.jsx";
import { auth } from "@clerk/nextjs/server";
import ProSession from "./pro-session.jsx";
import { PlanChoices, ProSignIn, SwitchAccount } from "./auth-controls.jsx";
import { ExtensionConnect } from "./extension-connect.jsx";
import ReaderClient from "./library-client.jsx";

const url = "https://rss.fitness/pro";
const title = "Online RSS reader with cross-device sync | RSS fitness Pro";
const description = `Sync RSS feeds, folders, stars and read status across devices. Read on the web or in the extension, with background updates from $${tiers.pro.monthly}/month.`;
const image = "https://rss.fitness/pro-reader.png";
const alt = "RSS fitness Pro web reader with a synced inbox of articles";

export const metadata = {
  title,
  description,
  alternates: { canonical: url },
  robots: { "max-image-preview": "large" },
  openGraph: {
    type: "website", siteName: "RSS fitness", url, title, description,
    images: [{ url: image, width: 1200, height: 630, alt }],
  },
  twitter: { card: "summary_large_image", title, description, images: [{ url: image, alt }] },
};

const webReader = {
  "@context": "https://schema.org",
  "@type": "WebApplication",
  name: "RSS fitness Pro",
  url, image, description,
  applicationCategory: "BrowserApplication",
  applicationSubCategory: "Online RSS reader",
  browserRequirements: "Requires JavaScript and a web browser",
  offers: billingPlans.map(({ tier, interval }) => {
    const price = tiers[tier][interval];
    return {
      "@type": "Offer",
      name: `RSS fitness ${tiers[tier].name} (${interval})`,
      url: url + "#pricing",
      price, priceCurrency: "USD",
      priceSpecification: {
        "@type": "UnitPriceSpecification",
        price, priceCurrency: "USD",
        billingDuration: interval === "monthly" ? "P1M" : "P1Y",
      },
    };
  }),
};

const configured = Boolean(
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY && process.env.CLERK_SECRET_KEY,
);

export default async function ProPage() {
  const nonce = (await headers()).get("x-nonce");
  const minutes = refreshMinutes();
  const interval = minutes === 60 ? "once an hour" : "every " + minutes + " minutes";
  const session = configured ? await auth() : null;
  const signedIn = Boolean(session?.isAuthenticated && session.userId);
  const pricing = (signedIn) => (
      <section id="pricing">
        <h2>Compare Free, Pro and Supporter</h2>
        <p>Prices are in US dollars. Choose monthly or yearly billing for either paid plan.</p>
        <p>Subscriptions renew automatically until canceled. Review
          {" "}<a href="/support">terms, refunds and private support</a> before subscribing.</p>
        <div className="stores plans">
          <div className="store">
            <h3>Free</h3>
            <div className="price">$0</div>
            <small>No account required</small>
            <ul>
              <li>Local reading in one browser profile</li>
              <li>Updates while your browser runs</li>
              <li>Feed capacity depends on browser storage</li>
            </ul>
            <a href="/#install">Get the free extension</a>
          </div>
          {Object.entries(tiers).map(([tier, plan]) => (
            <div key={tier} className={tier === "pro" ? "store featured" : "store"}>
              <h3>{plan.name}</h3>
              <div className="price">${plan.monthly} <small>/ month</small></div>
              <small>or ${plan.yearly} / year</small>
              <ul>
                <li>Sync across extensions and the web</li>
                <li>Background checks {interval}</li>
                <li><strong>{plan.feedLimit} active feeds</strong>{tier === "plus" && " for personal use"}, including up to 25 private feeds</li>
                <li>250 MB for private feed articles, including stars</li>
                {tier === "plus" && <li>Support RSS fitness even if you follow fewer than 100 feeds</li>}
              </ul>
              {configured && checkoutEnabled()
                ? <PlanChoices tier={tier} signedIn={signedIn} />
                : <small>{configured ? "New subscriptions are paused" : "Sign-in is currently unavailable"}</small>}
            </div>
          ))}
        </div>
      </section>
  );
  const preview = <>
      <section id="demo" className="preview" aria-label="Interactive sample inbox" data-nosnippet="">
        <div className="top">
          <img src="/icon.png" alt="" />RSS fitness
          <a href="/demo">Full-screen demo ↗</a>
        </div>
        <sample-inbox></sample-inbox>
      </section>
      <p className="tip">Open a headline or star a story here. Explore images, audio and video in the read-only demo.</p>
      <Script nonce={nonce} src="/demo.js" />
  </>;
  const landing = <div className="landing proLanding">
    <script nonce={nonce} type="application/ld+json" dangerouslySetInnerHTML={{
      __html: JSON.stringify(webReader).replace(/</g, "\\u003c"),
    }} />
    <header>
      <a className="wordmark" href="/"><ProWordmark /></a>
      <nav>
        <a href="#how">How it works</a>
        <a href="/#install">Browsers</a>
        {configured ? <ProSignIn className="loginLink">Pro · Log in</ProSignIn> : <a href="#pricing">Pricing</a>}
        <a data-code="" href="https://github.com/nan3333/rssfitness">GitHub ↗</a>
        <ThemeToggle />
      </nav>
    </header>
    <main>
      {configured && <ExtensionConnect promptSignIn />}
      <div className="hero">
        <div className="eyebrow"><i /> RSS fitness Pro</div>
        <h1>Your RSS feeds, <em>always in sync.</em></h1>
        <p>RSS fitness Pro is an online RSS reader for your phone and computer. Read in the web app or the browser extension. Your feeds, folders, stars and read status stay in sync.</p>
        <div className="actions">
          <a className="cta" href="#pricing">Compare plans <span>↓</span></a>
          <a href="/demo">Open full-screen demo ↗</a>
        </div>
      </div>
      {preview}
      <section id="how">
        <h2>How RSS sync works</h2>
        <ol className="columns">
          <li>
            <h3>01 &nbsp; Follow</h3>
            <p>Add a feed on the web, connect the <a href="/">free browser extension</a> or <a href="/import-opml.html">import an OPML file</a> from another reader.</p>
          </li>
          <li>
            <h3>02 &nbsp; Collect</h3>
            <p>Both paid plans check your feeds about {interval}. New articles arrive while your laptop sleeps.</p>
          </li>
          <li>
            <h3>03 &nbsp; Pick up anywhere</h3>
            <p>Star a story on your desktop and open it on the web from your phone. Stories you’ve read stay marked as read.</p>
          </li>
        </ol>
      </section>
      {pricing(false)}
      <section className="privacy" id="questions">
        <h2>Choosing an RSS reader</h2>
        <h3>When is the free extension enough?</h3>
        <p>If you read in one browser profile, the <a href="/#install">free RSS reader</a> stores articles locally and checks feeds while the browser runs. Choose Pro or Supporter to read on multiple devices or collect posts while your browser is closed. Your subscription pays for background checks, storage and bandwidth.</p>
        <h3>Can I read on my phone without installing an extension?</h3>
        <p>Yes. Open RSS fitness Pro in your phone’s browser and sign in to the same account. Star a story on your computer and you’ll find it under Starred on your phone.</p>
        <h3>Can I follow YouTube channels and podcasts alongside blogs?</h3>
        <p>Yes. Add the channel’s RSS feed or the podcast’s feed URL. The Pro web reader embeds supported YouTube videos and plays audio files attached to episodes. If a publisher blocks playback, open the original post.</p>
        <h3>Can I follow private RSS feeds?</h3>
        <p>Both paid plans support up to 25 private feeds within the plan limit. Add each one as a private feed with the personal link or bearer token your publisher provides. Pro encrypts those credentials. Keep private links out of public OPML imports.</p>
        <h3>When should I choose Supporter?</h3>
        <p>Choose Supporter if you follow more than {tiers.pro.feedLimit} feeds or want to help fund RSS fitness. You can keep up to {tiers.plus.feedLimit} feeds active for personal use. Both paid plans have the same update schedule and private feed storage allowance.</p>
      </section>
    </main>
    <footer>
      RSS fitness
      <a href="/privacy.html">Extension privacy</a>
      <ThemeSelect />
    </footer>
  </div>;
  if (!configured) return landing;
  const plans = <div className="landing proLanding">
    <header>
      <a className="wordmark" href="/"><ProWordmark /></a>
      <nav><a href="/pro/account">Account and billing</a><ThemeToggle /></nav>
    </header>
    <main>
      <ExtensionConnect promptSignIn />
      <div className="hero">
        <div className="eyebrow"><i /> Signed in</div>
        <h1>Choose your <em>plan.</em></h1>
        <p>This account has no active subscription. Choose a plan to open your synced library.</p>
        <div className="actions"><a className="cta" href="#pricing">Compare plans ↓</a><a href="/demo">Open full-screen demo ↗</a></div>
        <div className="actions"><SwitchAccount /></div>
      </div>
      {pricing(true)}
      {preview}
    </main>
  </div>;
  return <ProSession initialSignedIn={signedIn} landing={landing} plans={plans}>
    <ReaderClient />
  </ProSession>;
}
