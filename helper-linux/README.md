# Figxit on Linux

The engine and the shell scripts run on Linux as they are. What is new is the helper that draws the list under the cursor. It is written with Qt 6 and speaks the same socket protocol as the Swift helper in `helper/`.

Linux support is early. It works on KDE Plasma, GNOME and Hyprland (including Omarchy), on Wayland.

## Where it runs

| | Status |
|---|---|
| KDE Plasma 6.6 or later, Wayland | Works. Tested on Kubuntu 26.04 (Plasma 6.6) |
| GNOME 50 and 51, Wayland | Works through a GNOME Shell extension that the installer adds. Tested in a GNOME 50.1 session on Kubuntu 26.04 |
| Hyprland 0.57, Omarchy | Works. Tested in the Try Omarchy VM (aarch64) with foot |
| Other distributions with Plasma or GNOME | Not tested yet. The release build's libraries load on Ubuntu 26.04, Fedora 44, and Arch |
| bash in Konsole, Ptyxis, and the VS Code terminal | Tested |
| zsh, fish, tmux, other terminals | Not tested yet |
| GNOME 49 and older, X11 | Not supported |
| Sway and other wlroots compositors, niri, COSMIC | Planned |

Reports from other setups help: open an issue with what you run and what `figxit status` says.

## Install

```bash
curl -fsSL https://github.com/en3sis/figxit/releases/download/preview/get.sh | sh
```

It downloads the build for your machine (x86_64 or aarch64), checks it against `SHA256SUMS`, and installs Figxit as described below. There is nothing else to install. The build carries Qt 6.10 and LayerShellQt, and uses them when the system's own are missing or older, as on GNOME. Those need glibc 2.43 or later, as in Ubuntu 26.04 and Fedora 44. With the system's own Qt 6.10 and LayerShellQt 6.6, glibc 2.34 is enough.

On GNOME, it also adds the Figxit extension to `~/.local/share/gnome-shell/extensions` and turns it on. GNOME loads a new extension only at login, so log out and back in once after the first install.

When the helper's libraries are missing, Figxit installs without IDE-style and names the command that installs their packages on Arch, Fedora, Debian and Ubuntu. Elsewhere it lists the libraries.

## Updates

`figxit update` installs the latest release. The `updates` config key sets whether Figxit says at the prompt that one is out, or installs it on its own.

## Build from source

