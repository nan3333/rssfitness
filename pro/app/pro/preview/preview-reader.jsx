"use client";

import { useMemo, useState } from "react";

const example = [
  { feed: "Field Notes", title: "How small observatories find quiet skies", body: "A fictional article about patient looking, clear nights, and useful instruments.", starred: true, read: false },
  { feed: "The Daily Byte", title: "A map of the open web", body: "A fictional tour through the links and communities that make a web feed valuable.", starred: false, read: false },
  { feed: "Garden Journal", title: "Winter beds without the rush", body: "A fictional guide to keeping notes and planning the next growing season.", starred: false, read: true },
  { feed: "Studio Dispatch", title: "A small type foundry update", body: "A fictional publisher note about a new family and the sketches behind it.", starred: false, read: false },
];

export default function PreviewReader() {
  const [items, setItems] = useState(example);
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState("all");
  const [feed, setFeed] = useState("All items");
  const feeds = [...new Set(example.map((item) => item.feed))];
  const visible = useMemo(() => items.filter((item) => {
    const matchesMode = mode === "all" || (mode === "unread" && !item.read) || (mode === "starred" && item.starred);
    const matchesFeed = feed === "All items" || item.feed === feed;
    const matchesQuery = `${item.title} ${item.body} ${item.feed}`.toLowerCase().includes(query.toLowerCase());
    return matchesMode && matchesFeed && matchesQuery;
  }), [items, mode, feed, query]);
  const update = (title, key) => setItems((all) => all.map((item) => item.title === title ? { ...item, [key]: !item[key] } : item));
  return (
    <div className="reader">
      <aside className="sidebar">
        <strong>Library</strong>
        <ul className="feed-list">
          {["All items", "Unread", "Starred", ...feeds].map((label) => (
            <li key={label}><button onClick={() => ["Unread", "Starred"].includes(label) ? setMode(label.toLowerCase()) : (setMode("all"), setFeed(label))}>{label}</button></li>
          ))}
        </ul>
        <p className="label">Fictional sample data · changes stay in this tab</p>
      </aside>
      <section className="story-pane" aria-label="Sample articles">
        <div className="toolbar">
          <input aria-label="Search sample articles" placeholder="Search titles and text" value={query} onChange={(event) => setQuery(event.target.value)} />
          <button onClick={() => setItems((all) => all.map((item) => ({ ...item, read: true })))}>Mark shown items read</button>
        </div>
        {visible.map((item) => (
          <article className={`story${item.read ? " read" : ""}`} key={item.title}>
            <div><h3>{item.title}</h3><span className="label">{item.feed}</span><p>{item.body}</p></div>
            <div className="story-actions">
              <button aria-label={item.starred ? "Unstar" : "Star"} onClick={() => update(item.title, "starred")}>{item.starred ? "★" : "☆"}</button>
              <button onClick={() => update(item.title, "read")}>{item.read ? "Mark unread" : "Mark read"}</button>
            </div>
          </article>
        ))}
        {!visible.length && <p className="card">No sample articles match.</p>}
      </section>
    </div>
  );
}
