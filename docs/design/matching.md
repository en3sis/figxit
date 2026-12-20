# Matching

Which rows the list shows for what you typed, and in what order. The inline list and IDE-style use the same rows.

## Match classes

A row matches the typed word in one of four classes, best first:

1. **Prefix, same case.** `ca` matches `cargo`.
2. **Prefix, other case.** `ca` matches `Cargo.toml`.
3. **Word or substring.** `watch` matches `cargo-watch` at a word start (after `-`, `_`, `.`, `/` or a space), then `arg` matches `cargo` anywhere.
4. **Fuzzy.** The letters appear in order: `cg` matches `cargo`.

The list shows only the best class that has rows. A prefix match hides every word, substring and fuzzy match, and fuzzy matches show only when nothing else does. Classes never mix in one list.

The command name, the first word on the line, matches by prefix only.

## Ranking in a class

1. Rows you ran more often, and more recently, come first. Rows from history in this folder or repository count most.
2. For command names, the shorter name. Subcommands, options and values keep the order of their spec.
3. Then alphabetical order.

Files and folders are in name order, with files before folders. Folders are for moving to another folder, so the files you can open come first.

A folder shows once, as its name with a slash. A folder name from history and the same folder from the listing are one row, ranked by its history.

## Commands from history

A first word from history is a command suggestion only when it runs in this shell: a program on the shell's PATH, an alias, a builtin or a function. A typo such as `cago` never shows. Until the shell has reported its commands, history words are not checked.

## A complete command

When the typed word is a command that Figxit knows, the list stays open and shows, in order:

1. Other commands that start with the word, by the rules above. `cargo` lists `cargo-watch`.
2. What comes after the command, as if a space were typed: its subcommands, then its arguments or files. `cat` lists the folder's files, `git` lists its subcommands. Options show only after a dash.

Accepting a row from the second group inserts the space and the row. Typing the space keeps those rows in the same order.

No row is selected, so the typed line runs as it is:

- Enter runs the line.
- Tab adds a space.
- Down selects the first row.

There is no "run as typed" row.

## Which row is selected

Enter never runs something you didn't type or pick:

- **The current word is empty** (after a space, or a complete command): no row is selected. Enter runs the line as typed and Down selects the first row. After a space Tab inserts the first row; on a complete command Tab adds the space.
- **At least one letter of the word is typed:** the best match is selected, so `cargo a` then Enter inserts `add`.
- **Production rows:** a selected production row inserts on Enter and never runs.

## When no list shows

- Nothing is typed.
- No row matches.
- The only row is the typed word itself.
