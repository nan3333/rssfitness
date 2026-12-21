# Signed extension upgrade and Safari acceptance

Start with [publisher steps](publisher-test-channels.md), the [Safari Mac handoff](safari-mac-handoff.md) or [hosted checks](hosted-extension-upgrades.md). Copy the blank table below to a private test record. The managed Linux tests and macOS package checks are separate from these channel-specific results. Edge Add-ons excludes internal-only packages. Defer that store test until an eligible release is authorized.

Use approved private test channels and isolated browser profiles. This procedure authorizes no publication. Use only a synthetic test account on the protected staging origin. Never sign the staging ZIP with a production identity or share a signing key.

## Required inputs

- For each launch platform obtain the previous and candidate builds through the publisher's test channel. Confirm stable test identity, expected publisher and version, reviewed staging origin, and the upstream commit and archive digest before signing. If signing repackages files, keep the signed package digest and the signed build provenance separately.
- For Safari obtain an installable signed container and embedded extension for each supported Apple device family. Record the supported device and OS matrix before starting. Ad hoc compilation alone leaves runtime behavior open.
- Keep a synthetic backup. Stop on unexpected domains, prompts for unrelated access, identity changes, a fresh install instead of an update, missing data or an unexpected billing environment.

## Run on each target

1. Install the earlier signed build in a fresh profile using the authorized channel. Record the browser's reported publisher, extension ID, installed version and channel. Keep developer and temporary installation modes off.
2. Deny optional site access and confirm no collection. Grant only the reviewed test host, connect by checking the displayed code and identity, and verify sync. Save an article, change read and star state, pause a second feed and change a preference. Record the expected state.
3. Close and reopen the browser. Update through the same channel without removing the earlier build. Confirm a single installed extension, the same identity and the new version. Confirm no new grants or broadened hosts.
4. Verify the library, preference, paused feed and read/star state. Exercise a remote edit, worker suspension and wake, offline retry and reconnection. Confirm no double deliveries. Withdraw site access and check collection stops. Regrant explicitly and verify recovery.
5. On Safari also check enabling the extension in the containing app and Safari settings, native consent, background refresh after device sleep, browser relaunch and preservation after an actual app update.
6. Have a second tester reproduce the update. Revoke the test device and remove disposable profiles. Retain sanitized evidence only. Report failures and keep the affected channel closed.

| Target | Prior → candidate | OS and browser | Publisher, ID and signature checked | State, consent, wake and recover | Tester, independent reviewer and UTC evidence |
| --- | --- | --- | --- | --- | --- |
| Chrome | 0.5.5 → 0.5.6 | Pending | Pending | Pending | Pending |
| Edge | 0.5.5 → 0.5.6 | Pending | Pending | Pending | Pending |
| Firefox | 0.5.5 → 0.5.6 | Pending | Pending | Pending | Pending |
| Safari, one row per supported target | 0.5.5 → 0.5.6 | Pending | Pending | Pending | Pending |

For a newer candidate, update the version pair and repeat. The local precursor is `node tests/native-lifecycle.js --from 0.5.5 --to 0.5.6`, then the same command with `--edge`. It needs matching staging ZIPs and checksum files under both `release/staging/v<version>` directories. Disposable signing and temporary Firefox probes do not certify installed signatures.
