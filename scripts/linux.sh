#!/bin/bash
source "$(dirname "$0")/lib.sh"

docker=${DOCKER:-docker}
out=dist/linux-release
rm -rf "$out"
mkdir -p "$out"

for platform in amd64 arm64; do
  image=figxit-linux-build:$platform
  "$docker" build -q --platform "linux/$platform" -t "$image" - <helper-linux/Dockerfile >/dev/null
  "$docker" run --rm --platform "linux/$platform" -v "$PWD:/src:ro" -v "$PWD/$out:/out" "$image" bash -c '
    set -euo pipefail
    rsync -a --exclude .git --exclude node_modules --exclude dist --exclude ".build" --exclude "build*/" /src/ /w/
    /w/helper-linux/install.sh --build
    /w/helper-linux/bundle.sh /w/dist/linux/Figxit.app
    tar -C /w/dist/linux -czf "/out/figxit-linux-$(uname -m).tar.gz" Figxit.app'
done

cp helper-linux/get.sh "$out/get.sh"
version >"$out/version"
(cd "$out" && shasum -a 256 figxit-linux-*.tar.gz get.sh >SHA256SUMS)
ls -l "$out"
