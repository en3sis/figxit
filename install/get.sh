#!/bin/sh
set -eu

fail() {
  echo "figxit: $*" >&2
  exit 1
}

nerd_icons() {
  [ "$dot" = '•' ] && [ "$TERM" != linux ] || return 1
  case ${FIGXIT_ICONS:-} in nerd) return 0 ;; ?*) return 1 ;; esac
  case $(sed -n 's/^ *icons *= *//p' "${FIGXIT_CONFIG:-${XDG_CONFIG_HOME:-$HOME/.config}/figxit/config}" 2>/dev/null | tail -n 1) in
    nerd*) return 0 ;;
    unicode* | ascii* | none*) return 1 ;;
  esac
  names="$TERM ${TERM_PROGRAM:-} ${KITTY_WINDOW_ID:+kitty} ${WEZTERM_PANE:+wezterm} ${GHOSTTY_RESOURCES_DIR:+ghostty}"
  [ -z "${TMUX:-}" ] || names="$names $(tmux display -p '#{client_termname} #{client_termtype}' 2>/dev/null || true)"
  case $names in *[Gg]hostty* | *[Kk]itty* | *[Ww]ez[Tt]erm*) return 0 ;; esac
  [ -z "${SSH_CONNECTION:-}${SSH_TTY:-}" ] || return 1
  if [ "$(uname -s)" = Darwin ]; then
    ls "$HOME/Library/Fonts" /Library/Fonts 2>/dev/null | grep -qiE 'nerd ?font|NF[MP]?[-_. ]'
  else
    fc-list : family 2>/dev/null | grep -qi nerd
  fi
}

icon() {
  case $1 in
    Download) echo "${download_icon:-$dot}" ;;
    Check) echo "${check_icon:-$dot}" ;;
    Install) echo "${install_icon:-$dot}" ;;
    Replace) echo "${replace_icon:-$dot}" ;;
  esac
}

style() {
  drawn=
  [ -t 1 ] && [ -z "${NO_COLOR:-}" ] && [ "${TERM:-dumb}" != dumb ] || return 0
  drawn=1
  tones=${FIGXIT_TONES:-34:2:2:31}
  accent=$(printf '\033[%sm' "$(echo "$tones" | cut -d: -f1)")
  dim=$(printf '\033[%sm' "$(echo "$tones" | cut -d: -f2)")
  faint=$(printf '\033[%sm' "$(echo "$tones" | cut -d: -f3)")
  danger=$(printf '\033[%sm' "$(echo "$tones" | cut -d: -f4)")
  bold=$(printf '\033[1m')
  plain=$(printf '\033[0m')
  clear=$(printf '\r\033[J')
  bar="-" frames='| / - \' dot='*' logo='>='
  case ${LC_ALL:-${LC_CTYPE:-${LANG:-}}} in
    *[Uu][Tt][Ff]8* | *[Uu][Tt][Ff]-8*) dot='•' logo='›=' bar='━' ;;
  esac
  gap=' '
  if nerd_icons; then
    gap='  '
    download_icon=$(printf '\363\260\204\240') check_icon=$(printf '\363\260\263\210') install_icon=$(printf '\363\260\217\227') replace_icon=$(printf '\363\260\223\241')
  fi
  if [ "$bar" = '━' ] && [ "$TERM" != linux ]; then frames='⠋ ⠙ ⠹ ⠸ ⠼ ⠴ ⠦ ⠧'; fi
  columns=$( (stty size </dev/tty) 2>/dev/null | cut -d' ' -f2)
  [ "${columns:-0}" -gt 0 ] 2>/dev/null || columns=80
  meter=$((columns - 36))
  [ "$meter" -le 28 ] || meter=28
  [ "$meter" -ge 8 ] || meter=0
}

header() {
  number=$(cat "$1" 2>/dev/null || true)
  printf '\n%s\033[7m %s FIGXIT %s  %s\n\n' "$accent$bold" "$logo" "$plain" "${number:+v$number}"
}

line() {
  printf '  %s%s%s%s%s%-11s%s%s%s%s' "$1" "$2" "$plain" "$gap" "$bold" "$3" "$plain" "$dim" "$4" "$plain"
}

repeated() {
  count=$1 text=
  while [ "$count" -gt 0 ]; do
    text=$text$2
    count=$((count - 1))
  done
  printf '%s' "$text"
}

megabytes() { echo $((($1 + 524288) / 1048576)); }

progress() {
  [ -s "$1.headers" ] || return 0
  whole=$(tr -d '\r' <"$1.headers" | awk 'tolower($1) == "content-length:" { size = $2 } END { print size + 0 }')
  [ "$whole" -gt 1048576 ] || return 0
  have=$(($(wc -c <"$1" 2>/dev/null || echo 0)))
  [ "$have" -le "$whole" ] || have=$whole
  filled=$((have / 1024 * meter / (whole / 1024)))
  [ "$meter" = 0 ] || printf '%s%s%s%s%s  ' "$accent" "$(repeated "$filled" "$bar")" "$faint" "$(repeated $((meter - filled)) "$bar")" "$plain"
  printf '%s%s of %s MB%s' "$dim" "$(megabytes "$have")" "$(megabytes "$whole")" "$plain"
}

