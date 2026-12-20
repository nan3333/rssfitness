// Separate from the in-process suite. Uses only a preloaded image, an
// ephemeral data directory and local Unix sockets inside this container.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { lockState } from "../lib/server/state-locks.js";

const account = randomUUID(), feed = randomUUID();
const one = randomUUID(), two = randomUUID();
const statements = [];
await lockState({
  async query(sql) {
    statements.push(sql.replaceAll("$1", `'${account}'`).replaceAll("$2", `ARRAY['${feed}']`) + ";");
    return { rowCount: 1 };
  },
}, account, { publicIds: [feed] });
const migrations = ["migrations/0001_initial", "roles", "migrations/0002_worker_public_entry_cleanup",
  "migrations/0003_retention_and_collection", "migrations/0007_sync_retention"]
  .map(name => readFileSync(new URL("../db/" + name + ".sql", import.meta.url), "utf8")).join("\n");
const app = `SET ROLE pro_app; SET app.account_id='${account}'; BEGIN;
${statements.join("\n")}`;
const worker = `SET ROLE pro_worker; BEGIN; SELECT prune_public_feed_entries('${feed}');`;
// No shared feed or device lock here. Only the account row can order these
// two independent writers before the sequence default is evaluated.
const publication = `SET ROLE pro_app; SET app.account_id='${account}'; BEGIN;
${statements[0]}`;
const append = (device, n) => `INSERT INTO sync_operations(account_id,device_id,operation_id,device_sequence,operation)
  VALUES('${account}','${device}',gen_random_uuid(),${n},'{}');`;

// Both interleavings must wait for the first writer to commit. A lock
// timeout or a missing wait fails the rehearsal instead of racing a sleep.
const fixture = `
set -eu
export PGHOST=/tmp PGDATABASE=postgres PGOPTIONS='-c statement_timeout=10000'
initdb -D /tmp/db -A trust >/dev/null
pg_ctl -D /tmp/db -l /tmp/log -o "-k /tmp -c listen_addresses=''" -w start >/dev/null
sql() { psql -XqAt -v ON_ERROR_STOP=1 "$@"; }
sql <<'SQL'
${migrations}
INSERT INTO accounts(id) VALUES ('${account}');
INSERT INTO devices(account_id,id,platform) VALUES
 ('${account}','${one}','firefox'), ('${account}','${two}','web-reader');
INSERT INTO public_feeds(id,normalized_url) VALUES ('${feed}','https://fixture.invalid');
INSERT INTO public_feed_memberships(account_id,feed_id) VALUES ('${account}','${feed}');
INSERT INTO public_entries(feed_id,item_id,first_seen_at) VALUES ('${feed}','protected',now()-interval '61 days');
SQL
wait_for() {
  for i in $(seq 100); do
    if [ "$(sql -c "$1")" = 1 ]; then return; fi
    sleep 0.03
  done
  echo "Missing expected lock state" >&2
  exit 1
}
wait_blocked() {
  wait_for "SELECT count(*) FROM pg_stat_activity WHERE application_name='second' AND wait_event_type='Lock'"
}
mkfifo /tmp/first
PGAPPNAME=first sql </tmp/first &
first=$!
exec 3>/tmp/first
# Control with the former per-device strategy. A later sequence commits
# first. An incremental reader misses the earlier publication after commit.
cat >&3 <<'SQL'
SET ROLE pro_app; SET app.account_id='${account}'; BEGIN;
${append(one,1)}
SQL
wait_for "SELECT count(*) FROM pg_stat_activity WHERE application_name='first' AND state='idle in transaction' AND query LIKE 'INSERT INTO sync_operations%'"
sql -c "${append(two,1)}"
cursor=$(sql -c "SELECT max(account_sequence) FROM sync_operations")
echo 'COMMIT;' >&3
wait_for "SELECT count(*) FROM pg_stat_activity WHERE application_name='first' AND state='idle'"
test "$(sql -c "SELECT count(*) FROM sync_operations")" = 2
test "$(sql -c "SELECT count(*) FROM sync_operations WHERE account_sequence>$cursor")" = 0
cat >&3 <<'SQL'
${publication}
${append(one,2)}
SQL
wait_for "SELECT count(*) FROM pg_stat_activity WHERE application_name='first' AND state='idle in transaction' AND query LIKE 'INSERT INTO sync_operations%'"
PGAPPNAME=second sql <<'SQL' &
${publication}
${append(two,2)}
COMMIT;
SQL
second=$!
wait_blocked
test "$(sql -c "SELECT count(*) FROM sync_operations WHERE account_sequence>$cursor")" = 0
echo 'COMMIT;' >&3
wait "$second"
test "$(sql -c "SELECT string_agg(device_id::text,',' ORDER BY account_sequence) FROM sync_operations WHERE account_sequence>$cursor")" = "${one},${two}"
cat >&3 <<'SQL'
${app}
INSERT INTO public_entry_state(account_id,feed_id,item_id,is_starred)
  VALUES ('${account}','${feed}','protected',true);
SQL
wait_for "SELECT count(*) FROM pg_stat_activity WHERE application_name='first' AND state='idle in transaction' AND query LIKE 'INSERT INTO public_entry_state%'"
PGAPPNAME=second sql <<'SQL' &
${worker}
COMMIT;
SQL
second=$!
wait_blocked
echo 'COMMIT;' >&3
wait "$second"
test "$(sql -c 'SELECT count(*) FROM public_entries')" = 1
sql -c "INSERT INTO public_entries(feed_id,item_id,first_seen_at) VALUES ('${feed}','expired',now()-interval '61 days')"
cat >&3 <<'SQL'
${worker}
SQL
wait_for "SELECT count(*) FROM pg_stat_activity WHERE application_name='first' AND state='idle in transaction' AND query LIKE 'SELECT prune_public_feed_entries%'"
PGAPPNAME=second sql >/tmp/observed <<'SQL' &
${app}
SELECT count(*) FROM public_entries WHERE feed_id='${feed}' AND item_id='expired';
COMMIT;
SQL
second=$!
wait_blocked
echo 'COMMIT;' >&3
exec 3>&-
wait "$first"
wait "$second"
test "$(cat /tmp/observed | tail -n 1)" = 0
pg_ctl -D /tmp/db -m fast -w stop >/dev/null
echo "Both writer-first and prune-first lock waits verified. Reversed commit control reproduced and two-device cursor ordering verified."
`;
const docker = args => spawnSync("docker", args, { encoding: "utf8", windowsHide: true, timeout: 30_000 });
const endpoint = docker(["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"]);
if (process.env.DOCKER_HOST || endpoint.status !== 0 || !/^(npipe|unix):/.test(endpoint.stdout))
  throw Error("A local Docker context is required");
const result = spawnSync("docker", [
  "run", "--network", "none", "--pull", "never", "--rm", "--user", "postgres",
  "-i", "postgres:16-alpine", "sh", "-s",
], { input: fixture.replaceAll("\r\n", "\n"), encoding: "utf8", windowsHide: true, timeout: 45_000 });
if (result.status !== 0) throw Error(result.stderr || "Isolated concurrency test failed");
console.log(result.stdout.trim().split("\n").at(-1));
