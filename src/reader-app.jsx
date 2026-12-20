"use client";
import { sections, ordered, move } from "./sidebar.js";

import { useEffect, useMemo, useRef, useState } from "react";
import { ReaderHeader } from "./reader-header.js";
import { ThemeToggle } from "./reader-theme.jsx";
import { ReaderArticle } from "./reader-article.jsx";
import { FeedDialog, Settings } from "./reader-dialogs.jsx";
import { keyOf, rowsFor } from "./reader-model.js";

function Sidebar({ feeds, scope, go, settings, organize, readOnly }) {
  const drag = useRef(null);
  const [drop, setDrop] = useState(null);
  function reset() {
    drag.current = null;
    setDrop(null);
  }
  function target(id) {
    if (readOnly) return {};
    function position(e) {
      const rect = e.currentTarget.getBoundingClientRect();
      const part = (e.clientY - rect.top) / rect.height;
      if (
        id.startsWith("g:") &&
        !drag.current.startsWith("g:") &&
        part > 0.23 &&
        part < 0.77
      )
        return "inside";
      return part < 0.5 ? "before" : "after";
    }
    return {
      draggable: id !== "root",
      "data-drop": drop?.id === id ? drop.side : undefined,
      onDragStart(e) {
        drag.current = id;
        setDrop({ id: null });
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", "RSS fitness subscription");
      },
      onDragEnd: reset,
      onDragOver(e) {
        if (!drag.current || drag.current === id) return;
        e.preventDefault();
        setDrop({ id, side: position(e) });
      },
      onDrop(e) {
        if (!drag.current) return;
        e.preventDefault();
        const next = move(feeds, drag.current, id, position(e));
        reset();
        if (next !== feeds) organize(next);
      },
    };
  }
  const [collapsed, setCollapsed] = useState(() => {
    if (readOnly) return new Set();
    try {
      const previous = JSON.parse(
        localStorage.collapsed || localStorage["reader.collapsed"] || "[]",
      );
      return new Set(
        Array.isArray(previous)
          ? previous
          : feeds.filter((f) => previous[f.folderId]).map((f) => f.folder),
      );
    } catch {
      return new Set();
    }
  });
  const counts = new Map(
    feeds.map((f) => [f, f.items.filter((i) => !i.read).length]),
  );
  function entry(title, id, group, cls = "") {
    return (
      <button
        key={id}
        {...(cls === "group" || (group.length === 1 && group[0].url === id)
          ? target(id)
          : {})}
        className={cls + (scope === id ? " current" : "")}
        title={title}
        aria-current={scope === id ? "page" : undefined}
        onClick={() => go(id)}
      >
        <span>{title}</span>
        <small>{group.reduce((n, f) => n + counts.get(f), 0) || ""}</small>
      </button>
    );
  }
  return (
    <aside id="sidebar">
      <nav aria-label="Feeds and folders">
        {entry("All items", "all", feeds)}
        {entry("☆  Starred", "star", [])}
        <div className="navHeading">Subscriptions</div>
        {sections(feeds).map(({ name: g, feeds: group }, index) => {
          const hidden = collapsed.has(g);
          const label = (hidden ? "Expand " : "Collapse ") + g;
          const items = group.map((f) =>
            entry(
              (f.pro?.paused || f.localPaused ? "Paused · " : f.error || f.pro?.failed ? "⚠ " : f.pro?.syncing ? "⟳ " : "") + f.title,
              f.url,
              [f],
              g ? "child" : "",
            ),
          );
          if (!g) return items[0];
          return (
            <div key={g} className="folderBlock">
              <div className="folderRow">
                <button
                  className="disclosure"
                  aria-controls={"feeds-" + index}
                  aria-expanded={!hidden}
                  title={label}
                  aria-label={label}
                  onClick={() => {
                    const next = new Set(collapsed);
                    if (hidden) next.delete(g);
                    else next.add(g);
                    if (!readOnly) localStorage.collapsed = JSON.stringify([...next]);
                    setCollapsed(next);
                  }}
                >
                  {hidden ? "▸" : "▾"}
                </button>
                {entry(g, "g:" + g, group, "group")}
              </div>
              <div hidden={hidden} id={"feeds-" + index}>
                {items}
              </div>
            </div>
          );
        })}
        {drop && (
          <div className="dropRoot" {...target("root")}>
            Move to top level
          </div>
        )}
      </nav>
      {!readOnly && <button id="transfer" onClick={settings}>
        Import &amp; export
      </button>}
    </aside>
  );
}

