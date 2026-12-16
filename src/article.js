import { Readability } from "@mozilla/readability";
import { parseDocument, DomUtils as dom } from "htmlparser2";
import { mediaKind, url } from "./core.js";

// A Patreon post URL is a web page, not the authenticated podcast feed.
// Neither article fetcher has the reader's Patreon browser session.
export function isPatreonPost(link) {
  try {
    const { hostname } = new URL(link);
    return /(^|\.)patreon\.com\.?$/i.test(hostname);
  } catch {
    return false;
  }
}

export function isPatreonPrompt(html) {
  return !!html && /to access this whole post,? join patreon today/i.test(
    html.slice(0, 4096).replace(/<[^>]+>/g, " ").replace(/(?:&nbsp;|\s)+/gi, " "),
  );
}

// Build an allowlisted tree in a document with no browsing context. Never
// attach publisher markup directly, even for previously cached articles.
const allowed = new Set(
  "article main section header footer nav aside div span p br hr h1 h2 h3 h4 h5 h6 ul ol li dl dt dd pre code kbd em i b strong small sub sup del s mark time blockquote cite figure figcaption table caption thead tbody tfoot tr td th a img".split(
    " ",
  ),
);
const ignore = new Set(
  "script style noscript iframe object embed svg math form button input select template canvas audio video head".split(
    " ",
  ),
);
function safeTree(html, base, extract = false, extras = []) {
  const doc = document.implementation.createHTMLDocument("");
  const seen = new Set();
  let count = 0;
  function add(n, parent, depth) {
    if (depth > 80 || ++count > 40000) return;
    if (n.type === "text") {
      parent.append(n.data);
      return;
    }
    if (
      !n.attribs ||
      !n.name ||
      ignore.has(n.name) ||
      "hidden" in n.attribs ||
      n.attribs["aria-hidden"] === "true"
    )
      return;
    const a = n.attribs;
    let next = parent;
    if (allowed.has(n.name)) {
      const node = doc.createElement(
        !extract &&
          [
            "header",
            "footer",
            "main",
            "article",
            "section",
            "aside",
            "nav",
          ].includes(n.name)
          ? "div"
          : n.name,
      );
      if (extract) {
        if (a.class) node.className = a.class;
        if (a.id) node.id = a.id;
        if (a.role) node.setAttribute("role", a.role);
      }
      if (n.name === "a") {
        const link = url(a.href, base);
        if (link) {
          node.href = link;
          node.target = "_blank";
          node.rel = "noopener noreferrer";
        }
      }
      if (n.name === "img") {
        const source =
          a["data-src"] ||
          a["data-original"] ||
          a["data-lazy-src"] ||
          a.src ||
          a.srcset?.split(",")[0]?.trim().split(/\s/)[0];
        const src = url(source, base);
        if (
          !src ||
          seen.has(src) ||
          seen.size >= 50 ||
          parseFloat(a.width) <= 2 ||
          parseFloat(a.height) <= 2 ||
          /display\s*:\s*none|visibility\s*:\s*hidden/i.test(a.style)
        )
          return;
        seen.add(src);
        if (extract) node.src = src;
        else node.dataset.source = src;
        node.alt = a.alt || "";
      }
      parent.append(node);
      next = node;
    }
    for (const child of n.children || []) add(child, next, depth + 1);
  }
  for (const n of parseDocument(html).children) add(n, doc.body, 0);
  for (const src of extras) add({ name: "img", attribs: { src } }, doc.body, 0);
  return doc;
}
// Rebuild native players from URLs only. Never adopt publisher controls,
// scripts, autoplay, tracking posters or embedded frames.
export function renderMedia(container, markup, base) {
  container.replaceChildren();
  if (!markup || !/<(?:audio|video|a)\b/i.test(markup)) return;
  const seen = new Set();
  const nodes = dom.findAll(n => ["audio", "video", "a"].includes(n.name),
    parseDocument(markup).children);
  for (const node of nodes) {
    if (container.childElementCount >= 8) break;
    const link = node.name === "a";
    const kind = link ? mediaKind(node.attribs.href || "", node.attribs.type) : node.name;
    if (!kind) continue;
    const sources = link ? [node.attribs.href] : [
      node.attribs.src, ...node.children.filter(n => n.name === "source").map(n => n.attribs.src),
    ];
    const player = document.createElement(kind);
    player.controls = true;
    player.preload = "none";
    if (kind === "video") player.playsInline = true;
    const label = kind === "video" ? "Video" : "Audio";
    player.setAttribute("aria-label", label + " attachment");
    for (const raw of sources) {
      const src = url(raw, base);
      if (!src || seen.has(src) || player.childElementCount >= 8) continue;
      seen.add(src);
      const source = document.createElement("source");
      source.src = src;
      player.append(source);
    }
    if (!player.childElementCount) continue;
    const failed = () => {
      const message = document.createElement("div");
      message.setAttribute("role", "status");
      message.textContent = label + " unavailable. Try opening the original post.";
      player.replaceWith(message);
    };
    player.onerror = failed;
    player.lastElementChild.onerror = failed;
    container.append(player);
  }
}

export function renderStory(container, item, feed, full, photos, reveal, hasMedia = false) {
  const html = full ? item.full : item.markup;
  const doc = safeTree(
    html || "",
    item.link || feed.url,
    false,
    full ? [] : item.images || [],
  );
  if (!html && item.body) {
    const p = doc.createElement("p");
    p.textContent = item.body;
    doc.body.prepend(p);
  }
  const images = [...doc.images];
  const visible = photos === "always" || (photos === "ask" && reveal);
  for (const img of images) {
    if (!visible) {
      img.remove();
      continue;
    }
    img.loading = "lazy";
    img.decoding = "async";
    img.referrerPolicy = "no-referrer";
    img.onerror = () => img.replaceWith(img.alt || "");
    img.src = img.dataset.source;
    delete img.dataset.source;
  }
  container.replaceChildren(...doc.body.childNodes);
  if (!hasMedia && !container.textContent.trim() && !container.querySelector("img"))
    container.textContent = images.length
      ? "This entry contains images."
      : "Read the full article on the publisher’s site.";
  return images.length;
}

export async function extractArticle(link) {
  const res = await fetch(link, {
    credentials: "omit",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw Error("Publisher returned HTTP " + res.status + ".");
  if (
    !/text\/html|application\/xhtml\+xml/i.test(
      res.headers.get("content-type") || "",
    )
  )
    throw Error("This link does not contain an HTML article.");
  const reader = res.body.getReader(),
    decoder = new TextDecoder();
  let html = "",
    bytes = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.length;
    if (bytes > 5000000) {
      await reader.cancel();
      throw Error("Page exceeds 5 MB.");
    }
    html += decoder.decode(value, { stream: true });
  }
  return extractHtml(html + decoder.decode(), res.url);
}

export function extractHtml(html, base) {
  const doc = safeTree(html, base, true);
  const article = new Readability(doc, { maxElemsToParse: 30000 }).parse();
  if (!article?.content || article.textContent.trim().length < 120)
    throw Error("No readable article found.");
  if (isPatreonPrompt(article.textContent))
    throw Error("Open the original post to read it on Patreon.");
  if (article.content.length > 1000000)
    throw Error("Article too large to save.");
  return article.content;
}
