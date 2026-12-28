#!/bin/bash
source "$(dirname "$0")/lib.sh"

root=$PWD
sock=${FIGXIT_SOCK:-$HOME/.local/state/figxit/engine.sock}
state=$(dirname "$sock")
build=$root/helper-linux/build
config=${FIGXIT_CONFIG:-${XDG_CONFIG_HOME:-$HOME/.config}/figxit/config}
watcher=

config_sum() {
  cksum <"$config" 2>/dev/null || true
}

build_helper() {
  if [ "$(uname)" = Darwin ]; then
    scripts/build.sh helper
  else
    cmake -S helper-linux -B "$build" >/dev/null &&
      cmake --build "$build" -j 2 &&
      mkdir -p "$build/icons" &&
      cp -R helper/Resources/icons/. helper-linux/icons/. "$build/icons/"
  fi
}

open_helper() {
  if [ "$(uname)" = Darwin ]; then
    local env=() name
    for name in FIGXIT_SOCK FIGXIT_HELPER_SOCK; do
      [ -z "${!name:-}" ] || env+=(--env "$name=${!name}")
    done
    open -g -n ${env[@]+"${env[@]}"} "$HELPER"
  else
    FIGXIT_DEBUG=1 FIGXIT_ICONS="$build/icons" "$build/figxit-helper" 2>"$state/helper.log" &
    echo "helper log: $state/helper.log"
  fi
}

watch_ui() {
  local now
  while sleep 1; do
    now=$(config_sum)
    [ "$now" != "$seen" ] || continue
    seen=$now
    [ "$(cd engine && bun src/main.ts config get ui)" = ide ] || continue
    echo "ui = ide. Building the IDE-style helper. Until it opens, the list stays inline"
    if build_helper && open_helper; then
      echo "IDE-style helper opened. New prompts use it"
      return
    fi
    echo "The IDE-style helper did not build, so the list stays inline. Fix the error above, then restart make dev"
  done
}

seen=$(config_sum)
case ${FIGXIT_UI:-} in
  inline | ide) ui=$FIGXIT_UI ;;
  popup) ui=ide ;;
  *) ui=$(cd engine && bun src/main.ts config get ui) ;;
esac

if [ "$ui" = ide ]; then build_helper; fi

if [ -z "${FIGXIT_SOCK:-}" ]; then
  pkill -x figxit-helper || true
  pkill -x figxit-engine || true
  pkill -f '^[^ ]*bun --watch [^ ]*src/main\.ts daemon$' || true
fi
mkdir -p "$state"
[ -e "$state/stopped" ] && kept=1 || kept=
touch "$state/stopped"

stop_helper() {
  if [ -n "$watcher" ]; then
    pkill -P "$watcher" || true
    kill "$watcher" 2>/dev/null || true
  fi
  if [ "$(uname)" = Darwin ]; then
    pkill -f "^$root/$HELPER/Contents/MacOS/figxit-helper" || true
  else
    pkill -f "^$build/figxit-helper" || true
  fi
}
trap '[ -n "$kept" ] || rm -f "$state/stopped" || true; stop_helper; exit 0' INT TERM EXIT

if [ "$ui" = ide ]; then
  open_helper
elif [ -z "${FIGXIT_UI:-}" ]; then
  watch_ui &
  watcher=$!
fi

echo "ui = $ui. To try it, run this in a new terminal:"
echo "  ${FIGXIT_UI:+FIGXIT_UI=$FIGXIT_UI }make -C $root shell"
cd engine
bun --watch "$root/engine/src/main.ts" daemon