You need [Bun](https://bun.sh), CMake, a C++20 compiler, rsync, Qt 6.5 or later (with Qt Test to run the tests), and LayerShellQt 6.6 or later, which comes with Plasma 6.6. CMake stops when LayerShellQt is missing or older. On Kubuntu:

```bash
sudo apt install cmake g++ rsync qt6-base-dev qt6-svg-dev liblayershellqtinterface-dev
```

On Arch and Omarchy:

```bash
sudo pacman -S --needed cmake gcc make rsync qt6-base qt6-svg qt6-wayland layer-shell-qt
```

Then build and install:

```bash
helper-linux/install.sh
```

It installs to `~/.local/lib/figxit` (`bin`, `lib`, `plugins` and `share`), the same layout as on macOS, links `~/.local/bin/figxit` to its engine, and opens the setup, which adds Figxit to your shells.

Open a new terminal and type a command. The first prompt starts the engine. With IDE-style on, `figxit start` also starts the helper as the systemd user service `figxit-helper`, whose log is in `journalctl --user -u figxit-helper`. `figxit stop`, `figxit start`, and `figxit status` work as on macOS.

Without CMake, Qt or LayerShellQt, `install.sh` installs Figxit without IDE-style and prints the command that adds them.

## Settings

Every setting is a `figxit config` key. The helper reads `popup-theme` and `compact` the next time the list opens.

`helper-linux/install.sh --build` only builds into `dist/linux`. `figxit uninstall` removes the figxit lines from your shell files and runs the installed `share/install.sh --uninstall`, which stops Figxit and removes it and the `~/.local/bin/figxit` link.

`make linux` builds the release archives for both architectures in Docker, into `dist/linux-release`. `bundle.sh` copies Qt, LayerShellQt, and their libraries into `lib`, and Qt's Wayland plugins into `plugins`. Libraries every desktop has, like glibc, Mesa, Wayland, and fontconfig, stay out. `launchHelper` uses the bundled ones only when `ldd` says the helper does not load with the system's.

The completions for aws, az, and gcloud are built in. The macOS app downloads them on demand, but their archives are made with the macOS tar.

### VS Code

To place the list in the terminal panel of VS Code, Figxit asks AT-SPI where the terminal's text area is. VS Code shows it only with this line in `~/.vscode/argv.json`:

```json
"force-renderer-accessibility": true
```

Also set `"editor.accessibilitySupport": "off"` in your settings, so VS Code does not switch to its screen reader mode. `figxit status` shows whether AT-SPI is on.

## How it works

- **The list** on Plasma is a layer-shell surface on the overlay layer, through LayerShellQt. It is anchored to the top left of the output and moved with its margins. It takes no keyboard focus, and clicks go through to the terminal.
- **The window**: Wayland does not tell an app where other windows are, so the helper loads a KWin script over D-Bus. The script reports the active window, its pid, its client area without decorations, and its output's scale each time one of them changes. The helper writes the script to `$XDG_RUNTIME_DIR`, never to a shared temp folder, and unloads it when it quits. When another window becomes active or the terminal's window changes size, the list closes, and the next key opens it again.
- **GNOME** has no layer-shell, and only the Shell knows where windows are. The extension in `gnome/` exports `org.figxit.Shell` on the session bus at `/org/figxit/Shell`. It sends `WindowChanged` with the focused window's frame each time it changes. The helper draws the list into an image and sends it with `Show`. The extension shows the image above all windows, in an actor that takes no input. `Version` tells the helper whether the running extension matches it: after an update that changes the extension, GNOME runs the old one until the next login, and `figxit status` says so.
- **The text area**: as on macOS without Accessibility, the shell's text area is taken to sit at the bottom of the window. That holds in Konsole with its menu bar and tab bar. For a terminal that fills only part of a window, like the one in VS Code, the helper follows keyboard focus over AT-SPI and walks up from the focused element to the first one larger than 100 by 100, as the macOS helper does. Chromium reports the web content in device pixels and the native view around it in logical pixels, so comparing the two gives the scale.
- **Hyprland** has layer-shell, so the list is the same surface as on Plasma. The window comes from Hyprland's sockets in `$XDG_RUNTIME_DIR/hypr/$HYPRLAND_INSTANCE_SIGNATURE`: `.socket2.sock` reports focus, move, workspace and monitor events, and on each one the helper asks `.socket.sock` for `j/activewindow` and `j/monitors`. Hyprland sends no event when a floating window is dragged or a window is resized, so the helper also asks when the list opens, and every 100 ms while it is open. It adds a layer rule over the socket so Hyprland does not animate the `figxit` layer (`hl.layer_rule` with the Lua config, `layerrule` with hyprlang), and adds it again after a config reload. On Omarchy, the colors come from the current theme's `colors.toml` and follow theme changes.
- **Terminals**: for foot, Alacritty, Kitty and Ghostty, the helper reads the window padding from the terminal's config file, picked by the window's app id. foot and Alacritty keep spare pixels below the grid. Kitty splits them above and below. Ghostty follows `window-padding-balance`.
- **The scale**: Qt reports 2 on an output scaled to 1.45, so the fractional scale comes from KWin.
- **The colors** come from `kdeglobals`. On GNOME they are GNOME's own, with the accent from the desktop portal. Elsewhere they are Breeze's, light or dark as the desktop portal's `color-scheme` says. The helper runs with `QT_QPA_PLATFORMTHEME=generic`: the KDE platform theme takes a second or more to load and wants a config file of its own.
- **The icons**: brand logos are the SVGs in `helper/Resources/icons`, as on macOS. In place of SF Symbols, `icons/sf` has one icon from [Phosphor](https://phosphoricons.com) (MIT, see `icons/sf/LICENSE`) for each `sf:` name the engine sends, named after it.
- **Starting**: `launchApp` in `engine/src/popup/launch.ts` runs the helper as a systemd user service. Like an app that `open` starts on macOS, it gets the session's environment and not the shell's, and Ctrl-C in that shell does not reach it. Without systemd, it runs in a session of its own from `/`.

## Other desktops

What depends on the desktop sits behind three small interfaces, picked in `src/backends.cpp`:

| Interface | KDE Plasma | Elsewhere |
|---|---|---|
| `WindowLocator` (`src/locator.h`) | KWin script | GNOME: the Shell extension. Hyprland: its IPC sockets. Sway: `swaymsg -t get_tree` |
| `PopupSurface` (`src/surface.h`) | layer-shell | GNOME: the Shell extension. Hyprland: layer-shell. layer-shell also works on wlroots compositors, niri, and COSMIC |
| `FocusTracker` (`src/focus.h`) | AT-SPI | The same on any Linux desktop |

Another desktop needs a file in `src/locator/` or `src/surface/` and a line in `src/backends.cpp`. `FIGXIT_WINDOW_BACKEND=kwin` picks a locator by name, and `none` uses none: the list then opens at a fixed place. What a terminal needs, by its app id, goes in `src/terminals.cpp`.

## Development

```bash
helper-linux/dev.sh
```

builds the helper and runs it with the engine from source, with reload, like `make dev`. Then run `source shell/bash/figxit.bash` in a new terminal. The helper writes each placement to `~/.local/state/figxit/helper.log`.

```bash
cmake -S helper-linux -B helper-linux/build
cmake --build helper-linux/build
ctest --test-dir helper-linux/build
```

`placement_test` is a port of `GeometryTests.swift`. `helper_test` runs the helper with fake desktop parts on Qt's offscreen platform, so it needs no display.

- `figxit-helper --locate` prints the active window each time KWin, GNOME or Hyprland reports it.
- `figxit-helper --snapshot items.json out.png [--light | --dark] [--scale N]` draws a list into a PNG.
- `FIGXIT_DEBUG=1` logs each placement. `FIGXIT_POPUP_AT=x,y` sets the fixed place used without a locator, 80,80 by default.

`src/placement.cpp` is a port of `Geometry.fit` and `Geometry.visibleSurface` in `helper/Sources/figxit-helper/Geometry.swift`, with one difference: the window comes from KWin's client area, without the title bar, so nothing is taken off for it (`assumedTitlebar`). Keep that in mind when porting changes to `Geometry.fit`.

## Limits

- See [Where it runs](#where-it-runs).
- Figxit starts with the first shell prompt, not at login.

## Visual popup tests in UTM

Run `make test-geometry` on macOS with Docker, `utmctl`, Python 3 and Pillow. Use a running Kubuntu 26.04 guest with the same CPU architecture as Docker, the QEMU guest agent, GNOME Shell 50, the Qt helper runtime libraries, and Bun at `~/.bun/bin/bun`. The default guest is `Kubuntu 26.04` and the login defaults to your macOS username. Override them with `UTM_VM` and `UTM_USER`.

The runner builds the checkout, downloads Ubuntu packages into a temporary directory and runs Ghostty, Zsh and tmux on a private 1440 × 900 GNOME display at 100% scale. It checks default, zero, custom and balanced padding, a native split and three tmux layouts. A test extension captures only that display. The test removes its guest workspace on exit.

Each run saves PNGs and `figxit status --geometry --json` reports in a new `dist/geometry.*` folder. The checker looks for the white block cursor, six pixels of space and the light popup border. To recheck a run without the VM, use `python3 scripts/geometry/check.py dist/geometry.EXAMPLE` with the printed folder name.
