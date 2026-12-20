"use client";

import { useEffect, useState } from "react";
import { plans as billingPlans } from "../../lib/plans.js";
import { SwitchAccount } from "./switch-account.jsx";

export default function SubscriptionGate({ children, plans }) {
  const [screen, setScreen] = useState("checking");
  const [message, setMessage] = useState("Checking your subscription…");

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer;
    const url = new URL(window.location.href);
    const plan = url.searchParams.get("plan");
    const complete = url.searchParams.get("checkout") === "complete";

    async function check(attempt = 0) {
      try {
        const response = await fetch("/api/v1/billing/status", { cache: "no-store", signal });
        if (!response.ok) throw new Error();
        const account = await response.json();
        if (signal.aborted) return;
        if (["active", "trialing", "grace"].includes(account.status)) {
          if (complete || plan) window.history.replaceState(null, "", "/pro");
          setScreen("reader");
          return;
        }
        if (account.status !== "inactive") throw new Error();
        if (account.paymentDue) {
          setScreen("overdue");
          setMessage("Your payment is overdue. Open billing to pay the outstanding invoice and resume sync.");
          return;
        }
        if (complete) {
          // Stripe can redirect before the subscription webhook arrives.
          setMessage("Confirming your subscription…");
          if (attempt < 6) timer = setTimeout(() => check(attempt + 1), 2000);
          else {
            setScreen("retry");
            setMessage("Your payment is still being confirmed. Check again before starting another checkout.");
          }
          return;
        }
        if (!billingPlans.some(option => option.id === plan)) {
          setScreen("plans");
          return;
        }
        window.history.replaceState(null, "", "/pro");
        setMessage("Opening secure checkout…");
        const checkout = await fetch("/api/v1/billing/checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ plan }),
          signal,
        });
        if (checkout.status === 409) {
          location.replace("/pro");
          return;
        }
        if (checkout.status === 503) {
          const { error } = await checkout.json();
          if (signal.aborted) return;
          if (error === "CHECKOUT_PAUSED") {
            setScreen("plans");
            return;
          }
          if (error === "CHECKOUT_CAPACITY_REACHED") {
            setScreen("full");
            setMessage("We're at capacity for new subscriptions. You can keep using the free extension.");
            return;
          }
        }
        if (!checkout.ok) throw new Error();
        const result = await checkout.json();
        if (!result.url) throw new Error();
        if (!signal.aborted) location.replace(result.url);
      } catch {
        if (signal.aborted) return;
        setScreen("retry");
        setMessage("Couldn’t reach billing. Please try again.");
      }
    }
    check();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, []);

  if (screen === "reader") return children;
  if (screen === "plans") return plans;
  return <main className="shell narrow">
    <p role="status">{message}</p>
    {screen === "overdue" && <a href="/pro/account">Account and billing</a>}
    {screen === "full" && <a href="/support">Contact support</a>}
    {screen === "retry" && <button onClick={() => location.reload()}>Try again</button>}
    <SwitchAccount />
  </main>;
}
