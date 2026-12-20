import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "playwright";

// Render the real chooser, pricing and terms. Stub unrelated Next/Clerk widgets,
// supply only fixture settings and intercept every browser request.
const bundle = await build({
  stdin: {
    contents: `
      import { createRoot } from "react-dom/client";
      import BillingControls from "./app/pro/account/billing-controls.jsx";
      import Support from "./app/support/page.jsx";
      import Pro from "./app/pro/page.jsx";
      const root = createRoot(document.body);
      if (location.pathname === "/pro") Pro().then(page => root.render(page));
      else root.render(location.pathname === "/support" ? <Support /> : <BillingControls configured />);
    `,
    resolveDir: process.cwd() + "/pro", loader: "jsx",
  },
  define: { "process.env": JSON.stringify({
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "fixture", CLERK_SECRET_KEY: "fixture",
    STRIPE_SECRET_KEY: "sk_live_fixture", PUBLIC_APP_URL: "https://rss.fitness",
  }) },
  plugins: [{
    name: "fixture",
    setup(builder) {
      builder.onResolve({filter: /^next\/headers$/}, () => ({path:"widgets", namespace:"fixture"}));
      builder.onResolve({filter: /^next\/script$|^@clerk\/nextjs\/server$|\.css$|(?:reader-theme|auth-controls|extension-connect|library-client|pro-session)\.jsx$/},
        () => ({path:"widgets", namespace:"fixture"}));
      builder.onLoad({filter: /.*/, namespace:"fixture"}, () => ({contents: `
        export const auth = async () => ({isAuthenticated:true, userId:"user"});
        export const headers = async () => new Headers({"x-nonce":"fixture"});
        export const PlanChoices = () => "Checkout available";
        export const ThemeSelect = () => null, ThemeToggle = ThemeSelect,
          ProSignIn = ThemeSelect, SwitchAccount = ThemeSelect, ExtensionConnect = ThemeSelect;
        export default function Widget({plans}) { return plans || null; }
      `}));
    },
  }],
  jsx: "automatic", bundle: true, write: false,
});

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: {width: 375, height: 650} });
  page.setDefaultTimeout(5000);
  const posts = [], errors = [];
  page.on("pageerror", error => errors.push(error.message));
  let accountId = "first";
  let cancellation = null, visits = 0, statusReads = 0, updated = 0, changeAt = 0;
  let feeds = Array.from({length: 101}, (_, i) => ({
    id: i === 100 ? "private" : "public-" + i,
    name: i === 100 ? "Private newsletter" : "News " + i,
    paused: i === 100,
  }));
  await page.route("**/*", route => {
    const req = route.request();
    switch (new URL(req.url()).pathname) {
      case "/pro/account": case "/support": case "/pro":
        return route.fulfill({contentType:"text/html", body:'<body><script src="/app.js"></script></body>'});
      case "/app.js":
        return route.fulfill({contentType:"text/javascript", body:bundle.outputFiles[0].text});
      case "/icon.png":
        return route.fulfill({status:204});
      case "/api/v1/billing/status":
        statusReads++;
        if (changeAt && Date.now() >= changeAt) {
          updated = changeAt;
          cancellation = visits === 1;
          changeAt = 0;
        }
        return route.fulfill({json:{status:"active", tier:"pro", hasCustomer:true,
          billingUpdatedAt:new Date(updated).toISOString(),
          cancelAtPeriodEnd:cancellation, currentPeriodEnd:"2031-03-12T15:00:00.000Z"}});
      case "/api/v1/billing/portal":
        assert.equal(req.method(), "POST");
        return route.fulfill({json:{url:"https://fixture.test/portal"}});
      case "/portal":
        visits++;
        return route.fulfill({contentType:"text/html",
          body:`<a href="/pro/account?billing=return&since=${Date.now()}">Return to account</a>`});
      case "/api/v1/account/feeds":
        if (req.method() === "POST") {
          const body = req.postDataJSON();
          posts.push(body);
          if (body.expectedAccountId !== accountId)
            return route.fulfill({status:409, json:{error:"ACCOUNT_CHANGED"}});
          feeds = feeds.map(f => ({...f, paused: !body.ids.includes(f.id)}));
        }
        return route.fulfill({json:{accountId, limit:100, feeds}});
      default:
        errors.push("Unexpected request: " + new URL(req.url()).pathname);
        return route.abort();
    }
  });

  await page.goto("https://fixture.test/pro/account");
  const first = page.getByRole("checkbox", {name:"News 0", exact:true});
  const last = page.getByRole("checkbox", {name:"Private newsletter"});
  const save = page.getByRole("button", {name:"Save active feeds"});
  await page.getByRole("group", {name:"Subscriptions"}).waitFor();
  assert.equal(await page.getByRole("checkbox", {checked:true}).count(), 100);
  assert.equal(await last.isChecked(), false);
  await last.check();
  await page.getByText("101 of 100 selected").waitFor();
  assert(await save.isDisabled());
  await last.uncheck();
  await first.uncheck();
  await page.getByText("99 of 100 selected").waitFor();
  assert(await save.isDisabled());
  assert.deepEqual(posts, []);
  await last.focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("Tab");
  assert(await save.evaluate(el => document.activeElement === el));
  await page.keyboard.press("Enter");
  await page.getByRole("status").filter({hasText:/Active feeds saved/}).waitFor();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].expectedAccountId, "first");
  assert.equal(posts[0].ids.length, 100);
  assert.deepEqual(new Set(posts[0].ids), new Set(feeds.slice(1).map(f => f.id)));
  await page.reload();
  assert.equal(await first.isChecked(), false);
  assert.equal(await last.isChecked(), true);
  assert(await page.getByRole("button", {name:"Manage billing"}).isEnabled());
  await page.getByText(/Current period ends .+Check Manage billing/).waitFor();
  assert.equal(await page.getByText(/Ends on|Renews on/).count(), 0);
  const date = await page.evaluate(() => new Date("2031-03-12T15:00:00.000Z").toLocaleDateString());
  cancellation = false;
  updated = Date.now() - 60_000;
  await page.reload();
  await page.getByText("Renews on " + date + ".", {exact:true}).waitFor();
  for (const label of ["Ends on", "Renews on"]) {
    await page.getByRole("button", {name:"Manage billing"}).click();
    const baseline = statusReads;
    changeAt = Date.now() + 1500;
    await page.getByRole("link", {name:"Return to account"}).click();
    await page.getByText("Checking for billing changes…").waitFor();
    assert.equal(await page.getByText(/Ends on|Renews on/).count(), 0);
    await page.getByText(label + " " + date + ".", {exact:true}).waitFor({timeout:8000});
    assert.equal(statusReads - baseline, 4);
    await page.getByRole("link", {name:"Open your library"}).waitFor();
    assert.equal(await page.getByText(/Ends on|Renews on/).count(), 1);
  }
  assert.equal(visits, 2);
  const staleReads = statusReads;
  await page.goto("https://fixture.test/pro/account?billing=return&since=" + Date.now());
  const refresh = page.getByRole("button", {name:"Refresh billing status"});
  await refresh.waitFor({ timeout: 8000 });
  assert.equal(statusReads - staleReads, 4);
  assert.equal(await page.getByText(/Ends on|Renews on/).count(), 0);
  await page.getByText("No billing change confirmed yet.").waitFor();
  updated = Date.now();
  cancellation = true;
  await refresh.click();
  await page.getByText("Ends on " + date + ".", {exact:true}).waitFor();
  assert.equal(statusReads - staleReads, 5);
  assert.equal(new URL(page.url()).search, "");

  // One callback may already be stored, with a later change still in flight.
  await page.goto("https://fixture.test/pro/account?billing=return&since=" + (updated - 1000));
  await page.getByText("Checking for billing changes…").waitFor();
  assert.equal(await page.getByText(/Ends on|Renews on/).count(), 0);
  changeAt = Date.now() + 1500;
  await page.getByText("Renews on " + date + ".", {exact:true}).waitFor({timeout:8000});
  assert.equal(statusReads - staleReads, 9);
  assert.equal(new URL(page.url()).search, "");
  // If the schedule remains stable, display the pre-return callback.
  await page.goto("https://fixture.test/pro/account?billing=return&since=" + (updated - 1000));
  await page.getByText("Renews on " + date + ".", {exact:true}).waitFor({timeout:8000});
  assert.equal(statusReads - staleReads, 13);

  accountId = "second";
  await first.check();
  await last.uncheck();
  await save.click();
  await page.getByRole("status").filter({hasText:/Reload before trying again/}).waitFor();
  assert.equal(posts.length, 2);
  assert.equal(posts[1].expectedAccountId, "first");
  assert.equal(feeds[0].paused, true);

  await page.goto("https://fixture.test/pro");
  await page.getByText("New subscriptions are paused").first().waitFor();
  assert.equal(await page.getByText("Checkout available").count(), 0);
  await page.getByRole("link", {name:/terms, refunds and private support/i}).click();
  await page.getByRole("heading", {name:"Terms and private support"}).waitFor();
  assert.equal(await page.getByRole("link", {name:"support@rss.fitness"}).getAttribute("href"),
    "mailto:support@rss.fitness");
  const terms = (await page.getByRole("main").innerText()).replace(/\s+/g, " ");
  for (const text of [
    "New subscriptions are currently unavailable", "pay in advance for the monthly or yearly term",
    "access continues to the end of the paid period", "keep your saved articles",
    "do not refund the current subscription period or periods already provided",
    "six months of inactivity", "up to 30 days after deletion",
  ]) assert(terms.includes(text), text);
  assert.deepEqual(errors, []);
  console.log("Downgrade selection, cancellation and resumption, account change, paused pricing and private support passed");
} finally {
  await browser.close();
}
