#!/bin/bash
source "$(dirname "$0")/lib.sh"

contents=$HELPER/Contents
specs=engine/node_modules/@withfig/autocomplete/build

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

extras() {
  (cd engine && bun run scripts/extras.ts "../$ROOT/share/extras.json" ../dist/specs)
}

resources() {
  mkdir -p "$ROOT/share/specs"
  extras
  rsync -a --delete --exclude=aws --exclude=aws.js --exclude=az --exclude=az.js --exclude=gcloud --exclude=gcloud.js \
    "$specs/" "$ROOT/share/specs/"
  rsync -a --delete --include='*/' --include='*.zsh' --include='*.bash' --include='*.fish' --exclude='*' \
    shell/ "$ROOT/share/shell/"
  cp install/install.sh "$ROOT/share/install.sh"
  if [ -n "${FIGXIT_SPECS_FILE:-}" ]; then cp "$FIGXIT_SPECS_FILE" "$ROOT/share/specs-registry"; fi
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
