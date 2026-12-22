# Specs

A proposal. Nothing here is built yet.

A spec lists a tool's commands and options. Ours come from Fig's collection, which stopped updating in May 2025. We will keep our own collection and send changes to users without a Figxit release.

It has to:

- include every tool Fig has, unless we decide to drop one;
- let anyone add, change or remove a tool with one pull request, without writing TypeScript;
- reach users within a day;
- show which version of each tool we last checked.

## One folder per tool

The specs live in a public repository, `figxit/specs`:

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

An edit changes only the fields it names. If its command no longer exists, the build fails.

`since` is the first version that has an option, `until` the first that doesn't. The bot adds them when it sees a change, so the first import has none. If we don't know which version is installed, we hide everything with an `until` and show the rest.

Live values, such as open pull requests, come from running a command and reading its JSON or its lines. Some need code. That code is part of the engine, and the spec calls it by name. An older engine without it skips those values and uses the rest of the spec.

Two tools can share a name: `atlas` is a MongoDB tool and also a database schema tool. `source.json` can say how to tell them apart, so nobody gets the wrong spec.

## Working on a spec

- `figxit specs new <tool>` drafts a folder from the tool on your machine.
- `figxit specs test <tool>` runs its tests.
- `figxit specs update <tool>` reads the tool again.
- `figxit specs report <tool>` opens a GitHub issue with the versions filled in. You see it before you send it.

To remove a tool, delete its folder. The next update removes it for users.

## Finding out what changed

CI runs once a day for all tools:

1. One job compares the latest version of each tool with `checked`. Homebrew has most versions in one file. The others come from npm, PyPI, crates.io or GitHub.
2. A few jobs install the tools that have a new version, each in its own container, and compare their commands with `generated.json`.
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

A reader is the code that gets the commands out of a tool. Many tools are built with Cobra or clap, so those two come first, then one for plain `--help` text. Asking a tool for its commands can make it call a server, so readers run with no network, an empty home folder and a time limit.

Some changes get past this:

- A command's output changes but its options don't. CI can catch it for tools that need no account.
- CI can't install or read the tool. We mark it as manual and flag it when the last check gets old. macOS tools are checked for each macOS release.
- The tool doesn't list an option. We depend on users to report it.

## Getting specs to users

CI joins all specs into one signed file. Figxit looks for a new one every day and loads it without a restart. It refuses a file that is unsigned or older than the one it has. `updates = off` stops this too.

Everyone downloads the same file, so we never learn which tools you use. `aws`, `az` and `gcloud` are large and stay separate downloads. Each Figxit release includes the latest file, so a new install works offline.

Figxit uses your own spec from `~/.config/figxit/specs` first, then ours, then Fig's until the move is done.

## Keeping it safe

Specs arrive without a Figxit release, so we limit what they can do:

- They contain no code.
- They can run only the tool itself or a program on a list in the engine. The list has no shells or interpreters, and a command is a list of words, never a shell line.
- The commands they run must only read. We can't check that automatically, so reviewers do.

CI and the engine both check the first two.

## Moving Fig's 728 tools

It depends on how much code a tool's spec has:

| Functions in the spec | Tools | How we move it |
|---|---|---|
| none | 455 | script |
| 1 or 2 | 159 | mostly script, then review |
| 3 to 10 | 99 | partly by hand |
| 11 or more | 15 | by hand |

Fig has 466 different functions that read a command's output. 346 of them only parse JSON or split lines, which our format can do. Another 251 generate values in their own way, and we go through those one by one.

A tool has moved when its tests show the same rows as before, or we accept the difference. When all have moved, Fig's specs go.

## Order of work

1. The format, tried on `gh`, `git`, `docker`, `npm` and `cargo`. It can change until those five work.
2. The script that converts Fig's specs, and the comparison of old and new rows.
3. The repository, its checks and the signed file.
4. The daily run, for Cobra and clap tools.
5. The `figxit specs` commands.
6. Removing Fig's specs.

## Still to decide

- `docker` and `kubectl` repeat many options. How do commands share them?
- How do we know the installed version without running the tool each time?
- Who can merge, and does a person review the daily additions?
- If we have no spec for a tool, should Figxit read it on the user's machine?
