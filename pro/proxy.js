import { NextResponse } from "next/server";
import { clerkMiddleware } from "@clerk/nextjs/server";

const configured = Boolean(
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY && process.env.CLERK_SECRET_KEY,
);
function render(request) {
  if (!/^\/(?:pro|demo|support)(?:\/|$)/.test(request.nextUrl.pathname))
    return NextResponse.next();

  // Only forward the server-generated nonce to Next and Clerk. The enforced
  // policy in next.config remains separate. No remote reporting endpoint:
  // raw browser reports can contain a sensitive document or resource URL.
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64");
  const policy = `script-src 'nonce-${nonce}' 'strict-dynamic'; script-src-attr 'none'; report-to local-trial`;
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", policy);
  headers.delete("Content-Security-Policy-Report-Only");
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy-Report-Only", policy);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

const withIdentity = configured && clerkMiddleware((_auth, request) => render(request));
export default function proxy(request, event) {
  const path = request.nextUrl.pathname;
  if (withIdentity && path !== "/demo" && path !== "/support") return withIdentity(request, event);
  return render(request);
}

export const config = {
  matcher: ["/pro/:path*", "/demo", "/support", "/api/v1/:path*", "/__clerk/:path*"],
};
