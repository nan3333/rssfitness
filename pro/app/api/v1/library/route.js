import { tiers } from "../../../../lib/plans.js";
import { privateFeedFilter } from "../../../../lib/server/private-secrets.js";
import { compactLibrary, libraryFeeds, libraryManifest, libraryPage } from "../../../../lib/server/library.js";
import { readLibrary } from "../../../../../src/library.js";
import { HttpError, requireAccount } from "../../../../lib/server/auth.js";
import { transaction } from "../../../../lib/server/db.js";
import { errorResponse, json, readJson } from "../../../../lib/server/http.js";

export async function GET(request) {
  try {
    const { accountId, feedLimit } = await requireAccount(request, { entitlement: true });
    const params = new URL(request.url).searchParams;
    const compact = params.has("compact");
    const known = params.get("known");
    if ((compact && (!params.has("sync") || params.get("compact") !== "1" ||
          params.getAll("compact").length !== 1)) ||
        (known !== null && (!compact || params.getAll("known").length !== 1 || !/^[0-9a-f]{64}$/.test(known))))
      return json({ error: "INVALID_SYNC" }, 400);
    if ((params.has("sync") || params.has("feeds")) &&
        (params.has("pending") || params.getAll("cursor").length !== 1))
      return json({ error: "INVALID_SYNC" }, 400);
    if (params.has("pending")) {
      const feeds = await transaction(client => libraryFeeds(client, accountId), { accountId });
      return json({ pending: feeds.filter(f => f.pending).map(f => f.feed_id) });
    }
    const cursor = params.get("cursor");
    if (
      cursor !== null &&
      cursor !== "start" &&
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.[a-f0-9]{64}$/.test(
        cursor,
      )
    )
      return json({ error: "INVALID_CURSOR" }, 400);
    if (params.has("sync")) {
      if (params.get("sync") !== "1" || params.getAll("sync").length !== 1 ||
          cursor !== "start" || params.has("feeds"))
        return json({ error: "INVALID_SYNC" }, 400);
      const manifest = await transaction(async client => {
        // Pin the snapshot before setting the RLS context. A removal or
        // downgrade must not split the metadata and entry validators.
        await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
        await client.query("SELECT set_config('app.account_id',$1,true)", [accountId]);
        const index = { ...await libraryManifest(client, accountId), feedLimit };
        return compact ? compactLibrary(client, index, known) : index;
      });
      return json(manifest);
    }
    const requested = params.get("feeds")?.split(",");
    if (requested && (params.getAll("feeds").length !== 1 ||
        requested.length > 40 || new Set(requested).size !== requested.length ||
        !requested.every(id => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id))))
      return json({ error: "INVALID_FEEDS" }, 400);
    const getPage = async (position) => {
      const page = await transaction(
        (client) =>
          libraryPage(
            client,
            accountId,
            position === "start" ? null : position,
            requested,
          ),
        { accountId },
      );
      if (position === "start" && !requested) page.feedLimit = feedLimit;
      return page;
    };
    if (cursor !== null) return json(await getPage(cursor));
    // Legacy clients expect a complete snapshot. Never silently truncate it.
    let bytes = 0;
    const snapshot = await readLibrary(async (position) => {
      const page = await getPage(position);
      bytes += Buffer.byteLength(JSON.stringify(page));
      if (bytes > 4_000_000)
        throw new HttpError(413, "Update the extension to sync this library.");
      return page;
    });
    return json(snapshot);
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(request) {
  try {
    const { accountId } = await requireAccount(request, { entitlement: true });
    const { layout } = (await readJson(request, 512000)) || {};
    if (
      !Array.isArray(layout) ||
      !layout.length ||
      layout.length > tiers.plus.feedLimit ||
      !layout.every(
        (row) =>
          row &&
          ["private", "public"].includes(row.kind) &&
          typeof row.id === "string" &&
          /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(row.id) &&
          (row.folder === undefined ||
            (typeof row.previous === "string" &&
              typeof row.folder === "string" &&
              row.folder.length <= 100 &&
              row.folder === row.folder.trim())),
      ) ||
      new Set(layout.map((row) => row.id)).size !== layout.length
    )
      return json({ error: "Invalid subscription order." }, 400);
    await transaction(
      async (client) => {
        await client.query("SELECT id FROM accounts WHERE id=$1 FOR UPDATE", [
          accountId,
        ]);
        const current = await client.query(
          `SELECT x.id, x.kind, COALESCE(f.name,'') AS folder FROM (
          SELECT feed_id AS id, folder_id, 'public' AS kind FROM public_feed_memberships
            WHERE account_id=$1 AND removed_at IS NULL
          UNION ALL
          SELECT id, folder_id, 'private' FROM private_feeds WHERE account_id=$1 AND removed_at IS NULL AND ${privateFeedFilter()}
        ) x LEFT JOIN folders f ON f.account_id=$1 AND f.id=x.folder_id`,
          [accountId],
        );
        const members = new Map(
          current.rows.map((row) => [row.kind + row.id, row.folder]),
        );
        const conflict = () =>
          new HttpError(409, "Subscriptions changed. Refresh and try again.");
        if (members.size !== layout.length) throw conflict();
        const folders = new Map([["", null]]);
        for (const row of layout) {
          const previous = members.get(row.kind + row.id);
          if (previous === undefined) throw conflict();
          if (row.folder === undefined) continue;
          if (row.previous !== previous) throw conflict();
          if (!folders.has(row.folder)) {
            const result = await client.query(
              `INSERT INTO folders(account_id,name) VALUES ($1,$2)
             ON CONFLICT(account_id,name) DO UPDATE SET name=EXCLUDED.name RETURNING id`,
              [accountId, row.folder],
            );
            folders.set(row.folder, result.rows[0].id);
          }
          const target =
            row.kind === "private"
              ? "private_feeds"
              : "public_feed_memberships";
          const key = row.kind === "private" ? "id" : "feed_id";
          const result = await client.query(
            `UPDATE ${target} SET folder_id=$3 WHERE account_id=$1 AND ${key}=$2 AND removed_at IS NULL`,
            [accountId, row.id, folders.get(row.folder)],
          );
          if (!result.rowCount) throw conflict();
        }
        await client.query(
          `INSERT INTO account_settings(account_id, settings) VALUES ($1,$2::jsonb)
         ON CONFLICT(account_id) DO UPDATE SET settings=account_settings.settings || EXCLUDED.settings, updated_at=now()`,
          [
            accountId,
            JSON.stringify({ sidebarOrder: layout.map((row) => row.id) }),
          ],
        );
      },
      { accountId },
    );
    return json({ ok: true });
  } catch (error) {
    return errorResponse(error);
  }
}
