import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "playwright";

// Render the real subscription gate in isolation. No Clerk credentials or Stripe calls.
const bundle = await build({
  // The shared theme and the Pro components must use a single React instance.
  alias: { react: process.cwd() + "/pro/node_modules/react" },
  stdin: {
    contents: `
      import { StrictMode } from "react";
      import { createRoot } from "react-dom/client";
      import ProSession from "./app/pro/pro-session.jsx";
      import { PlanChoices } from "./app/pro/auth-controls.jsx";
      import { ThemeProvider } from "../src/reader-theme.jsx";
      const root = createRoot(document.body);
      const plans = <ThemeProvider>
        <h1>Choose a plan</h1>
        <PlanChoices signedIn tier="pro" />
        <PlanChoices signedIn tier="plus" />
      </ThemeProvider>;
      window.renderSession = (auth) => {
        window.testAuth = auth;
        root.render(<StrictMode><ProSession initialSignedIn={false} landing="Public landing" plans={plans}>Reader</ProSession></StrictMode>);
      };
      window.renderSession({isLoaded: true, isSignedIn: true, userId: "first"});
    `,
    loader: "jsx",
    resolveDir: process.cwd() + "/pro",
  },
  plugins: [{
    name: "test-session",
    setup(builder) {
      builder.onResolve({ filter: /^@clerk\/nextjs$|^next\/(link|navigation)$/ }, () => ({ path: "auth", namespace: "mock" }));
      builder.onLoad({ filter: /.*/, namespace: "mock" }, () => ({
        contents: `
          export const useAuth = () => window.testAuth, useUser = () => ({}), useClerk = () => ({});
          export const Show = null, SignInButton = null, SignUpButton = null, useRouter = null;
          export default null;
        `,
      }));
    },
  }],
  jsx: "automatic",
  bundle: true,
  write: false,
});
const browser = await chromium.launch();
try {
  for (const [status, plan, expected, query] of [
    ["inactive", "monthly", ["monthly"]],
    ["paused", "monthly", ["monthly"]],
    ["full", "yearly", ["yearly"]],
    ["inactive", "yearly", ["yearly"]],
    ["inactive", "plus-monthly", ["plus-monthly"]],
    ["inactive", "plus-yearly", ["plus-yearly"]],
    ["active", "plus-yearly", []],
    ["active", "monthly", []],
    ["grace", "monthly", []],
    ["overdue", "plus-yearly", []],
    ["inactive", "", []],
    ["active", "", []],
    ["inactive", "unknown", []],
    ["inactive", "free", []],
    ["inactive", "supporter-monthly", []],
    ["inactive", "", [], "checkout=cancelled"],
    ["pending", "", [], "checkout=complete"],
  ]) {
    const page = await browser.newPage();
    const requests = [];
    let confirmed = false;
    await page.route("**/*", (route) => {
      const request = route.request();
      switch (new URL(request.url()).pathname) {
        case "/pro":
          return route.fulfill({ contentType: "text/html", body: "<body></body>" });
        case "/api/v1/billing/status":
          if (status === "overdue")
            return route.fulfill({ json: { status: "inactive", paymentDue: true } });
          if (status === "pending") {
            const current = confirmed ? "active" : "inactive";
            if (current === "inactive") setTimeout(() => { confirmed = true; }, 500);
            return route.fulfill({ json: { status: current } });
          }
          return route.fulfill({ json: { status: ["paused","full"].includes(status) ? "inactive" : status } });
        case "/api/v1/billing/checkout":
          requests.push(request.postDataJSON().plan);
          if (status === "paused") return route.fulfill({ status: 503, json: { error: "CHECKOUT_PAUSED" } });
          if (status === "full") return route.fulfill({ status: 503, json: { error: "CHECKOUT_CAPACITY_REACHED" } });
          return route.fulfill({ json: { url: "#checkout" } });
        default:
          return route.abort();
      }
    });
    await page.goto("https://preview.test/pro?" + (query || "plan=" + plan));
    await page.addScriptTag({ content: bundle.outputFiles[0].text });

    if (status === "full") {
      await page.getByText(/at capacity for new subscriptions/).waitFor();
      assert.equal(await page.getByRole("link",{name:"Contact support"}).getAttribute("href"),"/support");
      assert.equal(new URL(page.url()).pathname, "/pro");
    } else if (expected.length && status !== "paused") {
      await page.waitForURL("https://preview.test/pro#checkout");
    } else {
      await page.getByText(status === "overdue" ? "Account and billing" :
        ["active", "grace", "pending"].includes(status) ? "Reader" : "Choose a plan").waitFor();
    }
    if (status === "inactive" && !plan && !query) {
      assert.deepEqual(await page.getByRole("group").evaluateAll(groups => groups.map(group => [
        group.getAttribute("aria-label"),
        ...[...group.querySelectorAll("a")].map(a => [a.innerText, a.getAttribute("href")]),
      ])), [
        ["Pro billing", ["Monthly · $2.99", "/pro?plan=monthly"], ["Yearly · $29.99", "/pro?plan=yearly"]],
        ["Supporter billing", ["Monthly · $7.99", "/pro?plan=plus-monthly"], ["Yearly · $79.99", "/pro?plan=plus-yearly"]],
      ]);
    }
    if (status === "active" && !plan) {
      await page.evaluate(() => window.renderSession({ isLoaded: true, isSignedIn: false }));
      await page.getByText("Public landing").waitFor();
      await page.evaluate(() => window.renderSession({ isLoaded: true, isSignedIn: true, userId: "second" }));
      await page.getByText("Reader").waitFor();
    }
    assert.deepEqual(requests, expected);
    await page.close();
  }
  console.log("Plan handoff, active account and invalid plan checks passed");
} finally {
  await browser.close();
}
