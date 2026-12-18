export default function robots() {
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/api/", "/__clerk/"] },
    sitemap: "https://rss.fitness/sitemap.xml",
  };
}
