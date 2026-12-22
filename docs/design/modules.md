# Engine modules

Status: every import follows the table below, and `engine/test/modules.test.ts` checks it. The files are not in module folders yet (step 3).

`engine/src` is split into modules, and each will get its own folder. A module has one job, and a table says which modules it may import. A test fails when an import breaks the table.

This changes where code lives, not what it does: the CLI, config keys, socket protocol, look and ranking stay as they are.

## Modules

| Module | Job | Does not |
|---|---|---|
| `core` | Paths, file trust, settings, key names, sockets, the shell protocol, splitting a shell line, finding the repository of a folder | Print, draw, or know what a completion is |
| `rows` | What a row is: its fields, icons, verb icons, caution color, and which letters match what was typed | Decide which rows show |
| `specs` | Find, load, merge and patch completion specs, run their generators, download extras. Holds the built-in specs | Rank, or read the history |
| `history` | Store, import, filter and rank the commands you ran | Print or draw |
| `completion` | Turn a line, a cursor and a folder into ranked rows | Know about sessions, terminals or drawing |
| `render` | Draw the inline list: frames, colors, themes, fonts, choosing inline or IDE-style | Decide which rows show, or write to a socket |
| `popup` | Place the IDE-style list and talk to its helper | Know how rows were found |
| `updates` | Know the installed and latest version, check once a day, start an update in the background | Print |
| `daemon` | Sessions and the protocol. Connects completion, render, popup, history and updates | Hold logic another module could own |
| `bridge` | The process between bash or fish and the engine | Import anything but `core` |
| `cli` | Every `figxit` command, its messages and its screens | Get imported by another module |

## What each may import

| Module | May import |
|---|---|
| `core` | nothing |
| `rows` | nothing |
| `bridge`, `updates`, `history` | `core` |
| `specs`, `render`, `popup` | `core`, `rows` |
| `completion` | `core`, `rows`, `specs`, `history` |
| `daemon` | `core`, `rows`, `specs`, `history`, `completion`, `render`, `popup`, `updates` |
| `cli` | `core`, `rows`, `specs`, `history`, `render`, `popup`, `updates` |

`main.ts` stays at `engine/src/main.ts`, because the build, `make dev` and the shell scripts start it by that path. It is the entry, so it may import every module, and it loads `daemon` and `bridge` only when it runs them.

Type imports count like any other import. Files inside one module import each other freely.

## Files

| Module | Files |
|---|---|
| `core` | `paths`, `libc`, `socket`, `protocol`, `keys`, `config`, `tokenize`, `repo` |
| `rows` | `brands`, `verbs`, `row` |
| `specs` | `specs`, `versioned`, `generators`, `extras`, `figxit/` |
| `history` | `history/index`, `store`, `import`, `secrets` |
| `completion` | `suggest`, `match`, `secret-args`, `sources`, `aliases` |
| `render` | `inline`, `palette`, `logo`, `fonts`, `ui`, `themes/` |
| `popup` | `popup/` as it is |
| `updates` | `update` |
| `daemon` | `daemon`, `notices`, `downloads`, `update-mark` |
| `bridge` | `bridge` |
| `cli` | `say`, `screen`, `prompt`, `menu`, `setup`, `shells`, `lifecycle`, `doctor`, `uninstall`, `migrate`, `changelog`, `config-command`, `update-command`, `history/command`, `history/browse` |

JSON and theme files go with the file that reads them.

There are no `index.ts` files that only re-export. Other modules import the file they need, so a search for a name finds its one home. `history` and `popup` keep the `index.ts` they have.

## Code that moved first

These moves made every import fit the table (step 1).

| Moved | From | To | What it broke |
|---|---|---|---|
| `configCommand` | `config.ts` | `config-command.ts` | settings importing message printing and fonts |
| `update` and `whatChanged` | `update.ts` | `update-command.ts` | the updater importing message printing |
| `updateMark` | `ui.ts` | `update-mark.ts` | drawing importing the updater |
| `repoRoot` | `sources.ts` | `repo.ts` | history importing completion |
| `Candidate` | `sources.ts` | `row.ts` | specs importing completion |
| `typedAt` | `inline.ts` | `row.ts` | the popup importing the inline list |

The first three also ended the import loop between `config`, `say`, `ui` and `update`.

`menu` and `setup` import each other. Both are in `cli`, so the table allows it.

## The test

`engine/test/modules.test.ts` reads the imports of every file in `engine/src`, `await import(…)` included, and fails with the file and the import that break the table. The test holds its own copy of the table, so change both together. A new file under `engine/src` fails until it belongs to a module there.

## Order of work

Each step is its own commit, passes the type-check and the tests it touches, and can be the last one.

1. Done: the six moves, with the files where they are.
2. Done: the test. Until step 4 it maps each file to its module by name.
3. Move files, one module per commit: `core` and `rows`, then `specs`, `history`, `completion`, `render`, `updates`, `daemon`, `bridge`, `cli`. Use `git mv`, so history follows the file, and update the file table in `AGENTS.md` in the same commit.
4. Make the test read the module from the folder.
5. Run the full test suite, `make smoke`, `make outside` and `make outside-linux`.

Two things break without a type error when a file moves:

- **Paths from `import.meta.dir`.** `paths.ts` finds `dist/figxit` and the specs in `node_modules` this way, and `shells.ts` finds the shell scripts. They are only used from a source checkout, so `make dev` shows the fault and an install does not.
- **Open branches.** Moving files conflicts with work in progress. Merge or rebase open branches first.

## Left out

- **Separate packages.** One binary and one release need no package borders, and the test gives the same guarantee.
- **Splitting `complete()` in `suggest.ts`.** The order of its steps decides ranking, so it needs its own change and its own tests (`matching.md`).
- **A strict type for specs.** Most come from third-party files.
- **The shell scripts and the helpers.** They already meet the engine only through the socket protocol.
