import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { promisify } from "node:util";
import { brotliDecompress, gunzip, inflate } from "node:zlib";
import ipaddr from "ipaddr.js";
import { parse } from "../../../packages/reader-core/index.js";
import { privateContentFilter } from "./private-content.js";

const maxBytes = 5_000_000;
const timeoutMs = 20_000;
const decoders = new Map([
  ["br", promisify(brotliDecompress)],
  ["gzip", promisify(gunzip)],
  ["deflate", promisify(inflate)],
]);

async function decodeBody(chunks, encoding) {
  const bytes = Buffer.concat(chunks);
  if (encoding === "identity") return bytes.toString("utf8");
  const decode = decoders.get(encoding);
  if (!decode) throw Error("COMPRESSED_FEED_UNSUPPORTED");
  try {
    const decoded = await decode(bytes, { maxOutputLength: maxBytes });
    return decoded.toString("utf8");
  } catch (error) {
    throw Error(error.code === "ERR_BUFFER_TOO_LARGE" ? "FEED_TOO_LARGE" : "FEED_DECODE_FAILED");
  }
}

import { validatePrivateFeedUrl, validateFeedAuth } from "./feed-auth.js";
export { validatePrivateFeedUrl };
export function validatePublicFeedUrl(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new Error("INVALID_FEED_URL"); }
  if (!["http:", "https:"].includes(url.protocol) ||
      (url.port && !(url.protocol === "http:" && url.port === "80") && !(url.protocol === "https:" && url.port === "443")) ||
      url.username || url.password || !url.hostname)
    throw new Error("INVALID_FEED_URL");
  url.hash = "";
  return url;
}

function publicAddress(address) {
  try {
    const parsed = ipaddr.parse(address);
    if (parsed.kind() === "ipv6" && parsed.isIPv4MappedAddress())
      return publicAddress(parsed.toIPv4Address().toString());
    return parsed.range() === "unicast";
  } catch { return false; }
}

async function pinnedAddress(hostname) {
  const plainHost = hostname.replace(/^\[|\]$/g, "");
  const literalFamily = net.isIP(plainHost);
  const answers = literalFamily
    ? [{ address: plainHost, family: literalFamily }]
    : await dns.lookup(plainHost, { all: true, verbatim: true });
  if (!answers.length || answers.some(({ address }) => !publicAddress(address)))
    throw new Error("FEED_DESTINATION_BLOCKED");
  return answers.find(answer => answer.family === 4) || answers[0];
}

export async function assertPublicFeedDestination(url) {
  await pinnedAddress(url.hostname);
}

function requestPinned(url, address, headers) {
  return new Promise((resolve, reject) => {
    const client = url.protocol === "https:" ? https : http;
    const Agent = url.protocol === "https:" ? https.Agent : http.Agent;
    const agent = new Agent({
      keepAlive: false,
      lookup(_host, options, callback) {
        const value = { address: address.address, family: address.family };
        if (options?.all) callback(null, [value]);
        else callback(null, value.address, value.family);
      },
    });
    const req = client.get(url, {
      agent,
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.1", "accept-encoding": "identity", "user-agent": "RSSfitnessPro/0.1" , ...headers },
      ...(url.protocol === "https:" ? {
        servername: net.isIP(url.hostname.replace(/^\[|\]$/g, "")) ? undefined : url.hostname,
        rejectUnauthorized: true,
      } : {}),
    }, (res) => {
      const chunks = [];
      let bytes = 0;
      res.on("error",()=>reject(new Error("FEED_CONNECTION_FAILED")));
      res.on("data", (chunk) => {
        bytes += chunk.length;
        if (bytes > maxBytes) req.destroy(new Error("FEED_TOO_LARGE"));
        else chunks.push(chunk);
      });
      res.on("end", () => {
        const encoding = (res.headers["content-encoding"] || "identity").toLowerCase();
        const status = res.statusCode || 0;
        if (status < 200 || status >= 300)
          return resolve({ status, headers: res.headers, body: "" });
        decodeBody(chunks, encoding).then(body => resolve({ status, headers: res.headers, body }), reject);
      });
    });

    req.on("error", (error) => reject(new Error([
      "FEED_TOO_LARGE", "FEED_TIMEOUT", "CERT_HAS_EXPIRED", "DEPTH_ZERO_SELF_SIGNED_CERT",
    ].includes(error.message) ? error.message : error.name==="AbortError" ? "FEED_TIMEOUT" : "FEED_FETCH_FAILED", { cause: error })));
  });
}

