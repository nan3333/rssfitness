// Only forward a server-generated nonce to Next and Clerk. Avoid remote
// reporting because browser reports can include sensitive URLs.
export function scriptPolicy(incoming) {
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64");
  const policy = `script-src 'nonce-${nonce}' 'strict-dynamic'; script-src-attr 'none'; report-to local-trial`;
  const headers = new Headers(incoming);
  headers.set("x-nonce", nonce);
  // Vercel can strip both standard CSP request headers before rendering.
  // Always overwrite the internal copy, including on a forged client request.
  headers.set("x-rss-script-policy", policy);
  // Next reads the first available policy, not x-nonce, for framework
  // scripts. Replace both inputs so either can survive the proxy hop.
  headers.set("Content-Security-Policy", policy);
  headers.set("Content-Security-Policy-Report-Only", policy);
  return { headers, policy };
}
