#!/bin/sh
set -eu

root=$(CDPATH='' cd -- "$(dirname "$0")/.." && pwd)
if [ "$#" -ne 1 ] || [ "$(uname -s)" != Darwin ] || [ "$(uname -m)" != arm64 ]; then
  printf 'Usage on Apple Silicon: %s NEW_OUTPUT_DIRECTORY\n' "$0" >&2
  exit 1
fi

mkdir "$1"
output=$(CDPATH='' cd -- "$1" && pwd)
staging=$(mktemp -d "${TMPDIR:-/tmp}/archipelago-package.XXXXXX")
trap 'rm -rf "$staging"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

node_release=v22.23.5
archive="node-$node_release-darwin-arm64.tar.gz"
url="https://nodejs.org/dist/$node_release/$archive"
curl --fail --location --silent --show-error "$url" -o "$staging/$archive"
(
  cd "$staging"
  printf '%s  %s\n' e7131995759b61a0170b646010d2ad35a5d37b4cb0d471f3e8317eac6f742f3d "$archive" | shasum -a 256 -c -
  tar -xzf "$archive"
)

runtime="$staging/node-$node_release-darwin-arm64"
PATH="$runtime/bin:$PATH"
export PATH
(cd "$root" && pnpm build)

image="$staging/image"
contents="$image/Archipelago.app/Contents"
resources="$contents/Resources"
mkdir -p "$contents/MacOS" "$resources/src/dashboard"
cp "$runtime/bin/node" "$contents/MacOS/node"
cp "$runtime/LICENSE" "$resources/Node-LICENSE.txt"
cp "$root/LICENSE" "$resources/LICENSE.txt"
cp "$root/package.json" "$root/pnpm-lock.yaml" "$resources/"
cp -R "$root/dist" "$resources/dist"
cp -R "$root/src/dashboard/public" "$resources/src/dashboard/public"
cp "$root/scripts/macos/launch.sh" "$contents/MacOS/Archipelago"
cp "$root/scripts/macos/Setup Help.html" "$resources/Setup Help.html"
chmod +x "$contents/MacOS/Archipelago"

version=$(node -p "require(process.argv[1]).version" "$root/package.json")
cat >"$contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>Archipelago</string>
  <key>CFBundleIdentifier</key><string>app.archipelago.local</string>
  <key>CFBundleName</key><string>Archipelago</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleVersion</key><string>$version</string>
  <key>LSUIElement</key><true/>
</dict></plist>
EOF
plutil -lint "$contents/Info.plist"
(cd "$resources" && pnpm install --prod --frozen-lockfile --ignore-workspace)
"$contents/MacOS/Archipelago" --check

ln -s /Applications "$image/Applications"
hdiutil create -quiet -volname "Archipelago Local Build" -srcfolder "$image" -format UDZO "$output/Archipelago-local-arm64.dmg"
(cd "$output" && shasum -a 256 Archipelago-local-arm64.dmg > SHA256SUMS)
printf 'Built an unsigned local test image: %s/Archipelago-local-arm64.dmg\n' "$output"
