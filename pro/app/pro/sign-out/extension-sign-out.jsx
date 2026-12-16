"use client";

import { useAuth, useClerk } from "@clerk/nextjs";
import { useEffect, useRef, useState } from "react";

export default function ExtensionSignOut() {
  const { isLoaded, isSignedIn, sessionId } = useAuth();
  const { signOut } = useClerk();
  const started = useRef(false);
  const [message, setMessage] = useState("Checking your Pro session…");

  useEffect(() => {
    if (!isLoaded || started.current) return;
    started.current = true;
    const deviceId = location.hash.slice(1);
    history.replaceState(null, "", location.pathname);
    if (!isSignedIn) {
      location.replace("/pro");
      return;
    }
    async function finish() {
      const response = await fetch("/api/v1/devices/check-sign-out", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceId, sessionId }),
      });
      if (!response.ok) throw new Error();
      const { matches } = await response.json();
      if (!matches) {
        setMessage("This web account didn’t match a recent extension sign-out. It’s still signed in.");
        return;
      }
      setMessage("Signing out of RSS fitness Pro…");
      await signOut({ sessionId, redirectUrl: "/pro" });
    }
    finish().catch(() => setMessage("Couldn’t complete web sign-out. Open Pro to check your account and sign out manually."));
  }, [isLoaded, isSignedIn, sessionId, signOut]);

  return <main className="shell narrow">
    <p role="status">{message}</p>
    <a href="/pro">Open Pro</a>
  </main>;
}
