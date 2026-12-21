# Safari on Mac · staging upgrade handoff

Test whether Safari keeps the same local library when RSS fitness goes from **0.5.5 to 0.5.6**. Use a disposable macOS user, one regular Safari profile, synthetic data and a fresh checkout. Leave accounts disconnected. No production access, publishing, notarization or store uploads.

## Build both apps locally

Use Node 22, npm, Git and full Xcode selected with its first launch complete. Run each block from the same fresh terminal. Stop on any error. Record the checkout SHA and confirm it matches the reviewed staging revision before running project code.

```bash
git clone --branch codex/staging https://github.com/nan3333/rssfitness.git rssfitness-mac-test
cd rssfitness-mac-test
git rev-parse HEAD
sw_vers
uname -m
xcodebuild -version
xcrun --find safari-web-extension-packager || xcrun --find safari-web-extension-converter
```

With read access to GitHub Actions through `gh`, use the following commands. If the artifact expired or you lack Actions access, substitute `node tests/prepare-upgrade-inputs.js --rebuild` for the download step. Choose one method in a clean checkout with no `release/staging` or `signed/safari`. Neither requires Apple credentials.

```bash
npm ci
node tests/prepare-upgrade-inputs.js
bash tests/safari-upgrade.sh 0.5.5 0.5.6
(cd signed/safari && shasum -a 256 -c SHA256SUMS.txt && cat SHA256SUMS.txt)
```

