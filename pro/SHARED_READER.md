# Shared reader

The packaged extension and the signed-in `/pro` page both mount `ReaderApp`.
Change the reader once in `src/`. The extension bundles React locally with esbuild.
Next imports the same components. Neither browser runtime needs to load the
other application's entry point.

| Responsibility | Source |
| --- | --- |
| Navigation, article list, keyboard commands, read/star updates, undo | `src/reader-app.jsx` |
| Header and account menu layout | `src/reader-header.js` |
| Shared preferences, subscription editing, OPML and backups | `src/reader-dialogs.jsx` |
| Article text, image controls, media and reading preferences | `src/reader-article.jsx` and `src/article.js` |
| Theme and reader styles | `src/reader-theme.jsx` and `src/reader.css` |
| Feed identities, Pro timestamps, star flags, filtering and order | `src/reader-model.js` |
| Extension integration | `src/reader.js`, `src/extension-ui.jsx`, `src/pro.js` and `src/pro-sync.js` |
| Signed-in web integration | `pro/app/pro/library-client.jsx`, `web-host.js` and `article-cache.js` |

## Host responsibilities

The host supplies `list`, `content`, `extract`, `change`, `refresh`, `subscribe`,
`edit`, `remove`, `importFeeds` and `backup`. Keep browser permissions, Clerk,
tokens and database access out of the shared components. Optional controls
provide account, storage and permission actions alongside shared settings.

Local feeds use the subscription URL as their key. Synced feeds use
`pro:<kind>:<feedId>`. Only public synced feeds carry a separate `sourceUrl`.
OPML export never treats a Pro key as a publisher URL. Free subscriptions
stay local unless reviewed and explicitly transferred. Pro web imports require
confirmation that all feeds are public.

The extension uses IndexedDB, its existing offline queue and optional site
permissions. Its backup and restore operate on the local library. The web
uses account-scoped API calls and can export the synced library. Bulk changes
are grouped by feed type into transactions of up to 500 entries.

When a short public post is opened, the web host requests its page by
feed and item ID. The server checks the account's active membership and
fetches the stored public link using the same destination checks and size
limits as feed collection. The browser runs Readability. The server keeps
no extra article copy. The web cache holds up to 100 public articles per
browser origin, keyed by account, feed, item and link. The extension keeps
its existing local retention settings. Private Pro entries display the
publisher's feed content. Media streams directly from the publisher.

## Local builds

Run `npm ci` at the root before installing the separate dependencies in
`pro/`. Use `npm run build:local` at the root for localhost extension
packages and `npm run build` in `pro/` for Next. Reload the unpacked
extension after rebuilding. Root `npm run build` targets the public origin
unless `PRO_ORIGIN` is set.

## Comparison checklist

Use the same sample subscriptions in both hosts. Compare narrow and wide
layouts, light and dark themes, folder navigation, keyboard selection,
unread filtering, undo, media, article loading and image preferences.
Check extension offline changes, reconnect and free mode separately from
web account switching and private feed access. A successful build alone
does not verify these journeys.
