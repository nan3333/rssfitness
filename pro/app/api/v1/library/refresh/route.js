import { privateFeedFilter } from "../../../../../lib/server/private-secrets.js";
import { scheduleCollection } from "../../../../../lib/server/collection.js";
import { requireClerkAccount } from "../../../../../lib/server/auth.js";
import { transaction } from "../../../../../lib/server/db.js";
import { errorResponse, json } from "../../../../../lib/server/http.js";

export async function POST() {
  try {
    const { accountId } = await requireClerkAccount({ entitlement: true });
    const result = await transaction(async (client) => {
      const limit=await client.query(
        `INSERT INTO account_settings(account_id,settings) VALUES ($1,jsonb_build_object('lastRefresh',now()))
         ON CONFLICT(account_id) DO UPDATE SET settings=account_settings.settings || EXCLUDED.settings
         WHERE COALESCE((account_settings.settings->>'lastRefresh')::timestamptz,'-infinity') < now()-interval '1 minute'`,[accountId]);
      if(!limit.rowCount) return null;
      const publicFeeds = await client.query(
        `INSERT INTO public_feed_jobs (feed_id, available_at, lease_until)
         SELECT feed_id, now(), NULL FROM public_feed_memberships
         WHERE account_id=$1 AND removed_at IS NULL
           AND feed_id IN (SELECT public.active_feed_ids($1))
         ON CONFLICT (feed_id) DO UPDATE SET available_at=LEAST(public_feed_jobs.available_at, now())
         WHERE public_feed_jobs.lease_until IS NULL OR public_feed_jobs.lease_until < now()
         RETURNING feed_id`, [accountId]);
      const privateFeeds = await client.query(
        `INSERT INTO private_feed_jobs (account_id, feed_id, available_at, lease_until)
         SELECT account_id, id, now(), NULL FROM private_feeds
         WHERE account_id=$1 AND removed_at IS NULL AND ${privateFeedFilter()}
           AND id IN (SELECT public.active_feed_ids($1))
         ON CONFLICT (account_id, feed_id) DO UPDATE SET available_at=LEAST(private_feed_jobs.available_at, now())
         WHERE private_feed_jobs.lease_until IS NULL OR private_feed_jobs.lease_until < now()
         RETURNING feed_id`, [accountId]);
      return [...publicFeeds.rows, ...privateFeeds.rows].map(row => row.feed_id);
    }, { accountId });
    if (!result) return json({ queued: 0, alreadyRequested: true });
    scheduleCollection(accountId, result);
    return json({ queued: result.length });
  } catch (error) { return errorResponse(error); }
}
