import { NextResponse } from "next/server";
import { clerkMiddleware } from "@clerk/nextjs/server";

const configured = Boolean(
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY && process.env.CLERK_SECRET_KEY,
);
const passThrough = () => NextResponse.next();

export default configured ? clerkMiddleware() : passThrough;

export const config = {
  matcher: ["/pro/:path*", "/api/v1/:path*", "/__clerk/:path*"],
};
