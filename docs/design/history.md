# History

Figxit records the commands you run and uses them to order suggestions. It needs no other tool. If you have atuin, Figxit imports its history once.

## What it records

One row for each command you run in a shell that loads Figxit:

| Field | Where it comes from |
|---|---|
| command line | the text as you ran it: zsh `preexec`, bash on Enter, fish `fish_preexec` |
| cwd | the folder the command started in |
| repo | the root of that folder's git repository, found by the engine |
| exit status | at the next prompt: zsh `precmd`, bash `PROMPT_COMMAND`, fish `fish_postexec`. `-1` when unknown |
| time | when the command started, by the engine's clock |
| duration | from start to the exit status, by the engine's clock |
| shell | zsh, bash or fish |
| session | the shell's pid |
| host | the machine's host name |

The shell sends `G` with the folder and the command when it starts, and `D` with the exit status at the next prompt. It waits for no answer. The engine updates its memory first and writes to disk a moment later, so your prompt never waits.

## Where it is stored

In one SQLite file, `~/.local/state/figxit/history.db`, mode 0600, in WAL mode. `FIGXIT_HISTORY_DB` changes the path.

`figxit uninstall` keeps the file. `figxit uninstall --purge` deletes it.

It holds up to 200,000 rows, then deletes the oldest. Commands over 4,096 bytes aren't stored. Ranking looks at the first 8 words of a command and skips words over 200 characters.

## What it never stores

Figxit drops the whole line when it:

- starts with a space, as with `HISTCONTROL=ignorespace`;
- has something that looks like a token, such as `ghp_`, `github_pat_`, `glpat-`, `sk-`, `xox?-`, `AKIA` or a JWT;
- sets or exports a name like `*KEY*`, `*TOKEN*`, `*SECRET*`, `*PASS*`, `*AUTH*` or `*CREDENTIAL*`;
- has a password or key, such as `--password=x`, `--token x`, `-p` for mysql and similar, `sshpass -p`, `curl -u user:pass`, an `Authorization:` header or a URL with `user:pass@`;
- matches your `history-ignore` setting.

`history-ignore` is a list of patterns separated by commas, for example `vault *, pass *`:

- `*` matches anything. `git *` also matches `git` alone.
- Without `*`, a pattern matches any line that contains it.
- In double quotes, it matches only that exact line.

Imported lines follow the same rules.

## Ranking

For the words you typed and the folder you are in, Figxit looks up which word came next before. After `git ` that is a subcommand, after `ssh ` a host, after `kubectl config use-context ` a context. Each position keeps its own values.

Every past run adds to a word's score. These three numbers are multiplied:

- Age: `0.05 + 0.95 × 2^(-age / 30 days)`. Today counts 1, 30 days ago about 0.5, and never less than 0.05.
- Folder: 11 in the current folder, 3 in the same git repository, 1 anywhere else.
- Exit status: 1 for success, unknown or Ctrl-C (130), 0.6 for a failure. Command not found (127) doesn't count, so typos never rank.

A command name from history shows after two runs, if it is still a command, alias or function in that shell. A path shows only in the folder where you typed it.

The engine builds the index from the file when it starts and updates it on every run. Scores are stored with their age included, so a lookup adds up a few hundred numbers at most and never reads all rows. The target is under 2 ms with 100,000 rows.

If `figxit history forget` or `clear` changes the file, the engine notices at the next prompt and rebuilds the index.

## Import

Figxit imports once, when the engine first starts with no history or when `figxit setup` runs. It reads atuin's database, with folders, exit codes and durations, and never writes to it. Without atuin it reads `$HISTFILE`, `~/.zsh_history`, `~/.bash_history` and fish history.

`figxit history import` does it again and skips rows it already has.

## Settings and commands

| Key | Values (default first) | Meaning |
|---|---|---|
| `history` | `on`, `off` | Record the commands you run. `off` keeps what is stored and still ranks from it |
| `history-ignore` | patterns, comma separated | Lines that are never stored |

| Command | What it does |
|---|---|
| `figxit history` | Opens the history screen. In a pipe, prints the same as `list` |
| `figxit history list [n]` | The last n commands, 20 by default, one row each: runs, failures, average time, last run, last folder |
| `figxit history search <text>` | The same rows for commands with all the words, 50 at most |
| `figxit history forget <pattern>` | Deletes what matches. Patterns work as in `history-ignore` |
| `figxit history ignore <pattern>` | Adds the pattern to `history-ignore` and deletes what matches |
| `figxit history import` | Imports again from atuin or the shell history files |
| `figxit history stats` | Rows, size, most used commands and folders |
| `figxit history clear` | Deletes everything. Asks first, unless you pass `--yes` |

`figxit status` shows the file, its row count and its size.

### The history screen

One row per command, newest first, with the columns of `list`. A narrow terminal drops the folder first, then the numbers.

- Type to filter. Commands with your words side by side come first.
- Tab switches between Recent, Most run, This folder and Failed. Ctrl-C doesn't count as a failure.
- Enter opens a command: its runs, average time, most used folders and last 5 runs.

An open command has three actions: Delete, Never record this command (adds it in quotes to `history-ignore`) and Never record the program (adds a pattern like `git *`). Each says how many runs it will delete and needs Enter twice.
