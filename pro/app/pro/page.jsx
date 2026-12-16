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

export const metadata = { title: "RSS fitness Pro", description: "Sync your RSS feeds, articles and reading progress across devices, with background collection." };

const configured = Boolean(
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY && process.env.CLERK_SECRET_KEY,
);

export default async function ProPage() {
  const minutes = refreshMinutes();
  const interval = minutes === 60 ? "once an hour" : "every " + minutes + " minutes";
  const session = configured ? await auth() : null;
  const signedIn = Boolean(session?.isAuthenticated && session.userId);
  const landing = <div className="landing proLanding">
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
        <h1>Your feeds, <em>always in sync.</em></h1>
        <p>Read in the extension or on the web. Pro keeps your devices in sync and collects new articles even when your browser is closed.</p>
        {configured && <PlanChoices />}
        <div className="actions">
          <a href="#pricing">Compare plans <span>↓</span></a>
          <a href="/">Free browser extension</a>
        </div>
      </div>
      <section id="how" aria-label="How Pro works">
        <ol className="columns">
          <li>
            <h3>01 &nbsp; Connect</h3>
            <p>Connect the extension on each device. Choose which feeds to bring along, and your folders come with them.</p>
          </li>
          <li>
            <h3>02 &nbsp; Collect</h3>
            <p>Pro checks your feeds about {interval}. New articles arrive while your laptop sleeps.</p>
          </li>
          <li>
            <h3>03 &nbsp; Pick up anywhere</h3>
            <p>Star a story on your desktop and open it on the web from your phone. Stories you’ve read stay marked as read.</p>
          </li>
        </ol>
      </section>
      <section id="pricing">
        <h2>Compare plans</h2>
        <div className="stores plans">
          <div className="store">
            <h3>Free extension</h3>
            <div className="price">$0</div>
            <small>No account required</small>
            <ul>
              <li>One local browser profile</li>
              <li>Updates while your browser runs</li>
              <li>Feed capacity depends on browser storage</li>
            </ul>
            <a href="/#install">Get the free extension</a>
          </div>
          <div className="store featured">
            <h3>Pro</h3>
            <div className="price">$2.99 <small>/ month</small></div>
            <small>or $29.99 / year</small>
            <ul>
              <li>Sync across extensions and the web</li>
              <li>Background checks {interval}</li>
              <li><strong>100 active feeds</strong> in total, including up to 25 private feeds</li>
              <li>250 MB for private feed articles, including stars</li>
            </ul>
            {configured
              ? <PlanChoices />
              : <small>Sign-in is currently unavailable</small>}
          </div>
          <div className="store">
            <h3>Unlimited*</h3>
            <div className="price">$5.99 <small>/ month</small></div>
            <small>or $59.99 / year</small>
            <ul>
              <li>Everything in Pro</li>
              <li>For larger personal libraries</li>
              <li>Fair use review above 500 active feeds</li>
            </ul>
            <span className="pending">Proposed plan · Pricing subject to change</span>
          </div>
        </div>
        <p className="previewLink">* Unlimited would be for personal reading. Above 500 feeds, we may pause new subscriptions for review. Automated bulk collection could trigger slower updates or storage limits.</p>
      </section>
      <section className="privacy">
        <h2>Why is this not also free?</h2>
        <p>The free extension uses your computer to check feeds and store articles. When you close your browser, those checks stop.</p>
        <p>With Pro, our servers keep checking for new posts. A database holds your articles, stars and reading progress so each device can pick up where you left off. Your subscription pays for those servers, storage and bandwidth.</p>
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
        <h1>Choose your <em>Pro plan.</em></h1>
        <p>This account has no active subscription. Choose a plan to open your synced library.</p>
        <PlanChoices signedIn />
        <div className="actions"><SwitchAccount /></div>
      </div>
    </main>
  </div>;
  return <ProSession initialSignedIn={signedIn} landing={landing} plans={plans}>
    <ReaderClient />
  </ProSession>;
}