step() {
  title=$1 value=$2 watched=$3
  shift 3
  "$@" >"$tmp/log" 2>&1 &
  job=$!
  while kill -0 "$job" 2>/dev/null; do
    for frame in $frames; do
      printf '%s%s%s' "$clear" "$(line "$accent" "$frame" "$title" '')" "$([ -z "$watched" ] || progress "$watched")"
      if [ -z "$busy" ]; then printf '\n\n  ctrl-c %scancel%s\033[2A' "$dim" "$plain"; fi
      sleep 0.1
      kill -0 "$job" 2>/dev/null || break
    done
  done
  status=0
  wait "$job" || status=$?
  job=
  if [ "$status" != 0 ]; then
    printf '%s%s\n\n' "$clear" "$(line "$danger" '!' "$title" '')"
    cat "$tmp/log" >&2
    exit 1
  fi
  [ -z "$watched" ] || value="$(megabytes "$(wc -c <"$watched")") MB"
  printf '%s%s\n' "$clear" "$(line "$accent" "$(icon "$title")" "$title" "$value")"
}

cancelled() {
  if [ -n "$job" ]; then
    pkill -P "$job" 2>/dev/null || true
    kill "$job" 2>/dev/null || true
  fi
  printf '%s  Cancelled\n' "$clear"
  exit 130
}

fetch() {
  if command -v curl >/dev/null; then
    curl -fsSL "$1" -o "$2"
  elif command -v wget >/dev/null; then
    wget -qO "$2" "$1"
  else
    fail "install curl or wget first"
  fi
}

fetch_archive() {
  if [ -n "$drawn" ] && command -v curl >/dev/null; then
    curl -fsSL -D "$2.headers" "$1" -o "$2"
  elif [ -t 2 ] && command -v curl >/dev/null; then
    curl -fL --progress-bar "$1" -o "$2"
  else
    fetch "$1" "$2"
  fi || fail "could not download $1"
  fetch "$base/SHA256SUMS" "$tmp/SHA256SUMS" || fail "could not download $base/SHA256SUMS"
}

archive() {
  case $(uname -s) in
    Darwin) echo figxit-macos.tar.gz ;;
    Linux)
      case $(uname -m) in
        x86_64 | amd64) echo figxit-linux-x86_64.tar.gz ;;
        aarch64 | arm64) echo figxit-linux-aarch64.tar.gz ;;
        *) fail "there is no build for $(uname -m)" ;;
      esac
      ;;
    *) fail "Figxit runs on macOS and Linux" ;;
  esac
}

verify() {
  if command -v sha256sum >/dev/null; then
    (cd "$1" && grep "  $2\$" SHA256SUMS | sha256sum -c --quiet -)
  else
    (cd "$1" && grep "  $2\$" SHA256SUMS | shasum -a 256 -c --quiet -)
  fi
}

packages() {
  ids=
  [ -r /etc/os-release ] && ids=$(. /etc/os-release && echo " ${ID:-} ${ID_LIKE:-} ")
  case $ids in
    *" arch "*) echo "sudo pacman -S --needed libglvnd libx11 dbus fontconfig freetype2 glib2 krb5 harfbuzz libpng libproxy wayland libxkbcommon" ;;
    *" fedora "*) echo "sudo dnf install libglvnd-egl libglvnd-glx libX11 dbus-libs fontconfig freetype glib2 krb5-libs harfbuzz libpng libproxy libwayland-client libwayland-cursor libwayland-egl libxkbcommon" ;;
    *" debian "* | *" ubuntu "*) echo "sudo apt install libegl1 libglx0 libx11-6 libdbus-1-3 libfontconfig1 libfreetype6 libglib2.0-0 libgssapi-krb5-2 libharfbuzz0b libpng16-16 libproxy1v5 libwayland-client0 libwayland-cursor0 libwayland-egl1 libxkbcommon0" ;;
  esac
}

missing_packages() {
  case $1 in
    apt)
      shift
      dpkg-query -W -f='${db:Status-Abbrev}|${Package}, ${Provides}\n' 2>/dev/null | sed -n 's/^ii *|//p' | tr ',' '\n' | sed 's/^ *//; s/ .*//' >"$tmp/installed"
      for package in "$@"; do grep -qxF "$package" "$tmp/installed" || echo "$package"; done
      ;;
    pacman) shift && pacman -T "$@" ;;
    dnf)
      shift
      for package in "$@"; do rpm -q --whatprovides "$package" >/dev/null 2>&1 || echo "$package"; done
      ;;
  esac
}

wait_for_packages() {
  mv "$helper" "$1/share/figxit-helper"
  [ -n "$install" ] && [ -n "$names" ] || return 0
  set -- "$1" $(echo "$install" | sed 's/^sudo //; s/ install / /; s/ -S --needed / /')
  folder=$1 tool=$2
  shift 2
  still=$(missing_packages "$tool" "$@" || true)
  echo "$tool" ${still:-"$@"} >"$folder/share/helper-packages"
}

