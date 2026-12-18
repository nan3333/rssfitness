import { ClerkProvider } from "@clerk/nextjs";

export default function ProLayout({ children }) {
  if (!process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY || !process.env.CLERK_SECRET_KEY)
    return children;
  return <ClerkProvider>{children}</ClerkProvider>;
}
