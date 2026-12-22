# Changelog

## 2.0.0

- Figxit runs on Linux. On macOS and Linux it installs the same way, with `curl -fsSL https://github.com/en3sis/figxit/releases/latest/download/get.sh | sh`, into `~/.local/lib/figxit`, and `figxit update` installs new versions.
- Two list styles, on macOS and Linux. Pick one in `figxit config`, or switch any time with `figxit config set ui inline` or `ide`.
- Inline, new: the list opens under the prompt, drawn by the shell. It needs no app, no permission and no display, so it works over SSH, in tmux, in any terminal and on the Linux console. zsh and bash for now; fish keeps IDE-style.
- The inline list has two designs, Plain and Card (a frame around the list), and three icon sets: Nerd, Symbols and None. Pick them under Look in `figxit config`.
- The list grows with the terminal, up to half its height, in both styles. Set a fixed height under Look, or with `figxit config set rows 10`.
- IDE-style: the floating list at the cursor, as in earlier versions. On Linux it works on KDE Plasma 6.6 or later, GNOME 50 and Hyprland, on Wayland. If packages are missing, Figxit names them and the command that installs them, and `figxit update` then adds IDE-style.
- Inline is the default for new installs. If you used the earlier Mac app you keep IDE-style, and your settings move over on their own.
- One `figxit` command installs, updates, uninstalls and changes every setting, on both systems. On macOS, IDE-style uses a small helper inside `~/.local/lib/figxit`, with no window, menu bar icon or updater of its own.
- Figxit.app in Applications goes away: its last update installs Figxit into `~/.local/lib/figxit`, points your shell lines at it, and moves Figxit.app to the Trash.
- On macOS 26 and later, the IDE-style list follows the Liquid Glass slider in System Settings, in every popup theme.
- IDE-style shows Makefile and script sections as headers, like the inline list.
- `figxit config` is one settings screen with a live preview: shells, list style, look, icons, keys, files and history. `figxit config set` still changes one setting.
- Homebrew has one `figxit` package for macOS and Linux: `brew install en3sis/tap/figxit`, then `figxit setup`. It replaces the cask, and `brew upgrade figxit` updates it.
- `figxit update` installs new versions. With `updates = auto` they install in the background. New versions show in the list footer. Open zsh and bash shells load a new version at their next prompt.
- Figxit keeps its own history of the commands you run and ranks suggestions by it, per folder and repository. Earlier history from zsh, bash, fish and atuin is imported once. `history-ignore` keeps lines out.
- `figxit history` opens a screen with one row per command: runs, failures, time, last run and folder. Search it, delete a command, or never record it again.
- Change the list keys with the `keys-*` settings. Vi mode gets the list too.
- On Omarchy, `omarchy` and every `omarchy-*` command complete their subcommands, options and values, read from the Omarchy you have installed. Themes, fonts, packages and the like list what is there.
- `figxit config set` works when the config file has the same key twice.
- `files-first` and `folders-first` set the order of files and folders per command.
- Subcommands show an icon for what they do, such as add, pull, log or commit, instead of the same icon on every row. Other commands get a prompt sign, other scripts and make targets a scroll.
- Descriptions that only said `folder`, `file` or `subcommand` are gone.
- Descriptions line up in a column that stays still while you scroll, in both styles. A name too long for its column is cut, and shows in full on the selected row.
- IDE-style marks the letters you typed, shows your position when there are more rows, and shortens long names instead of cutting them off.
- On Linux, IDE-style follows `popup-theme` and `compact` from `figxit config`.
- After `brew upgrade figxit` with IDE-style on, Figxit starts again on its own.
- On Linux, an IDE-style list that fits neither above nor below the line keeps its top on the screen.
- On Linux, the IDE-style list stays open when its window moves to another screen, and closes when the engine stops.
- On Linux, IDE-style has a soft shadow and fades in, and on GNOME it uses GNOME's colors and accent.
- Icons follow an installed Nerd Font, with a plain set for basic terminals. Colors follow the theme: en3sis, your Omarchy theme, or your terminal's own colors.
- One-letter options match by exact case, so Enter on `git -c` or `cp -r` no longer swaps in `-C` or `-R`.
- In Ghostty with window padding, the first IDE-style list no longer covers the line you type.
- In a full screen terminal with the Dock on the left, the IDE-style list opens at the cursor.
- `figxit status` shows what is running and in use, and names each problem and the command that fixes it. `figxit uninstall` removes everything and keeps your config unless you add `--purge`.
- `figxit changelog` shows what changed since the version you last saw.
- `figxit init` typed on its own opens `figxit setup`.
