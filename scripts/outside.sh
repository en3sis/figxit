#!/bin/bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

usage() {
  echo "Usage: scripts/outside.sh [--linux]"
  echo "Installs a local release in an empty home with curl | sh, then checks setup, the list, update, uninstall and a second install."
  echo "--linux runs it in an ubuntu:26.04 container."
}

case "${1:-}" in
  --help | -h)
    usage
    exit 0
    ;;
  --linux) mode=linux ;;
  --inside) mode=inside ;;
  "")
    [ "$(uname)" = Darwin ] || {
      echo "outside.sh: on Linux, run make outside-linux"
      exit 2
    }
    mode=mac
    ;;
  *)
    usage >&2
    exit 2
    ;;
esac

next_version() {
  local current=$1
  if [[ $current =~ ^(.*-preview\.)([0-9]+)$ ]]; then
    echo "${BASH_REMATCH[1]}$((BASH_REMATCH[2] + 1))"
  else
    local major minor patch
    IFS=. read -r major minor patch <<<"${current%%-*}"
    echo "$major.$minor.$((patch + 1))"
  fi
}

work= server= socket=tmux-outside-$$ failed=

say() { printf '\033[1m%s\033[0m\n' "$*"; }

screen() { tmux -L "$socket" capture-pane -p -S -300 -t main; }

type_keys() {
  tmux -L "$socket" send-keys -t main "$@"
  sleep 0.4
}

run_line() {
  tmux -L "$socket" send-keys -t main -l "$1"
  tmux -L "$socket" send-keys -t main Enter
}

wait_for() {
  local what=$1 seconds=${2:-20} i
  for ((i = 0; i < seconds * 4; i++)); do
    if screen | grep -qE -- "$what"; then return 0; fi
    sleep 0.25
  done
  fail "waited ${seconds}s for: $what"
}

fail() {
  failed=1
  echo "✗ $1" >&2
  echo "--- screen ---" >&2
  screen | sed '/^$/N;/^\n$/D' | tail -40 >&2
  echo "--------------" >&2
  exit 1
}

check() {
  local text=$1
  shift
  if "$@"; then echo "✓ $text"; else fail "$text"; fi
}

on_screen() { screen | grep -qE -- "$1"; }
missing() { [ ! -e "$1" ]; }

cleanup() {
  local code=$?
  if [ -n "$work" ]; then
    local engine=$work/home/.local/lib/figxit/bin/figxit-engine
    [ -x "$engine" ] && env -i HOME="$work/home" PATH=/usr/bin:/bin "$engine" stop >/dev/null 2>&1 || true
    tmux -L "$socket" kill-server 2>/dev/null || true
    [ -n "$server" ] && kill "$server" 2>/dev/null || true
    pkill -f "$work/home/" 2>/dev/null || true
    rm -rf "$work"
  fi
  if [ "$code" = 0 ] && [ -z "$failed" ]; then say "outside: all steps passed"; fi
}