function Timestamp({ value }) {
  const date = new Date(value ?? NaN);
  if (!Number.isFinite(date.getTime())) return <time />;
  return (
    <time title={date.toLocaleString()} dateTime={date.toISOString()}>
      {date.toDateString() === new Date().toDateString()
        ? date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
        : date.toLocaleDateString([], { month: "short", day: "numeric" })}
    </time>
  );
}

const defaults = { reading: "auto", photos: "always", shortcuts: "on" };

// Search only the retained account snapshot. No queries or private article
// bodies are sent to a server, written to search history or persisted in URLs.
function searchRows(rows, { term, status, source, from, through }) {
  const query = term.trim().toLocaleLowerCase();
  const start = from ? new Date(from + "T00:00:00").getTime() : null;
  const end = through ? new Date(through + "T23:59:59.999").getTime() : null;
  return rows.filter(({ feed, i }) => {
    if (!feed.pro || (source && feed.url !== source)) return false;
    if (status === "read" && !i.read || status === "unread" && i.read ||
        status === "star" && !i.star) return false;
    if ((from || through) && !Number.isFinite(i.date)) return false;
    if (from && i.date < start || through && i.date > end) return false;
    return !query || [feed.title, i.title, i.body].some(text => text?.toLocaleLowerCase().includes(query));
  });
}

function SearchDialog({ filters, feeds, apply }) {
  const [from, setFrom] = useState(filters?.from || "");
  return <dialog id="readerSearch" aria-labelledby="searchTitle">
    <form onSubmit={event => {
      event.preventDefault();
      const form = event.currentTarget;
      form.closest("dialog").close();
      apply(Object.fromEntries(new FormData(form)));
    }}>
      <h2 id="searchTitle">Search and reading history</h2>
      <p>Search synced feed text, titles and sources. History shows retained articles marked read, by publication date.</p>
      <label>Find articles
        <input name="term" type="search" maxLength={120} autoComplete="off" defaultValue={filters?.term} />
      </label>
      <label>Source
        <select name="source" defaultValue={filters?.source}>
          <option value="">All Pro feeds</option>
          {feeds.filter(f => f.pro).map(f =>
            <option key={f.url} value={f.url}>{f.folder && f.folder + " / "}{f.title}</option>)}
        </select>
      </label>
      <label>Status
        <select name="status" defaultValue={filters?.status}>
          <option value="any">All articles</option>
          <option value="read">Reading history</option>
          <option value="unread">Unread</option>
          <option value="star">Starred</option>
        </select>
      </label>
      <label>Published from<input name="from" type="date" value={from} onChange={e => setFrom(e.target.value)} /></label>
      <label>Through<input name="through" type="date" min={from} defaultValue={filters?.through} /></label>
      <footer>
        <button className="primary">Show results</button>
        <button type="button" onClick={event => event.currentTarget.closest("dialog").close()}>Cancel</button>
      </footer>
    </form>
  </dialog>;
}

