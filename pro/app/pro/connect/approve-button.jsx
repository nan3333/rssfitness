"use client";

import { useAuth } from "@clerk/nextjs";
import { useState } from "react";
import { ConnectionReview, normalizeCode } from "../extension-connect.jsx";

export default function ApproveButton() {
  const { userId } = useAuth();
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  if (code) return <ConnectionReview key={userId + code} userCode={code} onClose={() => setCode("")} />;
  function review(event) {
    event.preventDefault();
    const value = normalizeCode(new FormData(event.currentTarget).get("code"));
    setError(value ? "" : "Enter the 10-character code shown in the extension.");
    setCode(value);
  }
  return <form className="actions" onSubmit={review}>
    <label>Extension code<input name="code" inputMode="text" autoComplete="off" maxLength={11} /></label>
    <button className="primary" type="submit">Review browser</button>
    <span className="status" role="status">{error}</span>
  </form>;
}
