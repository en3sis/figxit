# Inline list

The list Figxit draws under the prompt. Code: `engine/src/inline.ts` (layout) and `engine/src/palette.ts` (colors).

Visual reference: [Figxit inline list design system](https://claude.ai/artifact/8yhNG6MrYHN2DmQs3UgMEA).

## Principles

- One accent, used for the selection bar, typed letters and the badge. Everything else is ink, muted ink and faint rules, plus the theme's folder color. Folders are colored as in `eza --icons`: the color marks a kind, not the selection, so the bar still marks only the selection. Folder and file colors always come from the active theme, never from Figxit.
- A quiet panel marks Figxit's area. The prompt line never gets a background.
- Rules, not boxes: group headers are uppercase muted labels followed by a hairline.
- Every row has a gutter bar. Identity lives in the footer badge.

## Anatomy

```
                                                    empty panel row
  DEVELOP ───────────────────────────────────────   group header
  │ > dev       Start the dev server                row
  │ + test      Run the tests                       selected row (band)
                                                    empty panel row
  m isn't installed. Options come from its spec.    note
   ›= FIGXIT   2/5   Up/Down move · tab insert · enter run · esc close
                                                    empty panel row
```

- **Row:** 2 spaces, the bar, space, icon, space, name padded to the name column, 3 spaces, description.
- **Gutter:** the bar is `▌` with Nerd icons, `│` with Symbols and `|` with ASCII. Terminals draw `▌` and `│` at full cell height, so the bars of rows in a run join into one line, broken only by group headers. That is the intended look.
- **Names first:** the row space is the width minus 6 (2 spaces, bar, space, icon, space) minus 2 for the edge. The name column is the longest visible name, up to the whole row space, so names are never cut while they fit.
- **Description:** starts 3 columns after the name column and runs to 2 columns before the panel edge. A cut description always ends in `…`, at every width. With fewer than 12 columns left, no row shows a description.
- **Long names:** a name wider than the row space is cut. A path keeps its last folder whole and as many folders before it as fit, and loses its start: `~/Doc…/Projects/figxit`. A last folder that alone does not fit is cut in the middle. Other names end in `…`.
- **When it opens:** only when at least one row adds something to the line. A fully typed command such as `exec zsh` or `git status`, whose only row would be the typed line, opens no list and no preview. Which rows show, and their order, follow `matching.md`.
- **Icon and description:** the icon says what the row is. The description is the spec's description. A row without one shows none, since the icon already says `command`, `file`, `folder`, `subcommand` or `option`. Branches say `Branch`, `Remote branch` or `Current branch`, and the first `z` row says `Best match`. A complete command gets a `Run` row first, selected, so Enter runs the line (see `matching.md`).
- **Group header:** 2 spaces (the bar column), the group name in uppercase, muted, a space, then a faint `─` rule to 2 columns before the edge, at every width. Headers are not selectable, the counter skips them, and they count against the height. A header goes away when filtering empties its group. When scrolling, the current group's header stays on top.
- **Note:** a muted row of its own above the footer, for example `m isn't installed. Options come from its spec.`
- **Footer:** 2 spaces, the badge, 2 spaces, `n/N` in ink, 3 spaces, then the hints: keys in bold ink, actions muted and never bold. The keys follow the icon set, so the footer has the same weight as the rows. With `nerd` they are Nerd keyboard glyphs (`U+F0DC` up and down, `U+F0312` tab, `U+F0311` return) and the word `esc`, whose glyph is unreadable at one cell, 2 spaces apart. With `unicode` and `ascii` they are words (`Up/Down`, `tab`, `enter`, `esc`) with a faint `·` between hints, because not every default font has arrows. When the full hints don't fit, it shows `tab · enter · esc` (two glyphs and `esc` in Nerd mode) with the same key style, or `tab · enter insert · esc` on a selected production row, so the changed Enter is always named. Narrower still, a selected production row keeps `enter insert` alone; other rows show no hints. The hints name the first key of each action from the `keys-*` settings: `Up/Down move` (`↑↓ move` with Nerd) only while Down and Up lead next and previous, otherwise `<key> next · <key> previous`. Arrows show as `↑ ↓ ← →` with Nerd and as `Up`, `Down`, `Left`, `Right` otherwise, other keys by their name, such as `shift-tab` or `ctrl-n`. An action with no key has no hint.
- **Badge:** the logo, a chevron and three bars, drawn as `❯≡` with Nerd icons, `›=` with Symbols and `>=` with ASCII, then `FIGXIT`, as ` ❯≡ FIGXIT `. As in the app icon, the logo has two tones: the chevron in the badge text color, the bars in the accent mixed 45% toward the theme background. In the Terminal theme the badge is the terminal's own text color with its background color as the chevron, when the terminal reports them; otherwise it is reverse video and both tones are the badge text color. In Ghostty and kitty the logo is a picture of the app icon in the same two tones, 2 cells wide, sent with the kitty graphics protocol and shown through Unicode placeholder cells, so it redraws and clears like text. Inside tmux this needs `allow-passthrough on` and a Ghostty or kitty client. Everywhere else it is the text logo, including iTerm2, which draws pictures by its own color and spacing settings and so can't line one up with the badge. The `badge` setting picks `logo-name` (the default), `logo` (` ❯≡ `), `name` (` FIGXIT `) or `none`, where the count starts the footer.
- **Update:** updates never print at the prompt; the footer carries them, 2 spaces after the count, not bold.
  - **Available** (`updates = notify`, a Homebrew install, or `auto` before the update is applied): a box, the version and `available`, in the accent: `▣ v2.1.0 available`.
  - **Updated** (after `auto` applied it): `▣ updated to v2.1.0`, muted, on the first 3 list opens within a day of the update.
  - **Off** (`updates = off`): nothing.
  - **Box:** Nerd `U+ED75` (solid box), none with Symbols and ASCII (`v2.1.0 available`).
  - **Narrow:** the update outranks the hints. Full hints go first to the short form; then the update shortens to the box (Nerd only) and version (`v2.1.0`); then the hints go and the box and version stay. On a selected production row `enter insert` outranks the update.
  - **Source:** the engine reads `updates.json` again only when its modification time changes, and picks the update once per list open. Nothing touches the network while you type. With `hints = off` there is no footer, so no update shows.
- **Count:** `n/N` counts selectable rows only, so headers never change it. The 5th of 5 rows reads `5/5`. With nothing selected it shows `N`.
- **Empty rows:** one above the list, one between the list and the note or footer, one below the footer. They are panel colored when there is a panel, and plain empty lines when there is none. When the terminal is too short to fit them and at least 3 list rows, they are left out.
- **Height:** up to max(8, 40% of the terminal rows), never more than rows - 4. A `rows` value in the config is a fixed cap that wins.

## States

| Element | Other rows | Selected row | Production row |
| --- | --- | --- | --- |
| bar | faint | accent | red |
| Icon | muted | ink | red |
| Name | ink | ink, always bold | red, bold when selected |
| Description | muted | ink | muted, ink when selected |
| Background | panel | band, from the bar to the right edge | as its state |

Typed letters in a name are accent and bold, red and bold on production rows. On a folder name they keep the folder color and are bold and underlined, because the name is already colored and may already be bold. On a selected production row the footer says `enter insert`, and Enter inserts without running. The `[prod]`, `[production]`, `[danger]` or `[caution]` tag is hidden.

## Icons

`icons = auto` (the default) uses `nerd` when a Nerd Font is available, `ascii` on basic terminals such as the Linux console, and `unicode` (Symbols) elsewhere. A Nerd Font is available in Ghostty, kitty and WezTerm, which bundle the symbols (under tmux the terminal is the tmux client's), or when one is installed: font files named Nerd Font or NF in `~/Library/Fonts` and `/Library/Fonts` on macOS, or a Nerd family in `fc-list`. Over SSH the font is on the other machine, so only the terminal counts. `figxit setup` offers Auto, Nerd Font and Symbols, with the detected one preselected; ASCII is not offered, since only basic terminals need it. Picking Nerd Font with none found shows the command that installs the Symbols Nerd Font and asks to run it when setup ends: `brew install --cask font-symbols-only-nerd-font` on macOS, and on Linux a `curl` download of `SymbolsNerdFontMono-Regular.ttf` into `~/.local/share/fonts` followed by `fc-cache`. Setup asks only when `brew` or `curl` is installed; over SSH it says to install a Nerd Font on the computer you connect from. A set `icons` value wins. Every glyph is one cell wide, and each set has one weight: the Nerd set uses filled Nerd glyphs for verbs, kinds and files alike, and the Symbols set looks the same on every system: it uses only ASCII and the characters that every default monospace font on macOS and Linux has, so the terminal never borrows one from a fallback font, where it comes out slanted or at another size. Those fonts are SF Mono, Menlo and Monaco on macOS, and DejaVu Sans Mono, Noto Sans Mono, Liberation Mono, Ubuntu Sans Mono and Hack on Linux. The characters all of them share, beyond ASCII, are `‹ › « » • × · … ◊ ─ ± ≈ ≠ ≤ ≥ ∞ ¶ § ° █ ▒`, which is why the Symbols set is plain. The list and the settings screens are checked against this list in `engine/test/inline.test.ts` and `engine/test/setup.test.ts`. Nerd glyphs are all filled: a solid shape (play, cube, folder, file), or, where the meaning only exists as a line (a chevron, a check, a question mark, an arrow), that line cut out of a solid circle. No outline or line icons, so every row has the same weight.

| Row | `nerd` | `unicode` (Symbols) | `ascii` |
| --- | --- | --- | --- |
| typed line | `U+F0A9` arrow in a circle | `»` | `<` |
| command, or a subcommand with no verb below | `U+F138` chevron in a circle | `›` | `$` |
| help, docs | `U+F059` question in a circle, `U+F02D` book | `?` | `?` |
| run | `U+F04B` play | `>` | `>` |
| test | `U+F058` check in a circle | `+` | `+` |
| stop | `U+F04D` stop | `×` | `x` |
| clean | `U+F1F8` trash | `×` | `x` |
| build | `U+F1B2` cube | `#` | `#` |
| check | `U+F0E7` bolt | `~` | `~` |
| data | `U+F1C0` database | `=` | `=` |
| install, pull, clone | `U+F0AB` arrow down in a circle | `v` | `v` |
| release | `U+F135` rocket | `^` | `^` |
| add, new | `U+F055` plus in a circle | `+` | `+` |
| list, log, show, search | `U+F05A` info in a circle | `?` | `?` |
| commit | `U+F02E` bookmark | `o` | `o` |
| generate, config | `U+F013` gear | `*` | `*` |
| folder, `z` folder | well-known folders get their own, else `U+F07B` folder | `/` | `/` |
| file | its type, else `U+F15B` file | `•` | `-` |
| option | `U+F024` flag | `-` | `-` |
| `z` best match | `U+F005` star | `◊` | `o` |
| history | `U+F0954` clock | `·` | `h` |
| local branch, branch, checkout, merge | `U+F02A2` git | `*` | `*` |
| remote branch, remote | `U+F0C2` cloud | `@` | `@` |
| current branch | `U+F058` check in a circle | `+` | `+` |

The verb comes from the name of a target, script or subcommand (`engine/src/verbs.ts`), so `git pull` and `make install` show the same icon.

Branch lists drop `origin/HEAD`, show one row per name (local wins when a remote branch has the same name) and put the current branch last, since checking it out does nothing.

- **File types (Nerd):** `engine/src/filetypes.json` maps file names, then extensions (`main.ts`, `notes.final.md` tries `final.md`, then `md`) to a glyph. The map comes from nvim-web-devicons (MIT), limited to glyphs in Nerd Fonts 3.2.1 so older patched fonts draw them too.
- **Well-known folders (Nerd):** Documents, Downloads, Music, Pictures, Movies, Videos, Projects, Desktop, Applications, Library, Public, `.git`, `.github`, `.config`, `.Trash` and `node_modules`, matched by the last path segment, in `ls` and `z` lists alike.
- **Color:** folder icons and folder names take the theme's folder color in every state but production rows. File icons follow the row (muted, ink when selected), except in the terminal theme with `LS_COLORS` set, where they take the color `ls` gives that file type. File names stay ink.

| Theme | Folder color | File icon color |
|---|---|---|
| en3sis | the en3sis blue (`#1764ff` light, `#4d8bff` dark) | muted |
| Omarchy | `color4`, else `blue`, else `accent` from `colors.toml` | muted |
| terminal | `di` from `LS_COLORS`, else ANSI blue (34) | the `LS_COLORS` entry whose `*` suffix matches the name, else muted |

`LS_COLORS` comes from the shell in the hello line. Only foreground codes and bold are used, so a background in `LS_COLORS` never reaches the list.

## IDE-style

The floating list shows the same rows, icons and groups, drawn by the helper (`helper/`, `helper-linux/`).

- Names start in one column and descriptions in a second one, 16 pt after the longest name. The columns only grow while the list is open, so nothing jumps while you type.
- Names come first: a name is cut in the middle only when it is wider than the list, and a description always ends in `…` when cut. With fewer than 80 pt left, no row shows a description.
- Typed letters are bold, in the accent color, or in the text color when the accent is too light to read. On the selected row they are only bold.
- 8 rows show at once. With more, a footer shows the position, `2/40`, or the count when nothing is selected. A note shares that footer.
- The selected row uses the system accent. Its text is white, or black on a light accent.
- Colors come from the desktop: macOS materials and accent, the KDE color scheme, the Omarchy theme, or GNOME's own colors with its accent.
- The list fades in over 80 ms. Moving the selection and closing are immediate.

## Every mode

Group headers and production rows never depend on the theme, the panel setting or the color depth. They always show.

| Mode | Panel | Band | Accent | Muted / faint | Red |
| --- | --- | --- | --- | --- | --- |
| en3sis light | `#f3f4f8` | `#c7d7f9` | `#1764ff` | `#67696c` / `#adafb2` | `#d92d20` |
| en3sis dark | `#16181d` | `#212f4a` | `#4d8bff` | `#a2a3a5` / `#5c5e61` | `#ff6b5e` |
| Omarchy | `lighter_background` | `accent` mixed 20% into the panel | `accent` | `color8` (or `dark_foreground`), raised to 4.5:1 on the panel / muted mixed 50% into the panel | `color1` (or `red`) |
| `theme = terminal`, background known | 256-color gray 255 light / 235 dark | gray 253 / 237 | ANSI blue (34) | dim (2) / bright black (90) | ANSI red (31) |
| `panel = none` | none | as the theme | as the theme | as the theme | as the theme |
| Unknown background or 8 colors | none | none: bar plus bold | ANSI blue (34) | dim (2) | ANSI red (31) |

- en3sis is an Omarchy-format theme, `engine/src/themes/en3sis-light.toml` and `en3sis-dark.toml`, with values from the en3sis design tokens. It goes through the same rules as an Omarchy theme, so the en3sis rows above are those rules applied to its files.
- Ink is the terminal foreground, or `foreground` on Omarchy. The en3sis files set no `foreground`, so en3sis keeps the terminal's ink.
- Badge: accent fill with bold text in the theme's `background` (white for en3sis light). With an unknown background, on 8 colors and in the terminal theme it is reverse video (7) and bold, so it uses the terminal's own ink and background and always has contrast.
- en3sis light or dark comes from `COLORFGBG`, else from the terminal's reply to an OSC 11 query (zsh and bash ask once per shell). Omarchy colors come from `~/.local/state/omarchy/current/theme/colors.toml`. Without truecolor, each color maps to the nearest 256-color index.
- The Linux console uses ASCII: `|` for the bar, `-` for rules, `.` between hints, `~` for a cut, `Up/Down` for the arrows.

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
- Rows are drawn over the old ones: every row fills to the panel edge and ends with `ESC[K`. Only the last row starts with `ESC[J`, which clears what a longer list left below.
- In zsh, the line with its preview and the list are redrawn in the same update.
- A frame for an older line is never drawn, and a frame that arrives while typed keys are waiting is held until they are read.