export async function fetchPublicArticle(rawUrl) {
  let current = validatePublicFeedUrl(rawUrl);
  for (let redirects = 0; redirects <= 3; redirects++) {
    const address = await pinnedAddress(current.hostname);
    const response = await requestPinned(current, address, {
      accept: "text/html, application/xhtml+xml",
      "accept-encoding": "gzip, deflate, br",
    });
    if ([301, 302, 303, 307, 308].includes(response.status) && response.headers.location) {
      current = validatePublicFeedUrl(new URL(response.headers.location, current));
      continue;
    }
    if (response.status !== 200) throw Error("ARTICLE_HTTP_" + response.status);
    if (!/^(text\/html|application\/xhtml\+xml)\s*(;|$)/i.test(response.headers["content-type"] || ""))
      throw Error("ARTICLE_NOT_HTML");
    const article = { html: response.body, base: current.href };
    // Escaping HTML inside JSON can exceed the platform's response limit.
    if (Buffer.byteLength(JSON.stringify(article)) > 4_000_000) throw Error("FEED_TOO_LARGE");
    return article;
  }
  throw Error("FEED_REDIRECT_LIMIT");
}

const articleFailures = new Set([
  "ARTICLE_NOT_HTML", "INVALID_FEED_URL", "FEED_DESTINATION_BLOCKED", "FEED_REDIRECT_LIMIT",
  "FEED_CONNECTION_FAILED", "FEED_FETCH_FAILED", "FEED_TIMEOUT", "FEED_TOO_LARGE",
  "FEED_DECODE_FAILED", "COMPRESSED_FEED_UNSUPPORTED", "CERT_HAS_EXPIRED", "DEPTH_ZERO_SELF_SIGNED_CERT",
]);

// Full text is optional. Only expected upstream failures fall back to the
// existing entry. Never log publisher URLs, headers or response bodies.
export async function articleContent(link) {
  try {
    return await fetchPublicArticle(link);
  } catch (error) {
    const reason = articleFailures.has(error.message) || /^ARTICLE_HTTP_\d{3}$/.test(error.message)
      ? error.message
      : ["ENOTFOUND", "EAI_AGAIN", "ENODATA", "ERR_INVALID_URL"].includes(error.code) ? error.code : null;
    if (!reason) throw error;
    console.warn("Article unavailable", { reason });
    return { available: false };
  }
}

export async function fetchAndParseFeed(rawUrl, auth, previous = {}, { privateFeed = true } = {}) {
  let current = privateFeed ? validatePrivateFeedUrl(rawUrl) : validatePublicFeedUrl(rawUrl);
  const initialOrigin = current.origin;
  const sources = [current.href];
  const bearer = validateFeedAuth(auth);
  const headers = bearer ? { authorization: "Bearer " + bearer.token } : {};
  if (previous.etag) headers["if-none-match"] = previous.etag;
  if (previous.lastModified) headers["if-modified-since"] = previous.lastModified;
  for (let redirects = 0; redirects <= 3; redirects++) {
    const address = await pinnedAddress(current.hostname);
    const response = await requestPinned(current, address, headers);
    if (response.status === 304) return { notModified: true };
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.location;
      if (!location || redirects === 3) throw new Error("FEED_REDIRECT_LIMIT");
      const next = privateFeed
        ? validatePrivateFeedUrl(new URL(location, current))
        : validatePublicFeedUrl(new URL(location, current));
      if (privateFeed && next.origin !== initialOrigin) throw new Error("CROSS_ORIGIN_FEED_REDIRECT");
      sources.push(next.href);
      current = next;
      continue;
    }
    if (response.status < 200 || response.status >= 300) throw new Error("FEED_HTTP_ERROR");
    let parsed;
    try { parsed = await parse(response.body, current.href, null); }
    catch { throw new Error("FEED_PARSE_FAILED"); }
    const filter = privateFeed ? privateContentFilter(sources, bearer) : null;
    if (filter) {
      parsed.title = filter.clean(parsed.title) || current.hostname;
      parsed.items = parsed.items.map(filter.item);
    }
    return {
      ...parsed,
      etag: (filter ? filter.clean(response.headers.etag) : response.headers.etag) || null,
      lastModified: (filter ? filter.clean(response.headers["last-modified"]) : response.headers["last-modified"]) || null,
    };
  }
  throw new Error("FEED_REDIRECT_LIMIT");
}
