import { requireDeviceAccount } from "../../../../../lib/server/auth.js";
import { clerkUserForAccount } from "../../../../../lib/server/clerk-profile.js";
import { errorResponse, json } from "../../../../../lib/server/http.js";

const MAX_AVATAR_BYTES = 512 * 1024;
const allowedTypes = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

export async function GET(request) {
  try {
    const { accountId } = await requireDeviceAccount(request);
    const user = await clerkUserForAccount(accountId);
    let imageUrl;
    try { imageUrl = new URL(user.imageUrl); } catch { return json({ error: "AVATAR_UNAVAILABLE" }, 404); }
    if (imageUrl.protocol !== "https:" || imageUrl.hostname !== "img.clerk.com")
      return json({ error: "AVATAR_UNAVAILABLE" }, 404);

    let upstream;
    try {
      upstream = await fetch(imageUrl, {
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      return json({ error: "AVATAR_UNAVAILABLE" }, 502);
    }
    if (!upstream.ok || !upstream.body)
      return json({ error: "AVATAR_UNAVAILABLE" }, 502);
    const contentType = (upstream.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!allowedTypes.has(contentType)) return json({ error: "AVATAR_UNAVAILABLE" }, 415);
    const declaredSize = Number(upstream.headers.get("content-length") || 0);
    if (declaredSize > MAX_AVATAR_BYTES) return json({ error: "AVATAR_TOO_LARGE" }, 413);

    const reader = upstream.body.getReader();
    const chunks = [];
    let size = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_AVATAR_BYTES) {
        await reader.cancel().catch(() => {});
        return json({ error: "AVATAR_TOO_LARGE" }, 413);
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return new Response(bytes, {
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(size),
        "Cache-Control": "private, max-age=600, no-transform",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
