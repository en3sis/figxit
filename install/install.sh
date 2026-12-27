#!/bin/bash
set -euo pipefail

prefix=${FIGXIT_PREFIX:-$HOME/.local/lib/figxit}
bin=${FIGXIT_BIN:-$HOME/.local/bin}
state=$(dirname "${FIGXIT_SOCK:-$HOME/.local/state/figxit/engine.sock}")
old_apps=${FIGXIT_OLD_APPS:-/Applications/Figxit.app:$HOME/Applications/Figxit.app}
engine=$prefix/bin/figxit-engine
extension=figxit@figxit.com
extensions=${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions

short() {
  case $1 in
    "$HOME"/*) printf '%s' "~${1#"$HOME"}" ;;
    *) printf '%s' "$1" ;;
  esac
}

told() { [ -n "${FIGXIT_STEPS:-}" ] || echo "$1"; }

stop() {
  local old app
  local -a places=("$prefix")
  IFS=: read -r -a apps <<<"$old_apps"
  for app in "${apps[@]}"; do places+=("$app"); done
  for old in "$engine" "$prefix/Figxit.app/Contents/MacOS/figxit-engine" "${apps[@]/%//Contents/MacOS/figxit-engine}"; do
    if [ -x "$old" ]; then "$old" stop >/dev/null 2>&1 || true; fi
  done
  local keep=" " pid=$$
  while [ -n "$pid" ] && [ "$pid" -gt 1 ]; do
    keep="$keep$pid "
    pid=$(ps -o ppid= -p "$pid" | tr -d ' ')
  done
  for app in "${places[@]}"; do
    for pid in $(pgrep -f "^$app/" || true); do
      case $keep in *" $pid "*) ;; *) kill "$pid" 2>/dev/null || true ;; esac
    done
  done
}

place() {
  local from=$1
  mkdir -p "$(dirname "$prefix")"
  rm -rf "$prefix.new" "$prefix.old"
  if [ "$(uname -s)" = Darwin ]; then ditto "$from" "$prefix.new"; else cp -a "$from" "$prefix.new"; fi
  if [ -e "$prefix" ]; then mv "$prefix" "$prefix.old"; fi
  mv "$prefix.new" "$prefix"
  rm -rf "$prefix.old"
  find "$prefix/share/shell" -type f -exec touch {} + 2>/dev/null || true
  told "• Installed $(short "$prefix")"
}

keep_extras() {
  local name
  for name in aws az gcloud; do
    if [ ! -e "$prefix/share/specs/$name" ] || [ -e "$state/specs-$name" ]; then continue; fi
    command -v "$name" >/dev/null || continue
    mkdir -p "$state"
    : >"$state/specs-$name"
  done
}

link_command() {
  mkdir -p "$bin"
  if [ -e "$bin/figxit" ] && [ ! -L "$bin/figxit" ]; then
    echo "! $(short "$bin/figxit") is another program. Figxit runs as $engine"
    return
  fi
  ln -sfn "$engine" "$bin/figxit"
  told "• Linked $(short "$bin/figxit")"
}

unlink_command() {
  local link=$bin/figxit
  [ -L "$link" ] || return 0
  case $(readlink "$link") in
    "$prefix"/*)
      rm -f "$link"
      echo "• Removed $(short "$link")"
      ;;
  esac
}

add_gnome_extension() {
  command -v gnome-shell >/dev/null || return 0
  local source=$prefix/share/gnome/$extension
  [ -d "$source" ] || return 0
  local changed=
  if ! diff -rq "$source" "$extensions/$extension" >/dev/null 2>&1; then
    mkdir -p "$extensions"
    rm -rf "$extensions/$extension"
    cp -a "$source" "$extensions/$extension"
    changed=1
  fi
  local enabled
  enabled=$(gsettings get org.gnome.shell enabled-extensions 2>/dev/null) || return 0
  case $enabled in
    *"'$extension'"*) ;;
    "@as []" | "[]") gsettings set org.gnome.shell enabled-extensions "['$extension']" ;;
    *) gsettings set org.gnome.shell enabled-extensions "${enabled%]}, '$extension']" ;;
  esac
  case ${XDG_CURRENT_DESKTOP:-} in *GNOME*) ;; *) return 0 ;; esac
  if [ -n "$changed" ] || ! gdbus call --session --dest org.gnome.Shell --object-path /org/figxit/Shell \
    --method org.figxit.Shell.Version >/dev/null 2>&1; then
    echo "Log out and back in once so GNOME loads the Figxit extension that shows the list."
  fi
}

remove_gnome_extension() {
  [ -d "$extensions/$extension" ] || return 0
  rm -rf "$extensions/$extension"
  echo "• Removed $(short "$extensions/$extension")"
  local enabled
  enabled=$(gsettings get org.gnome.shell enabled-extensions 2>/dev/null) || return 0
  case $enabled in
    *"'$extension'"*)
      enabled=${enabled//", '$extension'"/}
      enabled=${enabled//"'$extension', "/}
      enabled=${enabled//"'$extension'"/}
      gsettings set org.gnome.shell enabled-extensions "$enabled"
      ;;
  esac
}

earlier() {
  local apps app
  [ -e "$prefix/Figxit.app" ] && return 0
  IFS=: read -r -a apps <<<"$old_apps"
  for app in "${apps[@]}"; do [ -e "$app" ] && return 0; done
  return 1
}

stopped_by_user() { [ -e "$state/stopped" ] && [ "$(cat "$state/stopped")" != installing ]; }

start_again() {
  if [ ! -e "$prefix" ] && [ -e "$prefix.old" ]; then mv "$prefix.old" "$prefix" || true; fi
  rm -f "$state/stopped"
  if [ -x "$engine" ]; then "$engine" start >/dev/null 2>&1 || true; fi
}

finish() {
  local stopped=$1 replaced=$2
  if [ -z "$stopped" ]; then
    trap - EXIT
    start_again
  fi
  if [ -n "${FIGXIT_UPDATING:-}" ]; then return; fi
  [ -n "${FIGXIT_STEPS:-}" ] || open_setup
  if [ -n "$replaced" ]; then
    [ -n "${FIGXIT_STEPS:-}" ] || echo
    echo "Open a new terminal to use the new version. Terminals that were already open still run the earlier one."
  fi
}

open_setup() {
  local command=figxit
  case ":$PATH:" in *":$bin:"*) ;; *) command=$engine ;; esac
  [ -L "$bin/figxit" ] || command=$engine
  if [ -t 0 ] && [ -t 1 ]; then
    "$engine" setup || true
  else
    echo "Run $command setup to turn on Figxit in your shells."
  fi
}

install() {
  local from=${1:?Usage: install.sh --from figxit-folder}
  [ -x "$from/bin/figxit-engine" ] || {
    echo "install.sh: $from has no bin/figxit-engine" >&2
    exit 1
  }
  local stopped= replaced=
  stopped_by_user && stopped=1
  earlier && replaced=1
  [ -n "$stopped" ] || trap start_again EXIT
  stop
  if [ -z "$stopped" ] && [ -e "$state/stopped" ]; then echo installing >"$state/stopped"; fi
  keep_extras
  place "$from"
  link_command
  "$engine" migrate
  add_gnome_extension
  finish "$stopped" "$replaced"
}

uninstall() {
  stop
  rm -rf "$prefix"
  rm -f "$state/stopped"
  echo "• Removed $(short "$prefix")"
  unlink_command
  remove_gnome_extension
  local autostart=${XDG_CONFIG_HOME:-$HOME/.config}/autostart/figxit.desktop
  if [ -f "$autostart" ]; then
    rm -f "$autostart"
    echo "• Removed $(short "$autostart")"
  fi
}

case "${1:-}" in
  --from) install "${2:-}" ;;
  --setup) open_setup ;;
  --uninstall) uninstall ;;
  *)
    echo "Usage: install.sh --from figxit-folder | --uninstall" >&2
    exit 2
    ;;
esac
