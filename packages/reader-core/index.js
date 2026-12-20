import { parseDocument, DomUtils as dom } from "htmlparser2";
import { SaxesParser } from "saxes";
export function url(s, base) {
  if (!s) return "";
  try {
    const u = new URL(s.trim(), base);
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) return "";
    u.hash = "";
    return u.href;
  } catch {
    return "";
  }
}
export function origin(link) {
  const u = new URL(link);
  return u.protocol + "//" + u.hostname + "/*";
}
const name = (n) => n.name?.toLowerCase().split(":").pop();
const children = (n, key) => n?.children?.filter((x) => name(x) === key) || [];
const first = (n, ...keys) => keys.map((k) => children(n, k)[0]).find(Boolean);
const value = (n) => (n ? dom.textContent(n).trim() : "");
// Only the video identifier crosses into the embedded player. Never use a
// feed's iframe, host, query parameters or player URL as an embed source.
export function youtubeVideoId(link) {
  if (!link) return "";
  let u;
  try { u = new URL(link); } catch { return ""; }
  if (!["http:", "https:"].includes(u.protocol) || u.username || u.password || u.port) return "";
  let id;
  if (u.hostname === "youtu.be") {
    id = u.pathname.match(/^\/([^/]+)\/?$/)?.[1];
  } else if (["www.youtube.com", "youtube.com", "m.youtube.com", "music.youtube.com"].includes(u.hostname)) {
    id = u.pathname === "/watch" ? u.searchParams.get("v")
      : u.pathname.match(/^\/(?:shorts|live|embed)\/([^/]+)\/?$/)?.[1];
  }
  return /^[a-zA-Z0-9_-]{11}$/.test(id || "") ? id : "";
}

