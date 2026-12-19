"use client";

import { useClerk, useUser } from "@clerk/nextjs";
import { useState } from "react";

// Keep this action independent of both billing and device API availability.
export function SwitchAccount() {
  const { user } = useUser();
  const { signOut } = useClerk();
  const [state, setState] = useState("ready");
  const name = user?.primaryEmailAddress?.emailAddress || user?.username;
  async function leave() {
    setState("leaving");
    try {
      await signOut({ redirectUrl: "/pro" });
    } catch {
      setState("failed");
    }
  }
  return <div>
    <button type="button" className="loginLink" style={{ whiteSpace: "normal", overflowWrap: "anywhere" }}
      disabled={state === "leaving"} onClick={leave}>
      {name ? "Sign out of " + name : "Sign out"} on the web
    </button>
    <p className="muted" role="status">{state === "failed"
      ? "Couldn’t sign out. Please try again before leaving this browser."
      : "You can then switch accounts. Connected extensions stay signed in."}</p>
  </div>;
}
