"use client";
import { useEffect, useState } from "react";

export function ActiveFeeds() {
  const [data, setData] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  function apply(result) {
    setSelected(new Set(result.feeds.filter(f => !f.paused).map(f => f.id)));
    setData(result);
  }
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/v1/account/feeds", { signal: controller.signal, cache: "no-store" })
      .then(response => { if (!response.ok) throw Error(); return response.json(); })
      .then(result => { if (!controller.signal.aborted) apply(result); })
      .catch(() => { if (!controller.signal.aborted) setMessage("Could not load active feeds. Reload to retry."); });
    return () => controller.abort();
  }, []);
  async function save() {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/v1/account/feeds", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedAccountId: data.accountId, ids: [...selected] }),
      });
      if (!response.ok) throw Error();
      const result = await response.json();
      if (result.accountId !== data.accountId || result.limit !== data.limit ||
          result.feeds.length !== data.feeds.length ||
          result.feeds.some(f => selected.has(f.id) === f.paused)) throw Error();
      apply(result);
      setMessage("Active feeds saved. Refresh your readers to see the changes.");
    } catch { setMessage("Could not verify your selection. Reload before trying again."); }
    finally { setBusy(false); }
  }
  if (!data?.feeds.length) return message ? <p role="status">{message}</p> : null;
  return <section>
    <h2>Choose active feeds</h2>
    <p>Choose {data.limit} subscriptions to update. Paused feeds keep their stars.
      Other public articles are hidden until you resume the feed.</p>
    <p aria-live="polite">{selected.size} of {data.limit} selected</p>
    <fieldset disabled={busy} style={{maxHeight:"40vh",overflowY:"auto"}}>
      <legend>Subscriptions</legend>
      {data.feeds.map(f => <label key={f.id} style={{display:"block",overflowWrap:"anywhere"}}>
        <input type="checkbox" checked={selected.has(f.id)} onChange={e => {
          const next = new Set(selected);
          if (e.target.checked) next.add(f.id); else next.delete(f.id);
          setSelected(next);
          setMessage("");
        }} /> {f.name}
      </label>)}
    </fieldset>
    <button onClick={save} disabled={busy || selected.size !== data.limit}>Save active feeds</button>
    <p role="status">{message}</p>
  </section>;
}
