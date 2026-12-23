<img src="assets/icon.png" width="96" alt="Figxit icon">

# Figxit

Autocomplete for the terminal on macOS and Linux. As you type in zsh, bash, or fish, Figxit lists commands, subcommands, options, files, Makefile targets, and `package.json` scripts, ranked by what you use in the current project.

Free and open source. No account, no AI chat, no telemetry.

<img src="assets/hero.png" width="880" alt="A terminal window on a Mac desktop with make typed, and the list of Makefile targets with their help text and red icons on the production ones">

## Two list styles

The installer asks which one you want. Change it later in `figxit config`, or with `figxit config set ui inline` or `figxit config set ui ide`. Both come in the same install.

- **Inline** (the default): the shell draws the list under the prompt. It works over SSH, in tmux, in any terminal, and on the Linux console, and needs no permission. zsh and bash.
- **IDE-style**: a floating list at the cursor, drawn by a small helper. On macOS it uses Accessibility for split panes and editor terminals. On Linux it runs on KDE Plasma 6.6 or later, GNOME 50, and Hyprland, on Wayland. fish always uses this style.

## Features

- **Commands you run, with their icons**: type `p` for `python3`, `pnpm`, `psql`
- **Subcommands and options** for 700+ tools: `git ch`, `docker run --`
- **Live values**: git branches, SSH hosts, files and folders
- **Makefile targets and `package.json` scripts**, with their help text
- **Ranked by your history** in the current folder and repository
- **Red icons for production**: Enter inserts those rows without running them
- **Your aliases**: `k get ` completes like `kubectl get `, and `git co ` like `git checkout `
- **zoxide**: `z rack` lists the folders `z` would jump to
- **zsh, bash, and fish**, on macOS and Linux, locally or over SSH

## Why it exists

