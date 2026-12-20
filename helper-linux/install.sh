#!/bin/bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd -P)
out=$root/dist/linux/Figxit.app
dest=${FIGXIT_PREFIX:-$HOME/.local/lib/figxit}/Figxit.app
PATH="$HOME/.bun/bin:$PATH"

helper_packages() {
  local id=
  [ -r /etc/os-release ] && id=$(. /etc/os-release && echo " ${ID:-} ${ID_LIKE:-} ")
  case $id in
    *" arch "*) echo "sudo pacman -S --needed cmake gcc make qt6-base qt6-svg qt6-wayland layer-shell-qt" ;;
    *" fedora "*) echo "sudo dnf install cmake gcc-c++ qt6-qtbase-devel qt6-qtsvg-devel layer-shell-qt-devel" ;;
    *" debian "* | *" ubuntu "*) echo "sudo apt install cmake g++ qt6-base-dev qt6-svg-dev liblayershellqtinterface-dev" ;;
    *) echo "install CMake, a C++20 compiler, Qt 6.5 or later with Qt SVG, and LayerShellQt 6.6 or later" ;;
  esac
}

build_helper() {
  local build=$root/helper-linux/build-release
  command -v cmake >/dev/null && cmake -S "$root/helper-linux" -B "$build" -DCMAKE_BUILD_TYPE=Release >/dev/null 2>&1 &&
    cmake --build "$build" --target figxit-helper >/dev/null && cp "$build/figxit-helper" "$out/Contents/MacOS/figxit-helper"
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
  mkdir -p "$out/Contents/MacOS" "$out/Contents/Resources"
  if ! build_helper; then
    if [ -n "$required" ]; then
      echo "install.sh: the helper did not build. $(helper_packages)" >&2
      exit 1
    fi
    echo "Figxit installs without IDE-style: its helper needs packages this system does not have."
    echo "For IDE-style, run: $(helper_packages)"
    echo "Then run helper-linux/install.sh again."
  fi
  (cd "$root/engine" && bun build --compile src/main.ts --outfile "$out/Contents/MacOS/figxit-engine" >/dev/null)
  rsync -a --delete "$root/engine/node_modules/@withfig/autocomplete/build/" "$out/Contents/Resources/specs/"
  rsync -a --delete --include='*/' --include='*.zsh' --include='*.bash' --include='*.fish' --exclude='*' \
    "$root/shell/" "$out/Contents/Resources/shell/"
  rsync -a --delete "$root/helper/Resources/icons/" "$out/Contents/Resources/icons/"
  rsync -a "$root/helper-linux/icons/" "$out/Contents/Resources/icons/"
  rsync -a --delete "$root/helper-linux/gnome/" "$out/Contents/Resources/gnome/"
  cp "$root/helper-linux/install.sh" "$out/Contents/Resources/install.sh"
  echo "built $out"
}

stop() {
  local engine=$dest/Contents/MacOS/figxit-engine
  if [ -x "$engine" ]; then "$engine" stop >/dev/null 2>&1 || true; fi
  pkill -x figxit-helper 2>/dev/null || true
  pkill -f '/figxit-engine daemon$' 2>/dev/null || true
}

install() {
  mkdir -p "$(dirname "$dest")"
  rm -rf "$dest.new"
  cp -a "$out" "$dest.new"
  local running=
  if pgrep -x figxit-helper >/dev/null; then running=1; fi
  stop
  rm -rf "$dest"
  mv "$dest.new" "$dest"
  echo "installed $dest"
  if [ -n "$running" ]; then "$dest/Contents/MacOS/figxit-engine" start; fi
  add_gnome_extension
  add_to_bashrc
}

extension=figxit@figxit.com
extensions=${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions

add_gnome_extension() {
  command -v gnome-shell >/dev/null || return 0
  local source=$dest/Contents/Resources/gnome/$extension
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
  echo "removed $extensions/$extension"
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

add_to_bashrc() {
  local rc=$HOME/.bashrc
  local engine="$dest/Contents/MacOS/figxit-engine"
  local line="[ -x '$engine' ] && eval \"\$('$engine' init bash)\""
  if grep -qsF "$line" "$rc"; then
    echo "~/.bashrc already loads Figxit. Open a new terminal to use the new version."
    return
  fi
  local answer=n
  if [ -t 0 ]; then
    read -r -p "Add the line that loads Figxit to ~/.bashrc? [Y/n] " answer
    answer=${answer:-y}
  fi
  case $answer in
    [Yy]*)
      printf '\n# Figxit\n%s\n' "$line" >>"$rc"
      echo "Added to ~/.bashrc. Open a new terminal to use Figxit."
      ;;
    *)
      echo
      echo "Add this line to ~/.bashrc, then open a new terminal:"
      echo
      echo "  $line"
      ;;
  esac
  case ${SHELL##*/} in
    zsh) echo "For zsh, add this line to ~/.zshrc: eval \"\$('$engine' init zsh)\"" ;;
    fish) echo "For fish, add this line to ~/.config/fish/config.fish: '$engine' init fish | source" ;;
  esac
}

uninstall() {
  stop
  rm -rf "$dest"
  echo "removed $dest"
  remove_gnome_extension
  autostart="${XDG_CONFIG_HOME:-$HOME/.config}/autostart/figxit.desktop"
  if [ -f "$autostart" ]; then
    rm -f "$autostart"
    echo "removed $autostart"
  fi
  echo "The line with figxit-engine in ~/.bashrc does nothing now. Remove it when you like."
}

case "${1:-}" in
  "")
    build
    install
    ;;
  --build) build required ;;
  --app)
    out=$(cd "${2:?Usage: install.sh --app path/to/Figxit.app}" && pwd -P)
    install
    ;;
  --uninstall) uninstall ;;
  *)
    echo "Usage: install.sh [--build | --app Figxit.app | --uninstall]" >&2
    exit 1
    ;;
esac
