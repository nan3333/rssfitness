export class HttpError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export function json(data, status = 200) {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
}

export function errorResponse(error) {
  if (error instanceof HttpError) return json({ error: error.code }, error.status);
  if (error?.message === "DATABASE_UNAVAILABLE")
    return json({ error: "DATABASE_NOT_CONFIGURED" }, 503);
  if (["DATABASE_URL_NOT_CONFIGURED", "DATABASE_URL_INVALID", "DATABASE_CREDENTIALS_INVALID"].includes(error?.message))
    return json({ error: error.message }, 503);
  if (["DATABASE_CONNECTION_TIMEOUT", "DATABASE_CONNECTION_FAILED"].includes(error?.message))
    return json({ error: "DATABASE_UNAVAILABLE" }, 503);
  if (error?.message === "PRIVATE_FEED_ENCRYPTION_UNAVAILABLE")
    return json({ error: "PRIVATE_FEED_ENCRYPTION_NOT_CONFIGURED" }, 503);
  if (error?.message === "STRIPE_NOT_CONFIGURED" || error?.message === "APP_URL_NOT_CONFIGURED")
    return json({ error: "BILLING_NOT_CONFIGURED" }, 503);
  if (process.env.NODE_ENV !== "production") {
    // Provider and parser messages can include credentials or private URLs.
    const diagnostic = /^[A-Z0-9_]{2,48}$/.test(error?.code || "") ? error.code : "UNKNOWN";
    console.error("[pro] Request failed", { diagnostic });
    return json({ error: "REQUEST_FAILED", diagnostic }, 500);
  }
  // Do not serialize database or provider errors; they may contain private URLs.
  return json({ error: "REQUEST_FAILED" }, 500);
}

export async function readJson(request, maxBytes = 64_000) {
  const contentType = request.headers.get("content-type") || "";
  if (!contentType.toLowerCase().startsWith("application/json"))
    throw new HttpError(415, "JSON_REQUIRED");
  const declared = Number(request.headers.get("content-length") || 0);
  if (declared > maxBytes) throw new HttpError(413, "REQUEST_TOO_LARGE");
  if (!request.body) throw new HttpError(400, "INVALID_JSON");
  const reader = request.body.getReader();
  const chunks = [];
  let bytes = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new HttpError(413, "REQUEST_TOO_LARGE");
    }
    chunks.push(value);
  }
  const data = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.byteLength; }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(data);
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "INVALID_JSON");
  }
}

export async function readText(request, maxBytes = 64_000) {
  const declared = Number(request.headers.get("content-length") || 0);
  if (declared > maxBytes) throw new HttpError(413, "REQUEST_TOO_LARGE");
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks = [];
  let bytes = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new HttpError(413, "REQUEST_TOO_LARGE");
    }
    chunks.push(value);
  }
  const data = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.byteLength; }
  try { return new TextDecoder("utf-8", { fatal: true }).decode(data); }
  catch { throw new HttpError(400, "INVALID_BODY_ENCODING"); }
}
