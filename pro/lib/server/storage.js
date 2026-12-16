import { privateFeedFilter } from "./private-secrets.js";

// Logical payload bytes, independent of TOAST compression and index overhead.
// The public catalog is shared. Charge only account-owned article content.
export const privateLimit = 250_000_000;

// Serialize private content writers before measuring the account total.
export async function lockStorage(client, accountId) {
  await client.query(
    "SELECT pg_advisory_xact_lock(43121, hashtext($1::text))",
    [accountId],
  );
}

export async function privateUsage(client, accountId) {
  const { rows } = await client.query(
    `SELECT COALESCE(sum(octet_length(e.item_id) + octet_length(e.link) +
       octet_length(e.title) + octet_length(e.body) + octet_length(e.markup) +
       octet_length(e.images::text)), 0) AS bytes
     FROM private_entries e JOIN private_feeds f ON f.account_id=e.account_id AND f.id=e.feed_id
     WHERE e.account_id=$1 AND ${privateFeedFilter()}`,
    [accountId],
  );
  return Number(rows[0].bytes);
}
