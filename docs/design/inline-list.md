# Inline list

The list Figxit draws under the prompt. Code: `engine/src/inline.ts` (layout) and `engine/src/palette.ts` (colors).

## Principles

- One accent, used for the selection bar, typed letters and the badge. Everything else is ink, muted ink and faint rules.
- A quiet panel marks Figxit's area. The prompt line never gets a background.
- Rules, not boxes: group headers are uppercase muted labels followed by a hairline.
- Every row has a gutter bar. Identity lives in the footer badge.

## Anatomy

```
                                                    empty panel row
  DEVELOP ───────────────────────────────────────   group header
  ▌ ▶ dev       Start the dev server                row
  ▌ ✓ test      Run the tests                       selected row (band)
  m isn't installed. Options come from its spec.    note
   FIGXIT   2/5   ↑↓ move · tab insert · enter run · esc close
                                                    empty panel row
```

- **Row:** 2 spaces, `▌`, space, icon, space, name padded to the name column, 3 spaces, description.
- **Name column:** the longest visible name, at most 24 columns. Longer names end in `…`.
- **Description:** runs to 2 columns before the panel edge, and only there ends in `…`.
- **Group header:** 2 spaces, the group name in uppercase, muted, a space, then a faint `─` rule to 2 columns before the edge. Headers are not selectable, the counter skips them, and they count against the height. A header goes away when filtering empties its group. When scrolling, the current group's header stays on top.
- **Note:** a muted row of its own above the footer, for example `m isn't installed. Options come from its spec.`
- **Footer:** 2 spaces, the ` FIGXIT ` badge, 2 spaces, `n/N`, 3 spaces, then the hints: keys in ink, actions muted, `·` faint. When the full hints don't fit, it shows `tab · enter · esc`, and on very narrow terminals no hints.
- **Height:** up to max(8, 40% of the terminal rows), never more than rows - 4. A `rows` value in the config is a fixed cap that wins.

## States

| Element | Other rows | Selected row | Production row |
| --- | --- | --- | --- |
| `▌` | faint | accent | red |
| Icon | muted | ink | red |
| Name | ink | ink, bold | red (bold when selected) |
| Description | muted | ink | muted, ink when selected |
| Background | panel | band, from `▌` to the right edge | as its state |

Typed letters in a name are accent and bold. On a selected production row the footer says `enter insert`.

## Every mode

Group headers and production rows never depend on the theme, the panel setting or the color depth. They always show.

| Mode | Panel | Band | Accent | Muted / faint | Red |
| --- | --- | --- | --- | --- | --- |
| en3sis light | `#f3f4f8` | `#e4ecff` | `#1764ff` | `#6c707a` / `#d3d6de` | `#d92d20` |
| en3sis dark | `#16181d` | `#1a2544` | `#4d8bff` | `#8a8f99` / `#2c3039` | `#ff6b5e` |
| Omarchy | `lighter_background` | `accent` mixed 20% into the panel | `accent` | `color8` (or `dark_foreground`), raised to 4.5:1 on the panel / muted mixed 50% into the panel | `color1` (or `red`) |
| `theme = terminal`, background known | 256-color gray 255 light / 235 dark | gray 253 / 237 | ANSI blue (34) | dim (2) / bright black (90) | ANSI red (31) |
| `panel = none` | none | as the theme | as the theme | as the theme | as the theme |
| Unknown background or 8 colors | none | none: bar plus bold | ANSI blue (34) | dim (2) | ANSI red (31) |

- Ink is the terminal foreground, or `foreground` on Omarchy.
- Badge: accent fill with bold text, white for en3sis and the terminal theme, `background` for Omarchy. On 8 colors it is reverse video (7) and bold.
- en3sis light or dark comes from `COLORFGBG`. Omarchy colors come from `~/.local/state/omarchy/current/theme/colors.toml`. Without truecolor, each color maps to the nearest 256-color index.
- The Linux console uses ASCII: `|` for the bar, `-` for rules, `.` between hints.
