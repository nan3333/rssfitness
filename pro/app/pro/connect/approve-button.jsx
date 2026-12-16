"use client";

import { useState } from "react";

export default function ApproveButton() {
  const [input, setInput] = useState("");
  const [state, setState] = useState("");
  async function approve(event) {
    event.preventDefault();
    const userCode = input.toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (!/^[A-Z2-9]{10}$/.test(userCode)) {
      setState("Enter the 10-character code shown in the extension.");
      return;
    }
    setState("Approving this browser…");
    try {
      const response = await fetch("/api/v1/devices/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userCode }),
      });
      const body = await response.json();
      if (response.status === 402) {
        location.assign("/pro");
        return;
      }
      if (!response.ok) throw new Error(body.error || "Approval failed");
      setState("Browser approved. Return to RSS fitness; it will finish connecting automatically.");
    } catch (error) {
      setState(error.message);
    }
  }
  return <form className="actions" onSubmit={approve}><label>Extension code<input value={input} onChange={(event) => setInput(event.target.value)} inputMode="text" autoComplete="off" maxLength={11} /></label><button className="primary" type="submit">Approve this browser</button><span className="status" role="status">{state}</span></form>;
}
