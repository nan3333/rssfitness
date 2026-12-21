# RSS fitness

## Short description

Read RSS and Atom feeds in a local inbox with folders, stars and offline text. Optional paid sync across devices.

## Store description

Follow your favorite sites without losing your place. Paste a feed or website address, or bring your subscriptions from another reader with OPML. Open stories right in the list, then pick up at the next headline.

The free desktop reader works without an account.

- See new posts in chronological order across your library, a folder or one feed.
- Press J and K to move between stories, Enter to expand one and S to star it.
- Filter unread items, mark a folder read or undo a bulk action.
- Read saved text offline and play supported audio and video while connected.
- Choose a light, dark or system theme. Set limits on cached text and export a backup.

Choose individual site permissions or allow all sites. While your browser runs, the free reader checks feeds about hourly. It contacts publishers directly and can load images and full articles when you open posts. Adjust these requests in Settings. Full articles depend on publisher availability.

Optional paid subscriptions add a web reader, background feed collection and sync across devices. Pro supports up to 100 feeds and Supporter up to 500. You can also choose Supporter to help fund RSS fitness. Both plans require an RSS fitness account and a monthly or yearly subscription. You choose which local feeds to import. Public feed sources and articles are shared. Mark personal feeds private. Your original local library stays in this browser.

## What’s new in 0.5.6

Small Pro libraries now sync in one request. When nothing has changed, the reader reuses your saved articles after a short server check. Larger libraries still download articles by changed feed.

## Assets and links

- [Inbox in light mode](screenshots/inbox.png) and [reading in dark mode](screenshots/reading.png) · 1280 × 800 · fictional feeds
- [Small promotional tile](screenshots/promo.png) · 440 × 280
- [Website](https://rss.fitness/) · [Privacy](https://rss.fitness/privacy.html) · [Support](https://rss.fitness/support)
- Keep screenshots, icons, source and reviewer notes separate from the extension upload.

## Private reviewer instructions

1. Open RSS fitness from the browser toolbar. Choose Privacy · Individual sites. Click Subscribe, enter `https://blog.mozilla.org/en/feed/` and approve the site. No account is needed.
2. Open an article, star it and open Starred. In Settings, try the reading controls. Use Import & export to save a backup.
3. To review optional paid sync, click the account icon. Allow access to rss.fitness and, on Firefox, the optional Pro data permissions. Keep the reader open. Sign in on the web with the supplied reviewer account and verify the displayed account, browser and matching code in the extension. Confirm the match and select Approve connection. Decline unexpected requests. The account already has access. No payment is needed.
4. Return to the extension. Choose Import local library if the prompt is closed. Select only the sample feed, confirm it is public and import. Once collected, star an item, choose Sync now and verify the star in the web reader. Sign out of Pro in the extension to return to the original local library.

## Source review

Extract the matching source ZIP. Use Node.js 22 with npm, leave PRO_ORIGIN unset, run `npm ci` and then `npm run build` from the extracted root. Compare the appropriate output directory with the uploaded ZIP. The build needs registry access for dependencies and no account or secrets. The lockfile pins the dependencies. In build.js, esbuild bundles local scripts, modifies Readability to clone detached DOM nodes on retries and disables React DOM’s dynamic raw HTML assignments in the extension. Publisher text and markup are treated as data. No executable code is fetched from RSS fitness or publishers.
