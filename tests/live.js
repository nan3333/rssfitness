import { parse, merge } from "../src/core.js";
const links = [
  "https://feeds.bbci.co.uk/news/rss.xml",
  "https://www.theguardian.com/world/rss",
  "https://hnrss.org/frontpage",
  "https://www.nasa.gov/feed/",
  "https://www.theverge.com/rss/index.xml",
  "https://feeds.arstechnica.com/arstechnica/index",
  "https://blog.mozilla.org/en/feed/",
  "https://github.blog/feed/",
  "https://blog.rust-lang.org/feed.xml",
  "https://xkcd.com/atom.xml",
  "https://www.smashingmagazine.com/feed/",
  "https://www.wired.com/feed/rss",
  "https://www.npr.org/rss/rss.php?id=1001",
  "https://www.schneier.com/feed/atom/",
  "https://krebsonsecurity.com/feed/",
  "https://feeds.feedburner.com/TechCrunch/",
  "https://www.esa.int/rssfeed/Our_Activities/Space_Science",
  "https://www.nature.com/nature.rss",
  "https://planetpython.org/rss20.xml",
  "https://planet.debian.org/rss20.xml",
];
let success = 0;
async function worker() {
  while (links.length) {
    const link = links.shift();
    try {
      const r = await fetch(link, { signal: AbortSignal.timeout(15000) });
      if (!r.ok) throw Error("HTTP " + r.status);
      const text = await r.text();
      const { items } = await parse(text, r.url);
      if (
        !items.length ||
        merge(items, items).length !== new Set(items.map((i) => i.id)).size
      )
        throw Error("Check items");
      console.log(link, items.length);
      success++;
    } catch (e) {
      console.log(link, e.cause?.code || e.message);
    }
  }
}
await Promise.all(Array.from({ length: 5 }, worker));
console.log("Parsed", success, "of 20");
