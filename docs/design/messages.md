# Messages

Every line Figxit prints follows one of five forms. Each says what is true or what to do, never why, in as few words as reads clearly. The model is the Docker and gh CLIs: `List containers`, `Logged in`, `Token expired`. Marks use only the characters every default macOS and Linux monospace font has (`docs/design/inline-list.md`, Icons), so `•` stands for done and ok, not a check mark, and a line break inside a command shows as `¶`.

## The five forms

| Form | Shape | Example |
| --- | --- | --- |
| Done | `• <what changed>` | `• Added figxit to ~/.zshrc` |
| Problem | `! <what is wrong>` then the command that fixes it | `! bash not set up   figxit config` |
| Error | `figxit <command>: <what is wrong>` on stderr, then `Run <command>` when one fixes it | `figxit config: ui must be inline or popup` |
| Status | `<name>  <value>`, with `•`, `!` or `·` (off, optional) in front in lists | `• engine   running · 2 shells · v1.0.0` |
| Description | what a command or value does, verb first, 2 to 6 words | `Opens under the prompt` |

A notice at the prompt is one line, prefixed `figxit:`, ending with the command that acts on it: `figxit: the engine crashed and restarted. Run figxit status`.

## Colors

Messages take the colors of the active theme, the same palette as the inline list, so en3sis, Omarchy themes and `theme = terminal` all apply.

| Part | Color |
| --- | --- |
| `•` | accent |
| `!` and the error's `figxit <command>:` | red |
| `·` (off) and the `·` between facts | faint |
| Names (`engine`, `Look`, a setting's label) | bold ink |
| Values (`running`, `inline`) | ink |
| A fix command (`figxit config`) | accent |
| Descriptions and paths | muted |

Nothing else is colored: no colored words inside a sentence, no green for "on". Without color (`NO_COLOR`, a pipe, a basic terminal) the symbols carry the meaning alone.

## Rules

- One fact per line. If a line needs "since", "because", "so", "only", "which" or "yet", cut the clause or split the line.
- Never repeat the label: the Icons row does not say "icons".
- A fix is a command, written bare: `figxit config`, not "run figxit config to set it up".
- Values are lowercase words or numbers. Descriptions and Done lines start with a capital. No period at the end of a single phrase.
- `·` joins facts on one line. Lines that do not fit drop facts from the end, never wrap.
- No "please", "successfully", "now", "just", "simply", "note that".
- Names are the ones the user types: `figxit status`, `ui`, `ide`. Prose and UI text say IDE-style for `ide`.

## Before and after

| Before | After |
| --- | --- |
| `--   popup helper       not running, only IDE-style needs it` | `·  popup helper   off` |
| `ok   engine             not running yet, it starts at the next prompt, or run figxit start` | `·  engine   not running   figxit start` |
| `--   bash               5.3.9 at /opt/homebrew/bin/bash, not set up, add to ~/.bash_profile: eval "$(figxit init bash)"` | `·  bash   5.3.9 · not set up   figxit config` |
| `ok   icons              ascii, chosen from the terminal and fonts, no Nerd Font found. Nerd icons need a Nerd Font. Install one with brew install --cask font-symbols-only-nerd-font, then restart the terminal.` | `•  icons   ascii · no Nerd Font found` |
| `Simple symbols, since no Nerd Font is installed` | `Symbols, no Nerd Font found` |
| `Records nothing new. What is stored still orders the list` | `Stops recording` |
| `Needed for split panes and editor terminals. Enter opens System Settings` | `Needed in split panes · enter opens Settings` |
| `! Engine not running · open a new terminal to start it` | `! engine not running` |
| `Figxit can now show the list under the prompt. Run figxit config to choose it or keep IDE-style.` | `figxit: the list can now open under the prompt. Run figxit config` |
