import { NextResponse } from "next/server";
import { clerkMiddleware } from "@clerk/nextjs/server";
import { scriptPolicy } from "./lib/server/script-policy.js";

const configured = Boolean(
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY && process.env.CLERK_SECRET_KEY,
);
function render(request) {
  if (!/^\/(?:pro|demo|support)(?:\/|$)/.test(request.nextUrl.pathname))
    return NextResponse.next();

  // Keep the enforced response policy in next.config separate from this trial.
  const { headers, policy } = scriptPolicy(request.headers);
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
