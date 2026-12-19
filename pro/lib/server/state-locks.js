import { HttpError } from "./http.js";
import { lockStorage } from "./storage.js";

// All state writers and removals use account -> private storage -> catalog
// order. The account lock also orders publication of accepted sync cursors.
export async function lockState(client, accountId, { privateFeed = false, publicIds = [] } = {}) {
  const account = await client.query(
    "SELECT id FROM accounts WHERE id=$1 AND deleted_at IS NULL FOR UPDATE",
    [accountId],
  );
  if (!account.rowCount) throw new HttpError(401, "ACCOUNT_UNAVAILABLE");
  if (privateFeed) await lockStorage(client, accountId);
  // Pruning takes the conflicting NO KEY UPDATE lock. Validate articles
  // in a *later* statement so READ COMMITTED sees any just-finished prune.
  if (publicIds.length) {
    await client.query(
      `SELECT f.id FROM public_feeds f
       JOIN public_feed_memberships m ON m.feed_id=f.id
       WHERE m.account_id=$1 AND m.removed_at IS NULL AND f.id=ANY($2::uuid[])
       ORDER BY f.id FOR SHARE OF f`,
      [accountId, publicIds],
    );
  }
}
