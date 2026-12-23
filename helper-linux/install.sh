#!/bin/bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd -P)
out=$root/dist/linux/figxit
PATH="$HOME/.bun/bin:$PATH"

helper_packages() {
  local id=
  [ -r /etc/os-release ] && id=$(. /etc/os-release && echo " ${ID:-} ${ID_LIKE:-} ")
  case $id in
    *" arch "*) echo "Run sudo pacman -S --needed cmake gcc make qt6-base qt6-svg qt6-wayland layer-shell-qt" ;;
    *" fedora "*) echo "Run sudo dnf install cmake gcc-c++ qt6-qtbase-devel qt6-qtsvg-devel layer-shell-qt-devel" ;;
    *" debian "* | *" ubuntu "*) echo "Run sudo apt install cmake g++ qt6-base-dev qt6-svg-dev liblayershellqtinterface-dev" ;;
    *) echo "Install CMake, a C++20 compiler, Qt 6.5 or later with Qt SVG, and LayerShellQt 6.6 or later" ;;
  esac
}

build_helper() {
  local build=$root/helper-linux/build-release
  command -v cmake >/dev/null && cmake -S "$root/helper-linux" -B "$build" -DCMAKE_BUILD_TYPE=Release >/dev/null 2>&1 &&
    cmake --build "$build" --target figxit-helper >/dev/null && cp "$build/figxit-helper" "$out/bin/figxit-helper"
}

build() {
  local required=${1:-}
  local tool missing=()
  for tool in bun rsync; do
    command -v "$tool" >/dev/null || missing+=("$tool")
  done
  if [ ${#missing[@]} -gt 0 ]; then
    echo "install.sh: install ${missing[*]} first, see helper-linux/README.md" >&2
    exit 1
  fi
  (cd "$root/engine" && bun install --frozen-lockfile >/dev/null)
  rm -rf "$out"
  mkdir -p "$out/bin" "$out/share"
  if ! build_helper; then
    if [ -n "$required" ]; then
      echo "install.sh: the helper did not build. $(helper_packages)." >&2
      exit 1
    fi
    local note="IDE-style needs packages this system does not have. $(helper_packages), then run helper-linux/install.sh again."
    echo "$note" >"$out/share/helper-missing"
    echo "Figxit installs without IDE-style. $note"
  fi
  (cd "$root/engine" && bun build --compile src/main.ts --outfile "$out/bin/figxit-engine" >/dev/null)
  rsync -a --delete "$root/engine/node_modules/@withfig/autocomplete/build/" "$out/share/specs/"
  rsync -a --delete --include='*/' --include='*.zsh' --include='*.bash' --include='*.fish' --exclude='*' \
    "$root/shell/" "$out/share/shell/"
  rsync -a --delete "$root/helper/Resources/icons/" "$out/share/icons/"
  rsync -a "$root/helper-linux/icons/" "$out/share/icons/"
  rsync -a --delete "$root/helper-linux/gnome/" "$out/share/gnome/"
  cp "$root/install/install.sh" "$out/share/install.sh"
  if [ -n "${FIGXIT_SPECS_FILE:-}" ]; then cp "$FIGXIT_SPECS_FILE" "$out/share/specs-registry"; fi
  echo "built ${out#$root/}"
}

case "${1:-}" in
  "")
    build
    bash "$out/share/install.sh" --from "$out"
    ;;
  --build) build required ;;
  *)
    echo "Usage: install.sh [--build]" >&2
    exit 2
    ;;
esac
