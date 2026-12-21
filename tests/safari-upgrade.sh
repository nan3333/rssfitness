#!/usr/bin/env bash
# Two independent macOS builds, verified before and after bundle replacement.
# This never launches Safari, publishes, requests signing or contacts a notary.
set +x
set -euo pipefail
umask 077

[[ $# == 2 || ( $# == 3 && $3 == --developer-id ) ]] || exit 2
from="$1"
to="$2"
mode=adhoc
team=""
if [[ $# == 3 ]]; then
  mode=developer-id
  [[ -n "${APPLE_P12_BASE64:-}" && -n "${APPLE_P12_PASSWORD:-}" && "${APPLE_TEAM_ID:-}" =~ ^[A-Z0-9]{10}$ ]] ||
    { echo "Developer ID signing requires a test certificate, password and Apple team ID." >&2; exit 2; }
  p12="$APPLE_P12_BASE64"
  password="$APPLE_P12_PASSWORD"
  team="$APPLE_TEAM_ID"
fi
# Never pass credentials down to Node, Xcode or other child processes.
unset APPLE_P12_BASE64 APPLE_P12_PASSWORD APPLE_TEAM_ID
source tests/safari-package.sh

node - "$from" "$to" <<'JS'
const assert = require("node:assert/strict");
const versions = process.argv.slice(2);
for (const v of versions) assert.match(v, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
assert(versions[0].localeCompare(versions[1], "en", { numeric: true }) < 0, "Expected an upgrade");
assert.equal(versions[1], require("./package.json").version);
JS

root="$(mktemp -d)"
keychain="$root/test.keychain-db"
cleanup() {
  if [[ -f "$keychain" ]]; then security delete-keychain "$keychain"; fi
  rm -rf -- "$root"
}
trap cleanup EXIT
safari_build "$from" "$root/old"
safari_build "$to" "$root/new"

if [[ "$mode" == developer-id ]]; then
  # Only after compiling both targets, import into a run-specific keychain.
  # Use an explicit keychain rather than replacing the runner's search list.
  keypass="$(openssl rand -hex 32)"
  printf '%s' "$p12" | base64 -D > "$root/test.p12"
  unset p12
  security create-keychain -p "$keypass" "$keychain"
  security unlock-keychain -p "$keypass" "$keychain"
  security import "$root/test.p12" -k "$keychain" -P "$password" -T /usr/bin/codesign >/dev/null
  unset password
  rm "$root/test.p12"
  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$keypass" "$keychain" >/dev/null
  unset keypass
  identity="$(security find-identity -v -p codesigning "$keychain" |
    awk -v team="$team" '/"Developer ID Application: / && index($0, "(" team ")\"") {print $2}')"
  [[ "$identity" =~ ^[A-F0-9a-f]{40}$ ]] || { echo "Expected one valid test Developer ID Application identity" >&2; exit 1; }
  safari_sign "$root/old" "$identity" --keychain "$keychain"
  safari_sign "$root/new" "$identity" --keychain "$keychain"
  security delete-keychain "$keychain"
else
  safari_sign "$root/old" -
  safari_sign "$root/new" -
fi

dir="$root/archives"
mkdir "$dir"
archive() {
  local file="$dir/rssfitness-staging-$2-macos-$mode.zip"
  ditto -c -k --keepParent "$root/$1/build/Release/RSSFitnessStaging.app" "$file"
  ditto -x -k "$file" "$root/$1/unpacked"
  safari_verify "$root/$1/unpacked/RSSFitnessStaging.app" "$2" "$root/$1.ids" "$team"
}
archive old "$from"
archive new "$to"
cmp "$root/old.ids" "$root/new.ids"

installed="$root/old/unpacked/RSSFitnessStaging.app"
candidate="$root/new/unpacked/RSSFitnessStaging.app"
ditto "$candidate" "$root/damaged.app"
damaged="$(safari_plugin "$root/damaged.app")"
codesign --verify --deep --strict "$root/damaged.app"
printf '\n// damaged fixture\n' >> "$damaged/Contents/Resources/reader.js"
if codesign --verify --deep --strict "$root/damaged.app" >/dev/null 2>&1; then
  echo "Unexpected acceptance of modified signed content" >&2
  exit 1
fi
xcrun swift - "$installed" "$candidate" <<'SWIFT'
import Foundation
let target = URL(fileURLWithPath: CommandLine.arguments[1])
let replacement = URL(fileURLWithPath: CommandLine.arguments[2])
_ = try FileManager.default.replaceItemAt(target, withItemAt: replacement, options: [.usingNewMetadataOnly])
SWIFT
safari_verify "$installed" "$to" "$root/replaced.ids" "$team"
cmp "$root/old.ids" "$root/replaced.ids"
(cd "$dir" && shasum -a 256 *.zip > SHA256SUMS.txt && shasum -a 256 -c SHA256SUMS.txt)
mkdir -p signed
[[ ! -e signed/safari && ! -L signed/safari ]]
mv "$dir" signed/safari
echo "PASS macOS $mode bundle replacement $from -> $to, identity, entitlements, content and tamper checks. Safari runtime untested."
