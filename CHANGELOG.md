# RSS fitness changelog

## 0.5.6 · Staging candidate

- Sync small Pro libraries in one request. An unchanged library now needs only a short confirmation.
- Keep per-feed updates for larger libraries and check the offline cache before reusing saved articles.

## 0.5.5 · Staging candidate

- Reuse unchanged Pro articles across syncs. The reader downloads article pages only for feeds that changed.
- Replace a private Pro feed’s link or bearer token in Edit feed while keeping its folder, saved articles and read history.

## 0.5.4 · Staging candidate

- Check the collection queue every minute on staging while keeping the hourly feed refresh interval.
- Test the script policy on protected pages and verify upgrade, background restart and account recovery behavior.

## 0.5.3 · Staging candidate

- Connect the staging extension, approve devices and return from billing on the same protected preview after the Vercel team slug change.

## 0.5.2 · Staging candidate

- Pause updates by default when keeping a local copy of a removed Pro feed. Resume updates whenever you choose.
- Use the keyboard to navigate the narrow reader menu and hear store links announced by their visible names.
- See whether your subscription ends or renews when the billing provider confirms the schedule.
- Improve synchronization for large libraries and concurrent edits across devices.

## 0.5.1 · Staging candidate

- Check the matching browser code before approving a connection. Keep unconfirmed edits queued and review conflicts before signing out.
- Search retained articles, revisit read items and star articles in the extension to keep their text offline.
- Recover subscriptions and reading state from a Pro export. Re-enter private feed credentials. Choose 100 active feeds after a downgrade without losing saved articles.

## 0.5.0 · Release candidate

- Keep a free local inbox or connect to a paid Pro or Pro Plus account. Review which local subscriptions and reading state to import.
- Sync folders, ordering, read status and stars. Keep private feed connections separate from shared public sources.
- Play supported audio and video enclosures, and keep older starred articles in sync.
- Ask for optional Firefox data permissions when connecting Pro and pause Pro requests when consent is withdrawn.

## 0.1.2 · Release candidate

- Use RSS fitness across the reader, website and store artwork. The domain remains rss.fitness.
- Refresh the landing page copy, simplify the steps below the demo and center larger browser icons.

## 0.1.1 · Release candidate

- Match the reader, extension icon and store artwork to the orange-red site.
- Improve keyboard focus, screen reader labels and menu dismissal. Settings can disable single-letter shortcuts.
- Explain background refresh during setup. Firefox declares publisher URL requests and targets desktop Firefox 142 or later.
- Include full Apache terms and use DOM cloning for article extraction retries.

## 0.1.0 · Preview

- Follow RSS and Atom sites in one chronological inbox with folders, stars, keyboard navigation and light or dark themes.
- Load article text and images on demand, with per-feed controls and local caching.
- Import and export OPML, back up reading state and configure storage cleanup.
- Choose individual site permissions or broad access for feed retrieval.
- Browser packages are development builds. No store listing or signed installer is included.
