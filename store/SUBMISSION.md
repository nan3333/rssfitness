# Browser store answers · RSS fitness 0.5.6

Use the [listing](LISTING.md) for public copy, screenshots and private test steps. These answers describe the production-targeted desktop packages. Hold submission until Pro and the updated policy are live and the reviewer login works. Never paste credentials into the listing, source archive, issue tracker or this file.

## Common fields

| Field | Suggested answer |
| --- | --- |
| Product and language | RSS fitness · English (US) |
| Price | Free to install and read locally. Optional paid Pro and Supporter subscriptions for hosted collection, web reading and sync. |
| Account required | No for local reading. Yes for paid functionality. |
| Payment required for additional features | Yes. Paid plans use the RSS fitness website with Stripe Checkout and billing management. |
| Advertising or tracking | No ads or analytics in the extension. No sale of data or advertising profiles. |
| Homepage | https://rss.fitness/ |
| Privacy policy | https://rss.fitness/privacy.html |
| Support | https://rss.fitness/support · support@rss.fitness for private requests |
| License | Proprietary, all rights reserved. Third-party notices are bundled. |
| Search terms where supported | RSS reader, Atom feeds, OPML, offline reading, feed reader |

**Single purpose**

Follow RSS and Atom subscriptions and read their articles in one inbox, with optional synchronization of that inbox across devices.

**Alarms permission**

Check for due feeds and pending sync work while the browser is running. Schedule daily cleanup of older local content. Alarms run periodically, with local feeds normally refreshed about once an hour.

**Optional site permissions for HTTP and HTTPS**

Users can subscribe to any publisher. We need site access to discover feed links, retrieve feeds and load linked articles. Users can grant access per site or allow all sites. Connecting Pro also requires access to https://rss.fitness/ for device authorization and library sync. The extension does not inject scripts into tabs or read the browser’s history database.

**Remote code**

No. The extension ships its executable logic in the package. Remote feed XML, article HTML, images, media and Pro API responses are data. Article rendering uses an allowlist. Sign-in and billing open on the web.

**Data use**

The free library stays in the browser unless the user exports it or chooses to import feeds into Pro. The extension requests feeds and articles directly from publishers. Publishers, redirects and media hosts may see URLs, IP addresses and request metadata. Feed links can contain access tokens. Images and media may carry cookies. The user controls site access, article retrieval and image loading.

Connecting Pro exchanges device codes and tokens, loads the account profile and downloads the Pro library. Confirmed imports send selected feed URLs, titles, folders, item IDs, read status and stars. Sync sends later changes including ordering. The service collects subscribed articles. Public sources and articles are shared. Private feed addresses and bearer credentials are encrypted for the account and decrypted during collection. Clerk handles web identity and Stripe handles web payments. We use the data for the reader, authentication and subscription access. We do not sell it or use it for ads or credit decisions.

## Chrome Web Store

Upload **chrome.zip** using the versioned filename. Use icon128.png and both screenshots. The small tile is optional. Suggested category is News & Weather if offered, otherwise a matching reading or productivity category. Use the manifest summary wherever locked.

For [Privacy practices](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy) paste the explanations above. The following selections also apply to Edge where the form matches. Include optional features when answering. Review the [Chrome data definitions](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq).

| Data category | Suggested selection and explanation |
| --- | --- |
| Personally identifiable information | Yes. Account and device identifiers, profile name and optional avatar. |
| Authentication information | Yes. Device authorization and sync tokens, private subscription URLs. |
| Web history | Yes. User-selected feed URLs and requested article links. No general history access. |
| User activity | Yes. Read status, stars and library changes synced for the reader. No keystroke or click analytics. |
| Website content | Yes. Feed titles, entries, links, article text, images and media references. |
| Financial and payment information | No for the extension. Checkout runs on the website. The service stores subscription and billing identifiers. |
| Health, personal communications, location | No dedicated collection. The reader handles user-selected content. Confirm production logging and any IP-derived location processing before certifying. |

Confirm limited use, permitted transfers, no unrelated uses and no credit decisions against actual provider practices. Put the paid demo credentials and private steps in [Test instructions](https://developer.chrome.com/docs/webstore/cws-dashboard-test-instructions). See [listing artwork](https://developer.chrome.com/docs/webstore/cws-dashboard-listing).

## Microsoft Edge Add-ons

Upload the versioned **edge.zip** in [Partner Center](https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension). Suggested category is News & Weather if available. Use icon300.png, both screenshots, the optional small tile and the search terms above. The short description comes from the manifest. No mature material is bundled. Users select their own publishers.

Use the common purpose and permission text, remote code **No**, privacy policy **Yes** and the data table above. Use the private reviewer steps and credentials in certification notes. Confirm market selection before making the listing public.

## Firefox Add-ons

Upload the versioned **firefox.zip** and the matching **source.zip** in the source field. Choose desktop Firefox 142+, suggested category Feeds, News & Blogging. Use the short description and long description above. Disclose paid features, privacy policy and third-party services. Include the source review instructions, private test steps and paid test credentials in reviewer-only fields. Keep the manifest ID stable.

| Native data consent | Reason |
| --- | --- |
| Required `browsingActivity` | User-selected feed, article and resource addresses are requested from publishers, including background refresh. |
| Optional `authenticationInfo` and `personallyIdentifyingInfo` | Pro device authorization, account identity, private feed credentials and profile. |
| Optional `websiteActivity` and `websiteContent` | Pro reading state, stars, feed metadata and synced library content. |

Verify the native prompt on a fresh install and upgrade. Decline Pro, verify local reading, reconnect, then withdraw a data permission in about:addons. Confirm the extension stops sending Pro API requests. Withdrawing browser consent does not remove server subscriptions. See [Firefox consent](https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/) and [review policies](https://extensionworkshop.com/documentation/publish/add-on-policies/).

## Safari and App Store Connect

The versioned **safari.zip** is input for [Apple’s web extension packager](https://developer.apple.com/safari/extensions/). Package and test the containing app before submitting. Suggested name is RSS fitness, subtitle **RSS and Atom in one inbox**, category News, keywords **rss,atom,feeds,reader,opml,offline,articles**. Use the shared description only if its features match the final app. Capture device-specific screenshots and supply the app icon and private review login.

Draft [App Privacy](https://developer.apple.com/app-store/app-privacy-details/) answers for a wrapper with Pro enabled are data collected **Yes**, purpose **App Functionality**, linked to account **Yes** for sync, tracking **No** if confirmed for all SDKs. Review user ID, device ID, name, email, profile image, browsing history, product interaction, other user content and purchase history against the final app. Check any logging, SDK diagnostics and sign-in methods separately. Card details stay with the payment provider.

Hold for a storefront-specific [purchase review](https://developer.apple.com/app-store/review/guidelines/) under sections 3.1.1–3.1.3. The current extension can direct users to web plans. Verify eligibility or adapt the sign-up and purchase flow. Confirm account deletion and sign-in requirements for the wrapper. Do not assume the reader exception applies.

## Publisher decisions before submission

Confirm the publisher’s legal identity, trader status where applicable, verified private support contact, regions, age ratings and any required declarations. Provision a dedicated non-admin reviewer account for each store with synthetic data, access lasting through review, a tested login path and no real payment method. Keep secrets in private review fields and rotate after review.
