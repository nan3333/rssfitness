import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "playwright";

// Render the real subscription gate in isolation. No Clerk credentials or Stripe calls.
const bundle = await build({
  stdin: {
    contents: `
      import { StrictMode } from "react";
      import { createRoot } from "react-dom/client";
      import ProSession from "./app/pro/pro-session.jsx";
      const root = createRoot(document.body);
      window.renderSession = (auth) => {
        window.testAuth = auth;
        root.render(<StrictMode><ProSession initialSignedIn={false} landing="Public landing" plans="Choose a plan">Reader</ProSession></StrictMode>);
      };
      window.renderSession({isLoaded: true, isSignedIn: true, userId: "first"});
    `,
    loader: "jsx",
    resolveDir: process.cwd() + "/pro",
  },
  plugins: [{
    name: "test-session",
    setup(builder) {
      builder.onResolve({ filter: /^@clerk\/nextjs$/ }, () => ({ path: "auth", namespace: "mock" }));
      builder.onLoad({ filter: /.*/, namespace: "mock" }, () => ({
        contents: "export const useAuth = () => window.testAuth, useUser = () => ({}), useClerk = () => ({});",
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
