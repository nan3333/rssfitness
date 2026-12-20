#!/usr/bin/env bash
# Run only on a disposable macOS runner. Ad hoc signatures test bundle integrity.
set -euo pipefail
version="$(node -p 'require("./package.json").version')"
src="$PWD/release/staging/v$version/safari"
dest="$(mktemp -d)"
tool=safari-web-extension-packager
if ! xcrun --find "$tool" >/dev/null 2>&1; then tool=safari-web-extension-converter; fi
xcrun "$tool" "$src" --project-location "$dest" --app-name RSSFitnessStaging \
  --bundle-identifier fitness.rss.staging --macos-only --swift --copy-resources --no-open --no-prompt
project="$(find "$dest" -name '*.xcodeproj' -print -quit)"
test -n "$project"
# Build the shipping container and its embedded extension. The generated
# XCTest template imports the host with @testable and needs a Debug build.
xcodebuild -quiet -project "$project" -target RSSFitnessStaging -configuration Release -sdk macosx \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO SYMROOT="$dest/build" build
app="$(find "$dest/build/Release" -name '*.app' -print -quit)"
test -n "$app"
plugin="$(find "$app/Contents/PlugIns" -name '*.appex' -print -quit)"
test -n "$plugin"
resources="$plugin/Contents/Resources"
node - "$resources/manifest.json" "$version" <<'JS'
const manifest = require(process.argv[2]);
const assert = require("node:assert/strict");
assert.equal(manifest.name, "RSS fitness (Staging)");
assert.equal(manifest.version, process.argv[3]);
JS
for file in background.js reader.js reader.html pro-sync.js pro.js; do
  cmp "$src/$file" "$resources/$file"
done
codesign --force --sign - --timestamp=none "$plugin"
codesign --force --sign - --timestamp=none "$app"
codesign --verify --strict --deep "$app"
echo "Verified macOS staging container, embedded v$version extension and ad hoc signatures"
