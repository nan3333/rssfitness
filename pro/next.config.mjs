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
    return [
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
  experimental: {
    externalDir: true,
    useLightningcss: true,
    // Preserve the page's selected color-scheme instead of baking in OS preference.
    lightningCssFeatures: { exclude: ["light-dark"] },
  },
};

export default nextConfig;
