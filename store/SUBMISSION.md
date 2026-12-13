# RSS fitness store worksheet

Use [the listing](LISTING.md) for descriptions, links and reviewer steps. Select the free desktop extension option. The current build has no account, purchases, ads or sync. Reserve rights to project code. Choose a proprietary or all-rights-reserved option where offered. Keep third-party terms intact.

## Suggested form answers

**Single purpose** — Follow user-selected RSS and Atom feeds and read their articles in a local inbox.

**Alarms** — Check which subscriptions need refreshing while the browser runs and periodically clean up old local content.

**Optional HTTP and HTTPS access** — Users choose arbitrary publishers. Read feed discovery links, download subscribed feeds and retrieve linked articles. Users can approve individual sites or grant broad access. The extension does not inject scripts into tabs or request the history API.

**Remote code** — No. Parsing and rendering code ships in the extension. It treats downloaded XML and HTML as data. The reader renders a restricted set of elements.

**Data use** — Subscriptions, article content, preferences and reading activity stay in the profile unless the user exports them. No developer backend receives the library. There is no analytics, advertising, resale or credit evaluation. Subscribed URLs are requested directly from publishers in the background. Article and image requests may reach other hosts. Hosts receive normal network metadata including IP addresses. Feed URLs may contain private tokens. Images can send cookies depending on browser settings. See [privacy](https://rss.fitness/privacy.html).

## Store decisions

- **Chrome** — Use the Chrome ZIP, 128 px icon, two 1280 × 800 screenshots and 440 × 280 tile. Review [Privacy practices](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy) and [user data FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq). For questions about data handled, include website content and selected URLs under web history. Distinguish local processing from transmission. Describe publisher requests above. Check the actual wording before certifying.
- **Firefox** — Use the Firefox ZIP and matching source ZIP. Include the rebuild instructions from the listing. The build modifies Mozilla Readability at bundle time to use DOM copies on a detached document. Firefox declares required browsingActivity for recurring URL requests. This is a conservative classification of background refresh. Verify it against [Mozilla consent guidance](https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/) and the install prompt. Never describe this as inspecting general browsing history.
- **Edge** — Use the Edge ZIP and 300 px icon. Copy the permission and data descriptions above into [Partner Center](https://learn.microsoft.com/en-us/microsoft-edge/extensions-chromium/publish/publish-extension). Verify the manifest-derived fields and use screenshots from the target browser if requested.
- **Safari** — The Safari ZIP contains web extension resources. Follow [Apple packaging guidance](https://developer.apple.com/safari/extensions/) to create a signed containing app. Test permissions, background refresh, IndexedDB, downloads and article rendering on each intended device before selecting platforms. Prepare device screenshots and complete App Privacy for the actual wrapper and any included SDKs.

## Manual release gates

- [ ] Confirm publisher identity, trader status where applicable, contact details, distribution countries, account security and support links. Check the live privacy page against this exact build.
- [ ] In a clean profile decline Standard access. Verify a clear recovery path. Choose Privacy, deny a new site, then approve it and verify refresh. Test cross-domain feed discovery and linked articles. Check the image defaults.
- [ ] Switch from Standard to Privacy with two subscriptions. Verify broad access is gone in browser settings and existing sites refresh. If grants were dropped, test the batch recovery prompt. Revoke a site externally and confirm recovery.
- [ ] Restart, suspend and resume the browser. Check scheduled refresh, offline stored text, keyboard-only navigation and screen reader output. Restore a disposable backup to a separate profile. Keep real backups private.
- [ ] Verify checksums and stable IDs for the exact packages. Compare the installed version with the listing. Check the final signed update path when a signed predecessor exists.
- [ ] Obtain explicit launch approval before submitting. Keep the website badges pending until public store URLs work.
