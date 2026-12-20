import { after } from "next/server.js";
import { collectDue } from "../../worker/collect.js";

// Call only after the queue transaction commits. A failed dispatch leaves
// the jobs available to the regular worker without failing the subscription.
export function scheduleCollection(accountId, ids) {
  if (!ids.length) return;
  const target = { accountId, ids: [...new Set(ids)] };
  after(async () => {
    try {
      if (process.env.VERCEL_ENV === "preview") {
        const token = process.env.STAGING_COLLECTION_TOKEN;
        if (!token) return;
        const response = await fetch("https://rssfitness-staging-jobs.vercel.app/api/cron/collect", {
          method: "POST",
          headers: { authorization: "Bearer " + token, "content-type": "application/json" },
          body: JSON.stringify(target),
          redirect: "error",
          signal: AbortSignal.timeout(90000),
        });
        if (!response.ok) console.warn("Collection dispatch rejected", response.status);
      } else if (process.env.DATABASE_URL_WORKER) {
        await collectDue(target);
      }
    } catch {
      console.warn("Immediate collection failed. Scheduled worker will retry.");
    }
  });
}
