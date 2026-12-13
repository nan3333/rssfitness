import { url, origin, opml, outlines, restore } from "./core.js";
import * as db from "./store.js";
import { choices, defaults } from "./retention.js";
import { renderStory, extractArticle } from "./article.js";
const api = globalThis.browser || chrome;
const $ = (s) => document.querySelector(s);
function el(tag, text, cls) {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}
function button(text, fn, cls) {
  const n = el("button", text, cls);
  n.onclick = fn;
  return n;
}
let feeds = [],
  scope = "all",
  unread = localStorage.filter === "unread",
  selected = "",
  open = "",
  limit = 100,
  rows = [],
  timer,
  revision = 0;
const keyOf = (f, i) => JSON.stringify([f.url, i.id]);
const active = () => feeds.find((f) => scope === f.url);
const groups = () => [...new Set(feeds.map((f) => f.folder))].sort();
const collapsed = new Set(JSON.parse(localStorage.collapsed || "[]"));
function folderPicker(id, current) {
  const select = $(id),
    input = $(id + "Name");
  select.replaceChildren(
    new Option("No folder", ""),
    ...groups()
      .filter(Boolean)
      .map((g) => new Option(g, g)),
  );
  select.value = current;
  const create = new Option("＋ New folder…", "");
  select.append(create);
  input.value = "";
  select.onchange = () => {
    const creating = create.selected;
    input.disabled = input.parentElement.hidden = !creating;
    if (creating) input.focus();
  };
  select.onchange();
}
function folderValue(id) {
  const input = $(id + "Name");
  return input.disabled ? $(id).value : input.value.trim();
}
const list = $("#list");
function toast(text, undo) {
  const t = $("#toast");
  t.replaceChildren(text);
  t.hidden = false;
  if (undo)
    t.append(
      button("Undo", async () => {
        t.hidden = true;
        await undo();
      }),
    );
  clearTimeout(timer);
  timer = setTimeout(() => (t.hidden = true), 8000);
}
window.addEventListener("unhandledrejection", (e) => toast(e.reason.message));
async function reload() {
  const n = ++revision,
    data = await db.list();
  if (n !== revision) return;
  const compare = new Intl.Collator(undefined, {
    numeric: true,
    sensitivity: "base",
  });
  feeds = data.sort((a, b) => compare.compare(a.title, b.title));
  if (
    !["all", "star"].includes(scope) &&
    !active() &&
    !groups().includes(scope.slice(2))
  )
    scope = "all";
  render();
}
function go(s) {
  scope = s;
  selected = open = "";
  limit = 100;
  list.scrollTop = 0;
  document.body.classList.remove("show");
  $("#menu").setAttribute("aria-expanded", "false");
  render();
  $("h1").focus({ preventScroll: true });
}
const preferences = {
  reading: [
    "Article text",
    {
      ask: "On demand",
      feed: "Feed only",
      auto: "Automatic for short entries",
    },
  ],
  photos: [
    "Images",
    {
      mode: "Follow access mode",
      always: "Always load",
      ask: "Load on demand",
      never: "Never load",
    },
  ],
};
for (const [name, [title, choices]] of Object.entries(preferences)) {
  for (const override of [false, true]) {
    const label = el("label", title);
    const select = el("select");
    select.id = (override ? "override" : "default") + name;
    if (override) select.append(new Option("Use global setting", ""));
    for (const [key, text] of Object.entries(choices))
      select.append(new Option(text, key));
    label.append(select);
    if (override) $("#details").before(label);
    else {
      $("#readingOptions").append(label);
      select.value = localStorage[name] || Object.keys(choices)[0];
      select.onchange = () => {
        localStorage[name] = select.value;
        view = null;
        render();
      };
    }
  }
}
let view = null;
async function articleView(body, r) {
  const { feed, key } = r;
  const content = await db.content(feed.url, r.i.id);
  if (!body.isConnected || open !== key) return;
  if (!content) {
    body.prepend("This entry is no longer stored.");
    return;
  }
  const i = { ...r.i, ...content };
  const reading = feed.reading || $("#defaultreading").value;
  const choice = feed.photos || $("#defaultphotos").value;
  const photos = choice === "mode" ? (allSites ? "always" : "ask") : choice;
  if (view?.key !== key) view = { key };
  const state = view;
  const tools = el("div", "", "storyTools"),
    status = el("div", "", "storyStatus"),
    text = el("div", "", "storyText");
  status.setAttribute("role", "status");
  body.prepend(el("h2", i.title), tools, status, text);
  async function load(automatic) {
    if (state.busy) return;
    state.busy = true;
    state.error = "";
    paint();
    try {
      if (automatic) {
        if (!(await api.permissions.contains({ origins: [origin(i.link)] })))
          throw Error("Select Load full article to allow this publisher.");
      } else await grant([{ url: i.link }]);
      const full = await extractArticle(i.link);
      await db.saveArticle(feed.url, i, full);
      i.full = full;
      state.summary = false;
    } catch (e) {
      state.error = e.message + " The feed entry is still available.";
    } finally {
      state.busy = false;
      if (view === state && open === key) await reload();
    }
  }
  function paint() {
    const full = reading !== "feed" && i.full && !state.summary;
    const count = renderStory(text, i, feed, full, photos, state.reveal);
    tools.replaceChildren();
    if (i.link && reading !== "feed") {
      const action = button(
        i.full
          ? full
            ? "Show feed entry"
            : "Show saved article"
          : "Load full article",
        () => {
          if (!i.full) return load(false);
          state.summary = !state.summary;
          paint();
        },
        "extract",
      );
      action.disabled = !!state.busy;
      tools.append(action);
    }
    if (count && photos === "ask")
      tools.append(
        button(
          state.reveal ? "Hide images" : "Load images (" + count + ")",
          () => {
            state.reveal = !state.reveal;
            paint();
          },
          "showImages",
        ),
      );
    status.textContent = state.busy
      ? "Loading article…"
      : state.error || (full ? "Saved on this device" : "");
  }
  paint();
  if (
    reading === "auto" &&
    i.link &&
    !i.full &&
    !state.attempted &&
    i.body.length < 1200
  ) {
    state.attempted = true;
    load(true);
  }
}
function render() {
  if (!open) view = null;
  const nav = $("nav");
  nav.replaceChildren();
  const counts = new Map(
    feeds.map((f) => [f, f.items.filter((i) => !i.read).length]),
  );
  function entry(text, s, group, cls = "", parent = nav) {
    const b = button("", () => go(s), cls + (scope === s ? " current" : ""));
    if (scope === s) b.setAttribute("aria-current", "page");
    b.append(
      el("span", text),
      el("small", group.reduce((n, f) => n + counts.get(f), 0) || ""),
    );
    parent.append(b);
  }
  entry("All items", "all", feeds);
  entry("☆  Starred", "star", []);
  nav.append(el("div", "Subscriptions", "navHeading"));
  for (const g of groups()) {
    const group = feeds.filter((f) => f.folder === g);
    let contents = nav;
    if (g) {
      const row = el("div", "", "folderRow");
      contents = el("div");
      contents.id = "feeds-" + nav.childElementCount;
      const arrow = button(
        "",
        () => {
          if (collapsed.has(g)) collapsed.delete(g);
          else collapsed.add(g);
          localStorage.collapsed = JSON.stringify([...collapsed]);
          sync();
        },
        "disclosure",
      );
      function sync() {
        contents.hidden = collapsed.has(g);
        arrow.textContent = contents.hidden ? "▸" : "▾";
        arrow.title = (contents.hidden ? "Expand " : "Collapse ") + g;
        arrow.setAttribute("aria-label", arrow.title);
        arrow.setAttribute("aria-expanded", String(!contents.hidden));
      }
      arrow.setAttribute("aria-controls", contents.id);
      sync();
      row.append(arrow);
      entry(g, "g:" + g, group, "group", row);
      nav.append(row, contents);
    }
    for (const f of group)
      entry(
        (f.error ? "⚠ " : "") + f.title,
        f.url,
        [f],
        g ? "child" : "",
        contents,
      );
  }
  const f = active();
  $("h1").textContent =
    f?.title ||
    (scope === "all"
      ? "All items"
      : scope === "star"
        ? "Starred"
        : scope.slice(2));
  $("#edit").hidden = !f;
  $("#filter").setAttribute("aria-pressed", unread);
  const warning = $("#warning");
  warning.replaceChildren();
  if (f?.error)
    warning.append(
      f.error,
      " ",
      button("Grant access & retry", async () => {
        await grant([f]);
        await refresh(f.url);
      }),
    );
  else if (
    !f &&
    feeds.some((f) => f.error && (scope === "all" || scope === "g:" + f.folder))
  )
    warning.append(
      "Some feeds could not refresh. Select a ⚠ feed for details.",
    );
  rows = [];
  for (const feed of feeds) {
    if (
      scope !== "all" &&
      scope !== "star" &&
      scope !== feed.url &&
      scope !== "g:" + feed.folder
    )
      continue;
    for (const i of feed.items) {
      const key = keyOf(feed, i);
      if (
        (scope === "star" && !i.star) ||
        (unread && i.read && key !== selected)
      )
        continue;
      rows.push({ feed, i, key });
    }
  }
  rows.sort((a, b) => b.i.date - a.i.date);
  const count = rows.filter((r) => !r.i.read).length;
  $("#count").textContent = count + " unread";
  $("#mark").disabled = !count;
  list.replaceChildren();
  if (!rows.length) {
    const empty = el("div", "", "empty");
    empty.append(
      el(
        "h2",
        !feeds.length
          ? "Your first subscription"
          : scope === "star"
            ? "No starred items"
            : unread
              ? "All caught up"
              : "No articles yet",
      ),
    );
    if (!feeds.length)
      empty.append(
        el(
          "p",
          "Paste a feed or website address, or bring your subscriptions from another reader.",
        ),
        button("＋ Subscribe", add, "primary"),
        button("Import OPML", () => {
          options();
          pick(false);
        }),
      );
    else if (unread)
      empty.append(button("Show all items", () => $("#filter").click()));
    list.append(empty);
  }
  for (const r of rows.slice(0, limit)) {
    const { feed, i, key } = r;
    const block = el(
      "article",
      "",
      (key === selected ? "selected " : "") + (i.read ? "read" : ""),
    );
    r.node = block;
    const star = button(i.star ? "★" : "☆", () => toggle(r, "star"), "star");
    star.title = i.star ? "Unstar" : "Star";
    star.setAttribute("aria-label", "Star " + i.title);
    star.setAttribute("aria-pressed", i.star);
    const row = button("", () => expand(r), "row");
    row.setAttribute("aria-expanded", key === open);
    const date = new Date(i.date);
    const time = el(
      "time",
      date.toDateString() === new Date().toDateString()
        ? date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
        : date.toLocaleDateString([], { month: "short", day: "numeric" }),
    );
    time.title = date.toLocaleString();
    row.append(el("span", i.read ? "Read" : "Unread", "srOnly"));
    row.append(el("span", feed.title), el("strong", i.title), time);
    block.append(star, row);
    if (open === key) {
      const body = el("div", "", "body");
      articleView(body, r);
      if (i.link) {
        const a = el("a", "Open original ↗");
        a.href = i.link;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        body.append(a);
      }
      body.append(
        button(i.read ? "Mark unread" : "Mark read", () => toggle(r, "read")),
      );
      block.append(body);
    }
    list.append(block);
  }
  if (rows.length > limit)
    list.append(
      button(
        "Load more",
        () => {
          limit += 100;
          render();
        },
        "more",
      ),
    );
}
async function change(changes, field, val, expected) {
  const byFeed = new Map(),
    stamp = Date.now();
  for (const { feed, i } of changes) {
    if (!byFeed.has(feed.url)) byFeed.set(feed.url, new Set());
    byFeed.get(feed.url).add(i.id);
  }
  await db.update(byFeed.keys(), (f) => {
    if (!f) return;
    for (const i of f.items)
      if (
        byFeed.get(f.url).has(i.id) &&
        (!expected || i.changed === expected)
      ) {
        i[field] = val;
        i.changed = stamp;
      }
    return f;
  });
  await reload();
  return stamp;
}
async function toggle(r, field) {
  if (selected !== r.key) open = "";
  selected = r.key;
  await change([r], field, !r.i[field]);
  focusRow();
}
async function expand(r) {
  selected = r.key;
  open = open === selected ? "" : selected;
  if (open && !r.i.read) await change([r], "read", true);
  else render();
  focusRow();
}
function focusRow() {
  rows
    .find((r) => r.key === selected)
    ?.node?.querySelector(".row")
    .focus({ preventScroll: true });
}
$("#mark").onclick = async () => {
  const set = rows.filter((r) => !r.i.read);
  selected = open = "";
  const stamp = await change(set, "read", true);
  toast("Marked " + set.length + " read", () =>
    change(set, "read", false, stamp),
  );
};
$("#filter").onclick = () => {
  unread = !unread;
  localStorage.filter = unread ? "unread" : "all";
  go(scope);
};
const shortcuts = $("#shortcuts");
shortcuts.setAttribute("aria-checked", localStorage.shortcuts !== "off");
shortcuts.onclick = () => {
  const enabled = shortcuts.getAttribute("aria-checked") !== "true";
  localStorage.shortcuts = enabled ? "on" : "off";
  shortcuts.setAttribute("aria-checked", enabled);
};
document.addEventListener("keydown", (e) => {
  if ($("dialog[open]") || e.ctrlKey || e.altKey || e.metaKey) return;
  if (e.key === "Escape" && document.body.classList.contains("show")) {
    $("#menu").click();
    $("#menu").focus();
    return;
  }
  if (e.key.length === 1 && localStorage.shortcuts === "off") return;
  const k = e.key.toLowerCase(),
    idx = rows.findIndex((r) => r.key === selected),
    r = rows[idx];
  if ((k === "j" || k === "k") && rows.length) {
    e.preventDefault();
    const next =
      idx < 0
        ? 0
        : Math.min(rows.length - 1, Math.max(0, idx + (k === "j" ? 1 : -1)));
    limit = Math.max(limit, next + 1);
    open = "";
    selected = rows[next].key;
    render();
    focusRow();
    rows
      .find((x) => x.key === selected)
      .node.scrollIntoView({ block: "nearest" });
  } else if (r) {
    if (k === "s") toggle(r, "star");
    if (k === "m") toggle(r, "read");
    if (k === "v" && r.i.link)
      window.open(r.i.link, "_blank", "noopener,noreferrer");
    if (k === "enter" && e.target === document.body) expand(r);
  }
});
const broad = ["https://*/*", "http://*/*"];
let allSites = false;
let wideGrants = [];
async function readAccess() {
  const wasAll = allSites;
  const { origins = [] } = await api.permissions.getAll();
  const granted = origins.filter(
    (o) => broad.includes(o) || o === "*://*/*" || o === "<all_urls>",
  );
  wideGrants = granted;
  allSites =
    granted.some((o) => !broad.includes(o)) ||
    broad.every((o) => granted.includes(o));
  $("#access").setAttribute("aria-checked", granted.length ? "true" : "false");
  $("#modeInfo").textContent = allSites
    ? "Standard mode. rss.fitness can fetch feeds from any HTTP or HTTPS site. Turn this off to keep access for subscribed sites only."
    : granted.length
      ? "Partial access. Turn this off to remove the remaining broad permission."
      : "Privacy mode. rss.fitness asks for individual sites as you subscribe.";
  if (wasAll !== allSites && open) {
    view = null;
    render();
  }
  return granted;
}
async function individual() {
  const origins = [...new Set(feeds.map((f) => origin(f.url)))];
  const wide = wideGrants;
  // Register the narrower grants before removing the wildcard. Browsers can
  // merge redundant permissions, so verify coverage again after removal.
  if (wide.length) {
    const covered = origins.filter(
      (o) => allSites || wide.includes(new URL(o).protocol + "//*/*"),
    );
    if (covered.length) await api.permissions.request({ origins: covered });
    await api.permissions.remove({ origins: wide });
    if ((await readAccess()).length)
      throw Error(
        "Could not remove broad access. Check browser extension settings.",
      );
  }
  if (origins.length && !(await api.permissions.contains({ origins }))) {
    $("#recover").hidden = false;
    if (!(await api.permissions.request({ origins }).catch(() => false)))
      throw Error(
        "Existing feeds are saved. Allow their sites together to resume updates.",
      );
  }
  $("#recover").hidden = true;
}
async function choose(wide) {
  const welcome = $("#welcome");
  const message = welcome.open ? $("#welcome [role=alert]") : $("#accessError");
  message.textContent = "";
  const controls = [
    $("#access"),
    $("#recover"),
    $("#standard"),
    $("#privateMode"),
  ];
  controls.forEach((b) => (b.disabled = true));
  try {
    if (wide) {
      if (!(await api.permissions.request({ origins: broad })))
        throw Error(
          "All-site access declined. You can choose individual sites instead.",
        );
      if (!allSites && !(await api.permissions.contains({ origins: broad })))
        throw Error("All-site access is unavailable.");
      $("#recover").hidden = true;
    } else if (!wideGrants.length && !$("#recover").hidden) {
      await grant(feeds);
      $("#recover").hidden = true;
    } else await individual();
    localStorage.onboarded = "yes";
    if (welcome.open) welcome.close();
  } catch (e) {
    message.textContent = e.message;
  } finally {
    await readAccess();
    controls.forEach((b) => (b.disabled = false));
  }
}
$("#standard").onclick = () => choose(true);
$("#privateMode").onclick = $("#recover").onclick = () => choose(false);
$("#access").onclick = () =>
  choose($("#access").getAttribute("aria-checked") !== "true");
