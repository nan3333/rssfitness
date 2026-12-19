import { createHmac } from "node:crypto";
import { feedKeyring } from "./private-secrets.js";

// Keep requests from older clients idempotent too. Scope the identifier to
// both the tenant and credentials. Look up old versions during key rotation.
export function enrollmentKeys(accountId, url, auth) {
  const ring = feedKeyring();
  const payload = JSON.stringify(["private-enrollment-v1", accountId, url, auth?.token ?? null]);
  const digest = id => createHmac("sha256", Buffer.from(ring.keys.get(id), "hex"))
    .update(payload).digest();
  return [ring.current, ...[...ring.keys.keys()].filter(id => id !== ring.current)].map(digest);
}

function decoded(text) {
  try { return decodeURIComponent(text); } catch { return text; }
}

// A private document is a dangerous base URL. Even a harmless fragment
// inherits the entire query. Drop affected fields, never splice strings into
// markup or a live URL, and keep the original opaque item ID for saved stars.
export function privateContentFilter(addresses, auth) {
  const secrets = new Set();
  const addressesOnly = new Set();
  function add(value, set = secrets) {
    if (!value) return;
    set.add(value);
    set.add(encodeURIComponent(value));
    set.add(value.replaceAll("&", "&amp;"));
  }
  if (auth) {
    add("Bearer " + auth.token);
    if (auth.token.length >= 8) add(auth.token);
  }
  for (const address of addresses) {
    const url = new URL(address);
    add(url.href, addressesOnly);
    add(decoded(url.href), addressesOnly);
    if (url.search) add(url.search);
    for (const [name, value] of url.searchParams) {
      add(name + "=" + value);
      if (value.length >= 8) add(value);
      else if (value && /auth|key|secret|token|signature/i.test(name))
        add("=" + value, addressesOnly);
    }
    for (const part of url.pathname.split("/")) {
      if (part.length >= 16) add(decoded(part));
    }
  }
  // A subscription may be at the site root or /rss. Never erase another
  // article just because its URL shares that prefix, or because ordinary
  // prose happens to contain a one-character credential.
  function containsAddress(text, address) {
    let at = text.indexOf(address);
    while (at !== -1) {
      const next = text[at + address.length];
      if (!next || /[\s"'<>#&),\]]/.test(next)) return true;
      at = text.indexOf(address, at + address.length);
    }
    return false;
  }
  function clean(value) {
    if (!value) return value;
    const plain = decoded(value.replaceAll("&amp;", "&"));
    if (value === auth?.token) return "";
    for (const address of addressesOnly)
      if (containsAddress(value, address) || containsAddress(plain, address)) return "";
    for (const secret of secrets)
      if (value.includes(secret) || plain.includes(secret)) return "";
    return value;
  }
  const item = entry => ({
    ...entry,
    link: clean(entry.link),
    title: clean(entry.title) || "Untitled",
    body: clean(entry.body),
    markup: clean(entry.markup),
    images: entry.images?.filter(image => typeof image === "string" && clean(image)) ?? [],
  });
  return { clean, item };
}

// Use inside a transaction with a locked subscription, also when copying an
// existing public archive into a private subscription. Bound each page.
export async function cleanPrivateArchive(client, accountId, feedId, filter) {
  let cursor = null;
  let changed = 0;
  for (;;) {
    const { rows } = await client.query(
      `SELECT item_id,link,title,body,markup,images FROM private_entries
        WHERE account_id=$1 AND feed_id=$2 AND ($3::text IS NULL OR item_id>$3)
        ORDER BY item_id LIMIT 25 FOR UPDATE`, [accountId, feedId, cursor]);
    for (const row of rows) {
      const clean = filter.item(row);
      if (JSON.stringify(clean) === JSON.stringify(row)) continue;
      await client.query(
        `UPDATE private_entries SET link=$4,title=$5,body=$6,markup=$7,images=$8
         WHERE account_id=$1 AND feed_id=$2 AND item_id=$3`,
        [accountId, feedId, row.item_id, clean.link, clean.title, clean.body, clean.markup, JSON.stringify(clean.images)]);
      changed++;
    }
    if (rows.length < 25) return changed;
    cursor = rows.at(-1).item_id;
  }
}
