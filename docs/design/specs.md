# Specs

The format, the readers, the signed file and the `figxit specs` commands are built. 719 tools have a spec in [figxit-specs](https://github.com/en3sis/figxit-specs), and they are the only specs Figxit uses, besides the few it has of its own (`figxit`, `z` and `omarchy`). 426 are read at their current version. The others came from Fig's collection and still list what Fig knew. The engine accepts only files signed with the key in `engine/src/registry/origin.ts`.

A spec lists a tool's commands and options. Ours started from Fig's collection, which stopped updating in May 2025. We keep our own and send changes to users without a Figxit release.

It has to:

- include every tool Fig has, unless we decide to drop one;
- let anyone add, change or remove a tool with one pull request, without writing TypeScript;
- reach users within a day;
- show which version of each tool we last checked.

## One folder per tool

The specs live in their own repository. Its name is set in one place, `SPECS_REPO` in `origin.ts` (now `en3sis/figxit-specs`):

| File in `tools/<tool>/` | Who writes it | What it holds |
|---|---|---|
| `generated.json` | the bot | commands and options, and the version they came from |
| `edits.json` | people | what the tool can't tell us: live values, dangerous commands, better descriptions |
| `source.json` | people | where to find new versions and how to read the tool |
| `tests.json` | people | lines to type and the rows they must show |

The bot never touches `edits.json`. If it can't read a tool, a person writes `generated.json`.

## What the files look like

The versions and options here are made up.

`generated.json`:

```json
{
  "name": "gh",
  "checked": "2.83.0",
  "commands": {
    "pr": {
      "about": "Manage pull requests",
      "commands": {
        "checkout": {
          "about": "Check out a pull request",
          "args": [{ "name": "number" }],
          "options": {
            "--force, -f": { "about": "Reset the local branch" },
            "--worktree": { "about": "Use a worktree", "since": "2.80.0" }
          }
        }
      }
    }
  }
}
```

`edits.json`:

```json
{
  "values": {
    "open-prs": {
      "run": ["gh", "pr", "list", "--json", "number,title"],
      "each": { "name": "number", "about": "title" },
      "cache": "30s"
    }
  },
  "edit": {
    "pr checkout": { "args": [{ "values": "open-prs" }] },
    "repo delete": { "danger": true }
  }
}
```

`source.json`:

```json
{
  "version": { "brew": "gh" },
  "read": "cobra"
}
```

`version` says where the tool comes from: `brew`, `cask` (a Homebrew cask), `npm`, `pypi`, `crate`, `gem`, `apt` (an Ubuntu package) or `github` (`owner/repository`, from its latest release). These fields help with tools that need more:

- `packages` are Ubuntu packages the tool needs in its container.
- `asset` is a pattern for the file of a GitHub release, when more than one fits.
- `fetch` has the lines that install the tool, in place of the usual ones. They run in the first container, with `$PREFIX`, `$VERSION`, `$ARCH` and `unpack <url> <name> [<sha256>]`. What they put in `project/` is in the folder the tool runs in.
- `arch` is `x86_64` for a tool without an arm64 build.
- `split` stores each large group of commands as a part of its own in the specs file.
- `list` is a command that prints all commands: one name a line, or one usage a line, as `tmux list-commands` does.

An edit changes only the fields it names. If its command no longer exists, the build fails.

`since` is the first version that has an option, `until` the first that doesn't. The bot adds them when it sees a change, so the first import has none. If we don't know which version is installed, we hide everything with an `until` and show the rest.

A new version keeps what we already know about an argument, such as its name, choices and lists, and a command's second name, when the tool's help doesn't say it.

The schema of all four files is `engine/src/registry/schema.json`. `figxit specs check` applies it.

### Commands and options

- The key holds every name: `"checkout, co"`, `"--force, -f"`. The first one shows in the list. Edits can use any of them.
- An option can have `args`, `equals` (its value needs a `=`), `repeat` and `inherited` (subcommands take it too).
- An argument can have `name`, `optional`, `many`, `choices` and `values`. One named file, path or folder lists files or folders by itself. `"values": []` stops that.
- `danger` holds Enter back. `hidden` leaves it out. `rare` puts it after the others, for example Git's low-level commands. `priority`, from 1 to 100, sets the order exactly.
- `show` is another text for the row, `insert` another text for the line.
- `like` names a tool this command works like: `fvm flutter` lists what `flutter` does.
- `wholeFlags` is for tools such as `terraform`, where `-chdir` is one option and not six.
- `separator` is what goes between an option and its value when it isn't a space or `=`.

### Edits

- `edit` changes what the tool lists. Its keys are command paths: `"pr checkout"`, several with commas, `"."` for the tool itself, or `"*"` for every command that has the option.
- `add` holds what the tool doesn't list. If the tool lists it later, the tool's text wins.
- `aliases` is a value whose rows also work as commands, such as Git's aliases.

### Live values

A value gets its rows from one of these:

| Field | Source |
|---|---|
| `run` | the output of a command |
| `read` | the nearest file with that name, from the current folder up, such as `package.json`, or a file in your home, such as `~/.warprc`. A `*` at the end reads every file whose name starts that way: `~/.config/gcloud/configurations/config_*` |
| `list` | the names in the nearest folder with that name, or in one in your home, such as `~/.asdf/plugins`. Folders end in `/`. With `deep`, also what is inside them |
| `choices` | a fixed list that several arguments share |

Then it says how to read them:

- For JSON, `from` is where the items are (`"packages[].targets[]"`), `where` keeps some of them, and `each` has the `name`, what to `show` instead of it and what it is `about`. In an object without a list, each entry has a `key` and a `value`.
- For lines, `line` is a pattern such as `"{name}: {about}"`. Lines that don't fit are skipped. With several patterns, the first that fits counts. `skip` leaves out the first lines, such as a header, and `omit` the lines that start with one of its texts. `between` is for several names on one line, such as `*.3ds;*.obj`. To join parts of a line into a name, use `each` with `line`: `"{model}/{tag}"` and `"{model}:{tag}"`.
- `split` is for a value that takes several names in one word, such as `a,b,c`. It works with `choices` too.
- `when` and `unless` name options: `npm uninstall -g ` lists global packages, without `-g` the ones in `package.json`.
- `cache` is how long the rows stay, such as `30s`. If the command fails or takes too long, Figxit asks again after 10 seconds.

These words in `run` are replaced:

| Word | With |
|---|---|
| `{typed}` | what you typed so far |
| `{before:/}` | what you typed before the first `/` |
| `{previous}` | the word before the one you type |
| `{given:--repo=,-R=}` | those options, if they are on the line. `=` means they take a value |
| `{after git:-C=}` | the same, but only right after that word |

`files:*.json` lists folders and the files that match. `files:file://*.json` does the same for a value that has to start with `file://`: it lists `file://` first, then the files after it.

A name with spaces or shell signs is escaped when it goes on the line.

Some values need code. That code is part of the engine, and the spec calls it by name, as in `engine:git-changes`. The engine also has lists that many tools share: `ssh-hosts`, `processes`, `process-names`, `signals`, `users`, `groups`, `owners` (`user:group`), `directory-paths` (for `dscl`), `variables`, `variable-references` (`$HOME`), `commands`, `apt-packages` (from two letters on) and `apt-installed`. `kubectl` has five of its own, such as `kubectl-names`, because the type and the namespace can be anywhere on the line. An older engine without it skips those values and uses the rest of the spec.

Two tools can share a name: `atlas` is a MongoDB tool and also a database schema tool. `source.json` can say how to tell them apart, so nobody gets the wrong spec.

## Working on a spec

- `figxit specs new <tool>` drafts a folder from the tool's Homebrew package. `--brew` or `--npm` names another package.
- `figxit specs test <tool>` runs its tests.
- `figxit specs update <tool>` reads the newest version of the package again.
- `figxit specs check` checks the files.
- `figxit specs audit` goes through every spec and finds names listed twice, broken names and texts, commands that repeat their parent, and two specs for one command. It also lists commands with nothing in them beside commands that have options, for you to look at.
- `figxit specs report <tool>` opens a GitHub issue with the versions filled in. You see it before you send it.

They work on `./tools` in a checkout of the specs repository, or else on `~/.config/figxit/specs`. A test holds the output of the commands it needs, so testing runs nothing. `new` and `update` need Docker, as described in [Reading a tool safely](#reading-a-tool-safely).

To remove a tool, delete its folder. The next update removes it for users.

## Finding out what changed

CI runs once a day for all tools:

1. One job compares the latest version of each tool with `checked`. Homebrew has most versions in one file. The others come from npm, PyPI, crates.io, RubyGems, Ubuntu or GitHub.
2. A few jobs read the tools that have a new version, each in its own container.
3. One job opens the pull requests.

| What changed | What we do |
|---|---|
| nothing | update `checked`, no review |
| something was added | put it in one pull request for the day |
| something was removed | open a pull request for that tool |
| an edit no longer fits | open a pull request that asks for a person |
| a large part is gone | open an issue, since our reader probably broke |

If a tool fails, `checked` stays the same and we try again the next day. We read every tool only on the first run and when a reader changes.

The jobs in step 2 run other people's programs. They have no secrets and can't write to the repository, and step 3 doesn't trust the file they hand over.

Pull requests that the job opens don't start the checks on GitHub, so the job tests each spec before it opens one.

A reader is the code that gets the commands out of a tool. Many tools are built with Cobra or clap, so those two come first, then one for plain `--help` text. 
### Reading a tool safely

A tool we read is someone else's program, so it is never downloaded or run on your machine itself, only in Docker containers made from `ubuntu:26.04`. This holds for `figxit specs new` and `update` as much as for CI. Without Docker they stop and say so.

1. Figxit asks Homebrew's JSON API which packages the tool needs. This is data only.
2. A first container downloads them, checks each one against its published SHA-256 and unpacks it. npm packages install without their scripts. PyPI, crates.io, RubyGems and Ubuntu packages are checked by their own installers. A file of a GitHub release is checked if GitHub publishes its SHA-256. A download in `fetch` is checked only if the line names a SHA-256.
3. A second container, with no network, runs the tool. Figxit asks it for one help text at a time and parses the text outside. For `aws`, `az` and `gcloud` it runs a script there that prints the tool's own table of commands.

Both containers have no access to your files, environment, credentials or the Docker socket. They run as a normal user with no capabilities, a read-only system, and limits on memory, processor and processes. A question has 10 seconds and 4 MB. One that gets no answer is asked again with 60 seconds. If the tool runs out of processes, the reading is refused, because some of its help would be missing. The result must fit the schema. Both containers and their volume are deleted at the end.

### Tools with thousands of commands

`aws` has 22,000 commands and `az` 16,000, so asking for each help text would take hours. `"read": "aws"`, `"az"` and `"gcloud"` each run a Python script inside the container (`engine/src/registry/readers/python/`). It loads the tool's own code, walks its table of commands and prints it as JSON, which must fit the schema like any other reading. `aws` takes half a minute, `az` and `gcloud` one to two.

- `az` also loads the source of its extensions, which `fetch` puts in `$PREFIX/extensions`, one folder each. Packages that only an extension needs are left out and stand-ins take their place. Eight extensions have no public source that can be read, so their commands come from Fig's collection.
- `gcloud` leaves `alpha` and `beta` out of its table. They list what `gcloud` itself does.

### Homebrew as a source

Homebrew gives us versions and packages. We tried its completion files and man pages in place of asking the tool:

| Tool | Completion files | Man pages |
|---|---|---|
| `gh` | only call `gh __complete` | one per command, same options as the reader |
| `docker` | only call `docker __complete` | 3 of 286 commands |
| `git` | 369 options, for bash | one per command, already used for what `-h` leaves out |
| `cargo` | 105 options | 37 of 47 commands |
| `npm` | only call `npm completion` | 69 of 146 commands |

They have no arguments, aliases or choices in a form we can use for all tools, so asking the tool stays the main source and man pages fill gaps (`man` in `source.json`).

We don't run `brew install`. A package is unpacked at the path it was built for, and its library paths are set. `without` in `source.json` leaves out a large package that the help doesn't need: `cargo` without `llvm` reads in 17 seconds instead of 4 minutes, but `cargo clippy` then can't start, so its options are an edit.

### Commands of the system

`ls`, `sed` and `ps` have other options on macOS than on Linux. Such a command has two folders, `ls` and `ls-linux`, and `os` in `source.json` says which system each is for. The engine uses the one for the system it runs on.

- **macOS**: `"read": "man"` reads the manual page as text. The command never runs. `checked` is the macOS version, and `since` and `until` compare with it.
- **Linux**: the GNU, util-linux or procps version, from the Linux package in Homebrew, read in a container. Ubuntu has its own rewrite of `ls` and others, with nearly the same options.

Apple's `container` runs Linux only, so a macOS command can't run apart from the Mac.

Some changes get past this:

- A command's output changes but its options don't. CI can catch it for tools that need no account.
- Homebrew and npm don't have the tool, or it doesn't run on Linux. We mark it as manual and flag it when the last check gets old.
- A command comes with macOS. The daily run is on Linux, so `figxit specs update <command>` runs on a Mac after each macOS release.
- The tool doesn't list an option. We depend on users to report it.

## Getting specs to users

CI joins all specs into one signed file. The first line is an Ed25519 signature of the rest, the second an index, then each spec compressed on its own, so the engine reads only the tools you type. The five first tools take 134 KB.

Figxit looks for a new one every day and loads it without a restart. It refuses a file that is unsigned or older than the one it has. `updates = off` stops this too.

Everyone downloads the same file, so we never learn which tools you use. Every build of Figxit includes the newest file, or the one `FIGXIT_SPECS_FILE` names, so a new install works offline and an update has the new specs right away.

`aws`, `az` and `gcloud` are large. They have `split` in `source.json`: each service is a part of its own in the file, and the engine reads only the service you type. All of `aws` takes 8 seconds to prepare, `aws ec2` 9 ms. Earlier versions downloaded the three on their own to keep the file small. They take it from 3.1 to 8.4 MB, and opening it takes 18 ms in place of 8.

Figxit uses your own spec from `~/.config/figxit/specs` first, then ours. A file in a newer format is refused and the one in use stays.

## Keeping it safe

Specs arrive without a Figxit release, so we limit what they can do:

- They contain no code.
- They can run only the tool itself or a program on a list in the engine: `cargo`, `conda`, `docker`, `git`, `kubectl`, `npm`, `rustc`, `rustup` and `tmux`. The list has no shells or interpreters, and a command is a list of words, never a shell line.
- The commands they run must only read. We can't check that automatically, so reviewers do.

CI and the engine both check the first two.

## Fig's tools

Every tool Fig had is in our collection, except `z`, which has its own spec in the engine. We converted them with a script and wrote the lists that Fig made with code again in our format. In 572,000 rows compared, the ones lost were names that could never match, such as `–-watch` with a wrong dash, or were replaced by a better one. The scripts are in the git history before Fig's package was removed.

A converted tool has no `checked` until we read the tool itself.

A list goes online only when it completes the value being typed, with a command of the tool itself that reads and changes nothing, under the user's own sign-in. It has a `cache`, and passes on the options that pick the account, such as `--profile` and `--region`. `aws`, `gh`, `flyctl`, `firebase` and `pulumi` have such lists. A call that fails or takes over 1.5 seconds gives no list.

A list never reads the clipboard, opens a sign-in page or starts a program in the background. Lists that did are gone, such as the templates of `degit` and the apps of `heroku`, where any command can start an update of Heroku.

`engine/scripts/read-converted.ts <tools folder> <texts folder> <tool> brew|npm <package>` reads a converted tool in a container and updates its spec. Names, options and descriptions come from the tool. Live lists, choices and notes stay from the converted spec. When the help leaves out an old option or command, the script asks the tool about it, and drops it only if the tool refuses it or it is not listed anywhere. If less than half of the old names are there, the package is probably another tool with the same name, and nothing changes. The texts folder keeps every answer, so a second run needs no download.

`man` in place of `brew` reads the macOS manual page. There, an old option that the page leaves out stays when the command's own file has its name. `FOLDER=ls-linux` writes the Linux spec of `ls` to its own folder.

## What is left

Reading the current version of the converted tools that are left. They have no Homebrew or npm package for Linux, or need a project, a plugin or an account to list their commands.

## Decided while building

- **Shared options.** Each command repeats its options. Compressed, the repeats cost almost nothing, and a spec stays easy to read.
- **The installed version.** The engine asks a tool for its version only when its spec has a `since`, an `until` or a name shared with another tool. It asks once per installed file, in the background. Until the answer comes, the version counts as unknown.

## Still to decide

- Who can merge, and does a person review the daily additions?
- If we have no spec for a tool, should Figxit read it on the user's machine without being asked? `figxit specs new` does it on request.
- The first import has no `since`. Someone with an older tool sees options their version doesn't have.
