// Only stagingFiles(true) mounts this template at app/api/cron/monitor.
import { handle } from "../../../../monitor/run.js";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(request) {
  return handle(request, "primary");
}

export async function POST(request) {
  return handle(request, "drill");
}