$("#welcome").oncancel = (e) => {
  e.preventDefault();
  choose(false);
};
api.permissions.onAdded.addListener(readAccess);
api.permissions.onRemoved.addListener(readAccess);
async function grant(arr) {
  if (allSites) return;
  const origins = [...new Set(arr.map((f) => origin(f.url)))];
  if (!(await api.permissions.request({ origins })))
    throw Error("Permission declined. No changes made.");
}
async function refresh(only) {
  const b = $("#refresh");
  b.disabled = true;
  b.textContent = "Refreshing…";
  try {
    const res = await api.runtime.sendMessage({ action: "refresh", only });
    if (res.error) throw Error(res.error);
    await reload();
  } finally {
    b.disabled = false;
    b.textContent = "↻ Refresh";
  }
}
$("#refresh").onclick = () => refresh();
api.runtime.onMessage.addListener((m) => {
  if (m.action === "changed") reload();
});
function add() {
  $("#subscription form").reset();
  $("#subscription [role=alert]").textContent = "";
  folderPicker(
    "#folder",
    active()?.folder || (scope.startsWith("g:") ? scope.slice(2) : ""),
  );
  $("#accessHint").textContent = allSites
    ? "All-site access is enabled."
    : "rss.fitness asks for permission when you add a new site.";
  $("#subscription").showModal();
}
$("#add").onclick = add;
$("#subscription form").onsubmit = async (e) => {
  e.preventDefault();
  const b = e.submitter,
    alert = $("#subscription [role=alert]");
  b.disabled = true;
  alert.textContent = "Checking feed…";
  try {
    const input = $("#url").value.trim();
    let link = url(input.includes("://") ? input : "https://" + input);
    if (!link) throw Error("Enter a valid website address.");
    await grant([{ url: link }]);
    for (let n = 0; n < 3; n++) {
      const result = await api.runtime.sendMessage({
        action: "add",
        url: link,
        folder: folderValue("#folder"),
      });
      if (result.error) throw Error(result.error);
      if (result.next) {
        $("#url").value = result.next;
        if (
          origin(link) !== origin(result.next) &&
          !(await api.permissions.contains({ origins: [origin(result.next)] }))
        )
          throw Error(
            "Feed found on another site. Subscribe again to allow access.",
          );
        link = result.next;
        continue;
      }
      $("#subscription").close();
      await reload();
      go(link);
      return;
    }
    throw Error("Try a direct feed address.");
  } catch (err) {
    alert.textContent = err.message;
  } finally {
    b.disabled = false;
  }
};
$("#edit").onclick = () => {
  const f = active();
  for (const key of Object.keys(preferences))
    $("#override" + key).value = f[key] || "";
  $("#title").value = f.title;
  folderPicker("#move", f.folder);
  $("#details").textContent =
    f.url +
    " · Last successful check " +
    (f.checked ? new Date(f.checked).toLocaleString() : "never");
  $("#editor").showModal();
};
$("#editor form").onsubmit = async (e) => {
  e.preventDefault();
  await db.update(
    [scope],
    (f) =>
      f && {
        ...f,
        title: $("#title").value.trim() || f.title,
        folder: folderValue("#move"),
        reading: $("#overridereading").value,
        photos: $("#overridephotos").value,
        modified: Date.now(),
      },
  );
  $("#editor").close();
  view = null;
  await reload();
};
$("#delete").onclick = async () => {
  if (
    !confirm("Remove this subscription including saved and starred articles?")
  )
    return;
  await db.remove(scope);
  $("#editor").close();
  scope = "all";
  await reload();
};
function options() {
  readAccess().then(async () => {
    if (!allSites && feeds.length) {
      const origins = [...new Set(feeds.map((f) => origin(f.url)))];
      $("#recover").hidden = await api.permissions.contains({ origins });
    }
  });
  $("#review").hidden = true;
  $("#options").showModal();
}
$("#settings").onclick = $("#transfer").onclick = options;
$("#menu").onclick = () => {
  const expanded = document.body.classList.toggle("show");
  $("#menu").setAttribute("aria-expanded", expanded);
  if (expanded) $("nav button")?.focus();
};
document
  .querySelectorAll(".close")
  .forEach((b) => (b.onclick = () => b.closest("dialog").close()));
