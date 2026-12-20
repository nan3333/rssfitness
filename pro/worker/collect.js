import { storePrivateBatch } from "./private-storage.js";
import { enrollmentKeys } from "../lib/server/private-content.js";
import { workerTransaction } from "../lib/server/db.js";
import { decryptPrivateValues, privateFeedFilter, feedScope } from "../lib/server/private-secrets.js";
import { fetchAndParseFeed } from "../lib/server/safe-feed-fetch.js";

import { refreshMinutes } from "./schedule.js";
import { lockStorage } from "../lib/server/storage.js";

const codeWhitelist = new Set([
  "FEED_DESTINATION_BLOCKED", "FEED_TIMEOUT", "FEED_TOO_LARGE",
  "FEED_REDIRECT_LIMIT", "CROSS_ORIGIN_FEED_REDIRECT", "FEED_HTTP_ERROR",
  "COMPRESSED_FEED_UNSUPPORTED", "FEED_DECODE_FAILED", "INVALID_FEED_URL", "HTTPS_FEED_REQUIRED",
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
export async function claimPrivateJobs(client, target) {
  const shared = feedScope() !== "production";
  const candidates = await client.query(
    `SELECT account_id, feed_id FROM private_feed_jobs
     WHERE available_at <= now() AND (lease_until IS NULL OR lease_until < now())
       AND public.can_collect_private(account_id,feed_id)
       ${target ? "AND account_id=$2 AND feed_id=ANY($3::uuid[])" : ""}
     ORDER BY available_at,account_id,feed_id LIMIT $1 FOR UPDATE SKIP LOCKED`,
    target ? [4, target.accountId, target.ids] : [shared ? 128 : 4],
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
    const { rows: [claim] } = await client.query(
      `UPDATE private_feed_jobs SET lease_until = now() + interval '3 minutes', attempts = attempts + 1
       WHERE account_id = $1 AND feed_id = $2 RETURNING lease_until::text AS lease`,
      [row.account_id, row.feed_id]);
    jobs.push({ ...row, lease: claim.lease });
    if (jobs.length === 4) break;
  }
  return jobs;
}

export async function claimJobs(client, target) {
  const publicJobs = await client.query(
    `SELECT j.feed_id AS id FROM public_feed_jobs j
     JOIN public_feed_active_counts c ON c.feed_id = j.feed_id AND c.active_count > 0
     WHERE j.available_at <= now() AND (j.lease_until IS NULL OR j.lease_until < now())
       AND public.can_collect_public(j.feed_id)
       ${target ? "AND j.feed_id=ANY($1::uuid[])" : ""}
     ORDER BY j.available_at,j.feed_id FOR UPDATE OF j SKIP LOCKED LIMIT 4`,
    target ? [target.ids] : [],
  );
  for (const row of publicJobs.rows)
    await client.query("UPDATE public_feed_jobs SET lease_until = now() + interval '3 minutes', attempts = attempts + 1 WHERE feed_id = $1", [row.id]);

  return {
    public: publicJobs.rows.map((row) => row.id),
    private: await claimPrivateJobs(client, target),
  };
}

import { saveEntries } from "./entries.js";

// A replacement invalidates an in-flight claim. Neither a late response
// nor a late failure may touch the archive or release the new claim.
async function ownsPrivateClaim(client, job, feed) {
  await lockStorage(client, job.account_id);
  const result = await client.query(
    `SELECT 1 FROM private_feeds f JOIN private_feed_jobs j
       ON j.account_id=f.account_id AND j.feed_id=f.id
     WHERE f.account_id=$1 AND f.id=$2 AND f.encrypted_url=$3 AND f.removed_at IS NULL
       AND j.lease_until=$4::timestamptz FOR UPDATE OF f,j`,
    [job.account_id, job.feed_id, feed.encrypted_url, job.lease]);
  return result.rows.length === 1;
}

async function collectPrivate(job) {
  const feed = await workerTransaction(async (client) => {
    const result = await client.query(
      `SELECT encrypted_url, encrypted_auth, wrapped_data_key, kms_key_id,
              etag, last_modified, source_title, next_check_at > now() AS early_refresh
       FROM private_feeds WHERE account_id = $1 AND id = $2 AND removed_at IS NULL
         AND EXISTS (SELECT FROM private_feed_jobs WHERE account_id=$1 AND feed_id=$2 AND lease_until=$3::timestamptz)
         AND public.can_collect_private(account_id,id)`,
      [job.account_id, job.feed_id, job.lease],
    );
    return result.rows[0] || null;
  }, { accountId: job.account_id });
  if (!feed) return "skipped";

  let stage = "decrypt";
  try {
    const values = await decryptPrivateValues(job.account_id, job.feed_id, feed);
    if (values.rotation) {
      await workerTransaction(client => client.query(
        `UPDATE private_feeds SET kms_key_id=$3, wrapped_data_key=$4, enrollment_key=$7
         WHERE account_id=$1 AND id=$2 AND kms_key_id=$5 AND wrapped_data_key=$6`,
        [job.account_id, job.feed_id, values.rotation.keyId, values.rotation.wrappedKey,
          feed.kms_key_id, feed.wrapped_data_key, enrollmentKeys(job.account_id, values.url, values.auth)[0]],
      ), { accountId: job.account_id });
    }
    stage = "fetch";
    // An early manual refresh must reparse unchanged posts too, so newly
    // supported enclosures and renewed media links reach existing libraries.
    const data = await fetchAndParseFeed(values.url, values.auth, feed.early_refresh || !feed.source_title ? {} : {
      etag: feed.etag, lastModified: feed.last_modified,
    });
    stage = "store";
    return await workerTransaction(async (client) => {
      if (!(await ownsPrivateClaim(client, job, feed))) return "skipped";
      const stored = await storePrivateBatch(client, job.account_id, job.feed_id,
        data.notModified ? [] : data.items || []);
      const updated = await client.query(
        `UPDATE private_feeds SET etag = CASE WHEN $6 THEN COALESCE($3, etag) END,
          last_modified = CASE WHEN $6 THEN COALESCE($4, last_modified) END,
          checked_at = CASE WHEN $6 THEN now() ELSE checked_at END,
          next_check_at = now() + make_interval(mins => $5), failures = 0,
          source_title = COALESCE($7, source_title),
          last_error_code = CASE WHEN NOT $6 THEN 'STORAGE_LIMIT' END
         WHERE account_id = $1 AND id = $2`,
        [job.account_id, job.feed_id, data.etag || null, data.lastModified || null,refreshMinutes(),stored,
          data.title?.trim().slice(0, 200) || null],
      );
      const released = await client.query(
        `UPDATE private_feed_jobs SET available_at = now() + make_interval(mins => $3), attempts = 0,
          lease_until = NULL WHERE account_id = $1 AND feed_id = $2`,
        [job.account_id, job.feed_id,refreshMinutes()],
      );
      if (!updated.rowCount || !released.rowCount) throw Error("FEED_STORAGE_FAILED");
      return stored ? "succeeded" : "failed";
    }, { accountId: job.account_id });
  } catch (error) {
    const code = stage === "store" ? "FEED_STORAGE_FAILED" : stage === "decrypt" ? "FEED_DECRYPT_FAILED" : safeError(error);
    const current = await workerTransaction(async (client) => {
      if (!(await ownsPrivateClaim(client, job, feed))) return false;
      await client.query(
        `WITH retry AS (
          UPDATE private_feeds SET failures = failures + 1, last_error_code = $3,
            next_check_at = now() + make_interval(hours => power(2, LEAST(failures, 4))::integer)
          WHERE account_id = $1 AND id = $2 RETURNING next_check_at
        )
        UPDATE private_feed_jobs SET available_at = retry.next_check_at, lease_until = NULL
        FROM retry WHERE account_id = $1 AND feed_id = $2`,
        [job.account_id, job.feed_id, code],
      );
      return true;
    }, { accountId: job.account_id });
    if (!current) return "skipped";
    console.warn("Private feed collection failed", { stage, code, diagnostic: safeDiagnostic(error) });
    return "failed";
  }
}

async function collectPublic(feedId) {
  const feed = await workerTransaction(async (client) => {
    const result = await client.query(
      `SELECT normalized_url, title, etag, last_modified, next_check_at > now() AS early_refresh
       FROM public_feeds WHERE id = $1 AND public.can_collect_public(id)`,
      [feedId],
    );
    return result.rows[0] || null;
  });
  if (!feed) return "skipped";
  let stage = "fetch";
  try {
    const data = await fetchAndParseFeed(feed.normalized_url, null, feed.early_refresh || !feed.title ? {} : {
      etag: feed.etag, lastModified: feed.last_modified,
    }, { privateFeed: false });
    stage = "store";
    await workerTransaction(async (client) => {
      if (!data.notModified)
        await saveEntries(client, null, feedId, data.items || [], false);
      const updated = await client.query(
        `UPDATE public_feeds SET title = COALESCE($5, title), etag = COALESCE($2, etag),
          last_modified = COALESCE($3, last_modified), checked_at = now(),
          next_check_at = now() + make_interval(mins => $4), failures = 0, last_error_code = NULL
         WHERE id = $1`,
        [feedId, data.etag || null, data.lastModified || null,refreshMinutes(),
          data.title?.trim().slice(0, 200) || null],
      );
      const released = await client.query(
        "UPDATE public_feed_jobs SET available_at = now() + make_interval(mins => $2), attempts = 0, lease_until = NULL WHERE feed_id = $1",
        [feedId,refreshMinutes()],
      );
      if (!updated.rowCount || !released.rowCount) throw Error("FEED_STORAGE_FAILED");
      // Older test databases may not have the policy that protects starred articles.
      await client.query(`SELECT prune_public_feed_entries($1)
        WHERE EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public'
          AND tablename='public_entry_state' AND policyname='retention_stars')`, [feedId]);
    });
    return "succeeded";
  } catch (error) {
    const code = stage === "store" ? "FEED_STORAGE_FAILED" : safeError(error);
    await workerTransaction(async (client) => {
      await client.query(
        `WITH retry AS (
          UPDATE public_feeds SET failures = failures + 1, last_error_code = $2,
            next_check_at = now() + make_interval(hours => power(2, LEAST(failures, 4))::integer)
          WHERE id = $1 RETURNING next_check_at
        )
        UPDATE public_feed_jobs SET available_at = retry.next_check_at, lease_until = NULL
        FROM retry WHERE feed_id = $1`,
        [feedId, code],
      );
    });
    console.warn("Public feed collection failed", { stage, code, diagnostic: safeDiagnostic(error) });
    return "failed";
  }
}

function counters() {
  // Preserve count as the number claimed by older cron consumers.
  return { count: 0, succeeded: 0, failed: 0, skipped: 0 };
}

export async function collectBatch(target) {
  const jobs = await workerTransaction(client => claimJobs(client, target));
  const outcomes = await Promise.all([
    ...jobs.public.map((id) => collectPublic(id)),
    ...jobs.private.map((job) => collectPrivate(job)),
  ]);
  const totals = counters();
  totals.count = outcomes.length;
  for (const outcome of outcomes) totals[outcome]++;
  return totals;
}

// Only claim due jobs. Cron and post-response collection share the same leases.
export async function collectDue(target) {
  const totals = counters();
  const start = Date.now();
  let batches = 0;
  while (batches < 10 && Date.now() < start + 45000) {
    const result = await collectBatch(target);
    if (!result.count) break;
    batches++;
    for (const key of Object.keys(totals)) totals[key] += result[key];
    if (target && totals.count >= target.ids.length) break;
  }
  const metrics = { ...totals, batches, elapsedMs: Date.now() - start, targeted: !!target };
  if (totals.failed) console.warn("Collection incomplete", metrics);
  else if (totals.count) console.info("Collection completed", metrics);
  return totals;
}
