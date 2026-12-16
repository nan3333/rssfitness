import {GET as landing} from "../app/pages-origin/[...path]/route.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { refreshMinutes } from "../worker/schedule.js";
import { isEntitled, subscriptionState } from "../lib/server/entitlements.js";
import { GET } from "../app/api/cron/collect/route.js";

test("subscription status is tied to a configured plan and non-expired period", () => {
  const sub = {
    status: "active",
    items: {
      data: [{ price: { id: "price_example" }, current_period_end: 100 }],
    },
  };
  assert.equal(subscriptionState(sub, ["other"]).status, "canceled");
  const { status, period } = subscriptionState(sub, ["price_example"]);
  assert.equal(isEntitled({ status, current_period_end: period }, 50000), true);
  assert.equal(
    isEntitled({ status, current_period_end: period }, 100000),
    false,
  );
  assert.equal(
    isEntitled({ status: "grace", current_period_end: period }, 120000),
    false,
  );
});
test("cron fails closed and intervals are bounded", async () => {
  delete process.env.CRON_SECRET;
  const request = new Request("http://localhost/api/cron/collect");
  assert.equal((await GET(request)).status, 401);
  process.env.CRON_SECRET = "s".repeat(40);
  assert.equal((await GET(request)).status, 401);
  assert.equal(refreshMinutes("15"), 15);
  assert.throws(() => refreshMinutes("0"));
});
test("Pages receives only an allowlisted asset, never credentials or query strings",async t=>{
  process.env.PAGES_ORIGIN="https://example.github.io/reader/";
  const req=new Request("https://example.test/?code=hidden",{headers:{cookie:"private",authorization:"secret"}});
  const upstream=t.mock.method(globalThis,"fetch",async (url,options)=>{
    assert.equal(url.href,"https://example.github.io/reader/index.html");
    assert.equal(options.headers,undefined);
    assert.equal(options.redirect,"error");
    return new Response("ok");
  });
  assert.equal((await landing(req,{params:{path:["index.html"]}})).status,200);
  assert.equal((await landing(req,{params:{path:[".env.local"]}})).status,404);
  assert.equal(upstream.mock.callCount(),1);
});
