# Figxit

Figxit is autocomplete for the terminal on macOS and Linux. As you type in zsh, bash or fish, it lists commands, subcommands, options, files and history. The list has two styles, which you pick in `figxit config` or with `figxit config set ui`:

- **inline** (default): drawn under the prompt by the shell itself. Works over SSH, in tmux and on the Linux console.
- **ide** ("IDE-style" in prose and UI text): a floating list at the cursor, drawn by a small native helper app.

Read this file before changing Figxit.

## Product rules

Decide from these rules. Do not ask the user something they answer.

- **One Unix app, run from the CLI.** The `figxit` command installs, uninstalls, updates, onboards, sets every setting and turns IDE-style on or off, the same way on macOS and Linux. Nothing has a second path: no app-owned settings, no second updater, no menu bar or Dock icon.
- **Core first.** Core is the engine, the specs, the shell scripts, the inline list and the CLI. It always installs and always works, over SSH, in tmux and on the console, with nothing else present. It must be correct, fast on every key, and quiet.
- **IDE-style is part of the same install.** On macOS the helper app ships in the build and the CLI starts it only when IDE-style is on. On Linux core always installs; when IDE-style needs packages, Figxit names them and the command for the distro, then checks again.
- **Everything before 1.0 keeps working** for users who pick IDE-style. Only how it is installed and run changes.
- **A missing permission or package is an action, not an error.** Say what is missing, offer the command or the system prompt that fixes it, and check again after.
- **Updates reach everyone through the CLI**, and an update to 1.0 leads the user through the new onboarding.
- **One look.** The inline list follows `docs/design/inline-list.md`: icons in one weight from the user's font, colors from the active theme, names before descriptions, no list that adds nothing.
- **Verify before handing over.** Run the change in a real shell with the user's setup and look at it, before telling the user it is done.

## Architecture

```
shell (zsh, bash, fish)  ──unix socket──>  engine (Bun)  ──unix socket──>  popup helper (Swift / Qt)
        <── inline frames, accept replies ──        <── shown / hidden events ──
```