export function mediaKind(src, type = "", medium = "") {
  if (medium === "audio" || /^audio\//i.test(type)) return "audio";
  if (medium === "video" || /^video\//i.test(type)) return "video";
  const path = src.split(/[?#]/, 1)[0];
  if (/\.(mp3|m4a|ogg|oga|opus|wav|aac|flac)$/i.test(path)) return "audio";
  if (/\.(mp4|m4v|webm|ogv|mov)$/i.test(path)) return "video";
  return "";
}
function xml(text) {
  if (/<!DOCTYPE/i.test(text)) throw Error("Unsupported XML document type");
  try {
    new SaxesParser().write(text).close();
  } catch {
    throw Error("Invalid XML. Check the feed or file.");
  }
  return parseDocument(text, { xmlMode: true });
}
function plain(text) {
  const doc = parseDocument(text);
  for (const n of dom.findAll(
    (n) => ["script", "style", "iframe", "noscript"].includes(n.name),
    doc.children,
  ))
    dom.removeElement(n);
  for (const n of dom.findAll(
    (n) =>
      ["br", "p", "div", "li", "h2", "h3", "pre", "blockquote"].includes(
        n.name,
      ),
    doc.children,
  ))
    n.children.push({ type: "text", data: "\n" });
  return value(doc)
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n");
}
export function discover(text, base) {
  const doc = parseDocument(text);
  const tag = dom.findOne(
    (n) =>
      n.name === "link" &&
      /alternate/i.test(n.attribs.rel) &&
      /application\/(rss|atom)\+xml/i.test(n.attribs.type),
    doc.children,
  );
  return url(tag?.attribs.href, base);
}
export async function parse(text, base, now = Date.now()) {
  const root = xml(text).children.find((n) => n.type === "tag");
  const atom = name(root) === "feed";
  const channel = atom ? root : first(root, "channel");
  if (!channel || !["rss", "rdf", "feed"].includes(name(root)))
    throw Error("No RSS or Atom feed found");
  const nodes = children(
    name(root) === "rdf" ? root : channel,
    atom ? "entry" : "item",
  );
  const items = await Promise.all(
    nodes.map(async (n, i) => {
      const a = children(n, "link").find(
        (l) => !l.attribs.rel || l.attribs.rel === "alternate",
      );
      const link = url(
        a?.attribs.href || value(a),
        url(n.attribs["xml:base"], base) ||
          url(root.attribs["xml:base"], base) ||
          base,
      );
      // media:content is an attachment, not the article body.
      const content = ["encoded", "content", "description", "summary"]
        .map((k) =>
          children(n, k).find(
            (c) =>
              !c.name.startsWith("media:") && (value(c) || c.children.length),
          ),
        )
        .find(Boolean);
      const markup = (
        content?.children.some((c) => c.type === "tag")
          ? dom.getInnerHTML(content)
          : value(content)
      ).slice(0, 256000);
      // YouTube puts the uploader's plain-text description in media:group.
      // Keep it out of HTML parsing, even if it contains angle brackets.
      const description = !content && youtubeVideoId(link)
        ? value(dom.findOne(c => c.name === "media:description", n.children))
        : "";
      const body = (description || plain(markup)).slice(0, 64000);
      const images = new Set();
      const attachments = new Map();
      for (const media of dom.findAll(
        (c) =>
          ["media:content", "media:thumbnail", "enclosure", "link"].includes(
            c.name,
          ),
        n.children,
      )) {
        const { type, medium, rel, width, height } = media.attribs;
        const src = url(media.attribs.url || media.attribs.href, link || base);
        if (!src || (media.name === "link" && rel !== "enclosure")) continue;
        const kind = mediaKind(src, type, medium);
        if (kind && media.name !== "media:thumbnail") {
          if (src.length <= 8192 && attachments.size < 8) attachments.set(src, kind);
          continue;
        }
        if (width <= 2 || height <= 2) continue;
        if (
          media.name === "media:thumbnail" ||
          medium === "image" ||
          type?.startsWith("image/") ||
          (!type && !medium && /\.(png|jpe?g|webp|avif|gif)(\?|$)/i.test(src))
        )
          images.add(src);
      }
      const title =
        plain(value(first(n, "title"))) || body.slice(0, 90) || "Untitled";
      const date = value(first(n, "pubdate", "published", "date", "updated"));
      const key =
        value(first(n, "guid", "id")) ||
        link ||
        JSON.stringify([title, date, body]);
      const hash = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(key),
      );
      const id = Array.from(new Uint8Array(hash), (x) =>
        x.toString(16).padStart(2, "0"),
      ).join("");
      // Carry enclosures through the same markup field as inline media.
      // Keep signed URLs out of plain text, search results and item identity.
      const enclosures = Array.from(attachments, ([src, kind]) =>
        "<" + kind + ' src="' + src.replaceAll("&", "&amp;").replaceAll('"', "&quot;") +
        '"></' + kind + ">",
      ).join("");
      return {
        id,
        link,
        title,
        body,
        markup: (enclosures + markup).slice(0, 256000),
        images: [...images].slice(0, 30),
        // Server collection passes null so storage can reuse an earlier
        // timestamp. Local readers still assign an ordered fallback here.
        date: Number.isFinite(Date.parse(date)) ? Date.parse(date) : now === null ? null : now - i,
        read: false,
        star: false,
        changed: 0,
      };
    }),
  );
  return {
    title: value(first(channel, "title")) || new URL(base).hostname,
    items,
  };
}
export function merge(previous, incoming) {
  const old = new Map(previous.map((x) => [x.id, x])),
    result = new Map();
  for (const x of incoming) {
    const p = old.get(x.id);
    result.set(
      x.id,
      p
        ? {
            ...x,
            read: p.read,
            star: p.star,
            changed: p.changed,
            date: p.date,
            received: p.received,
            cached: p.link === x.link ? p.cached : 0,
            cacheBytes: p.link === x.link ? p.cacheBytes : 0,
            full: p.link === x.link ? p.full : undefined,
          }
        : x,
    );
  }
  for (const x of previous) if (!result.has(x.id)) result.set(x.id, x);
  return [...result.values()];
}
export function outlines(text, { fallbackName = true } = {}) {
  const body = first(first(xml(text), "opml"), "body"),
    feeds = new Map();
  function walk(n, folder = "") {
    for (const child of children(n, "outline")) {
      const { text, title, xmlUrl, xmlurl } = child.attribs;
      const link = url(xmlUrl || xmlurl);
      if (link)
        feeds.set(link, {
          url: link,
          folder,
          title: title?.trim() || text?.trim() || (fallbackName ? new URL(link).hostname : ""),
        });
      else walk(child, folder || text || title || "");
    }
  }
  walk(body);
  if (!feeds.size) throw Error("No valid subscriptions in this OPML file");
  return [...feeds.values()];
}
export function opml(feeds) {
  const esc = (s) =>
    s
      .replaceAll("&", "&amp;")
      .replaceAll('"', "&quot;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
  let text =
    '<?xml version="1.0" encoding="UTF-8"?><opml version="2.0"><head><title>RSS fitness</title></head><body>';
  for (const folder of new Set(feeds.map((f) => f.folder))) {
    if (folder) text += '<outline text="' + esc(folder) + '">';
    for (const f of feeds.filter((f) => f.folder === folder))
      text +=
        '<outline type="rss" text="' +
        esc(f.title) +
        '" xmlUrl="' +
        esc(f.url) +
        '"/>';
    if (folder) text += "</outline>";
  }
  return text + "</body></opml>";
}
export function restore(text) {
  const { version, feeds } = JSON.parse(text);
  if (version !== 1 || !Array.isArray(feeds) || !feeds.length)
    throw Error("Invalid or empty RSS fitness backup");
  const unique = new Set();
  for (const f of feeds) {
    if (
      !url(f.url) ||
      url(f.url) !== f.url ||
      unique.has(f.url) ||
      typeof f.title !== "string" ||
      typeof f.folder !== "string" ||
      !Array.isArray(f.items) ||
      !Number.isFinite(f.modified)
    )
      throw Error("Invalid subscription");
    unique.add(f.url);
    const ids = new Set();
    for (const i of f.items) {
      if (
        typeof i.id !== "string" ||
        ids.has(i.id) ||
        typeof i.link !== "string" ||
        url(i.link) !== i.link ||
        typeof i.title !== "string" ||
        typeof i.body !== "string" ||
        (i.markup !== undefined && typeof i.markup !== "string") ||
        (i.full !== undefined && typeof i.full !== "string") ||
        (i.images !== undefined &&
          (!Array.isArray(i.images) ||
            i.images.some((s) => typeof s !== "string" || !url(s)))) ||
        typeof i.read !== "boolean" ||
        typeof i.star !== "boolean" ||
        !Number.isFinite(i.date) ||
        !Number.isFinite(i.changed)
      )
        throw Error("Invalid article");
      ids.add(i.id);
      delete i.bytes;
      delete i.cacheBytes;
    }
  }
  return feeds.map(
    ({ url, title, folder, items, modified, reading, photos, excluded, privateFeed, localPaused, sidebarIndex }) => ({
      ...(localPaused === true ? { localPaused } : {}),
      ...(privateFeed === true ? { privateFeed } : {}),
      ...(Number.isSafeInteger(sidebarIndex) && sidebarIndex >= 0 ? {sidebarIndex} : {}),
      excluded: Array.isArray(excluded)
        ? excluded.filter(
            (pair) =>
              Array.isArray(pair) &&
              typeof pair[0] === "string" &&
              Number.isFinite(pair[1]),
          )
        : [],
      reading: ["feed", "ask", "auto"].includes(reading) ? reading : "",
      photos: ["always", "ask", "never"].includes(photos) ? photos : "",
      url,
      title,
      folder,
      items,
      modified,
    }),
  );
}
