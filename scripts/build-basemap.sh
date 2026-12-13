#!/bin/sh
# Builds the offline basemap from a Protomaps planet build, named by its date
# as listed at https://build-metadata.protomaps.dev/builds.json:
#
#     scripts/build-basemap.sh 20261213
#
# Needs the pmtiles CLI (brew install pmtiles), which downloads only the
# requested zoom levels rather than the whole planet.
set -eu

build=${1:?Pass a Protomaps build date such as 20261213}
root=$(cd "$(dirname "$0")/.." && pwd)
assets=https://raw.githubusercontent.com/protomaps/basemaps-assets/main
map="$root/public/map"

# Zoom 6 tripled the size to 45 MB for towns and rivers that still do not
# allow pinning a precise spot offline.
pmtiles extract "https://build.protomaps.com/$build.pmtiles" \
  "$root/src-tauri/resources/world.pmtiles" --maxzoom=5

rm -rf "$map"
mkdir -p "$map/sprites"
for file in dark.json dark.png dark@2x.json dark@2x.png; do
  curl -sSfo "$map/sprites/$file" "$assets/sprites/v4/$file"
done
curl -sSfo "$map/sprites/LICENSE.md" https://raw.githubusercontent.com/tangrams/icons/master/LICENSE.md

# Latin, Greek and Cyrillic with their punctuation and symbols. MapLibre draws
# Chinese, Japanese and Korean with a system font, and labels in other scripts
# are left out.
for font in "Noto Sans Regular" "Noto Sans Medium" "Noto Sans Italic"; do
  mkdir -p "$map/fonts/$font"
  for range in 0-255 256-511 512-767 768-1023 1024-1279 1280-1535 7680-7935 8192-8447 8448-8703; do
    curl -sSfo "$map/fonts/$font/$range.pbf" "$assets/fonts/$(echo "$font" | sed 's/ /%20/g')/$range.pbf"
  done
done
curl -sSfo "$map/fonts/OFL.txt" "$assets/fonts/OFL.txt"

ls -l "$root/src-tauri/resources/world.pmtiles"
du -sh "$map"
