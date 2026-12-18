import { timingSafeEqual } from "node:crypto";
import { collectDue } from "../../../../worker/collect.js";
import { readJson } from "../../../../lib/server/http.js";
export const maxDuration = 240;
export const dynamic = "force-dynamic";

function authorized(request, secret) {
  const actual = Buffer.from(request.headers.get("authorization") || "");
  const expected = Buffer.from("Bearer " + secret);
  return !!secret && secret.length >= 32 &&
    actual.length === expected.length && timingSafeEqual(actual, expected);
}

export async function GET(request) {
  if (!authorized(request, process.env.CRON_SECRET)) return new Response(null, { status: 401 });
  return run();
}

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export async function POST(request) {
  if (process.env.STAGING_JOBS !== "1" || !authorized(request, process.env.STAGING_COLLECTION_TOKEN))
    return new Response(null, { status: 401 });
  const { accountId, ids } = await readJson(request).catch(() => null) || {};
  if (typeof accountId !== "string" || !uuid.test(accountId) || !Array.isArray(ids) || !ids.length || ids.length > 500 ||
      !ids.every(id => typeof id === "string" && uuid.test(id)))
    return new Response(null, { status: 400 });
  return run({ accountId, ids });
}

async function run(target) {
  try {
    const count = await collectDue(target);
    return Response.json(
      { count },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json({ error: "COLLECTION_FAILED" }, { status: 503 });
  }
}
