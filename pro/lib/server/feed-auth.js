import { hasLoginCredentials } from "../../../packages/reader-core/privacy.js";

export function validatePrivateFeedUrl(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new Error("INVALID_FEED_URL"); }
  if (hasLoginCredentials(url)) throw new Error("INVALID_FEED_AUTH");
  if (url.protocol !== "https:" || url.port || !url.hostname) throw new Error("HTTPS_FEED_REQUIRED");
  url.hash = "";
  return url;
}

export function validateFeedAuth(auth) {
  if (auth == null) return null;
  if (auth.type !== "bearer" || typeof auth.token !== "string" ||
      !/^[A-Za-z0-9._~+/-]+=*$/.test(auth.token) || auth.token.length > 4096 ||
      Object.keys(auth).some(key => key !== "type" && key !== "token"))
    throw new Error("INVALID_FEED_AUTH");
  return { type: "bearer", token: auth.token };
}
