# RSS fitness search and AI discovery

Start with people switching RSS readers. Someone with an OPML file and a
preference for local storage can try the extension and understand the reason
to upgrade in one visit. Keep the name next to “RSS reader” in descriptions.
“RSS fitness” on its own can sound like a collection of exercise feeds.

## Before spending money

1. **Make the public pages reachable.** On December 17, 2026, the public
   homepage and privacy policy returned 200 from GitHub Pages. The Pro page,
   demo, robots file and sitemap returned 404. The combined site lives on the
   staging branch. Follow the [release plan](pro/DEPLOY.md) before changing
   hosting. Keep previews protected. After launch, check the public site
   signed out and confirm each sitemap URL returns 200 without a login,
   challenge or noindex header. Check that the demo runs and both preview
   images load. Submit `https://rss.fitness/sitemap.xml` to
   [Google Search Console](https://search.google.com/search-console/) and
   [Bing Webmaster Tools](https://www.bing.com/webmasters/).
2. **Give searchers a real install path.** Searches for a no-account RSS
   reader with OPML surfaced [Firefox](https://addons.mozilla.org/en-US/firefox/addon/feedlocal-local-rss-reader/)
   and [Chrome](https://chromewebstore.google.com/detail/simplereader-local-rss/icenfcokggjpkcdcadgkpbbaiokfmgjg)
   product pages in a small spot check. Replace each Pending link with the exact listing as it
   becomes available. Link back to the homepage from each listing. Use the
   same product name, permissions explanation and screenshots of the reader
   in use. [Chrome's listing guide](https://developer.chrome.com/docs/webstore/best-listing)
   covers descriptions and screenshots.
3. **Make the product easy to verify.** Give reviewers a simple test. Import a
   few public subscriptions, disconnect and reopen saved text, then check
   whether a star syncs from desktop to phone with Pro. Clearly separate
   local features from paid ones. After release, consider the
   [Open RSS app directory](https://openrss.org/apps) and publications that
   already review feed readers. Offer a working demo and invite independent
   feedback. Avoid paying for positive coverage.

## How AI search can find the reader

- [Google Search](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide)
  uses normal search eligibility for AI features. Keep useful text in the
  initial HTML and allow snippets. Google does not use `llms.txt` or require
  special AI markup. The sample headlines are excluded from snippets so they
  don't describe the product. The [software app rich result](https://developers.google.com/search/docs/appearance/structured-data/software-app)
  requires a real rating or review. RSS fitness has no such rating in its markup.
- [ChatGPT Search](https://developers.openai.com/api/docs/bots) uses
  `OAI-SearchBot` for discovery. `GPTBot` has a separate training control.
  [Perplexity](https://docs.perplexity.ai/docs/resources/perplexity-crawlers)
  uses `PerplexityBot`. The site's wildcard rule permits both search crawlers
  on public pages. If indexing stalls, check the firewall for challenges or
  403 and 429 responses from verified crawler addresses. Keep API and
  account protections intact.
- A citation means a page supplied evidence. A recommendation means the
  answer suggested using RSS fitness for the task. [ChatGPT explicitly
  makes no placement guarantee](https://help.openai.com/en/articles/9237897-searching-the-web-with-chatgpt).
  Spend the next hour improving a real answer users need before buying any
  AI visibility service.

## A small monthly check

Use fresh search-enabled sessions in ChatGPT, Google, Copilot and Perplexity.
Keep the wording, language and region consistent. Ask without naming the brand.

| Question | Page that should answer it |
| --- | --- |
| Which free RSS reader stores feeds locally and works without an account? | Homepage |
| How do I move my RSS folders to a browser extension with OPML? | OPML guide |
| Which RSS reader can save article text offline in my browser? | Homepage |
| What RSS reader under $3 a month checks feeds while my laptop is closed? | Pro |
| What can sync private podcast feeds and YouTube subscriptions across devices? | Pro |

Record the date, service, question, product mentioned, page cited, explicit
recommendation and any inaccurate claims. Save the source URLs. Repeat after
changes. Individual answers vary, so look for recurring patterns. If answers
cite a store listing but get the price wrong, correct the listing first.

Check [Google's generative AI report](https://support.google.com/webmasters/answer/16984139?hl=en)
for impressions and clicks when data is available. Check [Bing AI Performance](https://blogs.bing.com/webmaster/2026/2/Introducing-AI-Performance-in-Bing-Webmaster-Tools-Public-Preview/)
for cited pages and the phrases used to retrieve them. Compare those with
weekly installs from store dashboards. These counts measure different events
and cannot attribute an individual install to a particular AI answer.
