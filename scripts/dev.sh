#!/bin/bash
source "$(dirname "$0")/lib.sh"

root=$PWD
sock=${FIGXIT_SOCK:-$HOME/.local/state/figxit/engine.sock}
state=$(dirname "$sock")
build=$root/helper-linux/build
helper=

case ${FIGXIT_UI:-} in
  inline | ide) ui=$FIGXIT_UI ;;
  popup) ui=ide ;;
  *) ui=$(cd engine && bun src/main.ts config get ui) ;;
esac

if [ "$ui" = ide ]; then
  if [ "$(uname)" = Darwin ]; then
    scripts/build.sh helper
  else
    cmake -S helper-linux -B "$build" >/dev/null
    cmake --build "$build" -j 2
    mkdir -p "$build/icons"
    cp -R helper/Resources/icons/. helper-linux/icons/. "$build/icons/"
  fi
fi

if [ -z "${FIGXIT_SOCK:-}" ]; then
  pkill -x figxit-helper || true
  pkill -x figxit-engine || true
  pkill -f '^[^ ]*bun --watch [^ ]*src/main\.ts daemon$' || true
fi
mkdir -p "$state"
[ -e "$state/stopped" ] && kept=1 || kept=
touch "$state/stopped"

stop_helper() {
  if [ -n "$helper" ]; then
    kill "$helper" 2>/dev/null || true
  elif [ "$(uname)" = Darwin ]; then
    pkill -f "^$root/$HELPER/Contents/MacOS/figxit-helper" || true
  fi
}
trap '[ -n "$kept" ] || rm -f "$state/stopped" || true; stop_helper; exit 0' INT TERM EXIT

if [ "$ui" = ide ]; then
  if [ "$(uname)" = Darwin ]; then
    env=()
    for name in FIGXIT_SOCK FIGXIT_HELPER_SOCK; do
      [ -z "${!name:-}" ] || env+=(--env "$name=${!name}")
    done
    open -g -n ${env[@]+"${env[@]}"} "$HELPER"
  else
    FIGXIT_DEBUG=1 FIGXIT_ICONS="$build/icons" "$build/figxit-helper" 2>"$state/helper.log" &
    helper=$!
    echo "helper log: $state/helper.log"
  fi
fi

echo "ui = $ui. To try it, run this in a new terminal:"
echo "  ${FIGXIT_UI:+FIGXIT_UI=$FIGXIT_UI }make -C $root shell"
cd engine
bun --watch "$root/engine/src/main.ts" daemon