export function ReaderApp({ host, account, notice, extras }) {
  const readOnly = host.readOnly;
  const [feeds, setFeeds] = useState(null);
  const [error, setError] = useState("");
  const [scope, setScope] = useState("all");
  const [unread, setUnread] = useState(false);
  const [search, setSearch] = useState(null);
  const [prefs, setPrefs] = useState(defaults);
  const [selected, select] = useState("");
  const [open, setOpen] = useState(() => host.initialArticle || "");
  const [limit, setLimit] = useState(100);
  const [sidebar, setSidebar] = useState(false);
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState(null);
  const root = useRef(null);
  const version = useRef(0);
  const queue = useRef(Promise.resolve());
  const lastStamp = useRef(0);
  const feedsList = feeds || [];
  const active = feedsList.find((f) => f.url === scope);
  const groups = [...new Set(feedsList.map((f) => f.folder))].sort();
  const proAccount = !readOnly && feedsList.find(f => f.pro)?.pro.accountId;
  const filters = proAccount && search?.account === proAccount ? search : null;
  const rows = useMemo(() => filters
    ? searchRows(rowsFor(feeds || [], "all", false, selected), filters)
    : rowsFor(feeds || [], scope, unread, selected),
    [feeds, scope, unread, selected, filters]);
  const count = rows.filter((row) => !row.i.read).length;
  const find = (selector) => root.current?.querySelector(selector);
  function notify(message, undo) {
    setToast({ message, undo });
  }
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 8000);
    return () => clearTimeout(timer);
  }, [toast]);
  async function reload() {
    const request = ++version.current;
    await queue.current;
    if (request !== version.current) return;
    try {
      const data = await host.list();
      if (request !== version.current) return;
      setFeeds(ordered(data));
      setError("");
      setScope((current) =>
        ["all", "star"].includes(current) ||
        data.some((f) => current === f.url || current === "g:" + f.folder)
          ? current
          : "all",
      );
    } catch (e) {
      if (request === version.current) setError(e.message);
    }
  }
  useEffect(() => {
    if (readOnly) {
      reload();
      return;
    }
    setPrefs(
      Object.fromEntries(
        Object.entries(defaults).map(([key, value]) => [
          key,
          localStorage[key] || value,
        ]),
      ),
    );
    setUnread(localStorage.filter === "unread");
    reload();
    const unsubscribe = host.listen?.(
      reload,
      () => setPrefs((old) => ({ ...old })),
      notify,
    );
    return () => {
      version.current++;
      unsubscribe?.();
    };
  }, [host]);
  function update(name, value) {
    localStorage[name] = value;
    setPrefs((prev) => ({ ...prev, [name]: value }));
  }
  function go(id) {
    setSearch(null);
    setScope(id);
    setOpen("");
    select("");
    setSidebar(false);
    setLimit(100);
    const list = find("#list");
    if (list) list.scrollTop = 0;
    const focusHeading = () => find("h1")?.focus({ preventScroll: true });
    if (sidebar) requestAnimationFrame(focusHeading);
    else focusHeading();
  }
  function filter() {
    if (!readOnly) localStorage.filter = unread ? "" : "unread";
    setUnread(!unread);
    go(scope);
  }
  const savingLayout = useRef(false);
  async function organize(next, renamed) {
    if (savingLayout.current) return false;
    savingLayout.current = true;
    try {
      await host.organize(feedsList, next);
      if (renamed && scope === renamed.from) setScope(renamed.to);
      await reload();
      return true;
    } catch (e) {
      notify(e.message);
      return false;
    } finally {
      savingLayout.current = false;
    }
  }
  function settings() {
    host.beforeSettings?.();
    find("#options").showModal();
  }
  function add() {
    setDraft({
      folder: active?.folder || (scope.startsWith("g:") ? scope.slice(2) : ""),
    });
  }
  async function refresh(feed) {
    setBusy(true);
    try {
      const message = await host.refresh(feed);
      if (message) notify(message);
      await reload();
    } catch (e) {
      notify(e.message);
    } finally {
      setBusy(false);
    }
  }
  function change(items, field, value, expected) {
    if (readOnly) return;
    const stamp = Math.max(Date.now(), lastStamp.current + 1);
    lastStamp.current = stamp;
    const keys = new Set(items.map((r) => r.key));
    version.current++;
    const changedFeeds = new Set(items.map((r) => r.feed.url));
    setFeeds((current) =>
      current.map((f) =>
        !changedFeeds.has(f.url)
          ? f
          : {
              ...f,
              items: f.items.map((i) =>
                keys.has(keyOf(f, i)) && (!expected || i.changed === expected)
                  ? { ...i, [field]: value, changed: stamp }
                  : i,
              ),
            },
      ),
    );
    queue.current = queue.current
      .then(() => host.change(items, field, value, stamp, expected))
      .catch((e) => {
        notify(e.message);
        reload();
      });
    return stamp;
  }
  function toggle(row, field) {
    if (selected !== row.key) setOpen("");
    select(row.key);
    change([row], field, !row.i[field]);
  }
  function expand(row) {
    select(row.key);
    setOpen(open === row.key ? "" : row.key);
    if (open !== row.key && !row.i.read) change([row], "read", true);
  }
  function markAll() {
    const items = rows.filter((r) => !r.i.read);
    setOpen("");
    select("");
    const stamp = change(items, "read", true);
    notify("Marked " + items.length + " read", () =>
      change(items, "read", false, stamp),
    );
  }
  useEffect(() => {
    if (!selected) return;
    const node = find(".selected .row");
    node?.focus({ preventScroll: true });
    node?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  useEffect(() => {
    if (!sidebar) return;
    const narrow = window.matchMedia("(max-width: 760px)");
    const reset = () => setSidebar(false);
    if (!narrow.matches || !feeds || error) reset();
    narrow.addEventListener("change", reset);
    return () => narrow.removeEventListener("change", reset);
  }, [sidebar, feeds, error]);
  useEffect(() => {
    function keys(e) {
      if (
        e.ctrlKey ||
        e.altKey ||
        e.metaKey ||
        document.querySelector("dialog[open]") ||
        e.target.closest?.(
          "input,textarea,select,video,audio,[contenteditable]",
        )
      )
        return;
      if (sidebar) {
        if (e.key !== "Tab" && e.key !== "Escape") return;
        // Leave the drawer at either end of its visible controls. Hidden
        // folder children must never become the last focus target.
        const controls = [...root.current.querySelectorAll("#sidebar button")]
          .filter(button => !button.disabled && button.getClientRects().length);
        if (e.key === "Escape" || (e.key === "Tab" &&
            e.target === (e.shiftKey ? controls[0] : controls.at(-1)))) {
          e.preventDefault();
          setSidebar(false);
          find("#menu").focus();
        }
        return;
      }
      if (prefs.shortcuts === "off" && e.key.length === 1) return;
      const k = e.key.toLowerCase();
      const index = rows.findIndex((r) => r.key === selected);
      const row = rows[index];
      if ((k === "j" || k === "k") && rows.length) {
        e.preventDefault();
        const next =
          index < 0
            ? 0
            : Math.max(
                0,
                Math.min(rows.length - 1, index + (k === "j" ? 1 : -1)),
              );
        setLimit(Math.max(limit, next + 1));
        setOpen("");
        select(rows[next].key);
      } else if (row) {
        if (!readOnly && k === "s") toggle(row, "star");
        if (!readOnly && k === "m") toggle(row, "read");
        if (k === "v" && row.i.link)
          window.open(row.i.link, "_blank", "noopener,noreferrer");
        if (k === "enter" && e.target === document.body) expand(row);
      }
    }
    document.addEventListener("keydown", keys);
    return () => document.removeEventListener("keydown", keys);
  });
  const heading =
    active?.title ||
    (scope === "all"
      ? "All items"
      : scope === "star"
        ? "Starred"
        : scope.slice(2));
  const syncing = feedsList.some(f => f.pro?.syncing &&
    (active ? f === active : scope === "all" || scope === "g:" + f.folder));
  const empty = !feedsList.length
    ? "Your first subscription"
    : syncing
      ? "Loading the first articles…"
    : active?.pro?.failed
      ? "Couldn’t refresh this feed"
    : scope === "star"
      ? "No starred items"
      : unread
        ? "All caught up"
        : "No articles yet";
  return (
    <div className={"readerApp" + (sidebar ? " show" : "")} ref={root}>
      <ReaderHeader
        readOnly={readOnly}
        icon={host.icon}
        home={host.home}
        pro={host.cloud}
        sidebarOpen={sidebar}
        busy={busy}
        onMenu={() => {
          setSidebar(!sidebar);
          if (!sidebar)
            requestAnimationFrame(() => find("nav button")?.focus());
        }}
        onSubscribe={add}
        onRefresh={() => refresh()}
        onSettings={settings}
        theme={!readOnly && <ThemeToggle />}
        account={account}
      />
      {notice}
      {error ? (
        <div id="warning" role="status">
          <h1>
            {error === "PRO_ENTITLEMENT_REQUIRED"
              ? "Choose Pro to open your library"
              : "Your library is unavailable"}
          </h1>
          <p>{error}</p>
          {extras?.account} <button onClick={reload}>Try again</button>
        </div>
      ) : !feeds ? (
        <div role="status">Loading your library…</div>
      ) : (
        <main>
          <Sidebar {...{ feeds, scope, go, settings, organize, readOnly }} />
          <section aria-label="Articles" inert={sidebar}>
            <div className="bar">
              <h1 tabIndex={-1}>{filters ? "Search results" : heading}</h1>
              <span id="count">{count} unread</span>
              <span className="space" />
              {!readOnly && <button
                id="edit"
                hidden={!active}
                onClick={() =>
                  setDraft({ feed: active, folder: active.folder })
                }
              >
                Edit feed
              </button>}
              {proAccount && <button id="search" aria-haspopup="dialog" onClick={() => {
                const dialog = find("#readerSearch");
                dialog.showModal();
                dialog.querySelector("input").focus();
              }}>Search</button>}
              <button id="filter" hidden={!!filters} aria-pressed={unread} onClick={filter}>
                Unread only
              </button>
              {!readOnly && <button id="mark" disabled={!count} onClick={markAll}>
                Mark all read
              </button>}
            </div>
            <div id="warning" role="status">
              {active?.localPaused && <p>Local feed updates are paused. Choose Edit feed to resume.</p>}
              {filters && <p>{rows.length} {rows.length === 1 ? "match" : "matches"}
                {filters.term && " for “" + filters.term + "”"}
                {filters.status !== "any" && " · " + ({read:"Reading history",unread:"Unread",star:"Starred"})[filters.status]}
                {filters.source && " · " + (feeds.find(f => f.url === filters.source)?.title || "Removed feed")}
                {filters.from && " · From " + filters.from}{filters.through && " · Through " + filters.through}
                {" "}<button onClick={() => go("all")}>Clear search</button></p>}
              {active?.pro?.paused && <p>Updates are paused. Choose your active feeds in
                {" "}<a href={host.accountUrl ?? "/pro/account"} target="_blank" rel="noopener noreferrer">Account and billing</a>.</p>}
              {syncing && <p>Subscription saved. Checking for articles…</p>}
              {active?.pro?.failed && <p>Check the feed URL or try refreshing. Pro will retry automatically.</p>}
              {feeds.some(f => f.pro?.storageBlocked &&
                (active ? f === active : scope === "all" || scope === "g:" + f.folder)) && (
                <p>Some private feed updates didn’t fit. Check private feed storage in Settings. Pro will retry automatically.</p>
              )}
              {active?.error && !active.localPaused ? (
                <>
                  {active.error}{" "}
                  <button onClick={() => refresh(active)}>
                    Grant access &amp; retry
                  </button>
                </>
              ) : (
                !active &&
                feeds.some(
                  (f) =>
                    !f.localPaused && f.error && (scope === "all" || scope === "g:" + f.folder),
                ) &&
                "Some feeds could not refresh. Select a ⚠ feed for details."
              )}
            </div>
            <div id="list" role="region" aria-label="Articles">
              {!rows.length && (
                <div className="empty">
                  <h2>{filters ? "No matching articles" : empty}</h2>
                  {!feeds.length ? (
                    <>
                      {extras?.empty}
                      <p>
                        Subscribe to a feed or bring your subscriptions from
                        another reader.
                      </p>
                      <button className="primary" onClick={add}>
                        ＋ Subscribe
                      </button>
                      <button
                        onClick={() => {
                          settings();
                          find("#import").click();
                        }}
                      >
                        Import OPML
                      </button>
                    </>
                  ) : (
                    !filters && unread && <button onClick={filter}>Show all items</button>
                  )}
                </div>
              )}
              {rows.slice(0, limit).map((row) => {
                const { key, feed, i } = row;
                return (
                  <article
                    key={key}
                    className={
                      (key === selected ? "selected " : "") +
                      (i.read ? "read" : "")
                    }
                  >
                    <button
                      className="star"
                      disabled={readOnly}
                      title={readOnly ? "Read-only demo" : i.star ? "Unstar" : "Star"}
                      aria-label={"Star " + i.title}
                      aria-pressed={i.star}
                      onClick={() => toggle(row, "star")}
                    >
                      {i.star ? "★" : "☆"}
                    </button>
                    <button
                      className="row"
                      aria-expanded={key === open}
                      onClick={() => expand(row)}
                    >
                      <span className="srOnly">
                        {i.read ? "Read" : "Unread"}
                      </span>
                      <span>{feed.title}</span>
                      <strong>{i.title}</strong>
                      <Timestamp value={i.date} />
                    </button>
                    {key === open && (
                      <ReaderArticle
                        key={JSON.stringify([i.link, feed.reading || prefs.reading])}
                        row={row}
                        host={host}
                        preferences={prefs}
                        toggle={toggle}
                      />
                    )}
                  </article>
                );
              })}
              {rows.length > limit && (
                <button className="more" onClick={() => setLimit(limit + 100)}>
                  Load more
                </button>
              )}
            </div>
          </section>
        </main>
      )}
      <div id="toast" role="status" hidden={!toast}>
        {toast?.message}
        {toast?.undo && (
          <button
            onClick={() => {
              toast.undo();
              setToast(null);
            }}
          >
            Undo
          </button>
        )}
      </div>
      {!readOnly && draft && (
        <FeedDialog
          {...{ draft, host, groups }}
          close={() => setDraft(null)}
          saved={(id) => {
            setDraft(null);
            reload().then(() => {
              if (id !== scope) go(id);
              if (!draft.feed) host.afterSubscribe?.(id);
            });
          }}
        />
      )}
      {!readOnly && <Settings
        {...{ host, prefs, update, extras, organize }}
        feeds={feedsList}
        imported={() => {
          go("all");
          if (host.cloud) reload();
          else refresh();
        }}
      />}
      {extras?.dialogs}
      {proAccount && <SearchDialog key={proAccount + JSON.stringify(filters)} feeds={feedsList}
        filters={filters} apply={values => {
          go("all");
          setSearch({ ...values, account: proAccount });
        }} />}
    </div>
  );
}
