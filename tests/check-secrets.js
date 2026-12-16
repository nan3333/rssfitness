// Check Git inputs, including new files before the first commit. Never print matches.
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
const git = (...args) =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: 100_000_000 });
const signatures = [
  /["\']v\d+["\']\s*:\s*["\'][0-9a-f]{64}["\']/i,
  /-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/,
  /\b(?:sk_(?:live|test)_|rk_(?:live|test)_|whsec_|gh[pousr]_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]{16,}/,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /postgres(?:ql)?:\/\/[^:\s/]+:(?!replace-me@)[^@\s]+@/i,
  /https?:\/\/[^/\s]+\/[^\s]*[?&](?:auth|token|access_token|api_key)=[A-Za-z0-9._%-]{16,}/i,
  /\b(?:FEED_KEYRING|LOCAL_FEED_KEY|CRON_SECRET|AWS_SECRET_ACCESS_KEY|CLERK_SECRET_KEY|STRIPE_SECRET_KEY)[ \t]*=[ \t]*["']?[A-Za-z0-9+/_-]{16,}/,
];
function check(name, text) {
  if (
    /(^|\/)(\.env(?!\.example$)(?:\..*)?|\.npmrc|[^/]+\.(pem|key|p12|pfx|tfstate))$/i.test(
      name,
    ) ||
    signatures.some((re) => re.test(text))
  ) {
    console.error("Potential credential in", name);
    process.exitCode = 1;
  }
}
for (const file of git("ls-files", "-co", "--exclude-standard", "-z").split(
  "\0",
)) {
  if (file && existsSync(file)) check(file, readFileSync(file, "utf8"));
}
check(
  "staged changes",
  git("diff", "--cached", "--no-ext-diff", "--no-textconv", "--unified=0")
    .split("\n")
    .filter((s) => s.startsWith("+"))
    .join("\n"),
);
if (process.argv.includes("--history")) {
  check(
    "Git history",
    git(
      "log",
      "--all",
      "--no-ext-diff",
      "--no-textconv",
      "-p",
      "--unified=0",
      "--format=",
    ),
  );
}
if (!process.exitCode) console.log("No matching credential patterns.");
