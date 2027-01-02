#!/bin/bash
set -euo pipefail
umask 077
mkdir -p bin share results runtime home/.config/ghostty home/.local/share/gnome-shell/extensions/capture@test
cp figxit-helper bin/
cp -r helper-linux/icons share/
cp -r helper-linux/gnome/* home/.local/share/gnome-shell/extensions/
cp scripts/geometry/extension.js home/.local/share/gnome-shell/extensions/capture@test/
echo '{"uuid":"capture@test","name":"Capture","description":"Figxit geometry test","shell-version":["50"]}' >home/.local/share/gnome-shell/extensions/capture@test/metadata.json
"$HOME/.bun/bin/bun" build --compile engine/src/main.ts --outfile bin/figxit-engine
apt download ghostty libgtk4-layer-shell0 zsh zsh-common tmux libevent-core-2.1-7t64
for package in *.deb; do dpkg-deb -x "$package" .; done

export HOME=$PWD/home XDG_RUNTIME_DIR=$PWD/runtime XDG_CURRENT_DESKTOP=GNOME XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-test
export FIGXIT_ROOT=$PWD FIGXIT_UI=ide FIGXIT_SPECS=off FIGXIT_BASE_URL=http://127.0.0.1:9
export PATH=$PWD/bin:$PWD/usr/bin:$PATH LD_LIBRARY_PATH=$PWD/usr/lib/$(uname -m)-linux-gnu GHOSTTY_RESOURCES_DIR=$PWD/usr/share/ghostty
export TERMINFO_DIRS=$PWD/usr/share/terminfo: TMUX_TMPDIR=$PWD/runtime SHELL=$PWD/usr/bin/zsh LIBGL_ALWAYS_SOFTWARE=1 GSK_RENDERER=gl
cat > "$HOME/.zshrc" <<'ZSH'
echo ready >> "$HOME/shells"
sleep 0.6
module_path=($FIGXIT_ROOT/usr/lib/*/zsh/*(/))
fpath=($FIGXIT_ROOT/usr/share/zsh/functions/*(/))
PROMPT=$'~\n> '
source $FIGXIT_ROOT/shell/zsh/figxit.zsh
print -z 'figxit '
ZSH

cleanup() {
    if [[ $? != 0 ]]; then
        tail -n 8 shell.log helper.log engine.log ghost.log 2>/dev/null || true
    fi
    tmux -L test kill-server 2>/dev/null || true
    for pid in ${terminal:-} ${engine:-} ${helper:-} ${shell:-} ${bus:-}; do kill "$pid" 2>/dev/null || true; done
}
trap cleanup EXIT
export DBUS_SESSION_BUS_ADDRESS=unix:path=$XDG_RUNTIME_DIR/bus
bus=$(dbus-daemon --session --fork --print-pid --address="$DBUS_SESSION_BUS_ADDRESS")
gsettings set org.gnome.shell enabled-extensions "['figxit@figxit.com','capture@test']"
gnome-shell --wayland --headless --virtual-monitor 1440x900 --wayland-display wayland-test --no-x11 >shell.log 2>&1 &
shell=$!
for i in {1..50}; do
    if gnome-extensions info figxit@figxit.com 2>/dev/null | grep -q ACTIVE; then break; fi
    sleep .2
done
gnome-extensions info figxit@figxit.com | grep ACTIVE
figxit-helper >helper.log 2>&1 &
helper=$!
figxit-engine daemon >engine.log 2>&1 &
engine=$!
sleep 1

capture() {
    local name=$1
    echo "Capturing $name"
    sleep 1.8
    touch "$HOME/capture"
    for i in {1..40}; do
        if [[ -s $HOME/screen.png ]]; then break; fi
        sleep .1
    done
    mv "$HOME/screen.png" "results/$name.png"
    figxit-engine status --geometry --json > "results/$name.json"
}

for name in default zero custom balanced native-split tmux; do
    if [[ -n ${terminal:-} ]]; then kill "$terminal"; wait "$terminal" || true; fi
    {
        echo "command = $SHELL -i"
        echo 'background = 282c34
foreground = ffffff
cursor-color = ffffff
font-size = 14
shell-integration = none
cursor-style-blink = false
window-decoration = false
keybind = f9=new_split:right'
        case "$name" in
            default) ;;
            zero) echo 'window-padding-x = 0
window-padding-y = 0' ;;
            *) echo 'window-padding-x = 14
window-padding-y = 30' ;;
        esac
        case "$name" in
            balanced) echo 'window-padding-balance = true' ;;
            native-split|tmux) echo 'window-width = 104
window-height = 27' ;;
        esac
    } >"$HOME/.config/ghostty/config"
    args=()
    if [[ $name == tmux ]]; then args=(-e "$PWD/usr/bin/tmux" -L test -f /dev/null new-session -s check "$SHELL -i"); fi
    : > "$HOME/shells"
    ghostty --gtk-single-instance=false "${args[@]}" >ghost.log 2>&1 &
    terminal=$!
    if [[ $name == native-split ]]; then
        sleep 3
        for i in 1 2; do
            touch "$HOME/split"
            sleep 2
            if [[ $(wc -l < "$HOME/shells") -ge 2 ]]; then break; fi
        done
    fi
    capture "$name"
done
tmux -L test set status-position top
tmux -L test split-window -h "$SHELL -i"
capture tmux-right
tmux -L test split-window -v "$SHELL -i"
capture tmux-bottom
tar czf results.tgz results
