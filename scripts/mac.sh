#!/bin/bash
source "$(dirname "$0")/lib.sh"

out=dist/mac-release
rm -rf "$out"
mkdir -p "$out"
COPYFILE_DISABLE=1 tar -C dist -czf "$out/figxit-macos.tar.gz" Figxit.app
version >"$out/version"
(cd "$out" && shasum -a 256 figxit-macos.tar.gz >SHA256SUMS)
ls -l "$out"
