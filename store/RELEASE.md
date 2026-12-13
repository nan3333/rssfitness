# Release runbook

Successful pushes to main deploy the static site to GitHub Pages after tests pass. Pull requests, manual runs and tags skip deployment. Browser store submission remains manual.

## Prepare

Read [the submission worksheet](SUBMISSION.md) before completing the store forms. Run `npm run lint:firefox` after building. With Microsoft Edge installed run `npm run test:edge`. Keep the original 0.1.0 Chrome and Edge ZIPs under `release/v0.1.0/` for `npm run test:upgrade` and `npm run test:upgrade -- --edge`. These checks use the same unpacked path in a fresh persistent profile and verify both versions can export the saved library.

1. On a clean branch, change the version with `npm version 0.1.1 --no-git-tag-version` (example) and update [the changelog](../CHANGELOG.md). Keep three numeric components. Use the same version everywhere.
2. Run `npm ci`, `npx playwright install chromium firefox`, then `npm test`. With browsers installed, run `node store/screenshots.js` from the repository root to refresh the two sample captures in an isolated profile. Inspect images, listings and permission disclosures.
3. Test a real upgrade in disposable profiles. Export a full backup before replacing an unpacked build. Store installs can have a different extension identity and cannot automatically see the unpacked build's IndexedDB. Check that the backup restores stars, folders and reading progress before removing the old build.
4. Verify native permission approval and refusal, optional site access, privacy mode images, sleep and restart, offline reading, export, migration, accessibility and keyboard navigation. Confirm the live privacy and support URLs and each store's disclosure requirements.
5. Merge after the hosted checks pass. For public contributions use pull requests without secrets. The build job has read-only repository permissions. Never include personal feeds, browser profiles, signing keys or publisher credentials.

## Stage a draft

Run `node store/prepare.js` after building to validate image dimensions and collect the listing, worksheet and artwork in the version folder under `review/`. Actions includes this folder in the test artifact. Only the appropriate browser ZIP goes into each extension upload field.

- Main pushes, pull requests and manual runs produce a 14-day Actions artifact with unsigned packages and checksums. No tag is created.
- Only when ready, create an annotated tag for the tested main commit, for example `git tag -a v0.1.1 -m "rss.fitness 0.1.1"`, then explicitly push that tag with `git push origin v0.1.1`. Tagging triggers a new build. Tags must match package.json.
- The tag job downloads the tested artifact, checks SHA-256 and creates a **draft** GitHub Release. It does not publish the draft. Keep store credentials out of GitHub until a reviewed publishing process exists.
- Download the artifact, extract it and run `sha256sum -c SHA256SUMS.txt` in the version folder. On Windows compare `Get-FileHash -Algorithm SHA256 *.zip` with the file. Use those exact files for review. Check the changelog, links and version. A person approves each store submission and publishes the GitHub Release separately.
- If an update has a defect, pause rollout where supported. Build the fix or revert as a higher version. Do not reuse a public version or overwrite a published tag.

## Distribution targets

| Target | Artifact suffix | Manual work |
| --- | --- | --- |
| [Chrome Web Store](https://chrome.google.com/webstore/devconsole) | chrome.zip | Create the first listing and preserve its ID. Review host permissions and the privacy form. |
| [Firefox Add-ons](https://addons.mozilla.org/developers/) | firefox.zip and source.zip | Provide the source build steps and confirm data disclosures. Keep the manifest ID stable. Mozilla signs normal installations. |
| [Microsoft Edge Add-ons](https://partner.microsoft.com/dashboard/microsoftedge/overview) | edge.zip | Test the package in Edge and submit through Partner Center. It uses the Chromium build. |
| [Safari](https://developer.apple.com/safari/extensions/) | safari.zip | Upload the web extension resources to Apple's packager or use Xcode. Review compatibility warnings and test the containing app on target devices before distribution. |

Safari input is not an installable app. The Firefox preview previously used a temporary development ID. Back up before changing identity. The Chrome and Edge ZIPs may be byte-identical. Store reviews and signing are separate from CI.

## Publication boundary

The workflow stages public HTML, styles, scripts and icons from `site/` in `_site/`. Update the staging list when adding website assets. Development ZIPs stay in the package artifact. The source ZIP has its own file list in `build.js`. The repository reserves rights to the project code. Check third-party notices and publisher details before release.
