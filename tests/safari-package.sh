#!/usr/bin/env bash
# Only for disposable macOS runners. The no-argument staging check is ad hoc.
set -euo pipefail

safari_source() {
  node - "$1" "$2" <<'JS'
const fs = require("node:fs"), assert = require("node:assert/strict");
const [, , src, version] = process.argv;
assert.match(version, /^\d+\.\d+\.\d+$/);
const expected = ["background.js", "pro.js", "pro-sync.js", "reader.js", "theme.js",
  "reader.css", "reader.html", "manifest.json", "NOTICE.txt",
  "icon16.png", "icon32.png", "icon48.png", "icon128.png"];
assert(fs.lstatSync(src).isDirectory());
assert.deepEqual(fs.readdirSync(src).sort(), expected.sort());
for (const file of expected) assert(fs.lstatSync(src + "/" + file).isFile());
const manifest = JSON.parse(fs.readFileSync(src + "/manifest.json"));
assert.equal(manifest.name, "RSS fitness (Staging)");
assert.equal(manifest.version, version);
assert.equal(manifest.manifest_version, 3);
assert.deepEqual(manifest.permissions, ["alarms"]);
assert.deepEqual(manifest.optional_host_permissions, ["https://*/*", "http://*/*"]);
assert.deepEqual(manifest.background, { service_worker: "background.js" });
for (const key of ["host_permissions", "content_scripts", "optional_permissions", "update_url"])
  assert(!Object.hasOwn(manifest, key));
const origin = require("./package.json").stagingOrigin;
assert.equal(origin, "https://rssfitness-22ma.vercel.app");
for (const name of ["background.js", "pro.js", "pro-sync.js", "reader.js"]) {
  const script = fs.readFileSync(src + "/" + name, "utf8");
  assert(script.includes(origin) && !script.includes("https://rss.fitness"));
}
JS
}

safari_plugin() {
  local matches=("$1"/Contents/PlugIns/*.appex)
  [[ ${#matches[@]} -eq 1 && -d "${matches[0]}" && ! -L "${matches[0]}" ]] || return 1
  printf '%s\n' "${matches[0]}"
}

safari_build() {
  local version="$1" dest="$2" src="$PWD/release/staging/v$1/safari"
  local tool=safari-web-extension-packager project app plugin bundle
  echo "Checking reviewed staging source for macOS v$version"
  safari_source "$src" "$version"
  mkdir -p "$dest"
  if ! xcrun --find "$tool" >/dev/null 2>&1; then tool=safari-web-extension-converter; fi
  xcrun "$tool" "$src" --project-location "$dest" --app-name RSSFitnessStaging \
    --bundle-identifier fitness.rss.staging --macos-only --swift --copy-resources --no-open --no-prompt
  project="$(find "$dest" -name '*.xcodeproj' -print -quit)"
  test -n "$project"
  xcodebuild -quiet -project "$project" -target RSSFitnessStaging -configuration Release -sdk macosx \
    CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO COMPRESS_PNG_FILES=NO \
    MARKETING_VERSION="$version" CURRENT_PROJECT_VERSION="$version" SYMROOT="$dest/build" build
  app="$dest/build/Release/RSSFitnessStaging.app"
  [[ -d "$app" ]] || { echo "Missing staging container" >&2; exit 1; }
  plugin="$(safari_plugin "$app")"
  # Xcode's generated project may substitute the app name for the last
  # component of --bundle-identifier. Pin both IDs before sealing the pair.
  plutil -replace CFBundleIdentifier -string fitness.rss.staging "$app/Contents/Info.plist"
  plutil -replace CFBundleIdentifier -string fitness.rss.staging.Extension "$plugin/Contents/Info.plist"
  # Some packager versions hardcode the template's initial CFBundleVersion.
  for bundle in "$app" "$plugin"; do
    plutil -replace CFBundleVersion -string "$version" "$bundle/Contents/Info.plist"
    plutil -replace CFBundleShortVersionString -string "$version" "$bundle/Contents/Info.plist"
  done
  # The generated wrapper has no custom native capabilities. Seal both
  # targets with the same explicit sandbox entitlements in both versions.
  cat > "$dest/sandbox.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>com.apple.security.app-sandbox</key><true/>
  <key>com.apple.security.network.client</key><true/>
</dict></plist>
PLIST
}

safari_sign() {
  local app="$1/build/Release/RSSFitnessStaging.app" plugin bundle
  plugin="$(safari_plugin "$app")"
  for bundle in "$plugin" "$app"; do
    codesign --force --timestamp=none --options runtime --entitlements "$1/sandbox.plist" \
      --sign "$2" "${@:3}" "$bundle"
  done
}

safari_verify() {
  local app="$1" version="$2" identity="$3" team="$4" plugin bundle info id file
  local src="$PWD/release/staging/v$version/safari"
  plugin="$(safari_plugin "$app")"
  echo "Verifying signed macOS staging bundle v$version"
  codesign --verify --strict --deep "$app"
  for bundle in "$app" "$plugin"; do
    info="$bundle/Contents/Info.plist"
    id="$(plutil -extract CFBundleIdentifier raw "$info")"
    echo "Checking staging identifier $id, version and entitlements"
    if [[ "$bundle" == "$app" ]]; then
      [[ "$id" == fitness.rss.staging ]] || exit 1
    else
      [[ "$id" == fitness.rss.staging.Extension ]] || exit 1
    fi
    [[ "$(plutil -extract CFBundleVersion raw "$info")" == "$version" ]] || exit 1
    [[ "$(plutil -extract CFBundleShortVersionString raw "$info")" == "$version" ]] || exit 1
    if [[ -n "$team" ]]; then
      codesign --verify --strict -R="anchor apple generic and certificate leaf[subject.OU] = \"$team\" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists" "$bundle"
    else
      codesign --display --verbose=3 "$bundle" 2>&1 | grep -q '^Signature=adhoc'
    fi
    printf '%s\n' "$id" >> "$identity"
    codesign --display --entitlements - --xml "$bundle" 2>/dev/null |
      plutil -convert json -o - - |
      node -e '
        const e = JSON.parse(require("fs").readFileSync(0, "utf8"));
        require("assert/strict").deepEqual(e, {
          "com.apple.security.app-sandbox": true, "com.apple.security.network.client": true
        });
      '
  done
  for file in "$src"/*; do
    cmp "$file" "$plugin/Contents/Resources/${file##*/}"
  done
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  [[ $# == 0 ]]
  version="$(node -p 'require("./package.json").version')"
  root="$(mktemp -d)"
  trap 'rm -rf -- "$root"' EXIT
  safari_build "$version" "$root"
  safari_sign "$root" -
  safari_verify "$root/build/Release/RSSFitnessStaging.app" "$version" "$root/ids" ""
  echo "Verified macOS staging container, embedded v$version extension and ad hoc signatures"
fi
