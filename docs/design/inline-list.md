# Inline list

The list Figxit draws under the prompt. Code: `engine/src/inline.ts` (layout) and `engine/src/palette.ts` (colors).

Visual reference: [Figxit inline list design system](https://claude.ai/artifact/8yhNG6MrYHN2DmQs3UgMEA).

## Principles

- Two designs, `look = plain` (the default) or `card`, each with Nerd, Symbols or no icons. Rows, colors and keys are the same in all.
- One accent, for the selected icon or caret and the typed letters. Everything else is ink, muted ink and faint lines, plus the theme's folder color. Folders are colored as in `eza --icons`: the color marks a kind, not the selection. Folder and file colors always come from the active theme, never from Figxit.
- An icon on every row. A command with no known verb gets a prompt sign, a script or make target with none gets a scroll. Icons are muted: red is the only color with a meaning, and it means production.
- The prompt line never gets a background, and the list has none by default.

## Anatomy

Plain:

```
                                                    empty row
   DEVELOP ─────────────────────────────────────    group title
   ▶  dev       Start the dev server                row
 (    test      Run the tests                    )  selected row (band)
                                                    empty row
   ↵ run   ⇥ insert   esc close              2/5    footer
```

Plain with `icons = none`:

```
                                                    empty row
   DEVELOP ──────────────────────────────────
   dev       Start the dev server
 ( test      Run the tests                   )       selected row (band)
   release   Publish a release  prod

   ↵ run   ⇥ insert   esc close              2/5
```

Card:

```
╭─ make ──────────────────────────────────── 2/5 ─╮
│  DEVELOP ─────────────────────────────────────  │
│  ▶  dev       Start the dev server              │
│     test      Run the tests                     │  selected row (band inside the frame)
╰──────────────── ↵ run   ⇥ insert   esc close ─╯
```

- **Width:** the terminal's width, up to 160 columns.
- **Plain row:** 3 spaces, icon, 2 spaces, name padded to the name column, 3 spaces, description. The band runs from the 2nd column to 2 columns before the edge. With Nerd icons its ends are round (`U+E0B6`, `U+E0B4`), otherwise square.
- **No icons:** in both designs the icon and its 2 spaces go, so names start in the 4th column. A production row says `prod` in red after its description. The frame and the footer keys stay as `auto` picks them.
- **Card row:** as Plain, with the frame in the first and last column and a band that fills the space between. The top edge has the command in bold and the count, the bottom edge the update and the keys. The frame is round with Nerd icons, square with Symbols, and `+`, `-` and `|` with ASCII. `hints = off` leaves a plain bottom edge.
- **Names first:** the name column is the longest name in the whole list, scrolled out rows included, up to 40% of the list's width. It stays put while you scroll, and never shrinks while you type a word. A longer name is cut at the column, unless its row has no description. The selected row shows the whole name, with its description after it, muted.
- **Description:** starts 3 columns after the name column and ends 3 columns before the edge. A cut description always ends in `…`, at every width. A row with fewer than 12 columns left shows its description only when it fits whole.
- **Long names:** how a name is cut, at the column or at the row's edge. A path keeps its last folder whole and as many folders before it as fit, and loses its start: `~/Doc…/Projects/figxit`. A last folder that alone does not fit is cut in the middle. Other names end in `…`.
- **When it opens:** only when at least one row adds something to the line. A fully typed command such as `exec zsh` or `git status`, whose only row would be the typed line, opens no list and no preview. Which rows show, and their order, follow `matching.md`.
- **Icon and description:** the icon says what the row is. The description is the spec's description. A row without one shows none, since the icon already says `command`, `file`, `folder`, `subcommand` or `option`. Branches say `Branch`, `Remote branch` or `Current branch`, and the first `z` row says `Best match`. A complete command gets a `Run` row first, selected, so Enter runs the line (see `matching.md`).
- **Group title:** the group name in uppercase, muted, a space, then a faint `─` rule to 3 columns before the edge, at every width. It starts over the icons, or over the names with no icons. Titles are not selectable, the counter skips them, and they count against the height. A title goes away when filtering empties its group. When scrolling, the current group's title stays on top.
- **Note:** a muted row of its own above the footer, for example `m isn't installed. Options come from its spec.`
- **Footer:** the keys on the left, 3 spaces apart, keys in ink and actions muted, and the count on the right, muted. With `nerd` the keys are glyphs (`U+F0E79` up and down, `U+F0E73` left and right, `U+F0311` return, `U+F0312` tab, all line arrows of one weight) and the word `esc`, whose glyph is unreadable at one cell. With `unicode` and `ascii` they are words, because not every default font has arrows. When the full hints don't fit, only the keys show, and `enter insert` on a selected production row, so the changed Enter is always named. Narrower still, a selected production row keeps `enter insert` alone and other rows show only the count. The hints name the first key of each action from the `keys-*` settings. Down and Up need no hint; other keys for next and previous show as `<key> next   <key> previous`. An action with no key has no hint. When Enter inserts, only Enter shows, since Tab does the same.
- **Badge:** the list has none. The settings screen shows the logo and `FIGXIT` in its title: the logo is a chevron and three bars, drawn as `❯≡` with Nerd icons, `›=` with Symbols and `>=` with ASCII, the chevron in the badge text color and the bars in the accent mixed 45% toward the theme background. In Ghostty and kitty it is a picture, 2 cells wide, sent with the kitty graphics protocol and shown through Unicode placeholder cells. Inside tmux this needs `allow-passthrough on` and a Ghostty or kitty client.
- **Update:** updates never print at the prompt; the footer carries them, 2 spaces before the count, not bold. In Card they start the bottom edge.
  - **Available** (`updates = notify`, a Homebrew install, or `auto` before the update is applied): a box, the version and `available`, in the accent: `▣ v2.1.0 available`.
  - **Updated** (after `auto` applied it): `▣ updated to v2.1.0`, muted, on the first 3 list opens within a day of the update.
  - **Off** (`updates = off`): nothing.
  - **Box:** Nerd `U+ED75` (solid box), none with Symbols and ASCII (`v2.1.0 available`).
  - **Narrow:** the update outranks the hints. Full hints go first to the short form; then the update shortens to the box (Nerd only) and version (`v2.1.0`); then the hints go and the box and version stay. On a selected production row `enter insert` outranks the update.
  - **Source:** the engine reads `updates.json` again only when its modification time changes, and picks the update once per list open. Nothing touches the network while you type. With `hints = off` no update shows.
- **Count:** `n/N` counts selectable rows only, so headers never change it. The 5th of 5 rows reads `5/5`. With nothing selected it shows `N`.
- **Empty rows:** in Plain, one above the list, one between the list and the note or footer, and one below the footer only when there is a panel. When the terminal is too short to fit them and at least 3 list rows, they are left out. Card has none.
- **Height:** `rows = auto` (the default) shows as many rows as there are, up to half the terminal and at least 8. A number is a fixed height, up to 50. Neither goes past the terminal rows - 4. The list does not ask where the cursor is, so half is the limit that keeps the output above it in view.

## States

| Element | Other rows | Selected row | Production row |
| --- | --- | --- | --- |
| Icon | muted | accent | red |
| Name | ink | ink, always bold | red, bold when selected |
| Description | muted | ink | muted, ink when selected |
| Background | none, or the panel | band | as its state |

With no band (an unknown background or 8 colors), a caret in the 2nd column marks the selected row: `❯` Nerd, `›` Symbols, `>` ASCII.

Typed letters in a name are accent and bold, red and bold on production rows. On a folder name they keep the folder color and are bold and underlined, because the name is already colored and may already be bold. On a selected production row the footer says `enter insert`, and Enter inserts without running. The `[prod]`, `[production]`, `[danger]` or `[caution]` tag is hidden.

## Icons

`icons = auto` (the default) uses `nerd` when a Nerd Font is available, `ascii` on basic terminals such as the Linux console, and `unicode` (Symbols) elsewhere. A Nerd Font is available in Ghostty, kitty and WezTerm, which bundle the symbols (under tmux the terminal is the tmux client's), or when one is installed: font files named Nerd Font or NF in `~/Library/Fonts` and `/Library/Fonts` on macOS, or a Nerd family in `fc-list`. Over SSH the font is on the other machine, so only the terminal counts. `icons = none` draws no row icons. `figxit config` offers Nerd, Symbols and None, and shows the detected one until you pick; ASCII is not offered, since only basic terminals need it. Picking Nerd with no font found shows the command that installs the Symbols Nerd Font and asks to run it when setup ends: `brew install --cask font-symbols-only-nerd-font` on macOS, and on Linux a `curl` download of `SymbolsNerdFontMono-Regular.ttf` into `~/.local/share/fonts` followed by `fc-cache`. Setup asks only when `brew` or `curl` is installed; over SSH it says to install a Nerd Font on the computer you connect from. A set `icons` value wins. Every glyph is one cell wide, and each set has one weight. The Symbols set looks the same on every system: it uses only ASCII and the characters that every default monospace font on macOS and Linux has, so the terminal never borrows one from a fallback font, where it comes out slanted or at another size. Those fonts are SF Mono, Menlo and Monaco on macOS, and DejaVu Sans Mono, Noto Sans Mono, Liberation Mono, Ubuntu Sans Mono and Hack on Linux. The characters all of them share, beyond ASCII, are `‹ › « » • × · … ◊ ─ ± ≈ ≠ ≤ ≥ ∞ ¶ § ° █ ▒`, which is why the Symbols set is plain. The list and the settings screens are checked against this list in `engine/test/inline.test.ts` and `engine/test/setup.test.ts`. The square corners `┌ ┐ └ ┘` and `│` of the Card frame come from the same fonts. Nerd glyphs for commands are all line icons from Material Design, one shape per meaning and none inside a circle: branch, commit, plus and search exist only as lines, so a solid shape next to them looks heavier. Files, folders and the `z` star are all solid, like the file type glyphs they are listed with.

| Row | `nerd` | `unicode` (Symbols) | `ascii` |
| --- | --- | --- | --- |
| typed line | `U+F0311` return | `»` | `<` |
| command or subcommand with no verb below | `U+F07B7` prompt sign | `$` | `$` |
| script or make target with no verb below | `U+F0BC3` scroll | `¶` | `%` |
| help | `U+F02D6` question mark | `?` | `?` |
| docs | `U+F0B64` book | `?` | `?` |
| run | `U+F0F1B` play | `>` | `>` |
| test | `U+F0096` flask | `+` | `+` |
| stop | `U+F0425` power | `×` | `x` |
| clean | `U+F0A7A` trash | `×` | `x` |
| build | `U+F01A7` cube | `#` | `#` |
| check | `U+F140C` bolt | `~` | `~` |
| shell, console | `U+F018D` console | `$` | `$` |
| data | `U+F1632` database | `=` | `=` |
| install, pull, clone | `U+F0120` arrow into a tray | `v` | `v` |
| release | `U+F14DF` rocket | `^` | `^` |
| add, new | `U+F0415` plus | `+` | `+` |
| list, log, show, search | `U+F0349` magnifier | `?` | `?` |
| commit | `U+F0718` commit | `o` | `o` |
| generate, config | `U+F08BB` gear | `*` | `*` |
| folder, `z` folder | well-known folders get their own, else `U+F024B` folder | `/` | `/` |
| file | its type, else `U+F0214` file | `•` | `-` |
| option | `U+F023D` flag | `-` | `-` |
| tag | `U+F04FC` tag | `#` | `#` |
| `z` best match | `U+F04CE` star | `◊` | `o` |
| history | `U+F02DA` clock | `«` | `h` |
| local branch, branch, checkout, merge | `U+F062C` branch | `*` | `*` |
| SSH host | `U+F0379` monitor | `@` | `@` |
| remote branch, remote | `U+F0163` cloud | `@` | `@` |
| current branch | `U+F012C` check | `+` | `+` |

The verb comes from the name of a target, script or subcommand (`engine/src/verbs.ts`), so `git pull` and `make install` show the same icon. A git alias shows the icon of the command it stands for.

Branch lists drop `origin/HEAD`, show one row per name (local wins when a remote branch has the same name) and put the current branch last, since checking it out does nothing.

- **File types (Nerd):** `engine/src/filetypes.json` maps file names, then extensions (`main.ts`, `notes.final.md` tries `final.md`, then `md`) to a glyph. The map comes from nvim-web-devicons (MIT), limited to glyphs in Nerd Fonts 3.2.1 so older patched fonts draw them too.
- **Well-known folders (Nerd):** Documents, Downloads, Music, Pictures, Movies, Videos, Projects, Desktop, Applications, Library, Public, `.git`, `.github`, `.config`, `.Trash` and `node_modules`, matched by the last path segment, in `ls` and `z` lists alike.
- **Color:** folder icons and folder names take the theme's folder color in every state but production rows. File icons follow the row (muted, accent when selected), except in the terminal theme with `LS_COLORS` set, where they take the color `ls` gives that file type. File names stay ink.

| Theme | Folder color | File icon color |
|---|---|---|
| en3sis | the en3sis blue (`#1764ff` light, `#4d8bff` dark) | muted |
| Omarchy | `color4`, else `blue`, else `accent` from `colors.toml` | muted |
| terminal | `di` from `LS_COLORS`, else ANSI blue (34) | the `LS_COLORS` entry whose `*` suffix matches the name, else muted |

`LS_COLORS` comes from the shell in the hello line. Only foreground codes and bold are used, so a background in `LS_COLORS` never reaches the list.

## IDE-style

The floating list shows the same rows, icons and groups, drawn by the helper (`helper/`, `helper-linux/`).

- Names start in one column and descriptions in a second one, 16 pt after the longest name in the whole list, up to 45% of the row. The engine sends that name with every list, so the column stays put while you scroll and type a word.
- **Background:** on macOS 26 and later, the system's standard glass with no tint of our own, so it follows the Liquid Glass slider in System Settings. A tint, or the clear style, stops it from following the whole slider or changes its color. Earlier macOS uses the system menu background.
- **Gap:** 6 pt between the line you type and the list, above or below.
- **Height:** the same `rows` setting. `auto` is up to half the terminal and at least 8 rows, section titles included. The list opens under the cursor while 8 rows fit there, else on the side with more room, and never passes that side. A number is a fixed height, which may pass half the terminal but not the screen.
- Names come first: a cut name loses its middle, never its start or end. A name wider than its column is cut there, unless its row has no description. The selected row shows it whole, with its description after it, fainter. A description always ends in `…` when cut, and a row with fewer than 80 pt left shows it only when it fits whole.
- Typed letters are bold, in the accent color, or in the text color when the accent is too light to read. On the selected row they are only bold.
- 8 rows show at once. With more, a footer shows the position, `2/40`, or the count when nothing is selected. A note shares that footer.
- A tool's own row has its logo on its own color, as `git`, `npm` and `docker`. Commands, branches and values under it are on gray tiles, so a red one there means production.
- The selected row uses the system accent. Its text is white, or black on a light accent.
- Colors come from the desktop: macOS materials and accent, the KDE color scheme, the Omarchy theme, or GNOME's own colors with its accent.
- The list fades in over 80 ms. Moving the selection and closing are immediate.

## Every mode

Group titles and production rows never depend on the theme, the panel setting or the color depth. They always show.

The panel shows only with `panel = tint`. It is off by default.

| Mode | Panel | Band | Accent | Muted / faint | Red |
| --- | --- | --- | --- | --- | --- |
| en3sis light | `#f3f4f8` | `#d9e3f9` | `#1764ff` | `#67696c` / `#adafb2` | `#d92d20` |
| en3sis dark | `#16181d` | `#212f4a` | `#4d8bff` | `#a2a3a5` / `#5c5e61` | `#ff6b5e` |
| Omarchy | `lighter_background` | `accent` mixed 20% into the panel color, 12% on a light theme | `accent` | `color8` (or `dark_foreground`), raised to 4.5:1 on the panel / muted mixed 50% into the panel | `color1` (or `red`) |
| `theme = terminal`, background known | 256-color gray 255 light / 235 dark | gray 253 / 237 | ANSI blue (34) | dim (2) / bright black (90) | ANSI red (31) |
| Unknown background or 8 colors | none | none: caret plus bold | ANSI blue (34) | dim (2) | ANSI red (31) |

- en3sis is an Omarchy-format theme, `engine/src/themes/en3sis-light.toml` and `en3sis-dark.toml`, with values from the en3sis design tokens. It goes through the same rules as an Omarchy theme, so the en3sis rows above are those rules applied to its files.
- Ink is the terminal foreground, or `foreground` on Omarchy. The en3sis files set no `foreground`, so en3sis keeps the terminal's ink.
- Badge: accent fill with bold text in the theme's `background` (white for en3sis light). With an unknown background, on 8 colors and in the terminal theme it is reverse video (7) and bold, so it uses the terminal's own ink and background and always has contrast.
- en3sis light or dark comes from `COLORFGBG`, else from the terminal's reply to an OSC 11 query (zsh and bash ask once per shell). Omarchy colors come from `~/.local/state/omarchy/current/theme/colors.toml`. Without truecolor, each color maps to the nearest 256-color index.
- The Linux console uses ASCII: `>` for the caret, `+`, `-` and `|` for the frame, `~` for a cut.

## Preview after the cursor

While the list is open in zsh, the rest of the selected name shows after the cursor in the muted color, like an autosuggestion. Typing `make re` with `release` selected shows `make re▊lease`, with `lease` muted. The cursor stays right after the typed text and never moves to the end of the preview.

- Only when the name starts with the typed word. Fuzzy matches and download rows show none.
- Color: the theme's muted color (`fg=#67696c` for en3sis light, the nearest index on 256 colors), and `fg=8` where the muted color is dim (2), since zsh highlighting has no dim.
- It replaces a zsh-autosuggestions suggestion while the list is open and puts it back when the list closes with the line unchanged.
- Typing the next letter of the preview keeps the rest of it at once, before the engine answers. Any other edit clears it.
- It never wraps: it is cut to the space left on the line.
- `preview = on | off` in the config, on by default. Not part of setup.
- zsh only: fish keeps its own autosuggestion, and bash has none.

## Drawing

- Each frame is one synchronized update (`ESC[?2026h` to `ESC[?2026l`), so terminals that support it (Ghostty, iTerm2, kitty, WezTerm) show the whole list at once. Others ignore the mode.
- Rows are drawn over the old ones: every row fills its width and clears the rest of the line. Only the last row starts with `ESC[J`, which clears what a longer list left below.
- In zsh, the line with its preview and the list are redrawn in the same update.
- A frame for an older line is never drawn, and a frame that arrives while typed keys are waiting is held until they are read.
