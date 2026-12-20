import { createHash } from "node:crypto";
import { privateLimit, privateUsage } from "./storage.js";
import { privateFeedFilter } from "./private-secrets.js";
// Keep responses under the platform limit, even for libraries with rich markup.
// The cursor is a sort position only. Every page checks current memberships.
const maxBytes = 4_000_000;
export async function libraryFeeds(client, accountId) {
  const result = await client.query(
    `WITH active AS MATERIALIZED (SELECT public.active_feed_ids($1) AS id)
     SELECT 'public' AS kind,m.feed_id,m.display_title,m.folder_id,f.title AS source_title,
            f.normalized_url AS source_url,false AS storage_blocked,
            j.available_at <= now() AS pending, f.checked_at IS NULL AS initial,
            f.last_error_code IS NOT NULL AS failed, m.feed_id NOT IN (SELECT id FROM active) AS paused
       FROM public_feed_memberships m JOIN public_feeds f ON f.id=m.feed_id
       LEFT JOIN public_feed_jobs j ON j.feed_id=f.id
       WHERE m.account_id=$1 AND m.removed_at IS NULL
     UNION ALL
     SELECT 'private',p.id,p.display_title,p.folder_id,p.source_title,NULL,
            p.last_error_code = 'STORAGE_LIMIT', j.available_at <= now(),
            p.checked_at IS NULL, p.last_error_code IS NOT NULL, p.id NOT IN (SELECT id FROM active)
       FROM private_feeds p LEFT JOIN private_feed_jobs j ON j.account_id=p.account_id AND j.feed_id=p.id
       WHERE p.account_id=$1 AND p.removed_at IS NULL AND ${privateFeedFilter()}`,
    [accountId],
  );
  return result.rows.map((row) =>
    row.paused
      ? { ...row, pending: false, initial: false, failed: false }
      : row,
  );
}

async function libraryMetadata(client, accountId) {
  const page = { accountId, feeds: await libraryFeeds(client, accountId) };
  if (page.feeds.some((f) => f.kind === "private"))
    page.storage = {
      used: await privateUsage(client, accountId),
      limit: privateLimit,
    };
  page.folders = (
    await client.query(
      "SELECT id,name,sort_order FROM folders WHERE account_id=$1 ORDER BY sort_order,name",
      [accountId],
    )
  ).rows;
  page.sidebarOrder =
    (
      await client.query(
        "SELECT settings->'sidebarOrder' AS positions FROM account_settings WHERE account_id=$1",
        [accountId],
      )
    ).rows[0]?.positions || [];
  return page;
}

// Compute opaque cache validators inside PostgreSQL, without transferring
// articles or loading their large text fields. xmin and ctid identify an
// article and state row versions (including same-ID rewrites). Never order or
// resume by these physical fields. A table rewrite can cause a harmless miss.
// Keep the visible set aligned with entryWindow, including ALL older stars.
// Member IDs come only from the authorized metadata in this same snapshot.
export async function libraryManifest(client, accountId) {
  const page = await libraryMetadata(client, accountId);
  const versions = {}, counts = {};
  for (const kind of ["public", "private"]) {
    const members = page.feeds.filter(f => f.kind === kind);
    if (!members.length) continue;
    const tenant = kind === "private" ? "AND e.account_id=$1" : "";
    const { rows } = await client.query(
      `SELECT m.id, revision.items, encode(sha256(convert_to(
          concat('v1:${kind}:',$1::uuid,':',m.id,':',m.paused,':',member.revision,':',revision.data),
          'UTF8')), 'hex') AS version
       FROM unnest($2::uuid[], $3::boolean[]) AS m(id,paused)
       JOIN ${kind === "public" ? "public_feed_memberships" : "private_feeds"} member
         ON member.account_id=$1 AND member.${kind === "public" ? "feed_id" : "id"}=m.id
           AND member.removed_at IS NULL
       CROSS JOIN LATERAL (
         SELECT count(*)::int AS items, string_agg(concat(v.item_id,':',v.tx,':',v.loc,':',s.xmin,':',s.ctid,':',
             COALESCE(s.is_read,false),':',COALESCE(s.is_starred,false)), ',' ORDER BY v.item_id) AS data
         FROM (
           (SELECT e.item_id,e.xmin::text AS tx,e.ctid::text AS loc
            FROM ${kind}_entries e WHERE e.feed_id=m.id ${tenant}
              ${kind === "public" ? "AND NOT m.paused" : ""}
            ORDER BY e.first_seen_at DESC,e.item_id LIMIT 100)
           UNION
           SELECT e.item_id,e.xmin::text,e.ctid::text
           FROM ${kind}_entry_state saved JOIN ${kind}_entries e
             ON e.feed_id=saved.feed_id AND e.item_id=saved.item_id ${tenant}
           WHERE saved.account_id=$1 AND saved.feed_id=m.id AND saved.is_starred
         ) v LEFT JOIN ${kind}_entry_state s
            ON s.account_id=$1 AND s.feed_id=m.id AND s.item_id=v.item_id
       ) revision`,
      [accountId, members.map(f => f.feed_id), members.map(f => f.paused)]);
    for (const row of rows) {
      versions[row.id] = row.version;
      counts[row.id] = row.items;
    }
  }
  return { ...page, sync: 1, versions, counts };
}

