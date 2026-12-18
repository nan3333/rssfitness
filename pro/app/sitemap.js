export default function sitemap() {
  return ["/", "/pro", "/import-opml.html", "/privacy.html"].map((path) => ({
    url: "https://rss.fitness" + path,
  }));
}
