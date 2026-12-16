import ExtensionSignOut from "./extension-sign-out.jsx";

export default function SignOutPage() {
  if (!process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY || !process.env.CLERK_SECRET_KEY)
    return <main className="shell narrow"><p>Sign-in is unavailable.</p><a href="/pro">Back to Pro</a></main>;
  return <ExtensionSignOut />;
}