// Run inside the same repeatable-read transaction as libraryManifest. Small
// snapshots avoid the index + page + closing index round trips. A few dense
// feeds still benefit from selective updates, even if they fit in one page.
export async function compactLibrary(client, manifest, known) {
  const { versions, counts, feeds, ...metadata } = manifest;
  const sizes = feeds.map(f => counts[f.feed_id]);
  const total = sizes.reduce((sum, count) => sum + count, 0);
  if (total > Math.min(500, Math.max(100, 2 * feeds.length))) return manifest;

  // Feed row order and object insertion order from SQL are incidental.
  // Keep explicit sidebar order and all account/plan/visibility inputs.
  // Bump the namespace if the article projection changes.
  const rows = feeds.map((f, i) => [f, sizes[i], versions[f.feed_id]]);
  rows.sort(([a], [b]) => a.feed_id.localeCompare(b.feed_id));
  const stamp = createHash("sha256")
    .update(JSON.stringify(["compact-v1", metadata, rows]))
    .digest("hex");
  const { accountId } = manifest;
  if (known === stamp) return { sync: 1, accountId, unchanged: true, stamp };
  // Remember a failed size probe for this exact projection. This marker
  // can only request the normal index, never authorize cache reuse.
  const oversized = createHash("sha256").update("paged:" + stamp).digest("hex");
  const paged = { ...manifest, oversized };
  if (known === oversized) return paged;

  const snapshot = {
    ...metadata, compact: true, stamp, sizes,
    feeds: feeds.map(feed => ({ ...feed, items: [] })),
  };
  const limit = 64 * 1024 + 640 * feeds.length;
  const budget = limit - Buffer.byteLength(JSON.stringify(snapshot));
  if (budget < 0) return paged;
  if (!total) return snapshot;

  // The manifest has already bounded the visible set to <=500 rows. Reuse
  // the scoped projection and its SQL overflow sentinel in a single query.
  const items = new Map(snapshot.feeds.map(f => [f.feed_id, f.items]));
  const entries = await entryWindow(client, accountId,
    "00000000-0000-0000-0000-000000000000", "", [...items.keys()], budget);
  for (const { overflow, feed_id, ...item } of entries) {
    if (overflow || !items.has(feed_id)) return paged;
    items.get(feed_id).push(item);
  }
  // Include escaped strings and JSON framing in the final wire budget.
  if (snapshot.feeds.some((f, i) => f.items.length !== sizes[i]) ||
      Buffer.byteLength(JSON.stringify(snapshot)) > limit) return paged;
  return snapshot;
}

export async function libraryPage(client, accountId, cursor, requested) {
  const first = !cursor;
  const [feedId, itemId] = cursor
    ? cursor.split(".")
    : ["00000000-0000-0000-0000-000000000000", ""];
  const page = { accountId, entries: [] };
  if (requested) page.partial = true;
  else if (first) Object.assign(page, await libraryMetadata(client, accountId));
  // Enumerate only cheap membership keys. Explicitly bound the expensive
  // lateral probes even if Postgres chooses a sort above the UNION. Fetch
  // more windows for sparse feeds until we have a full page plus lookahead.
  // Requested IDs only narrow the existing tenant-scoped membership probes.
  const ids = requested
    ? requested.filter(id => id >= feedId).sort()
    : first
    ? page.feeds.map((f) => f.feed_id).sort()
    : (
        await client.query(
          `SELECT feed_id FROM public_feed_memberships
          WHERE account_id=$1 AND removed_at IS NULL AND feed_id >= $2
         UNION ALL
         SELECT id FROM private_feeds
          WHERE account_id=$1 AND removed_at IS NULL AND id >= $2 AND ${privateFeedFilter()}
         ORDER BY feed_id`,
          [accountId, feedId],
        )
      ).rows.map((f) => f.feed_id);
  let size = Buffer.byteLength(JSON.stringify(page)) + 200;
  for (let start = 0; start < ids.length;) {
    const window = ids.slice(start, start + (start === 0 ? 8 : 32));
    const rows = await entryWindow(
      client,
      accountId,
      feedId,
      itemId,
      window,
      Math.max(0, maxBytes - size),
    );
    for (const { overflow, ...row } of rows) {
      size += Buffer.byteLength(JSON.stringify(row)) + 1;
      if (overflow || size > maxBytes || page.entries.length === 500) {
        const last = page.entries.at(-1);
        if (!last) throw Error("ENTRY_TOO_LARGE");
        page.next = last.feed_id + "." + last.id;
        return page;
      }
      page.entries.push(row);
    }
    start += window.length;
  }
  return page;
}

