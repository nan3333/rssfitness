import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "playwright";

// Exercise the actual handoff across a simulated sign-in redirect. No provider
// or extension credentials are used. Every browser request is intercepted.
const bundle = await build({
  stdin: {
    contents: `
      import { StrictMode } from "react";
      import { createRoot } from "react-dom/client";
      import { ExtensionConnect } from "./app/pro/extension-connect.jsx";
      import ProSession from "./app/pro/pro-session.jsx";
      const root = createRoot(document.body);
      window.render = (userId) => {
        window.testAuth = {isLoaded:true, isSignedIn:!!userId, userId};
        root.render(<StrictMode>
          <ProSession initialSignedIn={false} plans="Choose a plan" landing={<><ExtensionConnect promptSignIn />Signed out</>}>
            <ExtensionConnect />Reader
          </ProSession>
        </StrictMode>);
      };
      window.render(sessionStorage.user || "");
    `,
    resolveDir: process.cwd() + "/pro", loader: "jsx",
  },
  plugins: [{
    name: "fixture",
    setup(builder) {
      builder.onResolve({filter: /^@clerk\/nextjs$|auth-controls\.jsx$/}, () => ({path:"identity", namespace:"fixture"}));
      builder.onLoad({filter: /.*/, namespace:"fixture"}, () => ({contents: `
        export const useAuth = () => window.testAuth;
        export const useUser = () => ({ user: {id: window.testAuth.userId, username: window.testAuth.userId} });
        export const useClerk = () => ({signOut: async () => {
          sessionStorage.removeItem("user");
          window.render("");
        }});
        export const ProSignIn = () => null;
      `}));
    },
  }],
  jsx: "automatic", bundle: true, write: false,
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const approvals = [];
  const url = "https://fixture.test/pro";
  const code = "AAAAA-BBBBB";
  let state = "active";
  await page.route("**/*", route => {
    const req = route.request();
    switch (new URL(req.url()).pathname) {
      case "/pro":
        return route.fulfill({ contentType: "text/html", body: "<body></body>" });
      case "/api/v1/billing/status":
        return route.fulfill(state === "error" ? { status: 503 } :
          { json: state === "overdue" ? { status: "inactive", paymentDue: true } : { status: "active" } });
      case "/api/v1/devices/review":
        return route.fulfill({ json: {platform: "edge", expiresAt: new Date(Date.now() + (state === "expired" ? -1 : 600000)).toISOString()} });
      case "/api/v1/devices/approve":
        approvals.push(req.postDataJSON());
        return route.fulfill({ json: {approved: true, platform: "edge"} });
      default: return route.abort();
    }
  });
  async function load(user, incoming = true) {
    await page.goto(url + (incoming ? "#rss-extension=" + code : ""));
    await page.reload();
    await page.evaluate(name => { sessionStorage.user = name; }, user);
    await page.addScriptTag({content: bundle.outputFiles[0].text});
  }
  await load("");
  await page.getByText("Already subscribed?", {exact:false}).waitFor();
  assert.equal(page.url(), url);
  await load("test-person", false);
  await page.getByText("Connect Edge to test-person?").waitFor();
  const checkbox = page.getByRole("checkbox");
  const approve = page.getByRole("button", {name:"Approve connection"});
  assert.equal(await checkbox.isChecked(), false);
  assert.equal(await approve.isDisabled(), true);
  await page.getByText("Decline", {exact:true}).click();
  await load("test-person", false);
  await page.getByText("Reader").waitFor();
  assert.equal(await checkbox.count(), 0);
  state = "expired";
  await load("test-person");
  await page.getByText(/This request expired/).waitFor();
  state = "active";
  await load("test-person");
  await page.getByText(code).waitFor();
  await page.getByLabel("Dismiss connection message").click();
  assert.deepEqual(approvals, []);
  await load("test-person");
  await checkbox.check();
  await approve.click();
  await page.getByText(/Browser approved/).waitFor();
  assert.deepEqual(approvals, [{ userCode: code, userId: "test-person", confirmed: true }]);
  for (state of ["overdue", "error"]) {
    await load("test-person", false);
    await page.getByText(state === "overdue" ? "Account and billing" : "Try again", { exact: true }).waitFor();
    await page.getByRole("button", {name:"Sign out of test-person on the web"}).click();
    await page.getByText("Signed out").waitFor();
    await page.reload();
    await page.addScriptTag({content: bundle.outputFiles[0].text});
    await page.getByText("Signed out").waitFor();
    await page.evaluate(() => window.render("second-person"));
    await page.getByRole("button", {name:"Sign out of second-person on the web"}).waitFor();
    assert.equal(await checkbox.count(), 0);
  }
  assert.equal(approvals.length, 1);
  console.log("Explicit device review, dismissal, expiry and billing-independent session exit passed");
} finally {
  await browser.close();
}