function download(name, text) {
  const a = el("a");
  a.download = name;
  a.href = URL.createObjectURL(new Blob([text]));
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
$("#export").onclick = () => download("rssfitness.opml", opml(feeds));
$("#backup").onclick = async () =>
  download(
    "rssfitness.json",
    JSON.stringify({ version: 1, feeds: await db.snapshot() }),
  );
const fields = {
  read: "Keep read articles",
  unread: "Keep unread articles",
  cache: "Keep full text",
  perFeed: "Articles per feed",
  limit: "Storage target",
};
const mb = (bytes) =>
  bytes === 0
    ? "0 MB"
    : bytes < 100000
      ? Math.ceil(bytes / 1000) + " KB"
      : (bytes / 1000000).toFixed(1) + " MB";
function selections() {
  return Object.fromEntries(
    Object.keys(fields).map((k) => [k, Number($("#keep-" + k).value)]),
  );
}
for (const [key, title] of Object.entries(fields)) {
  const label = el("label", title),
    select = el("select");
  select.id = "keep-" + key;
  for (const n of choices[key]) {
    const unit =
      key === "limit"
        ? " MB"
        : key === "perFeed"
          ? ""
          : n === 1
            ? " day"
            : " days";
    select.append(new Option(n ? n + unit : "No limit", n));
  }
  select.onchange = async () => {
    await db.configure(selections());
    await storageStats();
    $("#cleanupResult").textContent =
      "Saved. New limits apply on the next cleanup or refresh.";
  };
  label.append(select);
  $("#retention").append(label);
}
async function storageStats() {
  const { bytes, cache, articles, stars, policy } = await db.info();
  for (const k of Object.keys(fields)) $("#keep-" + k).value = policy[k];
  $("#usage").textContent =
    mb(bytes) + (policy.limit ? " of " + policy.limit + " MB" : "");
  $("#meter").hidden = !policy.limit;
  $("#meter").max = policy.limit * 1000000 || 1;
  $("#meter").value = bytes;
  $("#stats").textContent =
    articles.toLocaleString() +
    " articles · " +
    stars.toLocaleString() +
    " starred · " +
    mb(cache) +
    " full text";
}
$("#storage").onclick = async () => {
  $("#cleanupResult").textContent = "";
  await storageStats();
  $("#storageDialog").showModal();
};
$("#resetLimits").onclick = async () => {
  await db.configure(defaults);
  await storageStats();
  $("#cleanupResult").textContent = "Default limits restored.";
};
async function cleanup(cacheOnly) {
  const result = $("#cleanupResult");
  try {
    const estimate = await db.clean(cacheOnly ? "cachePreview" : "preview");
    if (!estimate.removed && !estimate.cleared) {
      result.textContent = "Nothing to clean up.";
      return;
    }
    if (
      !confirm(
        cacheOnly
          ? "Clear " +
              estimate.cleared +
              " cached full articles? Feed entries and starred text stay saved."
          : "Remove " +
              estimate.removed +
              " articles (" +
              estimate.unread +
              " unread) and clear " +
              estimate.cleared +
              " additional cached copies? Starred articles stay saved. This cannot be undone.",
      )
    )
      return;
    const { removed, cleared } = await db.clean(cacheOnly ? "cache" : "manual");
    await reload();
    await storageStats();
    result.textContent =
      "Removed " +
      removed +
      " articles and cleared " +
      cleared +
      " cached copies.";
  } catch (e) {
    result.textContent = e.message;
  }
}
$("#clean").onclick = () => cleanup(false);
$("#clearCache").onclick = () => cleanup(true);
function pick(backup) {
  const file = $("#file"),
    review = $("#review");
  review.hidden = true;
  file.value = "";
  file.accept = backup ? ".json" : ".opml,.xml";
  file.onchange = async () => {
    if (!file.files.length) return;
    review.hidden = false;
    $("#approve").hidden = true;
    try {
      const text = await file.files[0].text();
      const data = backup ? restore(text) : outlines(text);
      $("#review p").textContent =
        (backup ? "Replace your entire library with " : "Import ") +
        data.length +
        " subscriptions?" +
        (allSites
          ? ""
          : " Allow access to " +
            new Set(data.map((f) => origin(f.url))).size +
            " sites.");
      $("#approve").hidden = false;
      $("#approve").onclick = async () => {
        try {
          await grant(data);
          if (backup) await db.replace(data);
          else await db.subscribe(data);
          $("#options").close();
          await reload();
          go("all");
          await refresh();
        } catch (err) {
          $("#review p").textContent = err.message;
        }
      };
    } catch (err) {
      $("#review p").textContent = err.message;
    }
  };
  file.click();
}
$("#import").onclick = () => pick(false);
$("#restore").onclick = () => pick(true);
Promise.all([reload(), readAccess()]).then(() => {
  if (!localStorage.onboarded && !feeds.length && !allSites)
    $("#welcome").showModal();
  else localStorage.onboarded = "yes";
});