check_helper() {
  if [ "$(uname -s)" = Darwin ]; then
    codesign --verify --strict "$1/bin/figxit-engine" 2>/dev/null || fail "the downloaded figxit-engine is not signed"
    codesign --verify --deep --strict "$1/FigxitHelper.app" 2>/dev/null || fail "the downloaded IDE-style helper is not signed"
    return
  fi
  helper=$1/bin/figxit-helper
  [ -f "$helper" ] || return 0
  if ldd -r "$helper" 2>&1 | grep -qE "not found|undefined symbol"; then
    missing=$(LD_LIBRARY_PATH=$1/lib ldd -r "$helper" 2>&1 | grep -E "not found|undefined symbol" || true)
  else
    missing=
  fi
  [ -n "$missing" ] || return 0
  names=$(echo "$missing" | awk '/not found/ {print $1}' | sort -u | tr '\n' ' ' | sed 's/ $//')
  install=$(packages)
  wait_for_packages "$1"
  if [ -z "$names" ]; then
    note="IDE-style needs newer versions of this system's libraries. Update the system, then run figxit update."
  elif [ -n "$install" ]; then
    note="IDE-style needs packages this system does not have. Run $install, then figxit update."
  else
    note="IDE-style needs libraries this system does not have: $names. Install them, then run figxit update."
  fi
  echo "$note" >"$1/share/helper-missing"
  if [ -z "$drawn" ]; then
    echo "Figxit installs without IDE-style. $note"
  fi
}

check_archive() {
  verify "$tmp" "$name" || fail "the download does not match SHA256SUMS"
  tar -xzf "$tmp/$name" -C "$tmp"
  [ -x "$tmp/figxit/bin/figxit-engine" ] || fail "$name holds no figxit/bin/figxit-engine"
  check_helper "$tmp/figxit"
}

notes() {
  if [ -s "$tmp/log" ]; then
    echo
    sed 's/^/  /' "$tmp/log"
  fi
}

ask_replace() {
  [ "$(uname -s)" = Darwin ] && [ -z "${FIGXIT_UPDATING:-}" ] && [ "$1" != /dev/null ] || return 0
  "$tmp/figxit/bin/figxit-engine" migrate --ask <"$1" && return
  printf '  Nothing changed\n\n'
  exit 1
}

draw_install() {
  busy= job=
  trap cancelled INT TERM
  if [ -z "${FIGXIT_UPDATING:-}" ]; then
    fetch "$base/version" "$tmp/version" 2>/dev/null || true
    header "$tmp/version"
  fi
  printf '\033[?25l'
  checked=checksum
  [ "$(uname -s)" != Darwin ] || checked="signature and checksum"
  step Download '' "$tmp/$name" fetch_archive "$base/$name" "$tmp/$name"
  step Check "$checked" '' check_archive
  ask_replace "$1"
  printf '\033[?25l'
  trap '' INT
  busy=1
  place=${FIGXIT_PREFIX:-$HOME/.local/lib/figxit}
  case $place in "$HOME"/*) place="~${place#"$HOME"}" ;; esac
  export FIGXIT_STEPS=1
  step Install "$place" '' bash "$tmp/figxit/share/install.sh" --from "$tmp/figxit"
  trap - INT TERM
  printf '\033[?25h'
  if grep -q "Figxit.app to the Trash" "$tmp/log"; then
    printf '%s\n' "$(line "$accent" "$(icon Replace)" Replace 'Figxit.app, now in the Trash')"
    grep -vE "Figxit.app to the Trash|^Open a new terminal|^$" "$tmp/log" >"$tmp/log.rest" || true
    mv "$tmp/log.rest" "$tmp/log"
  fi
  notes
  [ -n "${FIGXIT_UPDATING:-}" ] || bash "$tmp/figxit/share/install.sh" --setup <"$1"
}

terminal() {
  for fd in 2 1; do
    name=$(tty <&"$fd" 2>/dev/null) || continue
    [ "$name" != /dev/tty ] && [ -r "$name" ] && echo "$name" && return
  done
  echo /dev/tty
}

main() {
  base=${FIGXIT_BASE_URL:-https://github.com/en3sis/figxit/releases/latest/download}
  command -v bash >/dev/null || fail "install bash first"
  name=$(archive)
  tmp=$(mktemp -d)
  style
  trap 'rm -rf "$tmp"; [ -z "$drawn" ] || printf "\\033[?25h"' EXIT

  keys=$(terminal)
  if [ -n "$drawn" ]; then
    (exec <"$keys") 2>/dev/null || keys=/dev/null
    draw_install "$keys"
    return
  fi
  echo "Downloading $name"
  fetch_archive "$base/$name" "$tmp/$name"
  check_archive
  if [ -z "${FIGXIT_UPDATING:-}" ] && (exec <"$keys") 2>/dev/null; then
    bash "$tmp/figxit/share/install.sh" --from "$tmp/figxit" <"$keys"
  else
    bash "$tmp/figxit/share/install.sh" --from "$tmp/figxit" </dev/null
  fi
}

main "$@"
