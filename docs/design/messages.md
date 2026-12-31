# Messages

How Figxit words what it prints. Say what is true or what to do, in as few words as stay clear, and leave out why. Docker and gh do this well: `List containers`, `Logged in`, `Token expired`.

## Five kinds of message

| Kind | Shape | Example |
| --- | --- | --- |
| Done | `• <what changed>` | `• Added figxit to ~/.zshrc` |
| Problem | `! <what is wrong>`, then the command that fixes it | `! bash not set up   figxit config` |
| Error | `figxit <command>: <what is wrong>` on stderr, then `Run <command>` if one fixes it | `figxit config: ui must be inline or ide` |
| Status | `<name>  <value>`. Lists put `•`, `!` or `·` (off, optional) in front | `• engine   running · 2 shells · v1.0.0` |
| Description | what a command or value does, verb first, 2 to 6 words | `Opens under the prompt` |

A notice at the prompt is one line. It starts with `figxit:` and ends with the command to run: `figxit: the engine crashed and restarted. Run figxit status`.

Use only symbols that every default macOS and Linux monospace font has (see Icons in `inline-list.md`). That is why done is `•` and not a check mark. A line break inside a command shows as `¶`.

## Colors

Messages use the active theme, like the inline list.

| Part | Color |
| --- | --- |
| `•` | accent |
| `!` and the error's `figxit <command>:` | red |
| `·`, for off or between facts | faint |
| Names (`engine`, `Look`, a setting's label) | bold ink |
| Values (`running`, `inline`) | ink |
| A command that fixes something (`figxit config`) | accent |
| Descriptions and paths | muted |

Color nothing else: no words inside a sentence, no green for "on". The message must also make sense without color (`NO_COLOR`, a pipe, a basic terminal).

## Steps and questions

Install, update and uninstall draw their steps. The code is `engine/src/steps.ts` and, before Figxit is there, `install/get.sh`.

```
 ›= FIGXIT   v1.0.0 → v1.1.0

  • Specs      v2026.12.26
  • Download   107 MB
  ⠹ Install

  ctrl-c cancel
```

- The badge and the version come first, then one line per step: mark, name, value. The line is redrawn in place, and a finished step stays.
- The spinner is in the accent. Without UTF-8 and on the Linux console it is `| / - \`.
- A failed step turns its mark into a red `!`, with the error under it. Output of other programs shows only then.
- A question has buttons, with the selected one filled in the accent, or in red when it deletes. When something is deleted, the button that keeps it is selected first. Keys are under the buttons, in words.
- Without color or a terminal, and in the background, steps print as Done lines and questions as `[y/N]`.

## Installing

The install is one flow with one header. A title with a line separates its parts: the install steps, `Quick Config`, and `Next`.

- Quick Config has five rows: Shells, List, Icons, Theme and History. Done is selected, so Enter accepts what was found. Up and Down reach a row, Left and Right change it.
- Done and Open Settings both set everything up. Open Settings then opens the settings. Esc skips and changes nothing.
- After Done, each row shows its result in place.
- Whatever changes more than Figxit's own files asks first: packages, a font, Accessibility, moving Figxit.app to the Trash. It asks only when a choice needs it, and names the command it runs.
- `Next` is last: how to start, change and check Figxit.
- With Nerd icons, each step and row has its own icon in place of `•`. A problem is still a red `!`. Changing Icons redraws Quick Config at once.
- Under 56 columns the descriptions go.

## Rules

- One fact per line. If you need "since", "because", "so", "only", "which" or "yet", cut that part or start a new line.
- Don't repeat the label. The Icons row doesn't say "icons".
- Write the fix as a bare command: `figxit config`, not "run figxit config to set it up".
- Values are lowercase words or numbers. Descriptions and Done lines start with a capital. A single phrase has no period.
- Put `·` between facts on one line. If the line is too long, drop facts from the end. Never wrap.
- No "please", "successfully", "now", "just", "simply" or "note that".
- Use the names people type: `figxit status`, `ui`, `ide`. In sentences and UI text, `ide` is "IDE-style".

## Before and after

| Before | After |
| --- | --- |
| `--   popup helper       not running, only IDE-style needs it` | `·  popup helper   off` |
| `ok   engine             not running yet, it starts at the next prompt, or run figxit start` | `·  engine   not running   figxit start` |
| `--   bash               5.3.9 at /opt/homebrew/bin/bash, not set up, add to ~/.bash_profile: eval "$(figxit init bash)"` | `·  bash   5.3.9 · not set up   figxit config` |
| `ok   icons              ascii, chosen from the terminal and fonts, no Nerd Font found. Nerd icons need a Nerd Font. Install one with brew install --cask font-symbols-only-nerd-font, then restart the terminal.` | `•  icons   ascii · no Nerd Font found` |
| `Simple symbols, since no Nerd Font is installed` | `Symbols, no Nerd Font found` |
| `Records nothing new. What is stored still orders the list` | `Stops recording` |
| `Needed for split panes and editor terminals. Enter opens System Settings` | `Needed to find your text · enter opens Settings` |
| `! Engine not running · open a new terminal to start it` | `! engine not running` |
| `Figxit can now show the list under the prompt. Run figxit config to choose it or keep IDE-style.` | `figxit: the list can now open under the prompt. Run figxit config` |
