import { mkdirSync, copyFileSync } from "node:fs";
import { assets } from "../lib/server/landing.js";

// Never copy the entire site directory. Local builds can contain development ZIPs.
for (const asset of assets) {
  const target = new URL("../public/landing/" + asset, import.meta.url);
  mkdirSync(new URL(".", target), { recursive: true });
  copyFileSync(new URL("../../site/" + asset, import.meta.url), target);
}
