"use client";

import { useEffect, useRef, useState } from "react";
import { tiers } from "../../../lib/plans.js";
import { ActiveFeeds } from "./active-feeds.jsx";

function subscribed(account) {
  return ["trialing", "active", "grace"].includes(account.status);
}

export default function BillingControls({ configured }) {
  const [account, setAccount] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [checking, setChecking] = useState(false);
  const [retry, setRetry] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const firstSchedule = useRef();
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
    const url = new URL(location.href);
    const returning = url.searchParams.get("billing") === "return";
    const since = Number(url.searchParams.get("since"));
    const delays = [700, 1200, 2000];
    let timer;
    setRetry(false);
    setChecking(returning);
    setMessage("");
    async function check(attempt = 0) {
      try {
        const response = await fetch("/api/v1/billing/status", {
          cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
        });
        const body = await response.json();
        if (signal.aborted) return;
        if (!response.ok)
          throw new Error(body.error || "Unable to read account status");
        if (returning && body.status === "active") {
          // The portal can return before Stripe's signed callback. Never
          // label an unchanged pre-portal schedule as a confirmed result.
          firstSchedule.current ??= { value: body.cancelAtPeriodEnd };
          const recent = Number.isSafeInteger(since) && since > 0 &&
            Date.parse(body.billingUpdatedAt) > since;
          const changed = firstSchedule.current.value !== body.cancelAtPeriodEnd;
          // Multiple changes can happen in one visit. The first new webhook
          // may describe an intermediate cancellation followed by resumption.
          const settling = refresh === 0 && attempt < delays.length;
          if (settling || typeof body.cancelAtPeriodEnd !== "boolean" || (!recent && !changed)) {
            setAccount({ ...body, cancelAtPeriodEnd: null });
            if (attempt < delays.length) {
              timer = setTimeout(() => check(attempt + 1), delays[attempt]);
              return;
            }
            setChecking(false);
            setRetry(true);
            setMessage("No billing change confirmed yet.");
            return;
          }
        }
        setAccount(body);
        setChecking(false);
        if (returning) {
          url.searchParams.delete("billing");
          url.searchParams.delete("since");
          history.replaceState(history.state, "", url);
        }
      } catch (error) {
        if (signal.aborted) return;
        setChecking(false);
        setRetry(true);
        setMessage(error.message);
      }
    }
    check();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [configured, refresh]);
  const refreshButton = (retry || (account?.hasCustomer && !checking)) &&
    <button disabled={busy} onClick={() => setRefresh(n => n + 1)}>Refresh billing status</button>;
  if (!configured)
    return (
      <p className="status">Billing is unavailable in this environment.</p>
    );
  if (!account)
    return <><p role="status">{message || "Checking subscription…"}</p>{refreshButton}</>;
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
          {new Date(account.currentPeriodEnd).toLocaleString()} to keep your {plan.name} access and feed updates.
        </p>
      ) : account.paymentDue && !active ? (
        <p role="status">Sync and feed updates are paused. Use Manage billing to pay the outstanding invoice.</p>
      ) : account?.currentPeriodEnd && (
        <p className="muted">
          {account.status === "active" && account.cancelAtPeriodEnd === true ? "Ends on" :
            account.status === "active" && account.cancelAtPeriodEnd === false ? "Renews on" :
            active ? "Current period ends" : "Last period ended"}{" "}
          {new Date(account.currentPeriodEnd).toLocaleDateString()}.
          {!checking && account.status === "active" && typeof account.cancelAtPeriodEnd !== "boolean" &&
            account.hasCustomer && " Check Manage billing for the renewal schedule."}
        </p>
      )}
      {active && (
        <p>
          <a href="/pro">Open your library</a>
        </p>
      )}
      {!active && !account.paymentDue && <p><a href="/pro">Choose Pro or Supporter</a></p>}
      {account.hasCustomer && (
        <button disabled={busy} onClick={openPortal}>
          Manage billing
        </button>
      )}
      <p role="status" className="status">
        {message || (checking && "Checking for billing changes…")}
      </p>
      {refreshButton}
    </div>
  );
}
