"use client";

import { useAuth } from "@clerk/nextjs";
import SubscriptionGate from "./subscription-gate.jsx";

export default function ProSession({ initialSignedIn, landing, plans, children }) {
  const { isLoaded, isSignedIn, userId } = useAuth();
  if (!isLoaded) {
    return initialSignedIn ? <p role="status">Checking your account…</p> : landing;
  }
  if (!isSignedIn) return landing;
  return <SubscriptionGate key={userId} plans={plans}>{children}</SubscriptionGate>;
}
