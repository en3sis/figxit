#!/bin/bash
source "$(dirname "$0")/lib.sh"

docker=${DOCKER:-docker}
out=dist/linux-release
rm -rf "$out"
mkdir -p "$out"
specs=()
if [ -n "${FIGXIT_SPECS_FILE:-}" ]; then specs=(-v "$(realpath "$FIGXIT_SPECS_FILE"):/specs:ro" -e FIGXIT_SPECS_FILE=/specs); fi

for platform in ${ARCHS:-amd64 arm64}; do
  image=figxit-linux-build:$platform
  "$docker" build -q --platform "linux/$platform" -t "$image" - <helper-linux/Dockerfile >/dev/null
  "$docker" run --rm --platform "linux/$platform" -v "$PWD:/src:ro" -v "$PWD/$out:/out" ${specs[@]+"${specs[@]}"} "$image" bash -c '
    set -euo pipefail
    rsync -a --exclude .git --exclude node_modules --exclude dist --exclude ".build" --exclude "build*/" /src/ /w/
    /w/helper-linux/install.sh --build
    /w/helper-linux/bundle.sh /w/dist/linux/figxit
    tar -C /w/dist/linux -czf "/out/figxit-linux-$(uname -m).tar.gz" figxit'
done

release_files "$out"
(cd "$out" && shasum -a 256 figxit-linux-*.tar.gz get.sh >SHA256SUMS)
ls -l "$out"