// Avoid transferring 501 full-size articles to return only a handful. The
// database sends a sentinel for the first row over its raw payload budget.
// JS still verifies actual serialized bytes (including escaping and metadata).
async function entryWindow(client, accountId, feedId, itemId, ids, budget) {
  return (
    await client.query(
      `
    WITH page AS (
      SELECT m.feed_id,e.item_id,'public' AS kind
      FROM public_feed_memberships m
      CROSS JOIN LATERAL (
        (SELECT item_id FROM public_entries WHERE feed_id=m.feed_id
          AND m.feed_id IN (SELECT public.active_feed_ids($1))
          ORDER BY first_seen_at DESC,item_id LIMIT 100)
        UNION
        (SELECT s.item_id FROM public_entry_state s JOIN public_entries a USING(feed_id,item_id)
        WHERE s.account_id=$1 AND s.feed_id=m.feed_id AND s.is_starred
          AND s.item_id > CASE WHEN m.feed_id=$2 THEN $3 ELSE '' END
        ORDER BY s.item_id LIMIT 501)
      ) e WHERE m.account_id=$1 AND m.removed_at IS NULL AND m.feed_id=ANY($4::uuid[])
          AND (m.feed_id,e.item_id)>($2::uuid,$3::text)
      UNION ALL
      SELECT p.id,e.item_id,'private'
      FROM private_feeds p
      CROSS JOIN LATERAL (
        (SELECT item_id FROM private_entries WHERE account_id=$1 AND feed_id=p.id ORDER BY first_seen_at DESC,item_id LIMIT 100)
        UNION
        (SELECT s.item_id FROM private_entry_state s JOIN private_entries a USING(account_id,feed_id,item_id)
        WHERE s.account_id=$1 AND s.feed_id=p.id AND s.is_starred
          AND s.item_id > CASE WHEN p.id=$2 THEN $3 ELSE '' END
        ORDER BY s.item_id LIMIT 501)
      ) e WHERE p.account_id=$1 AND p.removed_at IS NULL AND ${privateFeedFilter()} AND p.id=ANY($4::uuid[])
          AND (p.id,e.item_id)>($2::uuid,$3::text)
      ORDER BY feed_id,item_id LIMIT 501
    ), details AS (
    ${["public", "private"]
      .map(
        (kind) => `
      SELECT p.feed_id,p.item_id AS id,
        CASE WHEN octet_length(e.link)<=8192 THEN e.link ELSE '' END AS link,
        left(e.title,1000) AS title,e.published_at AS "publishedAt",left(e.body,64000) AS body,
        CASE WHEN length(e.markup)<=256000 THEN e.markup ELSE '' END AS markup,
        CASE WHEN octet_length(e.images::text)<=262144 THEN e.images ELSE '[]'::jsonb END AS images,
        COALESCE(s.is_read,false) AS read, COALESCE(s.is_starred,false) AS starred
      FROM page p JOIN ${kind}_entries e ON e.feed_id=p.feed_id AND e.item_id=p.item_id
        ${kind === "private" ? "AND e.account_id=$1" : ""}
      LEFT JOIN ${kind}_entry_state s ON s.account_id=$1 AND s.feed_id=p.feed_id AND s.item_id=p.item_id
      WHERE p.kind='${kind}'`,
      )
      .join(" UNION ALL ")}
    ), measured AS (
      SELECT *, sum(octet_length(title)+octet_length(link)+octet_length(body)
               +octet_length(markup)+octet_length(images::text))
        OVER (ORDER BY feed_id,id ROWS UNBOUNDED PRECEDING) AS bytes
      FROM details
    )
    SELECT feed_id,id,bytes>$5 AS overflow,read,starred,"publishedAt",
           CASE WHEN bytes<=$5 THEN title END AS title,
           CASE WHEN bytes<=$5 THEN link END AS link,
           CASE WHEN bytes<=$5 THEN body END AS body,
           CASE WHEN bytes<=$5 THEN markup END AS markup,
           CASE WHEN bytes<=$5 THEN images END AS images
    FROM measured ORDER BY feed_id,id`,
      [accountId, feedId, itemId, ids, budget],
    )
  ).rows;
}
