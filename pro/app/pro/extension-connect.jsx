"use client";

import { useAuth, useUser } from "@clerk/nextjs";
import { useEffect, useRef, useState } from "react";
import { ProSignIn } from "./auth-controls.jsx";

const pendingKey = "rssfitness.extension-connect-code";
const browsers = { chrome: "Chrome", edge: "Edge", firefox: "Firefox", safari: "Safari" };

export function normalizeCode(raw) {
  const code = raw.trim().toUpperCase();
  return /^[A-Z2-9]{5}-?[A-Z2-9]{5}$/.test(code)
    ? code.slice(0, 5) + "-" + code.slice(-5)
    : "";
}

async function send(action, body, signal) {
  const response = await fetch("/api/v1/devices/" + action, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    redirect: "error",
    signal,
  });
  if (!response.ok) throw Error("Connection unavailable");
  return response.json();
}

// Mount with a fresh key for each identity and code. Only a user action
// in the reviewed state can send an approval, including after sign-in.
export function ConnectionReview({ userCode, onClose }) {
  const { user } = useUser();
  const userId = user?.id;
  const [device, setDevice] = useState(null);
  const [state, setState] = useState("checking");
  const [matched, setMatched] = useState(false);
  const submitted = useRef(false);

  useEffect(() => {
    if (!userId) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer;
    send("review", { userCode, userId }, signal).then((result) => {
      if (signal.aborted) return;
      const remaining = Date.parse(result.expiresAt) - Date.now();
      if (!Object.hasOwn(browsers, result.platform) || !(remaining > 0)) throw Error();
      setDevice(result);
      setState("review");
      timer = setTimeout(() => {
        if (!submitted.current) setState("error");
      }, remaining);
    }).catch(() => {
      if (!signal.aborted) setState("error");
    });
    return () => { clearTimeout(timer); controller.abort(); };
  }, [userCode, userId]);

  async function approve() {
    if (!matched || state !== "review" || submitted.current) return;
    if (Date.parse(device.expiresAt) <= Date.now()) return setState("error");
    submitted.current = true;
    setState("approving");
    try {
      const result = await send("approve", { userCode, userId, confirmed: true }, AbortSignal.timeout(15_000));
      if (result.approved !== true || result.platform !== device.platform) throw Error();
      setState("approved");
    } catch {
      setState("error");
    }
  }

  const account = user?.primaryEmailAddress?.emailAddress || user?.username || userId;
  const messages = {
    checking: "Checking the connection request…",
    approving: "Approving this browser…",
    approved: "Browser approved. Return to the extension to finish connecting.",
    error: "This request expired or couldn’t be verified. Start again from the extension with an active Pro account.",
  };
  return <div className="extensionConnectStatus" data-state={state === "approved" ? "connected" : state}>
    {state === "review" ? <div style={{ overflowWrap: "anywhere" }}>
      <strong>Connect {browsers[device.platform]} to {account}?</strong>{" "}
      This extension will be able to read and change your Pro library.
      Decline if you didn’t start this request or received a code from someone else.
      <div style={{ marginBlock: 8 }}><label>
        <input type="checkbox" style={{ width: 16, height: 16, verticalAlign: "middle", margin: 0 }}
          checked={matched} onChange={event => setMatched(event.target.checked)} />{" "}
        I started this connection and my extension shows <strong>{userCode}</strong>.
      </label></div>
      <button type="button" onClick={onClose}>Decline</button>{" "}
      <button type="button" className="primary" disabled={!matched} onClick={approve}>Approve connection</button>
    </div> : <span role="status">{messages[state]}</span>}
    {state !== "approving" && <button type="button" aria-label="Dismiss connection message" onClick={onClose}>×</button>}
  </div>;
}

export function ExtensionConnect({ promptSignIn = false }) {
  const { isLoaded, isSignedIn, userId } = useAuth();
  const [code, setCode] = useState("");
  useEffect(() => {
    // The fragment is untrusted. Carry a code across the sign-in redirect
    // only, then consume it even if the user leaves without approving.
    const prefix = "#rss-extension=";
    if (location.hash.startsWith(prefix)) {
      const incoming = normalizeCode(location.hash.slice(prefix.length));
      history.replaceState(null, "", location.pathname + location.search);
      sessionStorage.setItem(pendingKey, incoming);
    }
    const pending = normalizeCode(sessionStorage.getItem(pendingKey) || "");
    if (pending) setCode(pending);
    if (!promptSignIn) sessionStorage.removeItem(pendingKey);
  }, [promptSignIn]);

  function dismiss() {
    sessionStorage.removeItem(pendingKey);
    setCode("");
  }

  if (!isLoaded || !code) return null;
  if (promptSignIn) return <div className="extensionConnectStatus">
    <span role="status">{isSignedIn
      ? "Choose Pro or Supporter to review your browser connection."
      : <>Already subscribed? <ProSignIn className="loginLink">Sign in to review the connection</ProSignIn></>}</span>
    <button aria-label="Dismiss connection message" onClick={dismiss}>×</button>
  </div>;
  return isSignedIn && <ConnectionReview key={userId + code} userCode={code} onClose={dismiss} />;
}
