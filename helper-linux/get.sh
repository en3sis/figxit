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

main() {
  base=${FIGXIT_BASE_URL:-https://github.com/en3sis/figxit/releases/latest/download}
  [ "$(uname -s)" = Linux ] || fail "this script is for Linux. On macOS, download Figxit from https://figxit.com"
  case $(uname -m) in
    x86_64 | amd64) arch=x86_64 ;;
    aarch64 | arm64) arch=aarch64 ;;
    *) fail "there is no build for $(uname -m)" ;;
  esac
  command -v bash >/dev/null || fail "install bash first"
  name=figxit-linux-$arch.tar.gz
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT

  echo "Downloading $name"
  fetch "$base/$name" "$tmp/$name" || fail "could not download $base/$name"
  fetch "$base/SHA256SUMS" "$tmp/SHA256SUMS" || fail "could not download $base/SHA256SUMS"
  (cd "$tmp" && grep "  $name\$" SHA256SUMS | sha256sum -c --quiet -) || fail "the download does not match SHA256SUMS"
  tar -xzf "$tmp/$name" -C "$tmp"

  app=$tmp/Figxit.app
  helper=$app/Contents/MacOS/figxit-helper
  if ldd -r "$helper" 2>&1 | grep -qE "not found|undefined symbol"; then
    missing=$(LD_LIBRARY_PATH=$app/Contents/Frameworks ldd -r "$helper" 2>&1 | grep -E "not found|undefined symbol" || true)
  else
    missing=
  fi
  if [ -n "$missing" ]; then
    rm -f "$helper"
    note="IDE-style needs libraries this system does not have: $(echo "$missing" | awk '{print $1}' | sort -u | tr '\n' ' ' | sed 's/ $//'). Install them, then install Figxit again."
    echo "$note" >"$app/Contents/Resources/helper-missing"
    echo "Figxit installs without IDE-style. $note"
  fi

  if (exec </dev/tty) 2>/dev/null; then
    bash "$app/Contents/Resources/install.sh" --app "$app" </dev/tty
  else
    bash "$app/Contents/Resources/install.sh" --app "$app" </dev/null
  fi
}

main "$@"
