import pg from "pg";
import { databaseGuard } from "./database-target.js";

const { Pool } = pg;
let pool;
let workerPool;

function connectionOptions(name, role) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error("DATABASE_URL_NOT_CONFIGURED");
  let parsed;
  try { parsed = new URL(value); }
  catch { throw new Error("DATABASE_URL_INVALID"); }
  if (!(["postgres:", "postgresql:"].includes(parsed.protocol)) ||
      !parsed.hostname || !parsed.username || !parsed.password || parsed.pathname === "/")
    throw new Error("DATABASE_CREDENTIALS_INVALID");
  return { connectionString: value, onConnect: databaseGuard(value, role) };
}

function connectionError(error) {
  const message = String(error?.message || "");
  if (/client password must be a string|password authentication failed/i.test(message))
    return new Error("DATABASE_CREDENTIALS_INVALID");
  if (/timeout exceeded when trying to connect|connect timeout/i.test(message))
    return new Error("DATABASE_CONNECTION_TIMEOUT");
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|socket hang up/i.test(message))
    return new Error("DATABASE_CONNECTION_FAILED");
  return error;
}

async function connect(clientPool) {
  try { return await clientPool.connect(); }
  catch (error) { throw connectionError(error); }
}

export function databaseConfigured() {
  return Boolean(process.env.DATABASE_URL);
}

function getPool() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_UNAVAILABLE");
  pool ??= new Pool({
    ...connectionOptions("DATABASE_URL", "app"),
    max: Number(process.env.DB_POOL_SIZE || 3),
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
    ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: true } : undefined,
  });
  return pool;
}

export async function transaction(fn, { accountId, identitySubject } = {}) {
  const client = await connect(getPool());
  try {
    await client.query("BEGIN");
    if (accountId)
      await client.query("SELECT set_config('app.account_id', $1, true)", [accountId]);
    if (identitySubject)
      await client.query("SELECT set_config('app.identity_subject', $1, true)", [identitySubject]);
    const value = await fn(client);
    await client.query("COMMIT");
    return value;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function query(sql, values = []) {
  try { return await getPool().query(sql, values); }
  catch (error) { throw connectionError(error); }
}

function getWorkerPool() {
  if (!process.env.DATABASE_URL_WORKER) throw new Error("WORKER_DATABASE_UNAVAILABLE");
  workerPool ??= new Pool({
    ...connectionOptions("DATABASE_URL_WORKER", "worker"),
    max: Number(process.env.WORKER_POOL_SIZE || 4),
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
    ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: true } : undefined,
  });
  return workerPool;
}

export async function workerTransaction(fn, { accountId } = {}) {
  const client = await connect(getWorkerPool());
  try {
    await client.query("BEGIN");
    if (accountId) await client.query("SELECT set_config('app.account_id', $1, true)", [accountId]);
    const value = await fn(client);
    await client.query("COMMIT");
    return value;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
