# History

Figxit keeps its own record of the commands you run and ranks suggestions from it. It needs no other tool. atuin, if you have it, is only read once, as an import source.

## What is recorded

One row per command you run in a shell that loads Figxit:

| Field | Where it comes from |
|---|---|
| command line | the text as you ran it: zsh `preexec`, bash on Enter, fish `fish_preexec` |
| cwd | the folder the command started in |
| repo | the git repository root of that folder, found by the engine |
| exit status | at the next prompt: zsh `precmd`, bash `PROMPT_COMMAND`, fish `fish_postexec`. `-1` when unknown |
| time | when the command started, by the engine's clock |
| duration | from start to the exit status, by the engine's clock |
| shell | zsh, bash or fish |
| session | the shell's pid |
| host | the machine's host name |

The shell sends two lines on the socket it already holds, and waits for neither:

- `G` when a command starts: cwd, then the command line;
- `D` at the next prompt: the exit status.

The engine updates its in-memory index at once and writes to disk in a batch a moment later, so recording never slows a prompt.

## Where it is stored

One SQLite file, `~/.local/state/figxit/history.db`, mode 0600, in WAL mode. `FIGXIT_HISTORY_DB` overrides the path.

`figxit uninstall` keeps it, like the config. `figxit uninstall --purge` deletes it.

## Limits

- At most 200,000 rows. When the file grows past that, the oldest rows are deleted.
- A command line over 4,096 bytes is not stored.
- Only the first 8 words of each command, and words up to 200 characters, go into the ranking index.

## What is never stored

The whole line is dropped, not redacted, when:

- it starts with a space, as with `HISTCONTROL=ignorespace`;
- it looks like it holds a secret:
  - a known token shape: `ghp_`, `github_pat_`, `glpat-`, `sk-`, `xox?-`, `AKIA`, a JWT;
  - an assignment or `export` of a name like `*KEY*`, `*TOKEN*`, `*SECRET*`, `*PASS*`, `*AUTH*`, `*CREDENTIAL*`;
  - a password on the command line: `--password=x`, `--token x`, `-p` for mysql and similar, `sshpass -p`, `curl -u user:pass`, an `Authorization:` header, a URL with `user:pass@`;
- it matches the `history-ignore` setting: patterns separated by commas, where `*` matches anything a pattern without `*` matches any line containing it, `git *` also matches `git` alone, and a pattern in double quotes matches only that exact line, for example `history-ignore = vault *, pass *`.

The same rules apply to imported lines.

## Ranking

Suggestions ask the index one question: after these words, typed in this folder, which word comes next, and how strongly. `git ` asks for what follows `git`, `ssh ` for hosts, `kubectl config use-context ` for contexts. Every argument position remembers its own values, so the host you use most with `ssh` and the context you use most with `kubectl` rank first.

Each past run adds to the score of the word it used. A run counts:

- **recency:** `0.05 + 0.95 × 2^(-age / 30 days)`. A run from today counts 1, one from 30 days ago about 0.5, an old one never less than 0.05. Frequency and recency together make the frecency;
- **folder:** ×11 when it ran in the current folder, ×3 when it ran in the same git repository, else ×1;
- **exit status:** ×1 for success, unknown or stopped with Ctrl-C (130), ×0.6 for a failure. A run that exited 127 (command not found) does not count at all, so typos never rank.

A command name only shows from history after two runs, and only if it is still a command, alias or function in that shell. A path from history only shows in the folder it was typed in.

The index is built from the file when the engine starts, and every run updates it. A row's score is stored with its time folded in, so a query never walks the rows: it reads one node of a word tree and sums at most a few hundred numbers. The target is under 2 ms for a query with 100,000 rows.

When `figxit history forget` or `clear` changes the file from another process, the engine sees it at the next prompt and rebuilds the index.

## Import

The first time the engine starts with an empty store, or when `figxit setup` runs, Figxit imports once:

- atuin's database, read-only, with its folders, exit codes and durations;
- if there is no atuin database: `$HISTFILE`, `~/.zsh_history`, `~/.bash_history` and fish history.

After that Figxit records by itself. `figxit history import` runs the import again and skips rows it already has.

## Settings and commands

| Key | Values (default first) | Meaning |
|---|---|---|
| `history` | `on`, `off` | Record the commands you run. `off` keeps what is stored and still ranks from it |
| `history-ignore` | patterns, comma separated | Lines that are never stored |

- `figxit history`: the history screen, below. In a pipe it prints the same as `list`.
- `figxit history list [n]`: the last n commands, one row per command, 20 by default, with its runs, failures, average time, last run and last folder.
- `figxit history search <text>`: the same rows for commands with all the words, 50 at most.
- `figxit history forget <pattern>`: delete every stored command that matches the pattern, written as in `history-ignore`.
- `figxit history ignore <pattern>`: add the pattern to `history-ignore` and delete what it matches.
- `figxit history import`: import again from atuin or the shell history files.
- `figxit history stats`: rows, size, the most used commands and folders.
- `figxit history clear`: delete every stored command. Asks first, or takes `--yes`.

### The history screen

One row per command, newest first, with the same columns as `list`. Narrow terminals drop the folder, then the numbers.

- Typing filters the rows. Commands with the words side by side come first.
- Tab changes the view: Recent, Most run, This folder, Failed. A command stopped with Ctrl-C is not a failure.
- Enter opens a command: its runs, average time, most used folders and last 5 runs. From there: Delete, Never record this command (adds it in quotes to `history-ignore`) and Never record the program (adds `git *`). Each says how many runs it deletes and needs Enter twice.

`figxit status` shows the store, its row count and its size.
