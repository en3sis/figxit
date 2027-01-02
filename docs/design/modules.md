# Engine modules

`engine/src` is divided into modules. Each has one job and a short list of modules it may import, and `engine/test/modules.test.ts` fails when an import isn't on the list.

All imports follow the rules today. The files still have to move into a folder per module (step 3 below). Moving them changes nothing for users.

## What each module does

| Module | Job | Must not |
|---|---|---|
| `core` | Paths, file trust, settings, key names, sockets, the shell protocol, splitting a shell line, finding a folder's repository | Print, draw, or know what a completion is |
| `rows` | What a row is: its fields, icons, verb icons, caution color, and which letters match | Decide which rows show |
| `specs` | Find, load and merge specs, run their generators. Has the built-in specs | Rank, or read the history |
| `history` | Store, import, filter and rank the commands you ran | Print or draw |
| `completion` | Turn a line, a cursor and a folder into ranked rows | Know about sessions, terminals or drawing |
| `render` | Draw the inline list: frames, colors, themes, fonts, choosing inline or IDE-style | Decide which rows show, or write to a socket |
| `popup` | Send the cursor grid and completion rows to the native helper | Know how rows were found |
| `updates` | Know the installed and latest version, check every 4 hours, start an update in the background | Print |
| `daemon` | Sessions and the protocol. Connects completion, render, popup, history and updates | Do work another module could do |
| `bridge` | The process between bash or fish and the engine | Import anything but `core` |
| `cli` | Every `figxit` command, its messages and screens | Be imported by another module |

## IDE-style placement

The engine reports zero-based cursor coordinates and grid dimensions, including tmux and Herdr pane offsets. Each helper finds the window or focused pane and adds its screen origin to the result.

Both helpers compile [PlacementCore](../../helper/Sources/PlacementCore/include/PlacementCore.h). Its inputs are the grid, a measured surface in logical units with its display scale, and a placement policy. The policy describes cell units, padding, window decorations and when estimates are safe. The result gives the top and bottom of the cursor cell relative to the surface. A split needs focused pane bounds. If geometry is unavailable, the helper skips placement.

For another terminal, start with the [macOS profile](../../helper/Sources/figxit-helper/TerminalProfile.swift) or [Linux profiles](../../helper-linux/src/terminals.cpp). Keep config reads, terminal names and desktop APIs there. Change the shared calculation only for rules that apply across terminals. Run its tests with `cd helper && swift test --filter PlacementCoreTests`.

## What each may import

| Module | May import |
|---|---|
| `core` | nothing |
| `rows` | nothing |
| `bridge`, `updates`, `history` | `core` |
| `specs`, `render`, `popup` | `core`, `rows` |
| `completion` | `core`, `rows`, `specs`, `history` |
| `daemon` | `core`, `rows`, `specs`, `history`, `completion`, `render`, `popup`, `updates` |
| `cli` | `core`, `rows`, `specs`, `history`, `completion`, `render`, `popup`, `updates` |

Type imports count too. Files in the same module can import each other, as `menu` and `setup` do.

`main.ts` may import everything. It stays at `engine/src/main.ts`, where the build, `make dev` and the shell scripts expect it, and loads `daemon` and `bridge` only when it runs them.

## Which files belong where

| Module | Files |
|---|---|
| `core` | `paths`, `libc`, `socket`, `protocol`, `keys`, `config`, `tokenize`, `repo` |
| `rows` | `brands`, `verbs`, `row` |
| `specs` | `specs`, `generators`, `figxit/`, `registry/` |
| `history` | `history/index`, `store`, `import`, `secrets` |
| `completion` | `suggest`, `match`, `secret-args`, `sources`, `aliases` |
| `render` | `inline`, `palette`, `logo`, `fonts`, `ui`, `themes/` |
| `popup` | `popup/` as it is |
| `updates` | `update` |
| `daemon` | `daemon`, `notices`, `downloads`, `update-mark` |
| `bridge` | `bridge` |
| `cli` | `say`, `steps`, `screen`, `prompt`, `menu`, `setup`, `quick`, `shells`, `lifecycle`, `doctor`, `uninstall`, `migrate`, `changelog`, `config-command`, `update-command`, `specs-command`, `specs-test`, `history/command`, `history/browse` |

JSON and theme files go with the file that reads them.

Import the file you need. Don't add an `index.ts` that only re-exports: with one, searching for a name finds two places. `history` and `popup` keep the ones they have.

## The test

The test reads every import in `engine/src`, `await import(…)` included, and names the file and import that break a rule. It has its own copy of the import table, so change both. A new file fails until you give it a module there.

## Order of work

Each step is one commit, or several small ones. Each commit passes the type-check and the tests it touches, and we can stop after any step.

1. Done: move the code that broke the rules (below).
2. Done: write the test. It finds a file's module by name until step 4.
3. Move the files, one module per commit: `core` and `rows`, then `specs`, `history`, `completion`, `render`, `updates`, `daemon`, `bridge`, `cli`. Use `git mv` to keep each file's history, and update the file table in `AGENTS.md` in the same commit.
4. Make the test find the module from the folder.
5. Run the full test suite, `make smoke`, `make outside` and `make outside-linux`.

Moving a file can break two things the type-check won't catch:

- Paths built from `import.meta.dir`. `paths.ts` uses it to find `dist/figxit` and the specs in `node_modules`, and `shells.ts` to find the shell scripts. Only a source checkout uses these, so test with `make dev`. An install won't show the problem.
- Open branches will conflict. Merge or rebase them first.

### What moved in step 1

| Moved | From | To | The import it removed |
|---|---|---|---|
| `configCommand` | `config.ts` | `config-command.ts` | settings importing messages and fonts |
| `update` and `whatChanged` | `update.ts` | `update-command.ts` | the updater importing messages |
| `updateMark` | `ui.ts` | `update-mark.ts` | drawing importing the updater |
| `repoRoot` | `sources.ts` | `repo.ts` | history importing completion |
| `Candidate` | `sources.ts` | `row.ts` | specs importing completion |
| `typedAt` | `inline.ts` | `row.ts` | the popup importing the inline list |

The first three also ended an import loop between `config`, `say`, `ui` and `update`.

## What we won't do

- Split the engine into packages. It is one program with one release, and the test already keeps the modules apart.
- Split `complete()` in `suggest.ts` as part of this. The order of its steps decides the ranking (`matching.md`), so that needs its own change and tests.
- Add a strict type for specs. Most of them are other people's files.
- Touch the shell scripts or the helpers. They only talk to the engine through the socket.
