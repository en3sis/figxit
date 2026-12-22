# Matching

Which rows the list shows for what you typed, and in what order. The inline list and IDE-style use the same rows, in the same groups: rows without a group first, then each group under its header, in the order of its first row. IDE-style draws a header as a muted label and a hairline.

## Match classes

A row matches the typed word in one of four classes, best first:

1. **Prefix, same case.** `ca` matches `cargo`.
2. **Prefix, other case.** `ca` matches `Cargo.toml`.
3. **Word or substring.** `watch` matches `cargo-watch` at a word start (after `-`, `_`, `.`, `/` or a space), then `arg` matches `cargo` anywhere.
4. **Fuzzy.** The letters appear in order: `cg` matches `cargo`.

The list shows only the best class that has rows. A prefix match hides every word, substring and fuzzy match, and fuzzy matches show only when nothing else does. Classes never mix in one list.

The command name, the first word on the line, matches by prefix only.

Options with one dash match by exact case: `git -c` never shows `-C`, since they do different things.

## Ranking in a class

1. Rows you ran more often, and more recently, come first. Rows from history in this folder or repository count most.
2. For command names, the shorter name. Subcommands, options and values keep the order of their spec.
3. Then alphabetical order.

Folders come before files, each in name order.

Where a command reads or edits a file, files come first in each match class, before folders and before other rows from history: `cat `, `less `, `vim ` show `AGENTS.md`, `LICENSE`, then `docs/`, `engine/`. The spec says which: an argument that takes only files (`filepaths`), with no subcommands or other values, puts files first. One that takes files and folders, like `cp`, `mv`, `rm` and `ls`, keeps folders first, and one that takes folders only, like `cd` and `mkdir`, lists only folders.

The config changes this per command: `figxit config set files-first exa,black` puts files first for `exa` and `black`, and `figxit config set folders-first vim` keeps folders first for `vim`. A command in both lists keeps folders first. The order changes only where the command lists files.

A folder shows once, as its name with a slash. A folder name from history and the same folder from the listing are one row, ranked by its history.

## History

History only orders rows: what you ran more often, and more recently, comes first. It never changes a row's icon or description, and it never adds a row where a command lists its subcommands: `figxit ` lists only figxit's subcommands, and a typo such as `figxit etup` from history never shows. The same holds for an argument with a fixed set of values: `figxit config set ui ` lists only `inline` and `ide`. Where a command's spec takes values from history, like `ssh ` hosts, values you used before show among the others, with the command's icon, or for a host the host icon, its `SSH host` description and the production check, whichever folder you used them in. One used in this folder or repository ranks first. A path from history still shows only in the folder it was typed in.

## Command names

The first word lists every command that runs in this shell and has a spec, whether or not you ran it before: on a new machine, `mak` shows `make`. Commands you ran come first.

A first word from history is a command suggestion only when it runs in this shell: a program on the shell's PATH, an alias, a builtin or a function. A typo such as `cago` never shows. Until the shell has reported its commands, history words are not checked.

## Omarchy's programs

A first word that starts with `omarchy-` lists the installed `omarchy-*` programs, besides those from history. The ones Omarchy hides from `omarchy commands` don't show, but complete their options and values once typed.

## A complete command

When the word under the cursor is a command that runs in this shell and Figxit knows it, the list opens with a `Run` row for the typed line, selected. Enter runs the line.

- A command with subcommands lists them after the `Run` row: `cargo` shows `Run`, then `add`, `build`, `new`. Options, files and folders show only after the space.
- A command without subcommands lists the other commands that start with the word: `ls` shows `Run`, then `lsof`.
- A command Figxit has no spec for, an alias or a shell keyword gets a `Run` row when longer names follow: `ss` shows `Run`, then `ssh`. Enter runs what you typed.
- A word that only has a spec and does not run in this shell gets no `Run` row and no subcommands. `cl` (Commerce Layer, not installed) lists only `claude`, `cloudflared`, `clear`.

A complete file or folder name after a command also gets a `Run` row first when longer names start the same: `view docs` shows `Run`, then `docs-old/`, `docs/`.

A target or script typed in full that belongs to a group (a Makefile `##@` section, a spec category) keeps its row in that group under the `Run` row: `make site` shows `Run`, then the SITE header with `site` and `site-build`. A word without a group has only the `Run` row.

## Which row is selected

- The `Run` row, when there is one.
- After a space, the row history marks as likely.
- Once a letter of the word is typed, the best match.
- Down and Up move the selection. Tab inserts the selected row, Enter inserts it and runs the line. The `keys-*` settings change which keys do this.
- A selected production row inserts on Enter and never runs. When the typed word is a production target in full, its `Run` row is red too, and Enter closes the list without running the line.

## A command that is not installed

After the space, a command with a spec that does not run in this shell still lists its subcommands and options, with the note `<command> isn't installed. Options come from its spec.` On the command word there is no note.

## When no list shows

- Nothing is typed.
- No row matches.
- The only row is the typed word itself.