Fig put autocomplete in the terminal: type `git ` and see every subcommand with a short description. Fig joined AWS in 2023 and shut down in September 2024. Its autocomplete moved to Amazon Q Developer CLI, then to Kiro CLI, and [Kiro CLI 3.0](https://kiro.dev/changelog/cli/3-0/) removed it in November 2026 with no replacement.

Figxit is a direct replacement for that autocomplete, on macOS and Linux, open source and maintained.

The open alternatives each miss a part:

- Shell completion opens only when you press Tab, and does not know what you use most.
- Tools that draw the list inside the terminal have to wrap your shell.
- History search finds past commands, but does not show what a command can do.

Figxit does all three: the list opens as you type, it knows 700+ tools, and your history sets the order.

## What it does

### Subcommands and options

Figxit has specs for 700+ tools: `gh`, `git`, `docker`, `npm` and `cargo` are read from their current versions, and the rest are converted from the open source Fig specs. Type a command and a space for its subcommands, or a dash for its options.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/git-dark.png">
  <img src="assets/git.png" width="640" alt="Terminal window with git ch typed and the list of matching git subcommands">
</picture>

Specs also fill in live values: git branches after `git checkout `, hosts after `ssh `, files and folders where a command takes a path. Your git and gh aliases work too: `git co ` completes like `git checkout `. So do your shell aliases and fish abbreviations: with `alias k=kubectl`, `k get ` completes like `kubectl get `. For a shell function or anything else your shell doesn't list as an alias, add a line like `k=kubectl` to `~/.config/figxit/aliases`. The file takes the lines `alias` prints, its lines win over your shell's aliases, and edits apply right away.

### Makefile targets and scripts

`make ` lists the targets in the current folder, with their help text. `npm run `, `pnpm `, `yarn `, and `bun run ` list the scripts in `package.json`, with the command each one runs. See [Conventions](#conventions) for the help text and the icons.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/scripts-dark.png">
  <img src="assets/scripts.png" width="640" alt="Terminal window with npm run typed and the list of package.json scripts with the command each one runs">
</picture>

### Ranking from your history

Figxit keeps its own history of the commands you run, in `~/.local/state/figxit/history.db`. Words you used in this folder, in this repository, or recently come first. On the first run it imports your earlier zsh, bash, fish, and [Atuin](https://atuin.sh) history once.

`figxit history` opens a screen with one row per command: search it, delete a command, or never record it again. `figxit history ignore '<pattern>'` keeps matching lines out and deletes the stored ones, and `figxit config set history off` stops recording.

### zoxide

`z rack` lists the folders zoxide matches, in the order `z` would jump.

## Conventions

Figxit follows conventions many projects already use. All of them are optional.

### Makefile help text

```make
##@ Development
dev: ## Start the stack with hot reload
test: ## Run the unit tests

##@ Release
release: ## [prod] Publish the app
```

| You write | Figxit shows |
|---|---|
| `##@ Development` | A section name in front of the targets below it |
| `dev: ## Start the stack` | "Start the stack" as the description of `dev` |
| `release: ## [prod] Publish the app` | A red icon on `release`. The tag itself is hidden |

The tags are `[prod]`, `[production]`, `[danger]`, and `[caution]`, at the start of the help text.

### Red icon for production

A row gets a red icon when:

| Rule | Examples |
|---|---|
| The name is in capitals | SSH host `PROD`, target `DEPLOY` |
| The name has the word `prod` or `production` | `deploy:prod`, `api-prod`, `prod-db-1` |
| A Makefile target has a tag in its help text | `release: ## [prod] Publish the app` |

It applies to Makefile targets, `package.json` scripts, and live values like SSH hosts and Docker contexts. It does not apply to files, subcommands, options, or your history. Enter inserts a red row without running it.

### Icons from the name

A verb in a target, script or subcommand name picks the icon: `dev`, `start`, and `serve` get play, `test` a check, `build` a hammer, `lint` a checklist, `db:migrate` a database, and `dev-down` a stop. The list is in `engine/src/verbs.ts`.

## Install

To try the 1.0 preview, on macOS and Linux:

```bash
curl -fsSL https://github.com/en3sis/figxit/releases/download/preview/get.sh | sh
```

From 1.0.0 on, the stable install is:

```bash
curl -fsSL https://github.com/en3sis/figxit/releases/latest/download/get.sh | sh
```

Or with Homebrew: `brew install en3sis/tap/figxit`, then `figxit config`.

The script checks the download against the release's SHA256SUMS, installs Figxit into `~/.local/lib/figxit`, links `~/.local/bin/figxit`, and opens the setup, which adds one line to your shell's startup file and asks how the list looks. Then open a new terminal and type a command.

You need macOS 13 or later on Apple Silicon, or Linux on x86_64 or arm64, and zsh, bash 5, or fish 4. The bash that comes with macOS is 3.2 and too old.

Everything else runs from the `figxit` command: `figxit update` installs new versions (with `updates = auto` they install in the background), `figxit config` changes settings, `figxit status` shows what is running and what needs fixing, and `figxit uninstall` removes Figxit.

On macOS, IDE-style uses a small helper, `~/.local/lib/figxit/FigxitHelper.app`. It has no window, Dock icon or menu bar icon. It draws the list, holds the Accessibility permission, and carries the input method for Zed and Herdr.app. On Linux, a Qt helper draws the list on KDE Plasma 6.6 or later, GNOME 50 and Hyprland, on Wayland. On GNOME, log out and back in once after the first install, so GNOME loads the Figxit extension that shows the list.

If you installed the earlier Figxit.app, its last update moves you to `~/.local/lib/figxit` once: your settings move into `~/.config/figxit/config`, your shell lines point at the new `figxit`, and Figxit.app goes to the Trash.

The inline list is tested in zsh and bash on macOS and Ubuntu 26.04. IDE-style on Linux is tested on Kubuntu 26.04 in Plasma and GNOME sessions and on Omarchy with Hyprland. See [helper-linux/README.md](helper-linux/README.md) for the full list, updates, and building from source.

## Keys

| Key | What it does |
|---|---|
| Up, Down | Move through the list |
| Tab | Insert the row |
| Enter | Insert the row and run the line. `figxit config set enter insert` makes it only insert |
| Esc | Close the list |

Change them with the `keys-next`, `keys-previous`, `keys-insert`, `keys-run`, and `keys-close` settings, or in the Keys section of `figxit config`. `figxit init zsh` prints the current table.

When the list is closed, your keys work as before. In zsh and bash emacs mode, that includes Esc as the Meta key: Esc then `b` moves back a word, however long you wait between the two.

When Esc does something on its own, like closing the list or leaving vi insert mode, the shell waits after it to tell it apart from arrow keys and Meta keys: 400 ms in zsh, 500 ms in bash. Figxit sets this wait to 50 ms, unless you set your own `KEYTIMEOUT` (zsh) or `keyseq-timeout` (bash), or you have a key binding of two or more keys that starts with a letter, like `jk`.

## Works with

| | Supported |
|---|---|
| Shells | zsh, bash 5 or later, fish 4 or later |
| Inline list | Any terminal that reports its cursor position, tmux, SSH, and the Linux console. zsh and bash |
| IDE-style on macOS | Ghostty, iTerm2, Terminal. VS Code and Cursor with Accessibility and a setting. Zed and Herdr.app, experimental, with a setting |
| IDE-style on Linux | KDE Plasma 6.6 or later, GNOME 50, and Hyprland, on Wayland |
| Multiplexers | tmux and herdr |

With IDE-style on macOS, split panes need Accessibility, and editor terminals need a setting. See below. The inline list needs neither.

## Extra completions

The completions for the AWS CLI (37 MB), the Azure CLI (13 MB), and the Google Cloud CLI (14 MB) are not in the install, to keep it small. Download them in the terminal:

```bash
figxit extras             # list them
figxit extras add aws     # download one
figxit extras remove aws  # remove it
```

Until you download one, typing `aws ` (or `az `, `gcloud `) shows a row to download it at the top of the list. Pick it with Tab, or with the arrow keys and Enter. It stops showing after five times if you don't pick it.

## IDE-style on macOS: panes, editors, and Accessibility

This section is about IDE-style. The inline list is drawn by the shell and needs none of it.

To place the list, Figxit needs to know where the text area of your terminal is on screen. Without Accessibility, macOS only tells it where the window is. That is enough when one shell fills the window, but not when the window has more than one text area.

These work without Accessibility:

- one shell in each window or tab
- tmux panes, because tmux reports where the pane is
- herdr panes, because herdr reports where the pane is

These need Accessibility, and the list stays hidden without it:

- a split of the terminal app, like Cmd+D in iTerm2 or Ghostty, with or without tmux
- one tmux session attached in two splits (the list shows in the focused one)
- the terminal in VS Code or Cursor, with or without tmux
- Ghostty's quick terminal, because Ghostty does not become the front app while it is open

To allow it, run `figxit access`. It opens System Settings > Privacy & Security > Accessibility (called Device Control and Data Access in macOS 27) at Figxit and waits until you turn it on. `figxit config` does the same when you pick IDE-style. The first time Figxit finds one of these terminals without the permission, the next prompt says to run `figxit access`, and `figxit status` shows the state.

Figxit uses Accessibility to read which app has focus and the position and size of the focused text area, and to notice when another one gets focus, nothing else. It does not read the text, and it does not click or type.

Electron apps, like VS Code, Cursor and other editors built on VS Code, keep their accessibility tree off until an app asks for it, and without it Figxit cannot find their terminal. When `figxit config set editor-terminals on` is set, Figxit asks for the tree the first time you type in the terminal of such an app, so the first list after the app starts can be missing. The app then behaves as if a screen reader were running, until you quit it: in VS Code and editors built on it, windows you open or reload start in Screen Reader Optimized mode and can play its sounds. The setting is off by default, and it covers every Electron app. The prompt suggests it the first time one of these terminals asks for the list. Turning it off does not change an app that already has the tree until you quit that app.

Splits are tested in iTerm2 and Ghostty, and editor terminals in VS Code and Cursor. Other editors built on VS Code use the same terminal but are not tested yet, and neither is Ghostty's quick terminal. In kitty and WezTerm the list stays hidden in split panes, also with Accessibility, because neither tells Accessibility where the pane is.

In bash, Figxit runs a short shell command on most keys. The bash shell integration of VS Code reads the first of these on each line as the start of your command, so the editor can record the wrong command text, such as the previous line. Other bash `DEBUG` traps also run on most keys, unless they skip these commands as bash-preexec does.

The list closes when you switch to another tab, split, or app, and comes back when you return, unless you closed it with Esc. To see these switches, Figxit asks the terminal for focus reports while you edit a line. Inside tmux, this needs `set -g focus-events on` in your tmux config.

### Zed and Herdr.app (experimental)

Zed and Herdr.app report only their window to Accessibility, not their terminal panes. To place the list in their terminals, run `figxit config set zed-terminals on`, then quit and reopen the app. If macOS asks whether to allow Figxit Input, click Allow.

The setting adds a hidden input method, the macOS component that also places the window of Chinese and Japanese input next to the text cursor. Figxit uses it only to ask the app where its text cursor is. It does not read or change what you type, and your keyboard layout stays as it is. Fig and Amazon Q used the same method.

Turning the setting off removes the input method. `figxit uninstall` turns it off for you. Accessibility is not needed for these apps. Tested in Zed 1.27 on macOS 27. Herdr.app is not tested yet.

## How it works

Figxit has three parts that talk over local sockets:

```mermaid
flowchart LR
    shell["Shell script<br>zsh, bash, fish"] -- "line and cursor" --> engine["Engine<br>Bun"]
    engine -- "inline list, text to insert" --> shell
    engine -- "rows, IDE-style only" --> helper["Helper<br>Swift or Qt"]
```

- **Shell script** (`shell/`): sends the line to the engine after each key, without waiting. It waits only when you press Tab or Enter with the list open. For the inline list, it prints what the engine draws.
- **Engine** (`engine/`): one process for all your shells. It keeps the specs and your history in memory, builds the list, ranks it, and draws the inline list. Values that need a command, like git branches, arrive a moment later, so the first rows are never slow. The same program is the `figxit` command.
- **Helper**, for IDE-style only: on macOS `helper/`, a Swift app with no window that draws the list at the cursor without taking focus. On Linux, `helper-linux/` does the same with Qt.

Specs maintained by Figxit, for tools Fig does not cover well, live in `engine/src/figxit/`.

## Limits

- fish has no inline list yet, and always uses IDE-style.
- IDE-style on Linux needs KDE Plasma 6.6 or later, GNOME 50, or Hyprland, on Wayland. Elsewhere, and over SSH, it falls back to the inline list.
- IDE-style on macOS, without Accessibility: the list stays hidden in split panes of the terminal app, in editor terminals and in Ghostty's quick terminal.
- IDE-style in kitty and WezTerm: the list stays hidden in split panes.
- IDE-style in VS Code, Cursor and other Electron apps needs the `editor-terminals` setting, and in Zed and Herdr.app the experimental `zed-terminals` setting.
- fish: the list is off in vi mode.
- bash: after a key that kills or yanks text, such as Ctrl-W, Ctrl-U, Ctrl-K or Ctrl-Y, the list keeps the rows for the line before until your next key. If the line changed, Tab, Enter, Up and Down in that moment work as they do without Figxit.
- bash: while you type a numeric argument, such as M-3, the prompt does not change to `(arg: 3)`. The key after it still gets the argument.
- Outside tmux, the terminal must report its cursor position.
- Warp: no list in Warp's own input editor, which replaces the shell's.
- Without focus reports (GNU screen, or tmux without `focus-events`), the list does not come back after you switch apps, and can stay over another tab until you type there.
- Values that need a live service, like `kubectl get`, show nothing if the service does not answer in 1.5 seconds.

## Privacy

Figxit runs on your computer. It stores the commands you run in `~/.local/state/figxit/history.db`, readable only by you, reads the files in the current folder, and sends neither anywhere.

Figxit makes three kinds of network requests of its own:

- The daily update check, which reads one file from the latest release on GitHub.
- The daily specs download, one signed file from [figxit-specs](https://github.com/en3sis/figxit-specs) on GitHub. It is the same file for everyone, so it doesn't show which tools you use.
- Extra completions from figxit.com, only the ones you download. When an update changes one you have, the engine downloads the new version.

`figxit config set updates off` turns off the daily check and the daily specs download.

To fill in live values, Figxit runs the commands the specs name, usually the tool on the line itself, such as `git branch` for `git checkout `. Tools like `kubectl`, `gh` and `docker` can then contact their servers with your settings. A few specs look things up online on their own while you type:

| Completion | Host | Sends the word you type |
|---|---|---|
| `yarn create`, `bun create` | api.npms.io | Yes |
| `mgnl search`, `@magnolia/cli search` | api.npms.io, or registry.npmjs.org when the word ends in `@` | Yes |
| `degit` | api.github.com | Yes |
| `rustup toolchain install` | api.github.com, through `gh` when it is installed | No |
| `black --required-version` | api.github.com, through `gh` | No |
| `nativescript create --template` (also `ns` and `tns`), `stepzen import` | api.github.com | No |
| `deno upgrade --version`, `deployctl upgrade` | cdn.deno.land | No |
| `shadcn-ui add`, `shadcn-ui diff` | raw.githubusercontent.com | No |
| `dapr init --runtime-version` | hub.docker.com | No |

Package, crate, gem and image names, such as after `npm install`, `cargo add` or `docker pull`, are not looked up.

Words from your history that look like secrets, such as a `--token` value or `API_KEY=...`, are not shown.

## Development

```bash
cd engine && bun install   # once
make dev                   # run the engine from source, with reload
make test                  # unit tests
make build                 # build dist/figxit
make install               # build, then install it into ~/.local/lib/figxit
```

You need [Bun](https://bun.sh), and on macOS the Xcode command line tools. `make outside` installs a local build as a new user would and checks each step. See [AGENTS.md](AGENTS.md) for the rest.

## Credits

Completion specs from [figxit-specs](https://github.com/en3sis/figxit-specs) and [withfig/autocomplete](https://github.com/withfig/autocomplete) (both MIT). Tool icons from [Simple Icons](https://simpleicons.org) (CC0), and the logos belong to their owners.

Figxit is not affiliated with Fig, Amazon, or Kiro.

## Licence

MIT. See [LICENSE](LICENSE).
