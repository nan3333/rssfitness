// Run only on a preloaded local image with ephemeral storage and no network.
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { reserveCollectionSeat } from "../lib/server/checkout.js";

const one = randomUUID(),
  two = randomUUID();
const files = readdirSync(new URL("../db/migrations/", import.meta.url))
  .filter((f) => /^\d{4}_\w+\.sql$/.test(f))
  .sort()
  .map((f) => "migrations/" + f);
files.splice(1, 0, "roles.sql");
const schema = files
  .map((file) =>
    readFileSync(new URL("../db/" + file, import.meta.url), "utf8"),
  )
  .join("\n");
process.env.COLLECTION_ACCOUNT_LIMIT = "1";
process.env.FEED_REFRESH_MINUTES = "60";
async function admission(account) {
  const queries = [];
  await reserveCollectionSeat(
    {
      async query(sql, args) {
        queries.push(
          sql.replaceAll(
            "$1",
            args?.[0] === account ? "'" + account + "'" : "1",
          ) + ";",
        );
        return { rowCount: 0, rows: [{ available: true }] };
      },
    },
    account,
  );
  return `BEGIN; SET LOCAL ROLE pro_app; SET LOCAL app.account_id='${account}';
    SELECT id FROM accounts WHERE id='${account}' FOR UPDATE;
    ${queries.join("\n")}`;
}
const fixture = `
set -eu
export PGHOST=/tmp PGDATABASE=postgres PGOPTIONS='-c statement_timeout=10000'
initdb -D /tmp/db -A trust >/dev/null
pg_ctl -D /tmp/db -l /tmp/log -o "-k /tmp -c listen_addresses=''" -w start >/dev/null
sql() { psql -XqAt -v ON_ERROR_STOP=1 "$@"; }
sql <<'SQL'
${schema}
INSERT INTO accounts(id) VALUES ('${one}'),('${two}');
SQL
wait_for() {
  for i in $(seq 100); do
    if [ "$(sql -c "$1")" = 1 ]; then return; fi
    sleep 0.03
  done
  echo 'Expected transaction wait did not occur' >&2
  exit 1
}
mkfifo /tmp/first
PGAPPNAME=first sql </tmp/first >/tmp/first_result &
first=$!
exec 3>/tmp/first
cat >&3 <<'SQL'
${await admission(one)}
INSERT INTO billing_checkout_attempts(account_id,customer_id,price_id) VALUES ('${one}','test','price');
SQL
wait_for "SELECT count(*) FROM pg_stat_activity WHERE application_name='first' AND state='idle in transaction' AND query LIKE 'INSERT INTO billing_checkout_attempts%'"
PGAPPNAME=second sql >/tmp/second_result <<'SQL' &
${await admission(two)}
COMMIT;
SQL
second=$!
wait_for "SELECT count(*) FROM pg_stat_activity WHERE application_name='second' AND wait_event='advisory'"
echo 'COMMIT;' >&3
exec 3>&-
wait "$first"
wait "$second"
test "$(tail -1 /tmp/first_result)" = t
test "$(tail -1 /tmp/second_result)" = f
pg_ctl -D /tmp/db -m fast -w stop >/dev/null
echo "The second account waited and observed the last reservation."
`;
const endpoint = spawnSync(
  "docker",
  ["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"],
  { encoding: "utf8", windowsHide: true, timeout: 10000 },
);
if (
  process.env.DOCKER_HOST ||
  endpoint.status !== 0 ||
  !/^(npipe|unix):/.test(endpoint.stdout)
)
  throw Error("A local Docker context is required");
const result = spawnSync(
  "docker",
  [
    "run",
    "--network",
    "none",
    "--pull",
    "never",
    "--rm",
    "--user",
    "postgres",
    "-i",
    "postgres:16-alpine",
    "sh",
    "-s",
  ],
  {
    input: fixture.replaceAll("\r\n", "\n"),
    encoding: "utf8",
    windowsHide: true,
    timeout: 45000,
  },
);
if (result.status !== 0)
  throw Error(result.stderr || "Enrollment lock check failed");
console.log(result.stdout.trim().split("\n").at(-1));
