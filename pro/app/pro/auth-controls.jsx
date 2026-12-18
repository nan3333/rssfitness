"use client";

import { Show, SignInButton, SignUpButton, useAuth, useClerk, useUser } from "@clerk/nextjs";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { plans, tiers } from "../../lib/plans.js";
import { clerkAppearance } from "../../lib/branding.js";
import { useReaderDarkMode } from "../../../src/reader-theme.jsx";
import { ReaderAccount } from "../../../src/reader-header.js";

export function ProSignIn({ children, className, destination = "/pro" }) {
  const appearance = clerkAppearance(useReaderDarkMode());
  return <SignInButton mode="modal" appearance={appearance} forceRedirectUrl={destination} signUpForceRedirectUrl={destination}>
    <button className={className}>{children}</button>
  </SignInButton>;
}

export function PlanChoices({ signedIn, tier = "pro" }) {
  const appearance = clerkAppearance(useReaderDarkMode());
  return <div className="planChoices">
    {plans.filter(option => option.tier === tier).map(({ id: plan, interval }) => {
      const destination = "/pro?plan=" + plan;
      const label = (interval === "monthly" ? "Monthly" : "Yearly") + " · $" + tiers[tier][interval];
      return signedIn
        ? <a className="cta" key={plan} href={destination}>{label}</a>
        : <SignUpButton key={plan} mode="modal" appearance={appearance} forceRedirectUrl={destination}
            signInForceRedirectUrl={destination}>
            <button className="cta">{label}</button>
          </SignUpButton>;
    })}
  </div>;
}

export function SwitchAccount() {
  const { user } = useUser();
  const { signOut } = useClerk();
  const email = user?.primaryEmailAddress?.emailAddress;
  return <button className="loginLink" onClick={() => signOut({ redirectUrl: "/pro" })}>
    {email ? "Sign out of " + email : "Sign out"} to switch accounts
  </button>;
}

export function AuthControls() {
  const { isLoaded, isSignedIn } = useAuth();
  const { user } = useUser();
  const { signOut } = useClerk();
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (isLoaded) router.refresh();
  }, [isLoaded, isSignedIn, router]);

  useEffect(() => {
    if (!menuOpen) return;
    document.querySelector("#proMenu [role=menuitem]")?.focus();
    function outside(event) {
      if (!event.target.closest(".accountControl")) setMenuOpen(false);
    }
    function escape(event) {
      if (event.key === "Escape") {
        setMenuOpen(false);
        document.getElementById("proAccount")?.focus();
      }
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [menuOpen]);

  async function logout() {
    if (!window.confirm("Sign out of RSS fitness Pro and disconnect all browser extensions? Offline changes that have not synced may be lost. Any device reconnects only after you sign in again."))
      return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/v1/devices/revoke-all", { method: "POST" });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "Could not sign out connected extensions");
      await signOut({ redirectUrl: "/pro" });
    } catch (reason) {
      setError(reason.message || "Could not sign out");
      setBusy(false);
    }
  }

  return (
    <>
      <Show when="signed-out">
        <ProSignIn className="primary">Log in to Pro</ProSignIn>
      </Show>
      <Show when="signed-in">
        <ReaderAccount connected avatar={user?.imageUrl} name={user?.fullName || user?.username}
          open={menuOpen} onToggle={() => setMenuOpen(!menuOpen)}>
          <Link href="/pro/account" role="menuitem" onClick={() => setMenuOpen(false)}>Account and billing</Link>
          {error && <p className="webAccountError" role="status">{error}</p>}
          <button role="menuitem" disabled={busy} onClick={logout}>{busy ? "Signing out…" : "Sign out of Pro"}</button>
        </ReaderAccount>
      </Show>
    </>
  );
}
