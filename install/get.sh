#!/bin/sh
set -eu

fail() {
  echo "figxit: $*" >&2
  exit 1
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

fetch_shown() {
  if [ -t 2 ] && command -v curl >/dev/null; then
    curl -fL --progress-bar "$1" -o "$2"
  else
    fetch "$1" "$2"
  fi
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
  rm -f "$helper"
  names=$(echo "$missing" | awk '/not found/ {print $1}' | sort -u | tr '\n' ' ' | sed 's/ $//')
  install=$(packages)
  if [ -z "$names" ]; then
    note="IDE-style needs newer versions of this system's libraries. Update the system, then run figxit update."
  elif [ -n "$install" ]; then
    note="IDE-style needs packages this system does not have. Run $install, then figxit update."
  else
    note="IDE-style needs libraries this system does not have: $names. Install them, then run figxit update."
  fi
  echo "$note" >"$1/share/helper-missing"
  echo "Figxit installs without IDE-style. $note"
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
  trap 'rm -rf "$tmp"' EXIT

  echo "Downloading $name"
  fetch_shown "$base/$name" "$tmp/$name" || fail "could not download $base/$name"
  fetch "$base/SHA256SUMS" "$tmp/SHA256SUMS" || fail "could not download $base/SHA256SUMS"
  verify "$tmp" "$name" || fail "the download does not match SHA256SUMS"
  tar -xzf "$tmp/$name" -C "$tmp"
  [ -x "$tmp/figxit/bin/figxit-engine" ] || fail "$name holds no figxit/bin/figxit-engine"
  check_helper "$tmp/figxit"

  keys=$(terminal)
  if [ -z "${FIGXIT_UPDATING:-}" ] && (exec <"$keys") 2>/dev/null; then
    bash "$tmp/figxit/share/install.sh" --from "$tmp/figxit" <"$keys"
  else
    bash "$tmp/figxit/share/install.sh" --from "$tmp/figxit" </dev/null
  fi
}

main "$@"