flow() {
  local release=$1 shell=$2 rc=$3
  work=$(mktemp -d /tmp/fxo.XXXXXX)
  work=$(cd "$work" && pwd -P)
  trap cleanup EXIT
  local home=$work/home srv=$work/srv port
  mkdir -p "$home/project" "$srv"
  cp "$release"/* "$srv/"
  port=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
  (cd "$srv" && exec python3 -m http.server "$port" --bind 127.0.0.1 >/dev/null 2>&1) &
  server=$!
  disown "$server"
  (
    cd "$home/project"
    printf 'build:\n\techo build\ntest:\n\techo test\n' >Makefile
    git init -q -b main
    git -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -q --allow-empty -m init
  )
  local path=/usr/bin:/bin:/usr/sbin:/sbin
  [ -d /opt/homebrew/bin ] && path=$path:/opt/homebrew/bin
  tmux -L "$socket" -f /dev/null new-session -d -s main -x 120 -y 45 -c "$home" \
    env -i HOME="$home" TERM=xterm-256color LANG=en_US.UTF-8 PATH="$path" SHELL="$(command -v "$shell")" \
    FIGXIT_OLD_APPS="$work/no-old-app" FIGXIT_BASE_URL="http://127.0.0.1:$port" "$shell"
  sleep 1
  local install="curl -fsSL http://127.0.0.1:$port/get.sh | sh"

  say "Install"
  run_line "clear; $install"
  wait_for "left/right choose" 60
  check "setup shows what it will do" on_screen "Shells +$shell +Adds one line to ~/$rc"
  check "the installer names each step" on_screen "• Install +~/.local/lib/figxit"
  type_keys Right
  type_keys Enter
  wait_for "Changes save as you make them"
  echo "✓ setup reads keys, and Settings opens"
  type_keys Escape
  wait_for "left/right choose"
  echo "✓ Esc in Settings goes back to what setup will do"
  type_keys Enter
  wait_for "Open a new terminal or run" 30
  wait_for "this terminal" 30
  check "setup says it added the line" on_screen "Added figxit to ~/$rc"
  check "the doctor notes no shell yet, without a warning" on_screen "^· shells +none yet · open a new terminal"
  check "the doctor shows the engine running" on_screen "^• engine +running"
  check "the line is in ~/$rc" grep -q "init $shell" "$home/$rc"

  say "Use"
  run_line "exec $shell"
  sleep 2
  run_line "cd ~/project; clear"
  sleep 1
  tmux -L "$socket" send-keys -t main -l "git ch"
  wait_for "checkout +Switch branches"
  check "the inline list shows git subcommands" on_screen "cherry-pick"
  type_keys C-u
  sleep 0.5
  tmux -L "$socket" send-keys -t main -l "make "
  wait_for "test +make target"
  echo "✓ the inline list shows Makefile targets"
  type_keys C-u
  sleep 0.5
  run_line "clear; figxit doctor"
  wait_for "this terminal +loaded"
  check "the doctor sees this shell" on_screen "running · 1 shell"

  say "Update"
  local current newer
  current=$(cat "$srv/version")
  newer=$(next_version "$current")
  echo "$newer" >"$srv/version"
  run_line "clear; figxit update"
  wait_for "• Install +~/.local/lib/figxit" 60
  check "figxit update offers and installs the newer version" on_screen "v$current → v$newer"
  wait_for "c see what changed" 30
  rm -f "$home/.local/state/figxit/changelog-seen"
  type_keys c
  sleep 2
  check "c shows the changelog after an update" test -s "$home/.local/state/figxit/changelog-seen"
  sleep 2
  tmux -L "$socket" send-keys -t main -l "make "
  wait_for "test +make target"
  echo "✓ the inline list opens at the first prompt after an update"
  type_keys C-u
  sleep 0.5

  say "Install over it"
  run_line "clear; $install"
  wait_for "Changes save as you make them" 60
  type_keys Escape
  wait_for "Nothing changed" 30
  check "installing over this layout needs no new terminal" bash -c "! tmux -L '$socket' capture-pane -p -S -300 -t main | grep -q 'Open a new terminal to use'"
  run_line "clear; figxit doctor"
  wait_for "this terminal +loaded"
  echo "✓ the open shell keeps working after the install"

  say "Uninstall"
  local helper=$home/.local/lib/figxit/FigxitHelper.app/Contents/MacOS/figxit-helper
  if [ -e "$helper" ]; then printf '#!/bin/sh\nexit 0\n' >"$helper"; fi
  run_line "clear; figxit uninstall"
  wait_for "left/right choose"
  type_keys Enter
  wait_for "Nothing removed"
  check "Enter alone keeps Figxit" test -e "$home/.local/bin/figxit"
  run_line "clear; figxit uninstall"
  wait_for "left/right choose"
  type_keys Left
  type_keys Enter
  wait_for "^ *Open a new terminal" 30
  check "uninstall keeps the history" test -f "$home/.local/state/figxit/history.db"
  check "uninstall removes the install folder" missing "$home/.local/lib/figxit"
  check "uninstall removes the figxit link" missing "$home/.local/bin/figxit"
  check "uninstall leaves no stopped marker" missing "$home/.local/state/figxit/stopped"
  check "uninstall removes the line from ~/$rc" bash -c "! grep -q figxit '$home/$rc'"

  say "Install again"
  run_line "exec $shell"
  sleep 2
  run_line "clear; $install"
  wait_for "left/right choose" 60
  type_keys Escape
  wait_for "No shell loads Figxit yet. Run .* setup to add it." 20
  echo "✓ leaving setup says how to come back"
  run_line "clear; ~/.local/bin/figxit doctor"
  wait_for "this terminal"
  check "the engine starts after installing again" on_screen "^• engine +running"
}

case "$mode" in
  mac)
    say "Building the macOS release, signed ad hoc"
    log=$(mktemp)
    (SIGN_ID=- scripts/build.sh && SIGN_ID=- scripts/mac.sh) >"$log" 2>&1 || {
      tail -30 "$log"
      exit 1
    }
    rm -f "$log"
    flow "$PWD/dist/mac-release" zsh .zshrc
    ;;
  linux)
    docker=${DOCKER:-docker}
    case $(uname -m) in
      arm64 | aarch64) arch=arm64 ;;
      *) arch=amd64 ;;
    esac
    say "Building the Linux release for $arch"
    ARCHS=$arch DOCKER=$docker scripts/linux.sh >/dev/null
    image=figxit-outside:$arch
    "$docker" build -q --platform "linux/$arch" -t "$image" - >/dev/null <<'EOF'
FROM ubuntu:26.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      bash ca-certificates curl git make procps python3 tmux \
    && rm -rf /var/lib/apt/lists/*
EOF
    "$docker" run --rm --platform "linux/$arch" -v "$PWD:/src:ro" "$image" bash /src/scripts/outside.sh --inside
    ;;
  inside)
    flow /src/dist/linux-release bash .bashrc
    ;;
esac
