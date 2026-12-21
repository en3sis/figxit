# Changelog

## 2.0.0

- Figxit runs on Linux. Install it with `curl -fsSL https://github.com/en3sis/figxit/releases/latest/download/get.sh | sh`. Updates come through `figxit update`, the same as on macOS.
- Two list styles, on macOS and Linux. Pick one in `figxit setup`, or switch any time with `figxit config set ui inline` or `ide`.
- Inline, new: the list opens under the prompt, drawn by the shell. It needs no app, no permission and no display, so it works over SSH, in tmux, in any terminal and on the Linux console. zsh and bash for now; fish keeps IDE-style.
- IDE-style: the floating list at the cursor, as in earlier versions. On Linux it works on KDE Plasma 6.6 or later, GNOME 50 and Hyprland, on Wayland. If packages are missing, Figxit names them and the command that installs them.
- Inline is the default for new installs. If you used the earlier Mac app you keep IDE-style, and your settings move over on their own.
- One `figxit` command installs, updates, uninstalls and changes every setting, on both systems. The Mac app has no window, menu bar icon or updater of its own: it only draws the IDE-style list.
- `figxit setup` is one settings screen with a live preview: shells, list style, look, icons, keys, files and history.
- `figxit update` installs new versions. With `updates = auto` they install in the background. New versions show in the list footer.
- Figxit keeps its own history of the commands you run and ranks suggestions by it, per folder and repository. Earlier history from zsh, bash, fish and atuin is imported once. See `figxit history`; `history-ignore` keeps lines out.
- Change the list keys with the `keys-*` settings. Vi mode gets the list too.
- `files-first` and `folders-first` set the order of files and folders per command.
- Icons follow an installed Nerd Font, with a plain set for basic terminals. Colors follow the theme: en3sis, your Omarchy theme, or your terminal's own colors.
- `figxit doctor` names each problem and the command that fixes it. `figxit uninstall` removes everything and keeps your config unless you add `--purge`.
- `figxit changelog` shows what changed since the version you last saw.
