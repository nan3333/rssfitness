import { ClerkProvider } from "@clerk/nextjs";
import { headers } from "next/headers";

export default async function ProLayout({ children }) {
  if (!process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY || !process.env.CLERK_SECRET_KEY)
    return children;
  return <ClerkProvider nonce={(await headers()).get("x-nonce")}>{children}</ClerkProvider>;
}
