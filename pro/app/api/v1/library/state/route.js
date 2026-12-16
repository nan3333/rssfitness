import { lockStorage } from "../../../../../lib/server/storage.js";
import { privateFeedFilter } from "../../../../../lib/server/private-secrets.js";
import {
  HttpError,
  requireClerkAccount,
} from "../../../../../lib/server/auth.js";
import { transaction } from "../../../../../lib/server/db.js";
import {
  errorResponse,
  json,
  readJson,
} from "../../../../../lib/server/http.js";

export async function POST(request) {
  try {
    const { accountId } = await requireClerkAccount({ entitlement: true });
    const body = await readJson(request, 96_000);
    const { feedKind, field, value } = body || {};
    // Keep support for older clients that submit one item at a time.
    const entries = body?.entries ?? [body];
    if (
      !["public", "private"].includes(feedKind) ||
      !["read", "star"].includes(field) ||
      typeof value !== "boolean" ||
      !Array.isArray(entries) ||
      !entries.length ||
      entries.length > 500 ||
      entries.some(
        (entry) =>
          !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(
            entry?.feedId,
          ) ||
          typeof entry.itemId !== "string" ||
          !entry.itemId ||
          entry.itemId.length > 512,
      )
    )
      throw new HttpError(400, "INVALID_ENTRY_STATE");

    const result = await transaction(
      async (client) => {
        await client.query("SELECT id FROM accounts WHERE id = $1 FOR UPDATE", [
          accountId,
        ]);
        if (feedKind === "private") await lockStorage(client, accountId);
        const deviceResult = await client.query(
          `SELECT id, last_device_sequence FROM devices
         WHERE account_id = $1 AND platform = 'web-reader' AND revoked_at IS NULL
         ORDER BY created_at LIMIT 1 FOR UPDATE`,
          [accountId],
        );
        const device =
          deviceResult.rows[0] ||
          (
            await client.query(
              `INSERT INTO devices (account_id, label, platform) VALUES ($1, 'RSS fitness web reader', 'web-reader')
         RETURNING id, last_device_sequence`,
              [accountId],
            )
          ).rows[0];

        const membership =
          feedKind === "public"
            ? "JOIN public_feed_memberships m ON m.feed_id = e.feed_id AND m.account_id = $1 AND m.removed_at IS NULL"
            : `JOIN private_feeds m ON m.id = e.feed_id AND e.account_id = m.account_id AND m.account_id = $1 AND m.removed_at IS NULL AND ${privateFeedFilter()}`;
        const column = field === "read" ? "is_read" : "is_starred";
        const revision = field === "read" ? "read_revision" : "star_revision";
        // Write each sync event and its matching state revision in one round trip.
        const applied = await client.query(
          `WITH requested AS (
           SELECT DISTINCT feed_id, item_id FROM unnest($3::uuid[], $4::text[]) AS r(feed_id, item_id)
         ), accepted AS (
           INSERT INTO sync_operations (account_id, device_id, operation_id, device_sequence, operation)
           SELECT $1, $2, gen_random_uuid(), $5::bigint + row_number() OVER (ORDER BY e.feed_id, e.item_id),
             jsonb_build_object('kind', 'set_entry_state', 'feedKind', $6::text, 'feedId', e.feed_id,
               'itemId', e.item_id, 'field', $7::text, 'value', $8::boolean)
           FROM requested r JOIN ${feedKind}_entries e USING (feed_id, item_id)
           ${membership}
           RETURNING account_sequence, operation
         )
         INSERT INTO ${feedKind}_entry_state (account_id, feed_id, item_id, ${column}, ${revision})
         SELECT $1, (operation->>'feedId')::uuid, operation->>'itemId', $8::boolean, account_sequence FROM accepted
         ON CONFLICT (account_id, feed_id, item_id) DO UPDATE SET
           ${column}=EXCLUDED.${column}, ${revision}=EXCLUDED.${revision}, updated_at=now()
         RETURNING ${revision} AS account_sequence`,
          [
            accountId,
            device.id,
            entries.map((e) => e.feedId),
            entries.map((e) => e.itemId),
            device.last_device_sequence,
            feedKind,
            field,
            value,
          ],
        );
        if (applied.rowCount !== entries.length)
          throw new HttpError(404, "ARTICLE_NOT_IN_LIBRARY");
        const sequence = Number(device.last_device_sequence) + applied.rowCount;
        await client.query(
          "UPDATE devices SET last_device_sequence=$3, last_seen_at=now() WHERE account_id=$1 AND id=$2",
          [accountId, device.id, sequence],
        );
        return {
          sequence: applied.rows.reduce(
            (max, row) =>
              BigInt(row.account_sequence) > BigInt(max)
                ? row.account_sequence
                : max,
            "0",
          ),
        };
      },
      { accountId },
    );
    return json(result);
  } catch (error) {
    return errorResponse(error);
  }
}
