// Build a Vercel inline deployment from allowlisted sources, never .env or local downloads.
import fs from "node:fs";
import path from "node:path";

export function stagingFiles(jobs) {
  const paths = [
    "package.json", "package-lock.json", "pro/package.json", "pro/package-lock.json",
    "pro/app/api/cron/collect/route.js", "pro/app/api/webhooks/stripe/route.js",
  ];
  const dirs = ["pro/lib", "pro/worker", "packages/reader-core"];
  if (jobs) {
    paths.push("pro/monitor/route.js", "pro/monitor/run.js", "pro/monitor/store.js", "pro/monitor/privacy.js",
      "pro/scripts/pilot-alerts.js", "pro/scripts/collection-health.js", "pro/scripts/worker-scope.js",
      "pro/scripts/monitor.js", "pro/scripts/foundermail.js");
  } else {
    paths.push("build.js", "pro/public/icon.png", "pro/next.config.mjs", "pro/proxy.js",
      "pro/public/samples/blue-hour.svg", "pro/public/samples/last-train.mp3",
      "pro/public/samples/wave.mp4", "pro/public/samples/wave.webm",
      "pro/scripts/stage-site.js", "pro/scripts/nonce-loader.cjs",
      "site/index.html", "site/privacy.html", "site/demo.js",
      "site/import-opml.html", "site/reader.png", "site/pro-reader.png",
      "site/theme.js", "site/style.css", "src/reader.css");
    dirs.push("pro/app", "src");
  }
  for (const dir of dirs) {
    for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
      const file = path.join(entry.parentPath, entry.name).replaceAll("\\", "/");
      if (!entry.isFile() || !/\.(js|jsx|css)$/.test(file) || file.includes("node_modules")) continue;
      if (dir === "src" && !/^src\/(reader-.*|article\.js|core\.js|library\.js|sidebar\.js)$/.test(file)) continue;
      paths.push(file);
    }
  }
  const files = [...new Set(paths)].map(file => {
    if (path.resolve(file) !== fs.realpathSync(file) || file.includes(".env"))
      throw Error("Unexpected staging source");
    const encoding = /\.(png|mp3|mp4|webm)$/.test(file) ? "base64" : "utf-8";
    // Only the staging jobs bundle mounts the monitor as a Next.js route.
    const destination = file === "pro/monitor/route.js" ? "pro/app/api/cron/monitor/route.js" : file;
    return { file: destination, encoding, data: fs.readFileSync(file, encoding) };
  });
  const config = JSON.parse(fs.readFileSync("pro/vercel.json", "utf8"));
  if (jobs) {
    // An inert publisher for scheduled staging probes. Never fetch an
    // external publisher for load tests or ship this file in the live app.
    files.push({ file: "pro/public/qa-feed.xml", encoding: "utf-8", data:
      '<rss version="2.0"><channel><title>Staging</title><link>https://rssfitness-staging-jobs.vercel.app/</link>' +
      '<description>Collection rehearsal</description><item><guid isPermaLink="false">fixture</guid>' +
      '<title>Scheduled test</title><description>One item</description></item></channel></rss>' });
    config.buildCommand = "npm run build";
    config.installCommand = 'test "$STAGING_JOBS" = 1 && ' + config.installCommand;
    // Rehearse the live cadence on the separate jobs slot only.
    if (config.crons?.length !== 1 || config.crons[0].path !== "/api/cron/collect" ||
        config.crons[0].schedule !== "* * * * *") throw Error("Unexpected staging collection schedule");
    config.crons.push({ path: "/api/cron/monitor", schedule: "12,27,42,57 * * * *" });
    files.push({file:"pro/next.config.mjs",encoding:"utf-8",data:
      'import path from "node:path"; export default {turbopack:{root:path.resolve("..")},serverExternalPackages:["pg"],poweredByHeader:false};'});
  } else {
    config.installCommand = 'test "$VERCEL_ENV" = preview && ' + config.installCommand;
    delete config.crons;
  }
  files.push({file:"pro/vercel.json",encoding:"utf-8",data:JSON.stringify(config)});
  return {files, projectSettings: {rootDirectory:"pro",sourceFilesOutsideRootDirectory:true,
    framework:"nextjs",nodeVersion:"22.x",installCommand:config.installCommand,buildCommand:config.buildCommand}};
}
