import Script from "next/script";
import { tiers } from "../../lib/plans.js";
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
  const pricing = (signedIn) => (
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
              </ul>
              {configured
                ? <PlanChoices tier={tier} signedIn={signedIn} />
                : <small>Sign-in is currently unavailable</small>}
            </div>
          ))}
        </div>
      </section>
  );
  const preview = <>
      <section id="demo" className="preview" aria-label="Interactive sample inbox">
        <div className="top">
          <img src="/icon.png" alt="" />RSS fitness
          <a href="/demo">Full-screen demo ↗</a>
        </div>
        <sample-inbox></sample-inbox>
      </section>
      <p className="tip">Open a headline or star a story here. Explore images, audio and video in the read-only demo.</p>
      <Script src="/demo.js" />
  </>;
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
        <p>Follow blogs, newsletters and podcasts in one RSS reader. Read on the web or in the extension. Pro syncs your devices and collects new posts while your browser is closed.</p>
        <div className="actions">
          <a className="cta" href="#pricing">Compare plans <span>↓</span></a>
          <a href="/demo">Open full-screen demo ↗</a>
        </div>
      </div>
      {preview}
      <section id="how" aria-label="How Pro works">
        <ol className="columns">
          <li>
            <h3>01 &nbsp; Follow</h3>
            <p>Add feeds on the web or connect the free extension. Choose which subscriptions to bring along, and your folders come with them.</p>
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
      {pricing(false)}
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
