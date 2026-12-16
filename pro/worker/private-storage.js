import {
  lockStorage,
  privateLimit,
  privateUsage,
} from "../lib/server/storage.js";
import { saveEntries } from "./entries.js";

async function expire(client, accountId, feedId) {
  await client.query(
    `DELETE FROM private_entries e WHERE e.account_id = $1 AND e.feed_id = $2
     AND (
       e.first_seen_at < now() - interval '60 days' OR
       (e.first_seen_at < now() - interval '14 days' AND EXISTS (
         SELECT 1 FROM private_entry_state s WHERE s.account_id=e.account_id
           AND s.feed_id=e.feed_id AND s.item_id=e.item_id AND s.is_read
           AND s.updated_at < now() - interval '14 days'
       ))
     )
     AND NOT EXISTS (SELECT 1 FROM private_entry_state s
       WHERE s.account_id = e.account_id AND s.feed_id = e.feed_id
         AND s.item_id = e.item_id AND s.is_starred)`,
    [accountId, feedId],
  );
  await client.query(
    `DELETE FROM private_entry_state s WHERE s.account_id = $1 AND s.feed_id = $2
     AND NOT s.is_starred AND s.updated_at < now() - interval '60 days'
       AND NOT EXISTS (SELECT 1 FROM private_entries e WHERE e.account_id = s.account_id
       AND e.feed_id = s.feed_id AND e.item_id = s.item_id)`,
    [accountId, feedId],
  );
}

// Keep existing content and retry without validators if a whole update won't fit.
// Age cleanup must still commit so a full library can recover automatically.
export async function storePrivateBatch(client, accountId, feedId, items) {
  await lockStorage(client, accountId);
  if (items.length) {
    await client.query("SAVEPOINT private_batch");
    await saveEntries(client, accountId, feedId, items, true);
  }
  await expire(client, accountId, feedId);
  const fits = (await privateUsage(client, accountId)) <= privateLimit;
  if (items.length) {
    if (!fits) {
      await client.query("ROLLBACK TO SAVEPOINT private_batch");
      await expire(client, accountId, feedId);
    }
    await client.query("RELEASE SAVEPOINT private_batch");
  }
  return fits;
}