The [reviewed staging inputs](https://github.com/nan3333/rssfitness/actions/runs/50707992214/artifacts/17399142495) have these SHA-256 values.

```text
a8a788c405e4cd2b0a48a1bff339ae1505ef9f54c7451edc53f051e1884eb1f2  rssfitness-0.5.5-staging-safari.zip
ea08e0946ad12921f3b04a50770f57610eba0f26c7a68626416ee50fedf0787e  rssfitness-0.5.6-staging-safari.zip
```

The [corrected macOS pair from 84894cb](https://github.com/nan3333/rssfitness/actions/runs/50709133490/artifacts/17398724824) has the following SHA-256 values. These identify only that GitHub run. Use the apps built locally for the steps below and record their own hashes.

```text
e8249c937b38de65bc05077a0e4d3a2b97edf6a128ed37ed9c74da80569ef29e  rssfitness-staging-0.5.5-macos-adhoc.zip
d3c01c6ed1cbb549aee229f7c91392ee1e4e06b922914dafb99916142b4cd4fe  rssfitness-staging-0.5.6-macos-adhoc.zip
```

**Avoid the old macOS apps from 5724d5b.** Both hosts looked up `fitness.rss.RSSFitnessStaging.Extension`. The [Safari preferences API](https://developer.apple.com/documentation/safariservices/sfsafariapplication/showpreferencesforextension%28withidentifier%3Acompletionhandler%3A%29) requires the embedded extension ID, `fitness.rss.staging.Extension`. The corrected build checks the compiled host lookup, both bundle IDs and versions, entitlements, payloads, signatures, tamper rejection and replacement. The script stops before launching Safari.

## Exercise the upgrade in Safari

1. In a second terminal, run this loopback-only feed. Each printed timestamp indicates a request.

```bash
node -e 'require("node:http").createServer((q,r)=>{
  if(!["/feed.xml","/paused.xml"].includes(q.url)) return r.writeHead(404).end()
  const id=q.url==="/paused.xml"?"PausedTest":"Trial"
  console.log(new Date().toISOString(),q.url)
  r.writeHead(200,{"Content-Type":"application/rss+xml","Cache-Control":"no-store"})
  r.end(`<rss version="2.0"><channel><title>${id}</title><link>http://127.0.0.1:8787/</link><description>Test</description><item><title>Saved ${id}</title><guid isPermaLink="false">${id}-1</guid><description>Keep me</description></item></channel></rss>`)
}).listen(8787,"127.0.0.1")'
```

2. Follow [Apple’s unsigned testing instructions](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension). In Safari 17+, go to Settings → Advanced → Show features for web developers, then Developer → Allow unsigned extensions. The Mac owner handles authentication. Repeat the unsigned setting after every Safari quit. Avoid Add Temporary Extension because Safari removes it on quit. Back in the first terminal, open only the older app.

```bash
trial="$(mktemp -d "$HOME/RSSFitness-test.XXXXXXXX")"
app="$trial/installed/RSSFitnessStaging.app"
ditto -x -k signed/safari/rssfitness-staging-0.5.5-macos-adhoc.zip "$trial/installed"
codesign --verify --deep --strict "$app" && open "$app"
```

3. Use the host’s preferences button. Confirm it selects the staging extension in Settings → Extensions. Enable **0.5.5** and check that the host reflects the enabled state on reopening. Open the reader from the toolbar. Select **Privacy · Individual sites**, add `http://127.0.0.1:8787/feed.xml`, deny access and confirm no request. Retry with permission for that site only. Confirm one article, star it, mark it read and change a preference. Add `http://127.0.0.1:8787/paused.xml`, then choose **Edit feed → Pause local feed updates** on PausedTest. Record both feeds, state and grants.
4. Quit Safari and the host completely. Keep the same user, profile and installed path. Do not uninstall, clear storage or open the new app separately. Replace just the test app.

```bash
ditto -x -k signed/safari/rssfitness-staging-0.5.6-macos-adhoc.zip "$trial/new"
xcrun swift - "$app" "$trial/new/RSSFitnessStaging.app" <<'SWIFT'
import Foundation
let installed = URL(fileURLWithPath: CommandLine.arguments[1])
let candidate = URL(fileURLWithPath: CommandLine.arguments[2])
_ = try FileManager.default.replaceItemAt(installed, withItemAt: candidate, options: [.usingNewMetadataOnly])
SWIFT
codesign --verify --deep --strict "$app"
plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist"
open "$app"
```

5. Enable unsigned testing again for this session. Require one **0.5.6** staging extension, correct host preferences and the same feeds, article, star, read state, preference and site scope. Refresh and restart Safari once more. Check for duplicates or unexpected prompts. Require that PausedTest stays paused and only `/feed.xml` receives refresh requests. Revoke site permission, verify refresh is blocked and regrant only that site. Stop the fixture, test failed refresh with saved data intact, restart it and retry. Record automatic refresh after a scheduled interval and sleep/wake separately from manual refresh.

## Evidence, limits and cleanup

Report SHA, input method, both output hashes, architecture, macOS, Xcode and Safari versions, signing mode and pass/fail/untested per step. A fresh library, wrong preferences target or new identity fails continuity. If blocked, capture the first failing step and sanitized error. Check the selected profile, unsigned setting and `node tests/safari-identity.js verify "$app/Contents/MacOS/RSSFitnessStaging"`. Never bypass Gatekeeper, strip quarantine or edit a sealed app. Stop the fixture with Ctrl-C, disable the test extension, restore Safari settings and discard only the disposable test files and profile.

For a separate credential-backed run, use a clean isolated runner and the [protected signing setup](hosted-extension-upgrades.md). Supply a dedicated Developer ID Application certificate and private key via `APPLE_P12_BASE64`, `APPLE_P12_PASSWORD` and matching `APPLE_TEAM_ID`. Run `bash tests/safari-upgrade.sh 0.5.5 0.5.6 --developer-id` after preparing inputs. Use the resulting `-macos-developer-id.zip` pair together for a separate runtime test. Keep secrets out of commands and logs. GitHub retains only signing checksums for this job.

Report package checks, Safari runtime and publisher signing separately. This macOS-only build does not demonstrate notarized distribution, store updates, account sync or iPhone/iPad behavior. [Apple’s distribution guidance](https://developer.apple.com/documentation/safariservices/distributing-your-safari-web-extension) covers separate iOS targets, unsigned simulators and signed device testing.
