import { randomUUID } from "node:crypto";
import { workerTransaction } from "../lib/server/db.js";

// Each operation commits separately. Never hold a connection across an email
// request. If a worker dies, the next claim can resume its saved outbox.
export function createStore(transaction = workerTransaction) {
  const run = action => transaction(async client => {
    await client.query("SET LOCAL lock_timeout = '2s'");
    await client.query("SET LOCAL statement_timeout = '10s'");
    return action(client);
  });

  async function claim(name) {
    if (name !== "primary" && name !== "drill") throw Error("Invalid monitor name");
    return run(async client => {
      const { rows } = await client.query(
        `UPDATE public.staging_monitor
            SET lease_id = $2, lease_until = clock_timestamp() + interval '3 minutes'
          WHERE name = $1 AND (lease_until IS NULL OR lease_until <= clock_timestamp())
          RETURNING name, forecast, checkpoint, lease_id AS "leaseId", lease_until AS "leaseUntil",
                    checked_at AS "checkedAt", scheduled_at AS "scheduledAt"`,
        [name, randomUUID()],
      );
      if (rows.length) return rows[0];
      const existing = await client.query("SELECT 1 FROM public.staging_monitor WHERE name = $1", [name]);
      if (!existing.rows.length) throw Error("Monitor is not initialized");
      return null;
    });
  }

  async function write(ticket, checkpoint, finish, scheduled) {
    return run(async client => {
      const { rows } = await client.query(
        `UPDATE public.staging_monitor SET checkpoint = $3::jsonb,
            checked_at = CASE WHEN $4 THEN statement_timestamp() ELSE checked_at END,
            scheduled_at = CASE WHEN $4 AND $5 AND name = 'primary'
                                THEN statement_timestamp() ELSE scheduled_at END,
            lease_id = CASE WHEN $4 THEN NULL ELSE lease_id END,
            lease_until = CASE WHEN $4 THEN NULL ELSE lease_until END
          WHERE name = $1 AND lease_id = $2 AND lease_until > clock_timestamp()
          RETURNING name`,
        [ticket.name, ticket.leaseId, JSON.stringify(checkpoint), finish, scheduled === true],
      );
      if (!rows.length) throw Error("Monitor lease lost");
    });
  }

  return {
    claim,
    save: (ticket, checkpoint) => write(ticket, checkpoint, false, false),
    finish: (ticket, checkpoint, scheduled) => write(ticket, checkpoint, true, scheduled),
  };
}
