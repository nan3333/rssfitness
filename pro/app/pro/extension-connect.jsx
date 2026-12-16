"use client";

import { useAuth } from "@clerk/nextjs";
import { useEffect, useRef, useState } from "react";
import { ProSignIn } from "./auth-controls.jsx";

const pendingKey = "rssfitness.extension-connect-code";

export function ExtensionConnect({ promptSignIn = false }) {
  const { isLoaded, isSignedIn } = useAuth();
  const [message, setMessage] = useState("");
  const [state, setState] = useState("pending");
  const attempted = useRef(false);

  useEffect(() => {
    // The short-lived user code travels in the URL fragment, which browsers
    // do not send to the server. Keep it in this tab across a sign-in redirect.
    const match = /^#rss-extension=([A-Z2-9-]{10,11})$/i.exec(location.hash);
    if (match) {
      sessionStorage.setItem(pendingKey, match[1].toUpperCase());
      history.replaceState(null, "", location.pathname + location.search);
    }
  }, []);

  useEffect(() => {
    if (!isLoaded || attempted.current) return;
    const userCode = sessionStorage.getItem(pendingKey);
    if (!userCode) return;
    if (promptSignIn) {
      setMessage(isSignedIn
        ? "Choose a Pro plan to finish connecting your extension."
        : "Choose a plan to connect your extension. Already subscribed?");
      return;
    }
    if (!isSignedIn) return;
    attempted.current = true;
    setMessage("Connecting the extension to this account…");
    fetch("/api/v1/devices/approve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userCode }),
    }).then(async (response) => {
      const result = await response.json().catch(() => ({}));
      if (response.status === 402) {
        location.replace("/pro");
        return;
      }
      if (!response.ok) throw new Error(result.error || "Extension connection failed");
      sessionStorage.removeItem(pendingKey);
      setState("connected");
      setMessage("Extension connected. Return to the extension to choose which local feeds to import. You can also choose Import local library from its account menu later.");
    }).catch(() => {
      attempted.current = false;
      sessionStorage.removeItem(pendingKey);
      setState("error");
      setMessage("Couldn’t connect the extension. Return to the reader and select the account icon to try again.");
    });
  }, [isLoaded, isSignedIn, promptSignIn]);

  return message ? <div className="extensionConnectStatus" data-state={state}>
    <span role="status">{message}{promptSignIn && !isSignedIn && <>{" "}<ProSignIn className="loginLink">Sign in</ProSignIn></>}</span>
    <button aria-label="Dismiss connection message" onClick={() => setMessage("")}>×</button>
  </div> : null;
}
