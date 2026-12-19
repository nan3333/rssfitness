"use client";

import { useEffect, useState } from "react";
import { tiers } from "../../../lib/plans.js";
import { ActiveFeeds } from "./active-feeds.jsx";

function subscribed(account) {
  return ["trialing", "active", "grace"].includes(account.status);
}

export default function BillingControls({ configured }) {
  const [account, setAccount] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function openPortal() {
    setBusy(true);
    setMessage("Opening secure billing page…");
    try {
      const response = await fetch("/api/v1/billing/portal", { method: "POST" });
      const result = await response.json();
      if (!response.ok)
        throw new Error(result.error || "Billing request failed");
      location.assign(result.url);
    } catch (error) {
      setBusy(false);
      setMessage(error.message);
    }
  }
  useEffect(() => {
    if (!configured) return;
    const controller = new AbortController();
    const { signal } = controller;
    fetch("/api/v1/billing/status", { cache: "no-store", signal })
      .then(async (response) => {
        const body = await response.json();
        if (signal.aborted) return;
        if (!response.ok)
          throw new Error(body.error || "Unable to read account status");
        setAccount(body);
      })
      .catch((error) => {
        if (!signal.aborted) setMessage(error.message);
      });
    return () => controller.abort();
  }, [configured]);
  if (!configured)
    return (
      <p className="status">Billing is unavailable in this environment.</p>
    );
  if (!account)
    return <p role="status">{message || "Checking subscription…"}</p>;
  const active = subscribed(account);
  const plan = tiers[account.tier] ?? tiers.pro;
  return (
    <div className="billingControls">
      <p>
        Plan status: <strong>{account?.status || "Loading…"}</strong>
      </p>
      {active && <p>{plan.name} · Up to {plan.feedLimit} active feeds</p>}
      {active && <ActiveFeeds />}
      {active && account.tier === "plus" && <p>Switching to Pro pauses feeds above 100.
        Your stars stay saved. You can choose the active 100 here after switching.</p>}
      {account.status === "grace" ? (
        <p role="status">
          Your renewal payment failed. Pay the outstanding invoice by{" "}
          {new Date(account.currentPeriodEnd).toLocaleString()} to keep Pro access and feed updates.
        </p>
      ) : account.paymentDue && !active ? (
        <p role="status">Pro access and feed updates are paused. Use Manage billing to pay the outstanding invoice.</p>
      ) : account?.currentPeriodEnd && (
        <p className="muted">
          Current period ends{" "}
          {new Date(account.currentPeriodEnd).toLocaleDateString()}.
        </p>
      )}
      {active && (
        <p>
          <a href="/pro">Open your library</a>
        </p>
      )}
      {!active && !account.paymentDue && <p><a href="/pro">Choose a Pro plan</a></p>}
      {account.hasCustomer && (
        <button disabled={busy} onClick={openPortal}>
          Manage billing
        </button>
      )}
      <p role="status" className="status">
        {message}
      </p>
    </div>
  );
}