- **Engine** (`engine/src`, TypeScript on Bun, compiled to `figxit-engine`). One daemon per user serves every shell on `~/.local/state/figxit/engine.sock`. It parses the line, loads the completion specs, ranks the commands you ran from its own history store (`docs/design/history.md`; atuin and the shells' history files are only imported once) and decides what to show. The same binary is the `figxit` CLI.
- **Shell integration** (`shell/zsh`, `shell/bash`, `shell/fish`). Each shell sends what you type and asks for cursor positions, binds the list keys (Tab, Enter, Up, Down and Esc unless the `keys-*` settings say otherwise; `figxit init` prints the table) while a list is open, and applies the row you accept. In vi mode the keys work in insert mode. Bash and fish reach the engine through a `bridge` process (`figxit-engine bridge`); zsh connects directly.
- **Inline renderer** (`engine/src/inline.ts`, `palette.ts`, `ui.ts`). Its look is specified in [`docs/design/inline-list.md`](docs/design/inline-list.md). The engine builds the whole frame as escape sequences and sends it in a `P` line. zsh prints it to the tty, and in bash the bridge draws it. Fish has no inline list yet: fish sessions always use the popup.
- **Popup helpers.** Only IDE-style needs one. Each listens on `~/.local/state/figxit/helper.sock`:
  - macOS: `helper/` (Swift, `figxit-helper`, uses Accessibility);
  - Linux: `helper-linux/` (Qt 6, layer-shell on KDE Plasma and Hyprland, a Shell extension on GNOME).
- **Socket protocol, shell and engine.** Lines of fields separated by `\x1f` (`SEP` in `engine/src/protocol.ts`).
  - Shell to engine:
    - `H` hello (pid, tmux, PATH, terminal, then the UI hints from field 10 on; parsed by `parseHello`);
    - `E` edit (cursor, cwd, line, size);
    - `L` new prompt;
    - `K` key (up, down, esc);
    - `A` accept with Tab, `R` accept with Enter;
    - `F` run what the footer offers, an update or the changelog;
    - `X` line ran, `N` hide;
    - `G` command started (shell, cwd, line), `D` command done (exit status), for the history;
    - `C` cursor reply;
    - `U` aliases or commands changed;
    - `V` exported variables changed (generators run with them);
    - `T` quit.
  - Engine to shell:
    - `S` list shown or hidden;
    - `P` inline frame, then the preview text, its zsh highlight style, the length of the word being completed and its style, when a selected row completes it;
    - `W` the same without a frame, for zsh in IDE-style;
    - `M` notice printed at the next prompt;
    - `Q` cursor question;
    - `A` accept reply.
  - Lowercase letters (`a`, `p`, `r`, `c`, `t`, `s`, `q`, `k`, `w`) run only between bash or fish and its bridge.
- **Socket protocol, engine and helper.** One JSON object per line: `show`, `select`, `hide`, `probe`, `access`, `apply` (re-read the config), `quit`. The helper replies with one JSON line, and sends `{"event":"shown"|"hidden","id":…}` lines unasked. The helper cuts a `show` to the rows that fit, and its `shown` says how many it kept (`rows`) and how many it cut from the top (`dropped`).
- **State folder** `~/.local/state/figxit/`:
  - the sockets, plus `engine.sock.lock`, which the engine holds while it starts;
  - `stopped` (set by `figxit stop`, so nothing autostarts; it holds `installing` while an install runs);
  - `shells` (count of connected shells);
  - `aliases/` (one file per shell pid);
  - `engine-error` (why the engine stopped, while it is down), moved to `engine-error.last` when it starts again, which tells the next prompt once and shows in `figxit status`;
  - `history.db` (the commands you ran, mode 0600; `figxit uninstall` keeps it, `--purge` deletes it);
  - `specs` (the signed file with our specs), `specs-aws`, `specs-az` and `specs-gcloud` (the ones downloaded on their own) and `specs.json` (when it was last checked);
  - `updates.json` and `update.log`;
  - `changelog-seen` (the newest version `figxit changelog` showed);
  - `enter-inserts` and `zed-input`, written by the old macOS app, moved into the config once (`earlier-adopted`);
  - `style-asked` and `access-asked`, when the prompt last asked an old app's user to run `figxit config`, and an IDE-style user to allow Accessibility.
- **Socket path limit.** Socket paths over 103 bytes are refused on both platforms (`SOCKET_PATH_MAX`).

## Where things live

| Path | What |
|---|---|
| `engine/src/main.ts` | CLI entry: help text and the command switch |
| `engine/src/shells.ts` | Finding shells, rc files and init lines, `figxit init` |
| `engine/src/lifecycle.ts` | `figxit start`, `stop`, `access`, and the steps setup runs for the popup |
| `engine/src/doctor.ts` | `figxit status`: what is running and in use. `figxit doctor` still works |
| `engine/src/screen.ts` | What the settings and history screens share: title, footer, scrolling, colors |
| `engine/src/steps.ts` | The steps, buttons and questions of update, setup, uninstall and `history clear` |
| `engine/src/setup.ts`, `menu.ts`, `prompt.ts` | `figxit config` in a terminal, and `figxit setup`, the installer's name for it: flags, plan and apply; the settings screen with its live preview; terminal keys |
| `engine/src/quick.ts` | Quick Config, which the installer and a first `figxit setup` open: five choices inline, Done and Open Settings, the questions for the font and packages, the results, and Next |
| `engine/src/config.ts`, `config-command.ts` | Config keys and files, and `figxit config` |
| `engine/src/update.ts`, `update-command.ts` | `figxit update`: runs the release's `get.sh`, checked against SHA256SUMS, on macOS and Linux. And the check for a new version, every 4 hours |
| `engine/src/migrate.ts` | `figxit migrate`, which `install.sh` runs: moves the old app's settings and shell lines and puts the old Figxit.app in the Trash. And the hand-off from the last Figxit.app update to the installed engine |
| `CHANGELOG.md`, `engine/src/changelog.ts` | What changed per version, newest first. Built into the engine for `figxit changelog`, and rendered to the site's `changelog.html` |
| `engine/src/registry/` | Our own specs: the format and its checks, merging edits, live values, the signed file and its daily download, and the readers of a tool's help. `readers/container.ts` downloads and runs a tool: only there, never on the host. `origin.ts` has the repository and the public key; with no key our specs are off. Design: `docs/design/specs.md` |
| `engine/src/specs-command.ts`, `specs-test.ts` | `figxit specs`: draft, test, update, report and build specs |
| `engine/scripts/read-converted.ts` | Updates a spec that came from Fig's collection from the tool's current version |
| `engine/scripts/fetch-specs.ts` | Puts the newest signed specs file in a build, or the one `FIGXIT_SPECS_FILE` names |
| `engine/src/extras.ts` | The specs downloaded on their own, `aws`, `az` and `gcloud` (`figxit extras`) |
| `engine/src/uninstall.ts` | `figxit uninstall`: shell lines, state, the install folder and the macOS helper's settings. Keeps the config |
| `engine/src/daemon.ts` | The engine: sessions, the protocol, inline and popup drawing |
| `engine/src/notices.ts` | The notices printed at the next prompt |
| `engine/src/downloads.ts` | The row that offers and downloads an extra spec |
| `engine/src/bridge.ts` | The bash bridge |
| `engine/src/protocol.ts` | `SEP` and `parseHello` |
| `engine/src/row.ts`, `repo.ts` | What a row holds, and finding the repository of a folder |
| `engine/src/suggest.ts`, `specs.ts`, `generators.ts`, `tokenize.ts`, `sources.ts`, `aliases.ts`, `match.ts`, `secret-args.ts` | Completion: parsing, specs, generators, ranking, matching, and leaving secrets out |
| `engine/src/history/` | The history store, import, secret filter, ranking index, and `figxit history` with its screen (`browse.ts`) |
| `engine/src/inline.ts`, `palette.ts`, `ui.ts` | The inline list: frames, colors and themes, choosing inline or popup |
| `docs/design/inline-list.md` | The inline list design: anatomy, colors, height |
| `docs/design/matching.md` | Which rows match what you typed, their order, and the list on a complete command |
| `docs/design/modules.md` | The modules of `engine/src` and what each may import. `engine/test/modules.test.ts` checks it |
| `engine/src/popup/` | IDE-style only: `index.ts` (the one entry the daemon imports: placing and showing the popup), `geometry.ts` (tmux, herdr, terminal reports), `helper.ts` (the helper client), `launch.ts` (launching the helper). The helper never starts an engine: `figxit start` and the shell do |
| `engine/src/paths.ts`, `socket.ts`, `libc.ts` | Paths, file trust and ACL checks, socket clients, libc FFI |
| `engine/src/figxit/` | Figxit's own specs (figxit, z, omarchy) |
| `engine/src/figxit/omarchy.ts`, `omarchy-args.ts`, `omarchy-values.ts` | The Omarchy spec, built from the installed `omarchy-*` scripts: their headers and usage text, the argument grammar, and the lists of themes, fonts, packages and other values |
| `engine/test/` | Bun tests. `e2e.ts`, `inline-e2e.ts` and `bundle.ts` are scripts, not `bun test` files |
| `shell/<shell>/figxit.<shell>` | Entry file each shell sources. It loads `connect`, `cursor` (zsh and bash), `keys`, `bind` and `hooks` |
| `helper/` | macOS popup helper (SwiftPM) |
| `install/` | `get.sh` (download, check, install) and `install.sh` (place the files, link `figxit`, migrate, setup, uninstall), the same on macOS and Linux |
| `helper-linux/` | Linux popup helper (CMake, Qt 6), and `install.sh`, which builds and installs from source on Linux |
| `scripts/` | `dev.sh`, `shell.sh`, `vm.sh`, `build.sh`, `mac.sh`, `linux.sh`, `outside.sh`, and `bridge.sh` and `dmg.sh` for the last Figxit.app update |

## Run it

Everything goes through the Makefile at the root. Run `make help` for the full list.

- `make dev` runs the engine from source with reload. It builds and opens the popup helper only when `ui = ide`. Ctrl-C stops it.
- `make shell` opens a zsh that loads this tree's shell scripts, with no change to your dotfiles. `make shell SH=bash` opens bash.
- A zsh or bash re-sources the shell scripts at the next prompt when one changes, from a source checkout or an install. `install.sh` marks the scripts new, so open shells pick up an install or update. The engine reloads itself under `make dev`.
- `make vm` copies the tree to `~/figxit-dev` on the Omarchy VM (`VM=omarchy`) and runs `bun install` there. Then, on the VM, run `make dev` and `make -C ~/figxit-dev shell`.
- `make test` runs `cd engine && bun test`, then the Swift tests (macOS). The full suite takes over 40 minutes: after a change, run only the test files it touches (`cd engine && bun test test/<file>.test.ts`). The full suite runs once, before merging into main.
- `cd engine && bun run check` type-checks the engine with tsc.
- `make e2e` runs `engine/test/e2e.ts` for zsh, bash and fish, with and without tmux.
- To test the inline list end to end in tmux: `cd engine && FIGXIT_E2E_SHELL=zsh bun run test/inline-e2e.ts`, or set `FIGXIT_E2E_SHELL=bash`.
- `cd engine && bun run test/omarchy.ts`, on an Omarchy machine, compares the Omarchy spec with `omarchy commands --all --json` and the installed scripts. `--extras` lists the options that come only from usage text.
- `cd engine && bun run test/specs-e2e.ts <specs checkout>` serves signed specs from 127.0.0.1 and checks in tmux that a shell shows them, picks up a change, and keeps them after a wrong signature, a cut file and no network. `FIGXIT_E2E_SHELL=bash` for bash.
- `make smoke` builds Figxit, then tests the built `figxit` command.
- `make outside` tests Figxit as a new user gets it, on macOS. It builds a release signed ad hoc, serves it on 127.0.0.1, and runs `curl … | sh` in tmux with an empty temp home. Then it checks setup's keys and screens, the inline list, `figxit update`, `figxit uninstall` and a second install. `make outside-linux` does the same in an `ubuntu:26.04` container. Run both before a preview or a release.
- `make build` builds `dist/figxit`, and `make install` installs it into `~/.local/lib/figxit` the way `get.sh` does.
- `make mac` builds `dist/mac-release`: `figxit-macos.tar.gz` and `get.sh`. A release publishes one SHA256SUMS with the Linux and macOS lines and `get.sh`.
- Linux helper:
  - `cmake -S helper-linux -B helper-linux/build`
  - `cmake --build helper-linux/build`
  - `ctest --test-dir helper-linux/build`
  - Only on Linux: see the platform rules below.

## Config

The config is the file `~/.config/figxit/config`, in `key = value` lines. A system-wide `/etc/figxit/config` applies under it. `figxit config` opens the settings screen. In scripts, use `figxit config list | get <key> | set <key> <value>`. An invalid line is ignored, and `config list` names it.

| Key | Values (default first) | Meaning |
|---|---|---|
| `ui` | `inline`, `ide` | Style of the list. `popup`, the earlier name, still reads as `ide`. `FIGXIT_UI` overrides it. A Mac that ran the old Figxit app keeps `ide` until `figxit config` writes a choice, and the prompt says once a day to run it. On Linux, popup falls back to inline over SSH, on the console and with no display. On macOS, zsh and bash stay inline until the helper answers |
| `rows` | `auto`, 1 to 50 | Height of the list, in both styles. `auto` is up to half the terminal, a number is fixed. Settings calls it Height |
| `enter` | `run`, `insert` | What Enter does with a selected row. Production rows always insert. An `enter-inserts` flag from the old app counts as `insert` until it is moved into the config |
| `keys-next`, `keys-previous`, `keys-insert`, `keys-run`, `keys-close`, `keys-update` | `down`, `up`, `tab`, `enter`, `escape`, `ctrl-o` | Keys for the open list, separated by commas: `tab`, `shift-tab`, `enter`, `up`, `down`, `left`, `right`, `escape`, or `ctrl-` and a letter (not c, i, m, q, s, x or z). A key you set leaves the action that has it by default. Esc always closes. `keys-update` starts an available update, or shows the changelog after an automatic one, and works in zsh and bash. In bash and fish, Ctrl-J acts as Enter unless an action has it. New shells pick up a change |
| `look` | `plain`, `card` | Design of the inline list: no frame, or a frame around it. Settings calls it Design |
| `icons` | `auto`, `nerd`, `unicode`, `none`, `ascii` | Row icons and footer keys. `none` leaves out the row icons. Settings offers Nerd, Symbols and None. `auto` is `nerd` when a Nerd Font is available (Ghostty, kitty or WezTerm, also as the tmux client, or a Nerd Font installed on this machine; over SSH only the terminal counts), `ascii` on basic terminals, else `unicode`. `figxit setup` asks, and `--icons` sets it. Setting `nerd` with no font found prints how to install one |
| `hints` | `on`, `off` | The footer under the inline list: key hints, count and updates. `off` leaves no footer; the card keeps its title and count. Settings calls it Footer |
| `theme` | `auto`, `omarchy`, `en3sis`, `terminal` | Inline colors. `auto` uses the Omarchy theme if present, else en3sis. `FIGXIT_THEME` overrides it |
| `updates` | `notify`, `auto`, `off` | `notify` prints a notice at the prompt. `auto` also installs in the background, through the same path as `figxit update` |
| `panel` | `none`, `tint` | Tinted background behind the inline list |
| `preview` | `on`, `off` | In zsh, the rest of the selected name shows muted after the cursor while the list is open, in both styles |
| `history` | `on`, `off` | Record the commands you run. `off` keeps what is stored and still ranks from it |
| `history-ignore` | patterns, comma separated | Lines never stored. `*` matches anything; without `*` a pattern matches any line containing it, and one in double quotes only that line |
| `files-first` | command names, comma separated | These commands list files before folders, whatever their spec says (`docs/design/matching.md`) |
| `folders-first` | command names, comma separated | These commands keep folders before files. Wins over `files-first` |

The macOS helper reads these from the same files:

| Key | Values (default first) | Meaning |
|---|---|---|
| `popup-theme` | `system`, `light`, `dark` | Look of the IDE-style list |
| `compact` | `off`, `on` | Smaller IDE-style rows |
| `editor-terminals` | `off`, `on` | Ask VS Code, Cursor and other Electron apps for their accessibility tree to find the terminal |
| `zed-terminals` | `off`, `on` | Install the input method that finds the cursor in Zed and Herdr.app. `figxit config set` tells a running helper to apply it |

On a Mac that ran the old app, the engine moves the app's theme, compact, Electron and Zed settings and the Enter flag into the config once.

Environment variables for tests and development: `FIGXIT_SOCK`, `FIGXIT_HELPER_SOCK`, `FIGXIT_HISTORY_DB`, `FIGXIT_ATUIN_DB`, `FIGXIT_CONFIG`, `FIGXIT_SYSTEM_CONFIG`, `FIGXIT_HOME`, `FIGXIT_ROOT`, `FIGXIT_PREFIX`, `FIGXIT_BIN`, `FIGXIT_OLD_APPS`, `FIGXIT_SPECS_URL`, `FIGXIT_SPECS_KEY` (the public key that checks the specs).

## CLI conventions

- **Exit codes:**
  - 0: ok;
  - 1: failure;
  - 2: usage error (an unknown command or key, or a missing or invalid argument);
  - 130: setup interrupted with Ctrl-C.
  - Setup's Cancel exits 1.
- **Errors** start with `figxit <command>:`, go to stderr, and say what to run next.
- **Naming:** `ide` is the config value and the flag (`--ui ide`). Prose and UI text say "IDE-style". `figxit status` and `config list` show `ide (IDE-style)`.

## Conventions

- No code comments. Names and structure carry the meaning.
- Lean code: no abstraction with one caller, and no dead options.
- Product copy is plain and concrete, with no em dashes, no filler and no slogans.
- Any change to how the inline list looks follows `docs/design/inline-list.md`. A change to the design updates that file in the same commit.
- Each user-visible change adds a line to `CHANGELOG.md` under the next version, in the same commit. Write it for users: what changed, plain and short.
- Any change to which rows show, or their order, follows `docs/design/matching.md`, and updates it in the same commit.
- Tests: keep a test only if it guards real behaviour, can fail, has a plain name, and is not a duplicate. Name tests by what the user sees, not by protocol letters or internals.
- Commits are small, signed, and have a short one-line message. No `Co-Authored-By` or "Generated with" lines.
- Keep abuse limits, cost thresholds and probe results out of committed files.
- Nothing is pushed or opened as a pull request without asking.

## Platforms

- Install layout, the same on both: `~/.local/lib/figxit/` holds `bin/figxit-engine` and `share/` (the signed specs file, shell scripts, `install.sh`), and `~/.local/bin/figxit` links to the engine. Shells get `FIGXIT_ROOT` from `figxit init`. A checkout builds the same layout in `dist/figxit`.
- macOS: the popup is `helper/`, built as `FigxitHelper.app` inside the install folder (bundle id `dev.figxit.helper`, so the Accessibility permission of the old app still applies). It needs Accessibility access for split panes and editor terminals, and carries the Zed input method. `make test` runs the Swift tests.
- Linux gets no app bundle: `bin/figxit-helper`, with Qt in `lib` and `plugins`.
- In tests on the Mac, never run the helper or `figxit-helper uninstall`: AppKit ignores `$HOME`, so they change the real login item, input method and settings. Set `FIGXIT_OLD_APPS` so `install.sh` and `migrate` leave `/Applications/Figxit.app` alone.
- Linux: the popup is `helper-linux/`, and core installs without it. It supports KDE Plasma 6.6 or later, GNOME 50 and Hyprland, all on Wayland. Updates come from GitHub releases through `get.sh`, as on macOS.
- Run Linux-only code paths only in an OrbStack container from `ubuntu:26.04`, or on the Omarchy VM (`ssh omarchy`, no sudo). Never run them on the Mac.
- Bun on macOS sends Linux signal numbers for `Subprocess.kill("SIGSTOP")` and `kill("SIGCONT")`. In tests, use `process.kill(pid, …)` instead.
