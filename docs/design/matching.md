# Matching

Which rows the list shows, and in what order. The inline list and IDE-style show the same rows.

Rows without a group come first. Then each group follows under its title, in the order of its first row. IDE-style draws the title as a muted label with a thin line.

## What counts as a match

From best to worst:

1. Starts with what you typed, same case: `ca` finds `cargo`.
2. Starts with it, other case: `ca` finds `Cargo.toml`.
3. Contains it. The start of a word (after `-`, `_`, `.`, `/` or a space) beats the middle of one: `watch` finds `cargo-watch`, `arg` finds `cargo`.
4. Has the letters in order: `cg` finds `cargo`.

The list shows only the best kind it finds and never mixes them.

The first word on the line, the command name, must start with what you typed. Options with one dash must match the case: `git -c` never shows `-C`, which does something else.

Subcommands that start with a dash, such as `cmake --build` or `networksetup -getinfo`, show after the space and also after the dash, until the line has an option.

## Order

1. What you run often and recently, most of all in this folder or repository.
2. For command names, the shorter one. Subcommands, options and values keep the order of their spec, and the ones it marks as rare come last.
3. Alphabetical.

Folders come before files, both by name. A folder that is also in your history shows once, with a slash, and ranks by that history.

Commands that open a file show files first, before folders and before other rows from history. `cat `, `less ` and `vim ` list `AGENTS.md` and `LICENSE`, then `docs/` and `engine/`. This applies when the spec takes only files (`filepaths`) and has no subcommands or other values. Commands that take both, like `cp`, `mv`, `rm` and `ls`, keep folders first. `cd` and `mkdir` list only folders.

You can change this per command where it lists files: `figxit config set files-first exa,black` or `figxit config set folders-first vim`. If a command is in both, folders come first.

## History

History changes the order of rows, never their icon or description.

It adds no rows where a command has subcommands or a fixed set of values. `figxit ` lists only its subcommands, so an old typo like `figxit etup` never shows, and `figxit config set ui ` lists only `inline` and `ide`.

Where the spec allows values from history, such as `ssh ` hosts, the ones you used in any folder show with the rest. Those from this folder or repository come first. They have the command's icon. Hosts have the host icon, the description `SSH host` and the production check.

A path from history shows only in the folder where you typed it.

## Command names

The first word lists every command that runs in this shell and has a spec, even if you never ran it: `mak` shows `make` on a new machine. Commands you ran come first.

A name from history shows only if it runs in this shell, as a program on its PATH, an alias, a builtin or a function. A typo like `cago` never shows. Until the shell has sent its list of commands, we can't check this and show names from history as they are. A complete command then counts as installed only if it's a program on the PATH.

After `omarchy-`, the list has the installed `omarchy-*` programs and those from history. Programs that Omarchy hides from `omarchy commands` don't show, but their options and values do once you type the name.

## When the command is complete

If the word is a command that runs in this shell and Figxit knows it, the first row is `Run`, already selected, when other rows follow. Enter runs the line as typed. The `Run` row has the command's own name, icon and description. It says `Run` where the description would be if it has none and the row doesn't end in `run`.

- With subcommands, they follow: `cargo` shows `Run`, `add`, `build`, `new`. Options, files and folders wait for the space.
- Without subcommands, other commands with the same start follow: `ls` shows `Run`, `lsof`.
- Aliases, shell keywords and commands without a spec get `Run` only when there are longer names: `ss` shows `Run`, `ssh`.
- An alias for a program that isn't installed gets no `Run`: if `ca` stands for a missing `agy`, `ca` lists `cat` and `cal`, with the best match selected. When Figxit can't tell what the alias starts, it keeps `Run`.
- A command that has a spec but doesn't run in this shell gets no `Run` and no subcommands. If Commerce Layer isn't installed, `cl` lists `claude`, `cloudflared` and `clear`.

A complete file or folder name also gets `Run` when longer names start the same way: `view docs` shows `Run`, `docs-old/`, `docs/`.

A complete name shows once. A target, script or subcommand in a group (a Makefile `##@` section or a spec category) stays in its group, first and selected: `make site` shows SITE with `site` and `site-build`. It also shows when it is alone, as for `make dev`. If other rows have no group, it has none either, so it stays first.

## Which row is selected

- `Run`, if it's there.
- After a space, the row your history suggests.
- Once you type a letter, the best match.

Up and Down move, Tab inserts the row, Enter inserts it and runs the line. The `keys-*` settings change the keys.

Enter on a production row inserts it and never runs it. If you typed a production target in full, its `Run` row is red and Enter only closes the list.

## Commands that aren't installed

After the space, a command with a spec still lists its subcommands and options, with a note: `<command> isn't installed. Options come from its spec.` The note doesn't show while you type the command name.

## When there is no list

- You typed nothing.
- Nothing matches.
- The only match is what you already typed: `sed`, `git status`. There are two exceptions. A production target shows its red `Run` alone, so Enter doesn't run it by accident. A name from a group shows alone.
