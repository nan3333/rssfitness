import { lockState } from "../../../../lib/server/state-locks.js";
import { privateFeedFilter } from "../../../../lib/server/private-secrets.js";
import { HttpError, requireDeviceAccount } from "../../../../lib/server/auth.js";
import { transaction } from "../../../../lib/server/db.js";
import { errorResponse, json, readJson } from "../../../../lib/server/http.js";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function validate(op) {
  return op && typeof op.id === "string" && uuid.test(op.id) && Number.isSafeInteger(op.sequence) && op.sequence > 0 &&
    ["public", "private"].includes(op.feedKind) && typeof op.feedId === "string" && uuid.test(op.feedId) &&
    typeof op.itemId === "string" && op.itemId.length > 0 && op.itemId.length <= 512 &&
    ["read", "star"].includes(op.field) && typeof op.value === "boolean";
}

export async function POST(request) {
  try {
    const identity = await requireDeviceAccount(request, { entitlement: true });
    const body = await readJson(request, 512_000);
    if (!Array.isArray(body?.operations) || body.operations.length < 1 || body.operations.length > 100 || !body.operations.every(validate))
      return json({ error: "INVALID_OPERATIONS" }, 400);

    const result = await transaction(async (client) => {
      await lockState(client, identity.accountId, {
        privateFeed: body.operations.some(op => op.feedKind === "private"),
        publicIds: body.operations.filter(op => op.feedKind === "public").map(op => op.feedId),
      });
      const device = await client.query(
        "SELECT last_device_sequence FROM devices WHERE account_id = $1 AND id = $2 AND revoked_at IS NULL FOR UPDATE",
        [identity.accountId, identity.deviceId],
      );
      if (!device.rows[0]) throw new HttpError(401, "DEVICE_SESSION_INVALID");
      let expectedSequence = Number(device.rows[0].last_device_sequence) + 1;
      const changes = [];
      for (const op of body.operations) {
        const duplicate = await client.query(
          `SELECT account_sequence, device_sequence, operation->>'kind' AS kind FROM sync_operations
           WHERE account_id = $1 AND device_id = $2 AND operation_id = $3`,
          [identity.accountId, identity.deviceId, op.id],
        );
        if (duplicate.rows[0]) {
          const prior = duplicate.rows[0];
          if (Number(prior.device_sequence) !== op.sequence)
            throw new HttpError(409, "DEVICE_SEQUENCE_MISMATCH");
          changes.push({ id: op.id, cursor: prior.account_sequence, duplicate: true,
            ...(prior.kind === "article_unavailable" && { conflict: "ARTICLE_NOT_IN_LIBRARY" }) });
          continue;
        }
        if (op.sequence !== expectedSequence)
          throw new HttpError(409, "DEVICE_SEQUENCE_MISMATCH");

        const membership = op.feedKind === "public"
          ? await client.query(
              `SELECT 1 FROM public_feed_memberships m
               JOIN public_entries e ON e.feed_id = m.feed_id
               WHERE m.account_id = $1 AND m.feed_id = $2 AND m.removed_at IS NULL AND e.item_id = $3`,
              [identity.accountId, op.feedId, op.itemId],
            )
          : await client.query(
              `SELECT 1 FROM private_feeds f
               JOIN private_entries e ON e.account_id = f.account_id AND e.feed_id = f.id
               WHERE f.account_id = $1 AND f.id = $2 AND f.removed_at IS NULL AND ${privateFeedFilter()} AND e.item_id = $3`,
              [identity.accountId, op.feedId, op.itemId],
            );
        // A missing article is terminal for this edit. Consume its sequence
        // exactly once, without storing the removed article or requested state.
        const operation = membership.rowCount ? {
          kind: "set_entry_state", feedKind: op.feedKind, feedId: op.feedId.toLowerCase(),
          itemId: op.itemId, field: op.field, value: op.value,
        } : { kind: "article_unavailable" };
        const accepted = await client.query(
          `INSERT INTO sync_operations
             (account_id, device_id, operation_id, device_sequence, operation)
           VALUES ($1, $2, $3, $4, $5::jsonb)
           RETURNING account_sequence`,
          [identity.accountId, identity.deviceId, op.id, op.sequence, JSON.stringify(operation)],
        );
        const cursor = accepted.rows[0].account_sequence;
        if (!membership.rowCount) {
          changes.push({ id: op.id, cursor, duplicate: false, conflict: "ARTICLE_NOT_IN_LIBRARY" });
          expectedSequence++;
          continue;
        }
        const table = op.feedKind === "public" ? "public_entry_state" : "private_entry_state";
        const field = op.field === "read" ? "is_read" : "is_starred";
        const revision = op.field === "read" ? "read_revision" : "star_revision";
        await client.query(
          `INSERT INTO ${table} (account_id, feed_id, item_id, ${field}, ${revision})
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (account_id, feed_id, item_id) DO UPDATE
           SET ${field} = EXCLUDED.${field}, ${revision} = EXCLUDED.${revision}, updated_at = now()`,
          [identity.accountId, op.feedId, op.itemId, op.value, cursor],
        );
        changes.push({ id: op.id, cursor, duplicate: false });
        expectedSequence++;
      }
      const lastSequence = expectedSequence - 1;
      if (lastSequence > Number(device.rows[0].last_device_sequence))
        await client.query(
          "UPDATE devices SET last_device_sequence = $3, last_seen_at = now() WHERE account_id = $1 AND id = $2",
          [identity.accountId, identity.deviceId, lastSequence],
        );
      return { changes, lastDeviceSequence: lastSequence };
    }, { accountId: identity.accountId });
    return json(result);
  } catch (error) {
    return errorResponse(error);
  }
}
