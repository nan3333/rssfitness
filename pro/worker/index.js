import { collectBatch } from "./collect.js";
import { fileURLToPath } from "node:url";

// Next.js loads .env.local for the web app, but the standalone worker is plain
// Node. Load the same local config here; externally supplied env vars win.
try {
  process.loadEnvFile(fileURLToPath(new URL("../.env.local", import.meta.url)));
} catch (error) {
  if (error?.code !== "ENOENT") throw error;
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let stopping = false;
process.on("SIGTERM", () => { stopping = true; });
process.on("SIGINT", () => { stopping = true; });

if (!process.env.DATABASE_URL_WORKER) {
  console.error("Set DATABASE_URL_WORKER to the restricted pro_worker database role.");
  process.exitCode = 1;
} else {
  while (!stopping) {
    try {
      const result = await collectBatch();
      if (!result.count) await pause(3_000);
      else if (result.failed) console.warn("Collection incomplete", result);
      else console.info("Collection completed", result);
    } catch (error) {
      const code = error?.message === "WORKER_DATABASE_UNAVAILABLE" ? error.message : "WORKER_BATCH_FAILED";
      console.warn("Collector batch failed", { code });
      await pause(5_000);
    }
  }
}
