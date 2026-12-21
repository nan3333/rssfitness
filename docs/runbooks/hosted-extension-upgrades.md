# GitHub staging extension upgrades

See [publisher signing steps](publisher-test-channels.md), the [Mac agent handoff](safari-mac-handoff.md) and the [installed-upgrade worksheet](signed-upgrades.md). Clone the full `codex/staging` branch. The default branch may be older.

The [signed staging workflow](../../.github/workflows/signed-upgrades.yml) is independent of service deployment. It has read-only repository permissions and no store submission, publication, release, notarization or production deployment step. All artifacts are test builds. This repository is public. Treat its workflow logs and artifact downloads as public. Never upload a private key, profile, secret file or authenticated browser state.

## What runs automatically

Matching pushes to `codex/signed-upgrades` and `codex/staging` run on disposable GitHub-hosted machines. Use the isolated branch to test the upgrade workflow without redeploying the service. The ordinary build workflow still deploys on staging pushes. The candidate comes from the triggering commit. The baseline is pinned to 0.5.5 at `01902be66096f03f2cf40fe5b8b06d455e934d3d`. Update both `FROM` and the checkout SHA to the last accepted staging revision as versions advance. Keep a strictly increasing version. Rebuild both packages from their own dependency locks. The same version number can appear on several development commits, so record both commits and archive digests.

| Job | Evidence | Boundary |
| --- | --- | --- |
| build | Eight ZIPs, digests, exact staging origin and manifest limits, malformed-input tests | No signing service |
| installed | Google Chrome and Microsoft Edge on Ubuntu, one disposable signing identity per browser and run, installation from a loopback update manifest, profile continuity, unchanged grants, upgrade and restart | Exercises a managed installation. Store delivery, review and publisher identity remain separate |
| lifecycle | Chromium unpacked worker wake and alarm checks, temporary Firefox state checks, persistent unsigned installation refusal in stock Firefox | Supplemental development tests |
| macos | Two Xcode container builds, ad hoc seals, IDs, versions, entitlements, payloads, damaged-resource rejection, replacement and re-verification | macOS package only. No Safari launch or iOS coverage |
| firefox-signed | Optional real non-temporary Mozilla-signed installation, update and restart with WebDriver | Requires already signed inputs |
| macos-developer-id | Optional Developer ID signature, Apple trust requirement and team check on both versions | Local verification. No TestFlight, notarization or App Store distribution |

The Chrome and Edge jobs generate keys locally and remove them after packing. They verify both CRX3 signatures, compare the original files and reject changed signed bytes. A temporary managed policy applies only to the generated extension ID on the Linux runner and is removed on exit. Never run this managed install on a personal device or a self-hosted runner. The package checks seed a saved, read and starred story and a paused feed, then exercise a refresh without host access. Use synthetic browser state only. An upgrade is invalid if it requires reinstallation or loses the ID, grants or data.

The disposable VM also allows DevTools inspection of managed extensions during the test so that Playwright can inspect the reader. The browser sandbox stays enabled. Edge setup checks the installed vendor helper before restoring its required mode when necessary.

The standard jobs use only GitHub's automatic read token. Download `staging-upgrade-inputs` within 14 days. The disposable CRX pairs and ad hoc macOS archives expire after seven days. Do not use those builds as public releases.

## Optional protected tests

The first Mac runtime drill requires no Apple credentials. For Developer ID verification, the Account Holder can use [Apple Developer certificates](https://developer.apple.com/help/account/certificates/create-developer-id-certificates). Choose Developer ID Application, use the certificate request from the trusted signing Mac, install the certificate on that Mac and check that its private key appears under My Certificates in Keychain Access. Export the identity as a password-protected .p12 only when needed for the isolated signing job. Keep custody with the owner. Never send the key or password to an agent.

Before enabling either job, create the corresponding GitHub environment with required approval and restrict deployment branches to the reviewed branch. Review the exact workflow, checkout, dependency lock, baseline and candidate before approving. Use dedicated test identities. Never paste secrets into the repository, a workflow input or chat.

| Environment | Secrets | Environment variables |
| --- | --- | --- |
| `firefox-upgrade-test` | `FIREFOX_FROM_URL`, `FIREFOX_TO_URL` | `FIREFOX_FROM_SHA256`, `FIREFOX_TO_SHA256` |
| `safari-upgrade-test` | `APPLE_P12_BASE64`, `APPLE_P12_PASSWORD` | `APPLE_TEAM_ID` |

Firefox requires two direct, short-lived HTTPS download links to approved Mozilla-signed XPIs for `staging@rss.fitness`. Redirects are rejected. Pin each signed file's 64-character lowercase SHA-256 digest independently. The underlying payloads must match the two GitHub staging ZIPs, apart from the signing metadata. Use neither the public add-on ID nor an AMO token. No package is sent to Mozilla. Without previously signed files, leave the job pending.

For Apple, use a password-protected PKCS#12 export containing one **Developer ID Application** certificate and private key dedicated to test builds. Encode the export as base64 and supply its matching ten-character team ID. The test imports it into a temporary keychain only after building, verifies both signatures and removes the keychain. The protected job retains only checksums. It does not need an App Store Connect API key. The extension uses the staging container identifier `fitness.rss.staging` and the nested identifier `fitness.rss.staging.Extension`.

To select either optional job before GitHub has registered this workflow on the default branch, set the **repository variable** `SIGNED_FIREFOX_SHA` or `SIGNED_MACOS_SHA` to the full reviewed candidate commit before its qualifying push. These switches contain no credentials. Verify the selected job ran, then clear the variable. Once the workflow is registered on the default branch, use **Run workflow**, select the reviewed staging branch and explicitly select the required tests. Both optional jobs also check the branch. A skipped job supplies no acceptance evidence.

## Acceptance and recovery

Preserve the last known good packages and the exact input digests. If a run fails, do not promote the artifacts. Check the first failed stage, rebuild the two verified revisions in a clean run and investigate identity, permission or state differences. Never bypass a signature requirement to unblock a test. Keep store and device acceptance open until the relevant installed upgrade tests pass for those channels. The Mac tester should use signed app builds on the intended device families, verify native permission prompts, sleep and wake, offline recovery and actual app update behavior.
