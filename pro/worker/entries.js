// Never truncate URLs into different destinations. Match the reader's
// enclosure size and thumbnail count even for non-parser callers.
function fitsUrl(value) {
  return typeof value === "string" && Buffer.byteLength(value) <= 8192;
}

// Deduplicate IDs before a multi-row upsert. No rewrites for unchanged stories.
export async function saveEntries(
  client,
  accountId,
  feedId,
  items,
  privateFeed,
) {
  const table = privateFeed ? "private_entries" : "public_entries";
  const rows = new Map();
  const received = Date.now();
  for (const [position, item] of items.slice(0, 1000).entries()) {
    if (!/^[a-f0-9]{64}$/i.test(item.id) || typeof item.title !== "string")
      continue;
    const date = new Date(item.date ?? NaN);
    rows.set(item.id, {
      item_id: item.id,
      link: fitsUrl(item.link) ? item.link : "",
      title: item.title.slice(0, 1000),
      published_at: Number.isFinite(date.getTime()) ? date.toISOString() : null,
      fallback_at: new Date(received - position).toISOString(),
      body: (item.body || "").slice(0, 64000),
      markup: (item.markup || "").slice(0, 256000),
      images: Array.isArray(item.images)
        ? item.images.filter(fitsUrl).slice(0, 30)
        : [],
    });
  }
  const entries = [...rows.values()];
  const tenant = privateFeed ? "account_id, " : "";
  for (let i = 0; i < entries.length; i += 50) {
    const values = [feedId, JSON.stringify(entries.slice(i, i + 50))];
    if (privateFeed) values.push(accountId);
    // Only an undated article needs a lookup. Reuse its existing date in
    // both the comparison and the write, even if the publisher edits it.
    await client.query(
      `INSERT INTO ${table} AS old (${tenant}feed_id,item_id,link,title,published_at,body,markup,images)
       SELECT ${privateFeed ? "$3, " : ""}$1,item_id,link,title,
         COALESCE(x.published_at,(SELECT e.published_at FROM ${table} e
           WHERE e.feed_id=$1 AND e.item_id=x.item_id ${privateFeed ? "AND e.account_id=$3" : ""}),x.fallback_at),
         body,markup,images
       FROM jsonb_to_recordset($2::jsonb) AS x(item_id text,link text,title text,published_at timestamptz,
         fallback_at timestamptz,body text,markup text,images jsonb)
       ON CONFLICT (${tenant}feed_id,item_id) DO UPDATE SET
        link=EXCLUDED.link,title=EXCLUDED.title,published_at=COALESCE(EXCLUDED.published_at,old.published_at),
        body=EXCLUDED.body,markup=EXCLUDED.markup,images=EXCLUDED.images
       WHERE (old.link,old.title,old.published_at,old.body,old.markup,old.images)
       IS DISTINCT FROM (EXCLUDED.link,EXCLUDED.title,EXCLUDED.published_at,EXCLUDED.body,EXCLUDED.markup,EXCLUDED.images)`,
      values,
    );
  }
}
