import { feedCapacity } from "../../../../../lib/server/membership.js";
import { scheduleCollection } from "../../../../../lib/server/collection.js";
import { lockStorage, privateLimit, privateUsage } from "../../../../../lib/server/storage.js";
import { randomUUID } from "node:crypto";
import { requireAccount } from "../../../../../lib/server/auth.js";
import { transaction } from "../../../../../lib/server/db.js";
import { encryptPrivateValues } from "../../../../../lib/server/private-secrets.js";
import { assertPublicFeedDestination, validatePrivateFeedUrl } from "../../../../../lib/server/safe-feed-fetch.js";
import { errorResponse, json, readJson } from "../../../../../lib/server/http.js";

import { validateFeedAuth } from "../../../../../lib/server/feed-auth.js";
import { cleanPrivateArchive, enrollmentKeys, privateContentFilter } from "../../../../../lib/server/private-content.js";
import { privateFeedFilter } from "../../../../../lib/server/private-secrets.js";

export async function POST(request) {
  try {
    const { accountId } = await requireAccount(request, { entitlement: true });
    const body = await readJson(request, 80_000);
    if (body?.expectedAccountId !== undefined && body.expectedAccountId !== accountId)
      return json({ error: "ACCOUNT_CHANGED" }, 409);
    if (typeof body?.url !== "string" || body.url.length > 4096)
      return json({ error: "INVALID_FEED_URL" }, 400);
    const url = validatePrivateFeedUrl(body.url);
    if ("username" in body || "password" in body) throw Error("INVALID_FEED_AUTH");
    const auth = validateFeedAuth(body.auth);
    await assertPublicFeedDestination(url);
    const filter = privateContentFilter([url.href], auth);
    const title = typeof body.title === "string" ? filter.clean(body.title.trim()).slice(0, 200) : "";
    const folderName = typeof body.folder === "string" ? filter.clean(body.folder.trim()).slice(0, 100) : "";
    const keys = enrollmentKeys(accountId, url.href, auth);
    if (body.states !== undefined && (!Array.isArray(body.states) || body.states.length > 500 ||
        !body.states.every((state) => state && /^[a-f0-9]{64}$/i.test(state.itemId) &&
          typeof state.read === "boolean" && typeof state.starred === "boolean")))
      return json({ error: "INVALID_FEED_STATE" }, 400);
    const migrate = body.publicFeedId;
    if (migrate !== undefined && (typeof migrate !== "string" ||
        !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(migrate)))
      return json({error:"INVALID_FEED_ID"},400);
    const feedId = randomUUID();
    const encrypted = await encryptPrivateValues(accountId, feedId, url.href, auth);
    const result = await transaction(async (client) => {
      await client.query("SELECT id FROM accounts WHERE id = $1 FOR UPDATE", [accountId]);
      // Check before counting quota or migrating. A lost response must not
      // consume another slot, resurrect an old membership or repeat dispatch.
      const prior = await client.query(
        `SELECT id,display_title FROM private_feeds WHERE account_id=$1 AND removed_at IS NULL
         AND ${privateFeedFilter()} AND enrollment_key=ANY($2::bytea[]) ORDER BY created_at,id LIMIT 1`,
        [accountId, keys]);
      if (prior.rows.length) {
        if (migrate) {
          const active = await client.query(
            "SELECT 1 FROM public_feed_memberships WHERE account_id=$1 AND feed_id=$2 AND removed_at IS NULL",
            [accountId, migrate]);
          if (active.rowCount) throw Error("SUBSCRIPTION_CHANGED");
        }
        // A recovery file can contain more than one batch of old stars.
        // Retrying a batch must never reverse later edits on this device.
        if (body.expectedAccountId && body.states?.length)
          await client.query(
            `INSERT INTO private_entry_state (account_id,feed_id,item_id,is_read,is_starred)
             SELECT $1,$2,x."itemId",x.read,x.starred
             FROM jsonb_to_recordset($3::jsonb) AS x("itemId" text, read boolean, starred boolean)
             ON CONFLICT (account_id,feed_id,item_id) DO NOTHING`,
            [accountId, prior.rows[0].id, JSON.stringify(body.states)]);
        return { id: prior.rows[0].id, title: prior.rows[0].display_title || url.hostname,
          host: url.hostname, duplicate: true };
      }
      if (migrate) {
        await lockStorage(client, accountId);
        // Remove only this membership. Roll back if any private write fails.
        const removed = await client.query(
          `UPDATE public_feed_memberships m SET removed_at=now()
           WHERE m.account_id=$1 AND m.feed_id=$2 AND m.removed_at IS NULL`,[accountId,migrate]);
        if (!removed.rowCount) throw Error("SUBSCRIPTION_CHANGED");
      }
      const { remaining, privateCount } = await feedCapacity(client, accountId);
      if (!remaining) throw new Error("FEED_LIMIT_REACHED");
      if (privateCount >= 25) throw new Error("PRIVATE_FEED_LIMIT_REACHED");
      let folderId = null;
      if (folderName) {
        const folder = await client.query(
          `INSERT INTO folders (account_id, name) VALUES ($1, $2)
           ON CONFLICT (account_id, name) DO UPDATE SET name = EXCLUDED.name
           RETURNING id`,
          [accountId, folderName],
        );
        folderId = folder.rows[0].id;
      }
      await client.query(
        `INSERT INTO private_feeds
          (account_id, id, encrypted_url, encrypted_auth, wrapped_data_key,
           kms_key_id, display_title, folder_id, enrollment_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [accountId, feedId, encrypted.encryptedUrl, encrypted.encryptedAuth,
          encrypted.wrappedKey, encrypted.keyId, title, folderId, keys[0]],
      );
      await client.query(
        `INSERT INTO private_feed_jobs (account_id, feed_id) VALUES ($1, $2)
         ON CONFLICT (account_id, feed_id) DO UPDATE SET available_at = now(), lease_until = NULL`,
        [accountId, feedId],
      );
      await client.query(
        `INSERT INTO private_entry_state (account_id, feed_id, item_id, is_read, is_starred)
         SELECT $1, $2, x.item_id, x.is_read, x.is_starred
         FROM jsonb_to_recordset($3::jsonb) AS x(item_id text, is_read boolean, is_starred boolean)
         ON CONFLICT (account_id, feed_id, item_id) DO UPDATE SET
           is_read = private_entry_state.is_read AND EXCLUDED.is_read,
           is_starred = private_entry_state.is_starred OR EXCLUDED.is_starred,
           updated_at = now()`,
        [accountId, feedId, JSON.stringify((body.states || []).map((state) => ({
          item_id: state.itemId, is_read: state.read, is_starred: state.starred,
        })))],
      );
      if (migrate) {
        await client.query(
          `INSERT INTO private_entries(account_id,feed_id,item_id,link,title,published_at,first_seen_at,body,markup,images)
           SELECT $1,$2,item_id,link,title,published_at,first_seen_at,body,markup,images FROM public_entries WHERE feed_id=$3`,
          [accountId,feedId,migrate]);
        await cleanPrivateArchive(client, accountId, feedId, filter);
        if (await privateUsage(client, accountId) > privateLimit) throw Error("STORAGE_LIMIT");
        await client.query(
          `INSERT INTO private_entry_state(account_id,feed_id,item_id,is_read,is_starred)
           SELECT account_id,$2,item_id,is_read,is_starred FROM public_entry_state WHERE account_id=$1 AND feed_id=$3
           ON CONFLICT (account_id,feed_id,item_id) DO UPDATE SET
             is_starred=private_entry_state.is_starred OR EXCLUDED.is_starred,
             is_read=private_entry_state.is_read AND EXCLUDED.is_read`, [accountId,feedId,migrate]);
        await client.query("DELETE FROM public_entry_state WHERE account_id=$1 AND feed_id=$2", [accountId,migrate]);
        await client.query(
          `UPDATE account_settings SET settings=jsonb_set(settings,'{sidebarOrder}',
            replace((settings->'sidebarOrder')::text,$2,$3)::jsonb)
           WHERE account_id=$1 AND settings ? 'sidebarOrder'`,[accountId,migrate,feedId]);
      }
      return { id: feedId, title: title || url.hostname, host: url.hostname };
    }, { accountId });
    if (!result.duplicate) scheduleCollection(accountId, [feedId]);
    return json(result, result.duplicate ? 200 : 201);
  } catch (error) {
    if (error?.message === "STORAGE_LIMIT")
      return json({ error: "Moving this feed would exceed your 250 MB private feed limit. The original subscription is unchanged." }, 409);
    if (["INVALID_FEED_AUTH", "INVALID_FEED_URL", "HTTPS_FEED_REQUIRED"].includes(error?.message))
      return json({ error: error.message }, 400);
    if (error?.message === "SUBSCRIPTION_CHANGED" || error?.message === "FEED_LIMIT_REACHED" || error?.message === "PRIVATE_FEED_LIMIT_REACHED")
      return json({ error: error.message }, 409);
    return errorResponse(error);
  }
}
