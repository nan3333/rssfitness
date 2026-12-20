import { workerTransaction } from "../lib/server/db.js";

export async function readPrivacy() {
  return workerTransaction(async client => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
    await client.query("SET LOCAL statement_timeout='10s'");
    const { rows } = await client.query("SELECT * FROM public.staging_privacy_review()");
    return rows.length === 1 ? rows[0] : null;
  });
}

const fields = ["cancelled", "reviewCandidates", "receipts", "deadlinesWithin48Hours",
  "deadlinesPassed", "recentDeadlines", "staleCheckouts"];

function valid(row) {
  return row && Object.keys(row).length === fields.length &&
    fields.every(k => Object.hasOwn(row, k) && Number.isSafeInteger(row[k]) && row[k] >= 0) &&
    row.reviewCandidates <= row.cancelled && row.recentDeadlines <= row.deadlinesPassed &&
    row.deadlinesPassed + row.deadlinesWithin48Hours <= row.receipts;
}

// Run on the first successful primary poll each UTC day. A failed read never
// closes an incident and is retried on the next poll, independently of health.
export async function dailyPrivacy(prior, read, iso, events) {
  const previous = prior.privacy;
  const observedAt = previous?.observedAt;
  const last = typeof observedAt === "string" && Number.isFinite(Date.parse(observedAt)) &&
    new Date(observedAt).toISOString() === observedAt && observedAt <= iso &&
    valid(previous.counts) && typeof previous.review === "boolean" ? previous : null;
  if (last && !previous.unavailable && observedAt.slice(0, 10) === iso.slice(0, 10)) return last;

  function notify(key, open) {
    events.push({ key, status: open ? "alert" : "recovery", level: open ? 1 : 0 });
  }
  let counts;
  try { counts = await read(); } catch { /* Only send fixed diagnostics. */ }
  if (!valid(counts)) {
    if (!previous?.unavailable) notify("privacyCheck", true);
    return { ...last, unavailable: true };
  }
  if (previous?.unavailable) notify("privacyCheck", false);
  // A retained receipt is a suppression guard. Old receipts do not imply
  // overdue disposal. Catch deadline crossings even after a multi-day outage.
  const review = Boolean(counts.reviewCandidates || counts.staleCheckouts || counts.deadlinesWithin48Hours ||
    counts.recentDeadlines || counts.deadlinesPassed > (last?.counts.deadlinesPassed ?? 0));
  if (review && !prior.pending?.some(e => e.key === "privacyReview" && e.level === 1))
    notify("privacyReview", true);
  if (!review && last?.review) notify("privacyReview", false);
  return { observedAt: iso, counts, review, unavailable: false };
}
