# Publisher testing for RSS fitness

**Current scope is build and test only.** The [hosted upgrade workflow](hosted-extension-upgrades.md) uses disposable Chrome and Edge signing keys and can consume previously signed Firefox packages. It needs no browser store credentials. Keep publisher passwords, keys, signed download links and browser sessions out of chat, Git and logs.

The procedures below describe future owner actions. Before creating a store item, changing a tester list, uploading code, requesting signing or submitting a version, obtain explicit approval for the publisher, item, versions, files and purpose. Private or hidden publication needs separate distribution approval. Stop if the account, audience or channel differs. Never update a production item for this drill.

## Identify the pair

Use a **full, fresh clone** of `codex/staging` with Node.js 22. The following commands generate the reviewed browser ZIPs and matching source archives locally. Use the [Mac handoff](safari-mac-handoff.md) for Safari. Keep the [acceptance worksheet](signed-upgrades.md) separate for each channel.

```bash
git clone --branch codex/staging https://github.com/nan3333/rssfitness.git rssfitness-publisher-test
cd rssfitness-publisher-test
git rev-parse HEAD
npm ci
node tests/prepare-upgrade-inputs.js --rebuild
node tests/signed-inputs.js 0.5.5 0.5.6
```

Check the revision with the lead before running the build. The tool builds the two source archives in isolation, checks all eight browser ZIPs against fixed SHA-256 values from [staging run 50707992214](https://github.com/nan3333/rssfitness/actions/runs/50707992214) and writes to `release/staging/`. It refuses to overwrite an existing directory. The input revisions are `01902be66096f03f2cf40fe5b8b06d455e934d3d` and `5724d5b3a5dc59ee18386c642429ff4d6b90ecee`. These pins refer to the extension payloads. Use the current checkout to build the corrected Safari host. Do not substitute a new package just because its version matches.

| Order | Directory in the artifact | Firefox input |
| --- | --- | --- |
| 1. Baseline | `v0.5.5/` | `rssfitness-0.5.5-staging-firefox.zip` |
| 2. Candidate | `v0.5.6/` | `rssfitness-0.5.6-staging-firefox.zip` |

The corresponding Chrome and Edge files end in `-staging-chrome.zip` and `-staging-edge.zip`. All target `https://rssfitness-22ma.vercel.app`. Keep the original ZIPs unchanged. Use only synthetic data and a fresh test profile. If a version is already assigned, recover its matching signed build or stop and plan a new increasing pair.

## Firefox · unlisted Mozilla signing

Prefer existing signed XPIs. If either is missing, the following route sends code to Mozilla for signing and review without creating a public listing. The owner needs a Mozilla account with access to the staging add-on. The [Developer Hub](https://addons.mozilla.org/developers/) browser route needs no API token.

1. Confirm both Firefox manifests declare `browser_specific_settings.gecko.id` as `staging@rss.fitness`, version 0.5.5 then 0.5.6. Stop if someone else owns the ID. Never substitute the public add-on's GUID.
2. Use the corresponding [source submission](https://extensionworkshop.com/documentation/publish/source-code-submission/) from `release/staging/sources/rssfitness-<version>-staging-source.zip`. The enclosed `BUILD.txt` gives the revision, staging origin, build commands and expected Firefox hash. Review the package and include these instructions and your OS, Node and npm versions for the reviewer. Keep credentials and installed dependencies out.
3. **Only after signing approval**, follow [Mozilla's self-distribution instructions](https://extensionworkshop.com/documentation/publish/submitting-an-add-on/). For a new staging ID choose **Submit a New Add-on → On your own**. For an existing ID open the staging entry under **My Add-ons** and add a version on the same self-distribution channel. Select the baseline Firefox ZIP, check validation and data disclosures, provide its source and build instructions, then submit for signing. Stop if the UI proposes an AMO listing.
4. Wait for signing. Under **My Add-ons → View All**, select that version and download the signed XPI. Repeat for 0.5.6 under the **same** add-on and channel. Do not edit or repackage the returned files.
5. Record each signed file's SHA-256 separately, for example with `(Get-FileHash -Algorithm SHA256 -LiteralPath ./from.xpi).Hash.ToLowerInvariant()` in PowerShell. Hand off both files using the [protected Firefox job instructions](hosted-extension-upgrades.md#optional-protected-tests). The earlier XPI is **FROM**. The later XPI is **TO**. The job compares payloads with the reviewed ZIPs and asks stock Firefox to install, upgrade and restart. It does not test AMO listing delivery or automatic update discovery.

### Hand off the signed Firefox pair without uploading to another provider

Use a clean Linux runner with stock Firefox 142 or newer and geckodriver on PATH. Prepare the paired ZIPs as above. On the same machine place the two unchanged signed downloads at `signed/firefox/from.xpi` (0.5.5) and `signed/firefox/to.xpi` (0.5.6). Compare both hashes to the owner's signed-file digests. Run the following from the root.

```bash
sha256sum signed/firefox/from.xpi signed/firefox/to.xpi
node tests/signed-firefox.js --from 0.5.5 --to 0.5.6
```

Keep signature enforcement enabled. Record the exact failure if Firefox rejects a package, presents an unresolved consent prompt or loses state. Return only a sanitized result and the signed hashes. The [GitHub alternative](hosted-extension-upgrades.md#optional-protected-tests) requires protected download links and independent digest pins.

## Chrome · private store publication

The Linux job tests a [locally signed CRX pair](https://developer.chrome.com/docs/extensions/how-to/distribute/host-on-linux) through managed browser policy. Google also documents downloading a store-signed CRX for an already hosted item. Neither establishes successful delivery of a private store update.

1. The helper creates separate, unsigned packages in `release/staging/chrome-beta/` with [Google's beta labels](https://developer.chrome.com/docs/webstore/cws-dashboard-distribution). Only the manifest name and description differ from the verified staging contents. Check both hashes, load in a clean test profile for a separate smoke test, and review all store and privacy requirements before considering a submission. The automated managed-CRX results cover the original ZIPs.
2. **Only after explicit private publication approval**, use an authorized Chrome Web Store publisher account and a dedicated test item. Review the account-wide trusted tester list and any item-specific Google Groups. Choose **Distribution → Private** and verify the full audience. Unlisted allows installation by anyone with the link. All visibility levels require review.
3. Publish the approved baseline privately and install it as an authorized tester before [updating the same item](https://developer.chrome.com/docs/webstore/update) with the higher version under unchanged private visibility. Use deferred publishing if release timing requires a separate approval. Do not create a second item for the candidate.

## Edge · keep internal builds off Edge Add-ons

Microsoft's [quality policies](https://learn.microsoft.com/en-us/legal/microsoft-edge/extensions/developer-policies#building-quality-products) exclude internal-only test builds. **Do not submit either staging ZIP.** [Hidden visibility](https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension) removes discovery through browsing and search. People with the link can still install the published extension.

Use the managed Linux Edge job for this drill. An organization planning [self-hosted Edge distribution](https://learn.microsoft.com/en-us/deployedge/microsoft-edge-manage-extensions-webstore) needs its own managed devices, stable signing key and update service. The disposable job keys cannot support future updates. A real store upgrade requires separately approved, eligible releases, Partner Center publisher access and an [update to the same item](https://learn.microsoft.com/en-us/microsoft-edge/extensions/update/update-extension).

## Evidence

Record the channel, browser and OS, version pair, publisher or test identity, extension ID, hashes, scope of grants, saved data and restart result. For a store drill install the baseline first, seed a read and starred item and a paused feed, then observe the store-delivered update in that profile. Stop on a fresh install, changed identity, unexpected access or lost state. Keep each untested channel open.
