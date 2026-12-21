#!/bin/bash
source "$(dirname "$0")/lib.sh"

out=dist/mac-release
rm -rf "$out"
mkdir -p "$out"
if [ "$SIGN_ID" != "-" ]; then
  zip=dist/figxit-notary.zip
  rm -f "$zip"
  ditto -c -k --keepParent "$ROOT" "$zip"
  xcrun notarytool submit "$zip" --keychain-profile "${NOTARY_PROFILE:-figxit}" --wait
  rm -f "$zip"
  xcrun stapler staple "$HELPER"
fi
COPYFILE_DISABLE=1 tar -C dist -czf "$out/figxit-macos.tar.gz" figxit
release_files "$out"
(cd "$out" && shasum -a 256 figxit-macos.tar.gz get.sh >SHA256SUMS)
ls -l "$out"
