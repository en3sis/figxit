#!/bin/bash
source "$(dirname "$0")/lib.sh"

flags=""
if [ "$SIGN_ID" != "-" ]; then flags="--options runtime --timestamp"; fi

sign() {
  codesign --force $flags --sign "$SIGN_ID" "$@"
}

engine=$ROOT/bin/figxit-engine
if [ -f "$engine" ]; then
  sign --entitlements helper/engine.entitlements "$engine"
fi
input="$HELPER/Contents/Library/Input Methods/FigxitInput.app"
if [ -d "$input" ]; then
  sign "$input"
fi
if [ -d "$HELPER" ]; then
  sign "$HELPER"
fi
