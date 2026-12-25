#!/bin/bash
source "$(dirname "$0")/lib.sh"

contents=$HELPER/Contents

helper() {
  (cd helper && xcrun swift build -c release)
  mkdir -p "$contents/MacOS" "$contents/Resources"
  cp helper/.build/release/figxit-helper "$contents/MacOS/figxit-helper"
  cp helper/Info.plist "$contents/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $(bundle_version)" -c "Set :CFBundleVersion $(bundle_version)" "$contents/Info.plist"
  rm -rf "$contents/Frameworks" "$contents/Resources/icons"
  cp -R helper/Resources/icons "$contents/Resources/icons"
  cp "$ICON.icns" "$contents/Resources/AppIcon.icns"
  input="$contents/Library/Input Methods/FigxitInput.app/Contents"
  rm -rf "$contents/Library"
  mkdir -p "$input/MacOS"
  cp helper/.build/release/figxit-input "$input/MacOS/figxit-input"
  cp helper/InputMethod.plist "$input/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $(bundle_version)" -c "Set :CFBundleVersion $(bundle_version)" "$input/Info.plist"
}

engine() {
  mkdir -p "$ROOT/bin"
  (cd engine && bun build --compile src/main.ts --outfile "../$ROOT/bin/figxit-engine")
}

resources() {
  rm -rf "$ROOT/share/specs" "$ROOT/share/extras.json"
  bun run engine/scripts/fetch-specs.ts "$ROOT/share/specs-registry"
  rsync -a --delete --include='*/' --include='*.zsh' --include='*.bash' --include='*.fish' --exclude='*' \
    shell/ "$ROOT/share/shell/"
  cp install/install.sh "$ROOT/share/install.sh"
}

case "${1:-all}" in
  all)
    helper
    engine
    resources
    ;;
  helper)
    helper
    ;;
  *)
    echo "Usage: build.sh [all|helper]"
    exit 1
    ;;
esac
scripts/sign.sh
