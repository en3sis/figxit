# Changelog

## 2.0.0

- In zsh and bash the list can open under the prompt, drawn by the shell. It works over SSH, in tmux and on the Linux console. Choose it or IDE-style in `figxit setup`.
- `figxit setup` is one settings screen with a live preview: shells, look, icons, keys, files and history.
- The `figxit` command does everything: install, update, uninstall and every setting. The Mac app has no window, menu bar icon or updater of its own.
- Updates arrive through `figxit update`. With `updates = auto` they install in the background on macOS and Linux.
- Figxit keeps its own history of the commands you run and ranks suggestions by it, per folder and repository. Earlier history from zsh, bash, fish and atuin is imported once. See `figxit history`.
- Change the list keys with the `keys-*` settings. Vi mode in zsh, bash and fish gets the list too.
- `files-first` and `folders-first` set the order of files and folders per command.
- Icons follow an installed Nerd Font. Colors follow the theme, including Omarchy themes and your terminal's own colors.
- Linux: the inline list installs and runs without the IDE-style helper. IDE-style works on KDE Plasma, GNOME and Hyprland on Wayland.
- `figxit doctor` names each problem and the command that fixes it.
- `figxit changelog` shows what changed in each version.
