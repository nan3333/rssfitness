import { assets } from "./lib/server/landing.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: process.env.STANDALONE === "1" ? "standalone" : undefined,
  async rewrites() {
    return {
      beforeFiles: ["", ...assets].map((asset) => ({
        source: "/" + asset,
        destination:
          (process.env.PAGES_ORIGIN ? "/pages-origin/" : "/landing/") +
          (asset || "index.html"),
      })),
    };
  },
  async headers() {
    // Let crawlers see the exclusion on utility pages. Authentication remains separate.
    const noIndex = process.env.VERCEL_ENV === "preview"
      ? ["/:path*"]
      : ["/pro/account/:path*", "/pro/connect/:path*", "/pro/sign-out", "/demo", "/api/:path*"];
    return [
      // These pages are static files. Their scripts load from our own origin.
      ...["/", "/index.html", "/privacy.html", "/import-opml.html", "/landing/:file*.html"].map(source => ({
        source,
        headers: [{
          key: "Content-Security-Policy-Report-Only",
          value: "script-src 'self'; script-src-attr 'none'; report-to local-trial",
        }],
      })),
      ...noIndex.map((source) => ({
        source,
        headers: [{ key: "X-Robots-Tag", value: "noindex" }],
      })),
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "no-referrer" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
          },
        ],
      },
    ];
  },
  poweredByHeader: false,
  serverExternalPackages: ["pg"],
  outputFileTracingRoot: root,
  turbopack: {
    root,
    rules: {
      "get-script-nonce-from-header.js": { loaders: ["./scripts/nonce-loader.cjs"] },
    },
  },
  experimental: {
    externalDir: true,
    useLightningcss: true,
    // Preserve the page's selected color-scheme instead of baking in OS preference.
    lightningCssFeatures: { exclude: ["light-dark"] },
  },
};

export default nextConfig;
