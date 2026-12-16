import Link from "next/link";
import { Show } from "@clerk/nextjs";
import { AuthControls } from "../auth-controls.jsx";
import ApproveButton from "./approve-button.jsx";

const configured = Boolean(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY && process.env.CLERK_SECRET_KEY);

export default async function ConnectPage() {
  if (!configured) return <main className="shell"><section className="card narrow"><h1>Browser connection unavailable</h1><p>Identity is not configured on this server.</p></section></main>;
  return <main className="shell"><section className="card narrow">
    <Link className="brand" href="/pro">RSS fitness Pro</Link>
    <h1>Connect this browser</h1>
    <>
      <p>Enter the short code shown in your extension. The code expires after ten minutes.</p>
      <Show when="signed-out"><p>Sign in to the one-person account you want to connect.</p><AuthControls /><p className="muted">After sign-in, approve the code shown by your extension.</p></Show>
      <Show when="signed-in"><ApproveButton /><p className="muted">Only approve if this code matches the one displayed by RSS fitness.</p></Show>
    </>
  </section></main>;
}
