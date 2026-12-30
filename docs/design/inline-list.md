# Inline list

The list Figxit draws under the prompt. The layout is in `engine/src/inline.ts` and the colors in `engine/src/palette.ts`. To see it, open the [design system](https://claude.ai/artifact/8yhNG6MrYHN2DmQs3UgMEA).

## Principles

- There are two designs, `look = plain` (the default) and `card`. Each works with Nerd icons, Symbols or no icons. Rows, colors and keys are the same in both.
- One accent color, for the selected icon or caret and the letters you typed. The rest is ink, muted ink and faint lines. Folders and files are the exception: they take the theme's colors, as in `eza --icons`, and never one of ours.
- Every row has an icon. Icons are muted, and red always means production.
- The prompt line never gets a background. The list has none unless you turn it on.

## Layout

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

### Rows

- The list is as wide as the terminal, up to 160 columns.
- A plain row is 3 spaces, the icon, 2 spaces, the name, 3 spaces, the description. The band behind the selected row goes from the 2nd column to 2 columns before the edge. Its ends are round with Nerd icons (`U+E0B6`, `U+E0B4`) and square without, or in Terminal on macOS.
- A card row is the same, with the frame in the first and last column and the band filling the space between. The top edge has the command in bold and the count, the bottom edge the update and the keys. The frame is round with Nerd icons, square with Symbols, and `+`, `-` and `|` with ASCII. With `hints = off` the bottom edge is a plain line.
- Without icons, the icon and its 2 spaces go and names start in the 4th column, in both designs. Production rows say `prod` in red after the description. The frame and the footer keys stay as `auto` picks them.
- A command without a known verb has a prompt sign as its icon, a script or make target has a scroll.

### Names and descriptions

- All names share one column, as wide as the longest name in the list, including rows you have to scroll to, up to 40% of the list. It doesn't move while you scroll or shrink while you type a word.
- A name that is too long is cut at the column, or at the edge if its row has no description. The selected row shows the whole name, then its description, muted.
- A cut path keeps its last folder and as many folders before it as fit: `~/Doc…/Projects/figxit`. If the last folder alone is too long, its middle is cut. Other names end in `…`.
- Descriptions start 3 columns after the name column and end 3 columns before the edge. A cut one ends in `…`. With fewer than 12 columns left, a description shows only if it fits whole.
- The description is the spec's. If there is none, the row has none, because the icon already says command, file, folder, subcommand or option. Branches say `Branch`, `Remote branch` or `Current branch`. The first `z` row says `Best match`.

### Groups and notes

- A group title is in uppercase and muted, followed by a faint `─` line to 3 columns before the edge. It starts above the icons, or above the names without icons.
- You can't select a title. It takes up height but isn't counted. It goes when its group has no rows left, and the current one stays on top while you scroll.
- A note has its own muted row above the footer: `m isn't installed. Options come from its spec.`

### Footer

Keys are on the left, 3 spaces apart, in ink with muted actions. The count is on the right, muted.

- With `nerd`, keys are line icons of one weight: `U+F0E79` up and down, `U+F0E73` left and right, `U+F0311` return, `U+F0312` tab. Esc is a word, because its icon is unreadable at this size. With `unicode` and `ascii` all keys are words, because not every default font has arrows.
- It shows the first key of each action in the `keys-*` settings, and nothing for an action without a key. Up and Down aren't shown. Other keys for them are: `<key> next   <key> previous`. When Enter inserts, only Enter shows, since Tab does the same.
- The Enter hint shows only when no row says it (see Action).
- If the hints don't fit, only the keys stay. If those don't fit either, only the count does. If a selected production row is too narrow for its action, the footer always keeps `enter insert`, even without the count, because Enter works differently there.
- The count is `n/N`, or `N` when nothing is selected. It counts only rows you can select.

### Action

The selected row ends in what Enter does: the key, then `run`, `insert`, `close` or `download`, in bold ink. No other row has it.

- It is a flat part of the band in a stronger color: the band mixed 30% toward the accent, or 25% toward red on a production row. It shares the row's own round end and is never a badge inside the row. In the terminal theme it is a darker gray. Without a band it is only bold text.
- `insert` is for production rows and `enter = insert`. A production target typed in full says `close`, because Enter only closes the list.
- Its width is taken before the description is cut. If the name and 12 columns of description don't fit beside it, it goes and the footer has the Enter hint.
- With `hints = off` it doesn't show.

### Updates in the footer

Updates show here and never at the prompt, 2 spaces before the count, not bold. In Card they start the bottom edge.

- Available: `▣ v1.1.0 available`, in the accent. It shows with `updates = notify`, for a Homebrew install, and with `auto` until the update is installed.
- Its key comes after the other hints: `ctrl-o update`, or `ctrl-o changelog` after an automatic update. `keys-update` changes it.
- Updated: `▣ updated to v1.1.0`, muted, after `auto` installed it. It shows the first 3 times the list opens within a day.
- With `updates = off` or `hints = off`, nothing.

The box is `U+ED75` and only Nerd has it. Symbols and ASCII show `v1.1.0 available`.

When space runs out, the update becomes the box and version first, then the hints lose their words except `update`, then its key goes, then the hints. On a selected production row, `enter insert` stays before the update.

The engine picks the update once each time the list opens, and reads `updates.json` again only when the file has changed. It never uses the network while you type.

### Height

- `rows = auto` (the default) shows all rows, up to half the terminal and at least 8. A number is a fixed height, up to 50. Both stay 4 rows short of the terminal's height. The list doesn't know where the cursor is, so half keeps the output above it in view.
- Plain has an empty row above the list and one before the note or footer. With a panel it also has one below the footer. They go when the terminal can't fit them and 3 rows of the list. Card has none.

### When it opens

Only when a row adds something to the line. If you typed `exec zsh` or `git status` in full and that is the only row, there is no list and no preview. When a command is complete but there are other rows, its own row is selected and Enter runs the line. `matching.md` has the rules for rows and their order.

### Logo

The list has no logo. The settings screen shows it in the title with `FIGXIT`: a chevron and three bars, `❯≡` with Nerd icons, `›=` with Symbols, `>=` with ASCII. The chevron has the badge's text color. The bars are the accent mixed 45% toward the theme's background.

In Ghostty and kitty it is a picture, 2 cells wide, sent with the kitty graphics protocol and placed with Unicode placeholders. In tmux that needs `allow-passthrough on` and a Ghostty or kitty client.

## States

| Element | Other rows | Selected row | Production row |
| --- | --- | --- | --- |
| Icon | muted | accent | red |
| Name | ink, bold | ink, bold | red, bold |
| Description | muted | ink | muted, ink when selected |
| Background | none, or the panel | band | as its state |

Without a band (an unknown background or 8 colors), a caret in the 2nd column marks the selected row: `❯` Nerd, `›` Symbols, `>` ASCII.

Every name is bold, so only the band or caret marks the selected row.

The letters you typed are in the accent. On a folder and on a production row they keep the name's color and are underlined.

On a selected production row, Enter inserts without running, and the footer says `enter insert`. The tags `[prod]`, `[production]`, `[danger]` and `[caution]` are hidden.

## Icons

`icons = auto` (the default) picks:

- `nerd` when there is a Nerd Font;
- `ascii` on basic terminals, such as the Linux console;
- `unicode`, called Symbols, everywhere else.

Terminal on macOS draws a Nerd icon from an installed font only from `U+F0000` up. It shows a boxed `?` for `U+E000` to `U+F8FF`, unless the profile's own font is a Nerd Font. In Terminal, Nerd leaves those out: the band has square ends, files and folders with such an icon have the plain one, and the update has no box.

`none` draws no row icons. Any value you set wins over `auto`.

Ghostty, kitty and WezTerm come with a Nerd Font. In tmux we look at the client's terminal. Elsewhere we look for an installed one: files named Nerd Font or NF in `~/Library/Fonts` and `/Library/Fonts` on macOS, a Nerd family in `fc-list` on Linux. Over SSH the fonts are on the other computer, so only the terminal counts.

`figxit config` offers Nerd, Symbols and None, and shows the detected one until you pick. It leaves out ASCII, which only basic terminals need. If you pick Nerd and we find no font, it shows how to install one and asks to do it when setup ends:

- macOS: `brew install --cask font-symbols-only-nerd-font`.
- Linux: download `SymbolsNerdFontMono-Regular.ttf` with `curl` into `~/.local/share/fonts`, then run `fc-cache`.

It asks only when `brew` or `curl` is installed. Over SSH it tells you to install the font on the computer you connect from.

Every icon is one cell wide, and each set has one weight.

- **Symbols** uses only ASCII and characters in every default monospace font: SF Mono, Menlo and Monaco on macOS, and DejaVu Sans Mono, Noto Sans Mono, Liberation Mono, Ubuntu Sans Mono and Hack on Linux. Any other character may come from a different font and look slanted or the wrong size. Beyond ASCII, they share `‹ › « » • × · … ◊ ─ ± ≈ ≠ ≤ ≥ ∞ ¶ § ° █ ▒`, and `┌ ┐ └ ┘ │` for the Card frame. `engine/test/inline.test.ts` and `engine/test/setup.test.ts` check this.
- **Nerd** uses line icons from Material Design for commands, one shape per meaning and none in a circle. Branch, commit, plus and search exist only as lines, and a solid icon next to them looks heavier. Files, folders and the `z` star are solid, like the file type icons beside them.

| Row | `nerd` | `unicode` (Symbols) | `ascii` |
| --- | --- | --- | --- |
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

The verb comes from the name of the target, script or subcommand (`engine/src/verbs.ts`), so `git pull` and `make install` have the same icon. A git alias has the icon of its command.

Branch lists leave out `origin/HEAD` and show each name once, the local one if there are two. The current branch comes last, since checking it out does nothing.

### Files and folders

- With Nerd, `engine/src/filetypes.json` gives the icon for a file name or extension. It tries the longest first: `notes.final.md` tries `final.md`, then `md`. The map is from nvim-web-devicons (MIT), with only the icons in Nerd Fonts 3.2.1, so older fonts have them too.
- With Nerd, these folders have their own icon, in `ls` and `z` lists: Documents, Downloads, Music, Pictures, Movies, Videos, Projects, Desktop, Applications, Library, Public, `.git`, `.github`, `.config`, `.Trash` and `node_modules`. The last part of the path decides.
- Folder icons and names have the theme's folder color, except on production rows. File icons are muted, or the accent when selected. In the terminal theme with `LS_COLORS` set, they have the color `ls` uses. File names stay ink.

| Theme | Folder color | File icon color |
|---|---|---|
| en3sis | the en3sis blue (`#1764ff` light, `#4d8bff` dark) | muted |
| Omarchy | `color4`, else `blue`, else `accent` from `colors.toml` | muted |
| terminal | `di` from `LS_COLORS`, else ANSI blue (34) | the `LS_COLORS` entry whose `*` suffix matches the name, else muted |

`LS_COLORS` comes from the shell when it connects. We use only its text colors and bold, never its backgrounds.

## IDE-style

The floating list has the same rows, icons and groups. The helper draws it (`helper/`, `helper-linux/`).

- **Columns:** descriptions start 16 pt after the longest name in the whole list, up to 45% of the row. The engine sends that name with every list, so the column doesn't move while you scroll or type a word.
- **Names:** a long name loses its middle, never its start or end. It is cut at the column, or at the edge if the row has no description. The selected row shows it whole, then the description, fainter.
- **Descriptions:** a cut one ends in `…`. With less than 80 pt left, it shows only if it fits whole.
- **Typed letters:** bold and in the accent, or in the text color if the accent is too light to read. Only bold on the selected row.
- **Position:** 6 pt above or below the line you type, measured from where the terminal draws it. In Ghostty that includes `window-padding-balance`. It opens below the cursor if 8 rows fit there, else on the side with more room, and stays within that side.
- **Height:** the same `rows` setting. `auto` is up to half the terminal and at least 8 rows, titles included. A number is a fixed height, which can pass half the terminal but not the screen.
- **Footer:** when there are more rows than fit, it shows the position, `2/40`, or the count when nothing is selected. A note goes there too.
- **Icons:** a tool's own row has its logo on its own color, like `git`, `npm` and `docker`. Its commands, branches and values are on gray tiles, so a red one means production.
- **Selected row:** the system accent, with white text, or black if the accent is light. It ends in the same action as inline, on the accent mixed 20% toward black, or 50% toward red on a production row.
- **Colors:** from the desktop: macOS materials and accent, the KDE color scheme, the Omarchy theme, or GNOME's colors and accent.
- **Background:** on macOS 26 and later, the standard system glass, so it follows the Liquid Glass slider in System Settings. With a tint or the clear style it wouldn't follow the whole slider, or would change color. Earlier versions use the system menu background.
- **Motion:** it fades in over 80 ms. Moving and closing are immediate.

## Colors in every mode

Group titles and production rows always show, whatever the theme, panel or number of colors. The panel shows only with `panel = tint`.

| Mode | Panel | Band | Accent | Muted / faint | Red |
| --- | --- | --- | --- | --- | --- |
| en3sis light | `#f3f4f8` | `#d9e3f9` | `#1764ff` | `#67696c` / `#adafb2` | `#d92d20` |
| en3sis dark | `#16181d` | `#212f4a` | `#4d8bff` | `#a2a3a5` / `#5c5e61` | `#ff6b5e` |
| Omarchy | `lighter_background` | `accent` mixed 20% into the panel color, 12% on a light theme | `accent` | `color8` (or `dark_foreground`), raised to 4.5:1 on the panel / muted mixed 50% into the panel | `color1` (or `red`) |
| `theme = terminal`, background known | 256-color gray 255 light / 235 dark | gray 253 / 237 | ANSI blue (34) | dim (2) / bright black (90) | ANSI red (31) |
| Unknown background or 8 colors | none | none: caret plus bold | ANSI blue (34) | dim (2) | ANSI red (31) |

- en3sis is written as an Omarchy theme, in `engine/src/themes/en3sis-light.toml` and `en3sis-dark.toml`, with values from the en3sis design tokens. The same rules apply to both, and the en3sis rows above are the result.
- Ink is the terminal's text color, or `foreground` on Omarchy. en3sis sets none, so it keeps the terminal's.
- The badge is bold text in the theme's `background` (white in en3sis light) on the accent. With an unknown background, 8 colors or the terminal theme, it is reverse video (7) and bold, which always has contrast.
- For light or dark, en3sis reads `COLORFGBG`, else asks the terminal (OSC 11, once per shell in zsh and bash). Omarchy colors come from `~/.local/state/omarchy/current/theme/colors.toml`. Without truecolor, each color becomes the nearest of the 256.
- The Linux console uses ASCII: `>` for the caret, `+`, `-` and `|` for the frame, `~` for a cut.

## Preview after the cursor

In zsh, the rest of the selected name shows muted after the cursor while the list is open, inline and IDE-style. If you type `make re` and `release` is selected, you see `make re▊lease`. The cursor stays where you type.

- It shows only when the name starts with what you typed, and never for download rows.
- It uses the theme's muted color (`fg=#67696c` in en3sis light, the nearest with 256 colors). Where muted is dim (2), it uses `fg=8`, because zsh can't dim.
- It replaces a zsh-autosuggestions suggestion while the list is open. If the line is the same when the list closes, the suggestion comes back.
- If you type its next letter, the rest stays without waiting for the engine. Any other edit clears it.
- It is cut at the end of the line and never wraps.
- `preview = off` turns it off. Setup doesn't ask about it.
- While a selected row completes the word, what you typed of it is in the normal text color, also with `preview = off`. A syntax highlighter would show it as an error, such as `st` in `make st`, though Enter runs `make stats`. It uses the text color the terminal reports, else the theme's; if neither is known, nothing changes. The highlighter's color comes back when no row is selected or the list closes.
- fish has its own suggestion, and bash has none.

## Drawing

- Each frame, and closing the list, is one synchronized update (`ESC[?2026h` to `ESC[?2026l`). Ghostty, iTerm2, kitty and WezTerm then show the whole list at once. Other terminals ignore it.
- The list fits its rows on every key, so the footer is always right under the last one.
- When a key leaves nothing to list, the old rows stay up to 180 ms, so `cat` and then a space goes from one list to the next. The keys already work as with no list. Enter, Tab, Esc, Ctrl-C and an empty line clear the rows at once.
- There are no fades or slides. They need extra frames, which delay each key.
- A frame equal to the one on screen isn't sent again. We don't send only the changed rows: a prompt that redraws itself, as with `zle reset-prompt`, clears the list, and it would come back with holes.
- New rows are drawn over the old ones. Each fills its width and clears the rest of its line. Only the last starts with `ESC[J`, which clears what a longer list left below.
- In zsh, the line, its preview and the list are redrawn in the same update.
- A frame for an older line is never drawn. If you have typed keys the shell hasn't read yet, the frame waits until it has.
