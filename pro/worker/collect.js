import { workerTransaction } from "../lib/server/db.js";
import { decryptPrivateValues, privateFeedFilter, feedScope } from "../lib/server/private-secrets.js";
import { fetchAndParseFeed } from "../lib/server/safe-feed-fetch.js";

import { refreshMinutes } from "./schedule.js";

const codeWhitelist = new Set([
  "FEED_DESTINATION_BLOCKED", "FEED_TIMEOUT", "FEED_TOO_LARGE",
  "FEED_REDIRECT_LIMIT", "CROSS_ORIGIN_FEED_REDIRECT", "FEED_HTTP_ERROR",
  "COMPRESSED_FEED_UNSUPPORTED", "INVALID_FEED_URL", "HTTPS_FEED_REQUIRED",
  "FEED_DNS_FAILED", "FEED_CONNECTION_FAILED", "FEED_TLS_FAILED", "FEED_PARSE_FAILED",
]);
function errorCodes(error) {
  const codes = [];
  for (let cause = error; cause && codes.length < 5; cause = cause.cause) {
    if (typeof cause.code === "string" && /^[A-Z0-9_]{1,64}$/.test(cause.code)) codes.push(cause.code);
  }
  return codes;
}
const safeError = (error) => {
  if (codeWhitelist.has(error?.message)) return error.message;
  const codes = errorCodes(error);
  if (codes.some((code) => ["ENOTFOUND", "EAI_AGAIN", "ENODATA"].includes(code))) return "FEED_DNS_FAILED";
  if (codes.some((code) => ["ECONNRESET", "ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH", "EPIPE", "ETIMEDOUT",
    "ERR_STREAM_PREMATURE_CLOSE", "ERR_SOCKET_CLOSED", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET"].includes(code)))
    return "FEED_CONNECTION_FAILED";
  if (codes.some((code) => ["CERT_HAS_EXPIRED", "DEPTH_ZERO_SELF_SIGNED_CERT", "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    "ERR_TLS_CERT_ALTNAME_INVALID", "CERT_UNTRUSTED"].includes(code))) return "FEED_TLS_FAILED";
  return "FEED_FETCH_FAILED";
};
const safeDiagnostic = (error) => {
  if (error?.message === "PRIVATE_FEED_ENCRYPTION_UNAVAILABLE") return "ENCRYPTION_NOT_CONFIGURED";
  if (error?.message === "Unsupported state or unable to authenticate data") return "KEY_OR_CONTEXT_MISMATCH";
  const codes = errorCodes(error);
  if (codes.length) return codes.join(" > ");
  const name = error?.cause?.name || error?.name;
  return typeof name === "string" && /^[A-Za-z][A-Za-z0-9]{0,40}$/.test(name) ? name : "UnknownError";
};

// The worker can enumerate jobs, but RLS requires a tenant before reading feeds.
// In a shared test DB, only lease the jobs belonging to this deployment.
export async function claimPrivateJobs(client) {
  const shared = feedScope() !== "production";
  const candidates = await client.query(
    `SELECT account_id, feed_id FROM private_feed_jobs
     WHERE available_at <= now() AND (lease_until IS NULL OR lease_until < now())
     ORDER BY available_at LIMIT $1 FOR UPDATE SKIP LOCKED`,
    [shared ? 128 : 4],
  );
  const jobs = [];
  for (const row of candidates.rows) {
    if (shared) {
      await client.query("SELECT set_config('app.account_id', $1, true)", [row.account_id]);
      const feed = await client.query(
        `SELECT 1 FROM private_feeds WHERE account_id=$1 AND id=$2 AND ${privateFeedFilter()}`,
        [row.account_id, row.feed_id],
      );
      if (!feed.rows.length) continue;
    }
    await client.query("UPDATE private_feed_jobs SET lease_until = now() + interval '3 minutes', attempts = attempts + 1 WHERE account_id = $1 AND feed_id = $2", [row.account_id, row.feed_id]);
    jobs.push(row);
    if (jobs.length === 4) break;
  }
  return jobs;
}

async function claim() {
  return workerTransaction(async (client) => {
    const publicJobs = await client.query(
      `SELECT f.id FROM public_feed_jobs j JOIN public_feeds f ON f.id = j.feed_id
       JOIN public_feed_active_counts c ON c.feed_id = f.id AND c.active_count > 0
       WHERE j.available_at <= now() AND (j.lease_until IS NULL OR j.lease_until < now())
       ORDER BY j.available_at FOR UPDATE OF j SKIP LOCKED LIMIT 4`,
    );
    for (const row of publicJobs.rows)
      await client.query("UPDATE public_feed_jobs SET lease_until = now() + interval '3 minutes', attempts = attempts + 1 WHERE feed_id = $1", [row.id]);

    const privateJobs = await claimPrivateJobs(client);
    return {
      public: publicJobs.rows.map((row) => row.id),
      private: privateJobs,
    };
  });
}

import { saveEntries } from "./entries.js";

async function collectPrivate(job) {
  const feed = await workerTransaction(async (client) => {
    const result = await client.query(
      `SELECT encrypted_url, encrypted_auth, wrapped_data_key, kms_key_id,
              etag, last_modified, display_title, next_check_at > now() AS early_refresh
       FROM private_feeds WHERE account_id = $1 AND id = $2 AND removed_at IS NULL`,
      [job.account_id, job.feed_id],
    );
    return result.rows[0] || null;
  }, { accountId: job.account_id });
  if (!feed) return;

  let stage = "decrypt";
  try {
    const values = await decryptPrivateValues(job.account_id, job.feed_id, feed);
    if (values.rotation) {
      await workerTransaction(client => client.query(
        `UPDATE private_feeds SET kms_key_id=$3, wrapped_data_key=$4
         WHERE account_id=$1 AND id=$2 AND kms_key_id=$5 AND wrapped_data_key=$6`,
        [job.account_id, job.feed_id, values.rotation.keyId, values.rotation.wrappedKey,
          feed.kms_key_id, feed.wrapped_data_key],
      ), { accountId: job.account_id });
    }
    stage = "fetch";
    // An early manual refresh must reparse unchanged posts too, so newly
    // supported enclosures and renewed media links reach existing libraries.
    const data = await fetchAndParseFeed(values.url, values.auth, feed.early_refresh ? {} : {
      etag: feed.etag, lastModified: feed.last_modified,
    });
    stage = "store";
    await workerTransaction(async (client) => {
      if (!data.notModified)
        await saveEntries(client, job.account_id, job.feed_id, data.items || [], true);
      await client.query(
        `UPDATE private_feeds SET etag = COALESCE($3, etag),
          last_modified = COALESCE($4, last_modified), checked_at = now(),
          next_check_at = now() + make_interval(mins => $5), failures = 0, last_error_code = NULL
         WHERE account_id = $1 AND id = $2`,
        [job.account_id, job.feed_id, data.etag || null, data.lastModified || null,refreshMinutes()],
      );
      await client.query(
        `UPDATE private_feed_jobs SET available_at = now() + make_interval(mins => $3), attempts = 0,
          lease_until = NULL WHERE account_id = $1 AND feed_id = $2`,
        [job.account_id, job.feed_id,refreshMinutes()],
      );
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
        [job.account_id, job.feed_id],
      );
      await client.query(
        `DELETE FROM private_entry_state s WHERE s.account_id = $1 AND s.feed_id = $2
         AND NOT EXISTS (SELECT 1 FROM private_entries e WHERE e.account_id = s.account_id
           AND e.feed_id = s.feed_id AND e.item_id = s.item_id)`,
        [job.account_id, job.feed_id],
      );
    }, { accountId: job.account_id });
  } catch (error) {
    const code = stage === "store" ? "FEED_STORAGE_FAILED" : stage === "decrypt" ? "FEED_DECRYPT_FAILED" : safeError(error);
    await workerTransaction(async (client) => {
      await client.query(
        `UPDATE private_feeds SET failures = failures + 1, last_error_code = $3,
          next_check_at = now() + make_interval(hours => LEAST(24, power(2, LEAST(failures, 4))::integer))
         WHERE account_id = $1 AND id = $2`,
        [job.account_id, job.feed_id, code],
      );
      await client.query(
        `UPDATE private_feed_jobs SET available_at = now() + make_interval(hours => LEAST(24, power(2, LEAST(attempts, 4))::integer)),
          lease_until = NULL WHERE account_id = $1 AND feed_id = $2`,
        [job.account_id, job.feed_id],
      );
    }, { accountId: job.account_id });
    console.warn("Private feed collection failed", { accountId: job.account_id, feedId: job.feed_id, stage, code, diagnostic: safeDiagnostic(error) });
  }
}

async function collectPublic(feedId) {
  const feed = await workerTransaction(async (client) => {
    const result = await client.query(
      "SELECT normalized_url, etag, last_modified, next_check_at > now() AS early_refresh FROM public_feeds WHERE id = $1",
      [feedId],
    );
    return result.rows[0] || null;
  });
  if (!feed) return;
  let stage = "fetch";
  try {
    const data = await fetchAndParseFeed(feed.normalized_url, null, feed.early_refresh ? {} : {
      etag: feed.etag, lastModified: feed.last_modified,
    }, { privateFeed: false });
    stage = "store";
    await workerTransaction(async (client) => {
      if (!data.notModified)
        await saveEntries(client, null, feedId, data.items || [], false);
      await client.query(
        `UPDATE public_feeds SET etag = COALESCE($2, etag),
          last_modified = COALESCE($3, last_modified), checked_at = now(),
          next_check_at = now() + make_interval(mins => $4), failures = 0, last_error_code = NULL
         WHERE id = $1`,
        [feedId, data.etag || null, data.lastModified || null,refreshMinutes()],
      );
      await client.query(
        "UPDATE public_feed_jobs SET available_at = now() + make_interval(mins => $2), attempts = 0, lease_until = NULL WHERE feed_id = $1",
        [feedId,refreshMinutes()],
      );
      // Older test databases may not have the policy that protects starred articles.
      await client.query(`SELECT prune_public_feed_entries($1)
        WHERE EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public'
          AND tablename='public_entry_state' AND policyname='retention_stars')`, [feedId]);
    });
  } catch (error) {
    const code = stage === "store" ? "FEED_STORAGE_FAILED" : safeError(error);
    await workerTransaction(async (client) => {
      await client.query(
        `UPDATE public_feeds SET failures = failures + 1, last_error_code = $2,
          next_check_at = now() + make_interval(hours => LEAST(24, power(2, LEAST(failures, 4))::integer)) WHERE id = $1`,
        [feedId, code],
      );
      await client.query(
        `UPDATE public_feed_jobs SET available_at = now() + make_interval(hours => LEAST(24, power(2, LEAST(attempts, 4))::integer)),
          lease_until = NULL WHERE feed_id = $1`,
        [feedId],
      );
    });
    console.warn("Public feed collection failed", { feedId, stage, code, diagnostic: safeDiagnostic(error) });
  }
}

export async function collectBatch() {
  const jobs = await claim();
  await Promise.all([
    ...jobs.public.map((id) => collectPublic(id)),
    ...jobs.private.map((job) => collectPrivate(job)),
  ]);
  return jobs.public.length + jobs.private.length;
}
