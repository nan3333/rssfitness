import { timingSafeEqual } from "node:crypto";
import { collectBatch } from "../../../../worker/collect.js";
export const maxDuration = 240;
export const dynamic = "force-dynamic";

export async function GET(request) {
  const secret = process.env.CRON_SECRET;
  const actual = Buffer.from(request.headers.get("authorization") || "");
  const expected = Buffer.from("Bearer " + secret);
  if (
    !secret ||
    secret.length < 32 ||
    actual.length !== expected.length ||
    !timingSafeEqual(actual, expected)
  )
    return new Response(null, { status: 401 });
  try {
    let count = 0;
    const deadline = Date.now() + 45000;
    for (let batch = 0; batch < 10 && Date.now() < deadline; batch++) {
      const claimed = await collectBatch();
      count += claimed;
      if (!claimed) break;
    }
    return Response.json(
      { count },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json({ error: "COLLECTION_FAILED" }, { status: 503 });
  }
}
