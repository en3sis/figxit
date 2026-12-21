#!/bin/bash
source "$(dirname "$0")/lib.sh"

out=dist/release
mac=dist/mac-release
linux=dist/linux-release
for folder in "$mac" "$linux"; do
  [ -f "$folder/get.sh" ] || {
    echo "Build $folder first: make mac and make linux"
    exit 1
  }
done
if ! cmp -s "$mac/get.sh" "$linux/get.sh" || ! cmp -s "$mac/version" "$linux/version" || [ "$(cat "$mac/version")" != "$(version)" ]; then
  echo "$mac and $linux come from different versions. Build both again"
  exit 1
fi
rm -rf "$out"
mkdir -p "$out"
cp "$mac"/figxit-macos.tar.gz "$linux"/figxit-linux-*.tar.gz "$mac/get.sh" "$mac/version" "$out/"
(cd "$out" && shasum -a 256 figxit-*.tar.gz get.sh >SHA256SUMS)
ls -l "$out"
