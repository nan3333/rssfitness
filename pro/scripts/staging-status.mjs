// Local stdio MCP. No account login, credentials, arbitrary URLs, logs or writes.
import { createInterface } from "node:readline";
import manifest from "../../package.json" with { type: "json" };

const inputs = { type: "object", properties: {}, additionalProperties: false };
const tools = [
  {
    name: "check_staging",
    description: "Probe access controls on the two RSS fitness Vercel staging sites.",
  },
  {
    name: "list_staging_runs",
    description:
      "Recent push workflows for the paired RSS fitness staging deployment. CI status, not live deployment metadata.",
  },
].map((tool) => ({
  ...tool,
  inputSchema: inputs,
  annotations: { readOnlyHint: true, destructiveHint: false },
}));

async function get(url) {
  return fetch(url, {
    redirect: "manual",
    signal: AbortSignal.timeout(8000),
    headers: { "User-Agent": "rssfitness-staging-status" },
  });
}

async function run({ name, arguments: args = {} }) {
  if (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).length)
    throw Error("No parameters accepted");
  if (name === "check_staging") {
    const web = await get(manifest.stagingOrigin + "/pro");
    await web.body?.cancel();
    const jobs = await get("https://rssfitness-staging-jobs.vercel.app/api/cron/collect");
    await jobs.body?.cancel();
    return {
      rssfitness: {
        status: web.status,
        authRedirect: web.status === 302 && web.headers.get("location")?.startsWith("https://vercel.com/"),
      },
      "rssfitness-staging-jobs": { status: jobs.status, denied: jobs.status === 401 },
    };
  }
  if (name === "list_staging_runs") {
    const response = await get(
      "https://api.github.com/repos/nan3333/rssfitness/actions/workflows/build.yml/runs?branch=codex%2Fstaging&event=push&per_page=5",
    );
    if (!response.ok) throw Error("Status unavailable");
    const { workflow_runs } = await response.json();
    return workflow_runs.map(({ id, head_sha, status, conclusion, updated_at }) => ({
      id,
      head_sha,
      status,
      conclusion,
      updated_at,
    }));
  }
  throw Error("Unknown tool");
}

async function respond({ id, method, params }) {
  if (id == null) return;
  const reply = (message) => console.log(JSON.stringify({ jsonrpc: "2.0", id, ...message }));
  if (method === "initialize")
    return reply({
      result: {
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "rssfitness-staging", version: "1.0.0" },
      },
    });
  if (method === "ping") return reply({ result: {} });
  if (method === "tools/list") return reply({ result: { tools } });
  if (method !== "tools/call") return reply({ error: { code: -32601, message: "Unsupported method" } });
  try {
    const data = await run(params);
    reply({ result: { content: [{ type: "text", text: JSON.stringify(data) }] } });
  } catch {
    reply({
      result: {
        isError: true,
        content: [{ type: "text", text: "Invalid request or staging status unavailable." }],
      },
    });
  }
}

for await (const line of createInterface({ input: process.stdin })) {
  try {
    await respond(JSON.parse(line));
  } catch {
    console.log(
      JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid request" } }),
    );
  }
}
