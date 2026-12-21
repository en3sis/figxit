#!/bin/bash
source "$(dirname "$0")/lib.sh"

rm -rf "$APP"
ditto "$HELPER" "$APP"
cp "$ROOT/bin/figxit-engine" "$APP/Contents/MacOS/figxit-engine"
ditto "$ROOT" "$APP/Contents/Resources/figxit"
/usr/libexec/PlistBuddy -c "Add :SUPublicEDKey string ELct6HzzeoXG9wxWTPyO1jeA3xh3C7w0JGw/Bl9+fWw=" "$APP/Contents/Info.plist"

flags=""
if [ "$SIGN_ID" != "-" ]; then flags="--options runtime --timestamp"; fi
codesign --force $flags --sign "$SIGN_ID" --entitlements helper/engine.entitlements "$APP/Contents/MacOS/figxit-engine"
codesign --force $flags --sign "$SIGN_ID" "$APP"
echo "built $APP"
