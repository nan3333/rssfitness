# RSS fitness

A desktop RSS and Atom reader. The free extension works locally without an account. Optional Pro ($2.99/month or $29.99/year, 100 active feeds) and Supporter ($7.99/month or $79.99/year, 500 active feeds) plans add hosted feed collection and sync with the web reader. This is a development preview. See [usage rights](NOTICE.md) and [privacy details](site/privacy.html).

[Build status](https://github.com/nan3333/rssfitness/actions/workflows/build.yml) · [Changelog](CHANGELOG.md) · [Release guide](https://github.com/nan3333/rssfitness/blob/main/store/RELEASE.md)

## Run locally

From a fresh Git checkout run `npm ci` and `npm run build` with Node 22 or newer. This generates the browser packages, site icon and download archives locally.

For the protected Vercel preview, set `PRO_ORIGIN` to the `stagingOrigin` value in `package.json` and run `npm run build:staging`. Load the unpacked browser directory under `release/staging/v<version>/`. Sign in to Vercel on that origin in the same browser profile before connecting Pro. This build includes browser credentials on requests to the preview to satisfy deployment protection. Keep it separate from published packages. Run `node tests/pro-import.js --staging` with the same variable to test the connection flow against simulated responses.

- **Chrome** — Open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select the **chrome** folder containing manifest.json. Click RSS fitness in the extensions menu. Leave the folder in place. In Edge, use **edge** at `edge://extensions`.
- **Firefox 142+** — Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on** and select **firefox/manifest.json**. Temporary installations end at browser restart. Export a backup before restarting.
- **Safari** — The **safari** directory is untested input for [Apple's Safari web extension packager](https://developer.apple.com/documentation/safariservices/packaging-a-web-extension-for-safari). On macOS with Xcode, run `xcrun safari-web-extension-packager ./safari` and review compatibility warnings before building and testing the generated app. No signed app or Xcode project is included.
- **Website** — Open **site/index.html** directly. The interactive sample uses fictional articles. The sample and browser logos work offline. The store links point to storefronts while listings are pending. Development preview instructions live here on GitHub.

## Reading

RSS fitness follows your system theme by default. Use the moon or sun in the toolbar to switch immediately, or choose System, Light or Dark under Settings → Theme. Manual choices persist across restarts. The landing page has its own toggle and a theme selector in the footer.

Choose Standard for access to all HTTP and HTTPS sites or Privacy for individual grants. Existing libraries keep their current permissions. Change modes under Settings → Feed access. Switching to Privacy removes broad permissions and checks existing subscriptions together. If the browser drops individual permissions, it may ask for a single batch approval. You can retry from Settings without re-adding feeds.

Subscribe with an HTTP(S) feed or a site that advertises an RSS/Atom link. If a discovered feed needs access to another host, review its address and click Subscribe again. Select a subscription and choose Edit feed to rename, move or remove it. Choose an existing folder, No folder, or New folder in the dropdown. Click the folder name to read its articles or the arrow to collapse its feed list. Empty folders disappear. Removing a feed removes its articles, including stars.

Click a row to expand the text supplied by the publisher. J/K select the next/previous row, Enter toggles it, M toggles read, S toggles the star and V opens the original. Mark all read affects the current feed, folder or view across pages. Undo is available for eight seconds. The unread filter keeps the current article in place as you read.

Settings imports and exports OPML subscriptions. Nested folders flatten to the first level. Existing subscriptions are retained. A versioned JSON backup includes the library and article state. Restore replaces the library in one transaction, then refreshes it. Only restore trusted files. Backups can expose private feed addresses and reading history. Browser profile deletion, storage eviction or uninstall can cause data loss.

To upgrade, open the extension in the browser profile that holds your library. Click the account icon, sign in to Pro, and return to the extension. Choose individual feeds or **Select all**, review which are public or private, and confirm the import. **Not now** keeps everything local. Reopen **Import local library** from the account menu or Settings at any time.

Pro imports subscriptions, folder names and reading state for up to 500 matching items per feed, prioritizing stars. Pro collects articles from the feeds, so older articles that publishers no longer list may be missing. Downloaded full text and the original library stay on the device. Signing out shows the local library again.

## Full articles and images

Refresh once after upgrading. Previously saved entries can gain formatting when they still appear in a publisher's feed. Older plain-text entries retain their text.

Under Settings → Reading, choose **Automatic for short entries** (the default), **On demand**, or **Feed only**. Edit feed overrides those defaults for one subscription. Automatic extraction runs when you open a linked entry with fewer than 1,200 characters of feed text. It skips entries with media players and private Patreon posts synced from Pro. When a new site needs permission, use Load full article. The extension fetches the public page and applies bundled Mozilla Readability locally. Script-driven pages, blocked requests and paywalls can limit results. On demand starts with the feed entry and offers **Show article**. Feed only offers that button for articles already saved on the device. Open original remains available.

Audio and video attachments appear below the article text. The reader uses native browser controls for RSS and Atom enclosures, Media RSS files and direct media in the feed. Playback streams from the publisher, so it requires a working media URL and a format your browser supports. For posts that only include an embedded website player, use Open original.

Extracted text and formatting are saved with the entry in IndexedDB and included in full backups. A changed article URL invalidates the saved copy. Images remain remote and load automatically by default. Choose Load on demand or Never load to limit image requests. With Follow access mode, Standard loads images lazily and Privacy waits for Load images. Image requests omit the referrer but can reveal your IP and may include cookies based on browser settings. The reader filters obvious tiny pixels, but any remote image can be used to track views.

## Privacy and limits

The toolbar action opens RSS fitness. An alarm checks every ten minutes for feeds due for an hourly refresh, with up to four simultaneous requests, conditional HTTP headers, a 20-second timeout and increasing delays after errors. Browser sleep and closures can cause missed articles. Manual refresh bypasses delays. A sleeping browser is not a continuous archive.

Manifest host patterns allow requesting individual HTTP and HTTPS sites when subscribing or importing. Grants cover the site and can remain after unsubscribing. Manage grants in browser extension settings. RSS fitness does not inject scripts into sites. Publishers and redirect destinations receive normal web requests, including the device IP. Feed and article text requests omit cookies. Redirects or sites requiring authentication may fail. Prefer direct HTTPS feed links.

Feed and article page responses are limited to 5 MB each. XML must be well formed. RSS fitness rebuilds formatting from allowed elements, excluding scripts, embedded frames and event handlers. Each entry can retain up to 256,000 characters of feed markup and a plain-text excerpt. Extracted articles above one million markup characters are rejected. Storage limits below apply to both feed entries and locally extracted articles.

## Storage and cleanup

Settings → Storage & cleanup shows the estimated serialized size of the library, including summaries, markup, cached full text, metadata and deleted identifiers. This estimate excludes database overhead and browser image caches. It can differ from actual disk usage.

| Limit | Default |
| --- | --- |
| Read entries | 14 days |
| Unread entries | 60 days |
| Extracted full text | 7 days from extraction |
| Unstarred entries per feed | 500 |
| Total library target | 250 MB |

Each limit can be changed or disabled independently. Age runs from local arrival or the last read/star change, whichever is later. Existing libraries get a fresh age window when upgraded. Cache and entry expiration run daily, with a catch-up check on browser startup. Refresh and subscription also enforce count and size limits. A limit can remove an article before its age window ends. Feed caps remove the oldest read entries first, then the oldest unread. If the library still exceeds the size target, cleanup clears the oldest extracted copies first, followed by read and then unread entries.

Stars and their saved text are exempt from cleanup, even Clear article cache. The target can be exceeded, especially by protected content. Clearing a cache keeps the feed entry and allows full text to be retrieved again if the page remains available. Clean up now previews removal counts before asking for confirmation. Removed articles cannot be recovered by raising a limit. Keep a backup before lowering limits.

IndexedDB schema 3 stores the free library in feeds, content, cache and settings. It adds separate proAuth, proCache, proOutbox and proSync stores. A version 1 upgrade splits each legacy feed in a single version-change transaction. Version 2 keeps its split records and gains the Pro stores. Normal list and cleanup operations use metadata. Expanding an item retrieves its content. Full backup export reconstructs the entire library in memory and retains the existing JSON interchange format. Restore retains the device's cleanup policy. Removed identifiers stay excluded while the feed still lists them. They can be forgotten after 90 days without a sighting when a changed feed no longer includes them.

The 250 MB setting above is a device cleanup target. The separate Pro allowance covers 250,000,000 bytes of private article content per account. Shared public articles, indexes, downloaded pages and external media fall outside that allowance. See [storage and recovery](pro/DEPLOY.md#storage-and-recovery) in the full repository.

When you remove an imported Pro subscription, its original local copy and stars remain. Pause local updates in the removal dialog to stop direct publisher checks. You can resume from the local feed settings.

## Develop and test

Use Node 22 or newer. From a source checkout or an extracted source ZIP run

```sh
npm ci
npm run build
npx playwright install chromium firefox
npm test
```

Build regenerates **chrome**, **edge**, **firefox**, **safari**, the static site downloads and **release/v<version>** (version from package.json). Each version folder contains four unsigned browser packages, the buildable source ZIP and SHA256SUMS.txt. Edit **src** and **site** instead of generated bundles. Reload the unpacked extension after rebuilding. Local builds do not upload anything.

For the web app and worker use a full checkout and follow [Pro setup](pro/README.md#local-setup). Install both lockfiles. Run `npm --prefix pro test`, `npm run test:web`, `npm --prefix pro run vercel-build` and `npm --prefix pro run test:smoke -- --demo` from the repository root in a clean test environment. The extension source ZIP only contains extension and landing-page sources. Use the [deployment guide](pro/DEPLOY.md) for migrations and service checks.

Tests use isolated profiles in the ignored **test-output** directory and loopback HTTP fixtures. The Firefox test opens a local debugger for the disposable profile and closes it after the run. The extension test copies grant loopback access and Firefox adds test-only assertions to its copy. Native prompt approval still needs a manual check. Back up your library before changing extension identity, especially when moving from the earlier Firefox development ID.

Run `npm run test:live` separately for a read-only compatibility check against 20 public feeds. Third-party availability varies. The default tests use no public feed endpoints.

Before public release, check native site grants and denial on clean profiles, cross-host discovery, browser sleep and restart, backup recovery and actual daily usage. Run npm run test:edge with Microsoft Edge installed. Verify Safari on Apple devices. Verify permanent add-on identifiers before store submission.
