import type { Palette } from "./palette";
import { CAUTION } from "./verbs";

export interface Row {
  label: string;
  detail?: string;
  icon?: string;
  tint?: string;
}

export interface Look {
  cols: number;
  lines: number;
  rows: number;
  icons: "unicode" | "nerd" | "ascii";
  hints: boolean;
  palette: Palette;
  enter: "run" | "insert";
}

export interface Place {
  index: number;
  total: number;
  note?: string;
}

const ESC = "\x1b";
const RESET = `${ESC}[0m`;
const sgr = (codes: string) => (codes ? `${ESC}[${codes}m` : "");

const GLYPHS: Record<string, [string, string, string]> = {
  "arrow.down.circle.fill": ["↓", "\uf019", "v"],
  "arrow.triangle.branch": ["⎇", "\ue725", "*"],
  "arrowshape.turn.up.right.fill": ["↪", "\uf064", ">"],
  "book.fill": ["≡", "\uf02d", "?"],
  "checkmark.circle.fill": ["✓", "\uf058", "+"],
  "clock.arrow.circlepath": ["↺", "\uf1da", "h"],
  "cloud.fill": ["☁", "\uf0c2", "@"],
  "cylinder.fill": ["▤", "\uf1c0", "="],
  "doc.fill": ["▫", "\uf15b", "-"],
  "flag.fill": ["⚑", "\uf024", "-"],
  "folder.fill": ["▸", "\uf07b", "/"],
  "hammer.fill": ["⚒", "\uf0ad", "#"],
  "paperplane.fill": ["➤", "\uf1d8", ">"],
  "play.fill": ["▶", "\uf04b", ">"],
  "questionmark.circle.fill": ["?", "\uf059", "?"],
  return: ["↵", "\uf149", "<"],
  "stop.fill": ["■", "\uf04d", "x"],
  "tag.fill": ["#", "\uf02b", "#"],
  "terminal.fill": ["›", "\uf120", "$"],
  "trash.fill": ["✗", "\uf1f8", "x"],
  "wand.and.stars": ["◆", "\uf0d0", "~"],
};

export function plain(text: string): string {
  return text.replace(/[\x00-\x1f\x7f-\x9f]/g, " ");
}

export function glyph(icon: string | undefined, icons: Look["icons"]): string {
  const found = GLYPHS[icon?.replace(/^sf:/, "") ?? ""];
  const column = icons === "unicode" ? 0 : icons === "nerd" ? 1 : 2;
  return found?.[column] ?? (icons === "ascii" ? "-" : "•");
}

export function clip(text: string, width: number, ascii: boolean): string {
  if (width <= 0) return "";
  if (Bun.stringWidth(text) <= width) return text;
  const more = ascii ? "~" : "…";
  let out = "";
  let used = 0;
  for (const char of text) {
    const size = Bun.stringWidth(char);
    if (used + size > width - 1) break;
    out += char;
    used += size;
  }
  return out + more;
}

function pad(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - Bun.stringWidth(text)));
}

const PAD = 2;
const GAP = "  ";

export function footer(look: Look, place: Place, caution: boolean, width: number): string {
  const ascii = look.icons === "ascii";
  const colors = look.palette;
  const back = sgr(colors.panel);
  const key = (text: string) => `${RESET}${back}${sgr(colors.text)}${text}`;
  const muted = (text: string) => `${RESET}${back}${sgr(colors.dim)}${text}`;
  const enter = look.enter === "insert" || caution ? "insert" : "run";
  const groups: [string, string][] = [[ascii ? "Up/Down" : "↑↓", "move"], ["tab", "insert"], ["enter", enter], ["esc", "close"]];
  const count = place.index >= 0 ? `${place.index + 1}/${place.total}` : String(place.total);
  const dot = `${GAP}${ascii ? "." : "·"}${GAP}`;
  const note = place.note ? clip(plain(place.note), Math.max(0, width - PAD * 2 - count.length - 2), ascii) : "";
  const room = width - PAD * 2 - count.length - 2 - (note ? Bun.stringWidth(note) + dot.length : 0);
  let kept = groups.length;
  const size = (n: number) => groups.slice(0, n).reduce((sum, [name, action]) => sum + Bun.stringWidth(name) + 1 + action.length, 0) + Math.max(0, n - 1) * dot.length;
  while (kept > 0 && size(kept) > room) kept--;
  const parts = groups.slice(0, kept).map(([name, action]) => `${key(name)}${muted(` ${action}`)}`);
  const left = `${note ? muted(note) + (kept ? muted(dot) : "") : ""}${parts.join(muted(dot))}`;
  const used = PAD + (note ? Bun.stringWidth(note) + (kept ? dot.length : 0) : 0) + size(kept);
  const gap = Math.max(1, width - PAD - count.length - used);
  return `${back}${" ".repeat(PAD)}${left}${muted(" ".repeat(gap) + count)}${fill(back, width - used - gap - count.length)}`;
}

export function shown(items: number, look: Look): number {
  if (look.lines < 4 || look.cols < 20) return 0;
  return Math.min(items, look.rows, look.lines - 2 - (look.hints ? 2 : 0));
}

export function rowText(row: Row, selected: boolean, look: Look, labelWidth: number, width: number): string {
  const ascii = look.icons === "ascii";
  const caution = row.tint === CAUTION;
  const mark = glyph(row.icon, look.icons);
  const label = clip(plain(row.label), labelWidth, ascii);
  const room = width - PAD - Bun.stringWidth(mark) - 1 - labelWidth - 2 - PAD;
  const detail = room > 3 ? clip(plain(row.detail ?? ""), room, ascii) : "";
  const colors = look.palette;
  const back = sgr(selected ? colors.select : colors.panel);
  const tone = caution && !selected ? sgr(colors.danger) : selected ? "" : sgr(colors.text);
  const icon = caution ? `${sgr(colors.danger)}${mark}${RESET}${back}${tone}` : mark;
  const body = `${back}${tone}${" ".repeat(PAD)}${icon} ${pad(label, labelWidth)}${detail ? `${RESET}${back}  ${sgr(colors.dim)}${detail}` : ""}`;
  const used = PAD + Bun.stringWidth(mark) + 1 + labelWidth + (detail ? 2 + Bun.stringWidth(detail) : 0);
  return `${body}${fill(back, width - used)}`;
}

function fill(back: string, room: number): string {
  return back ? `${RESET}${back}${" ".repeat(Math.max(0, room))}${ESC}[K${RESET}` : `${RESET}${ESC}[K`;
}

export function frame(items: Row[], selected: number, place: Place, look: Look): string {
  const count = shown(items.length, look);
  if (count === 0) return "";
  const width = look.cols - 1;
  const visible = items.slice(0, count);
  const labelWidth = Math.min(Math.max(...visible.map((row) => Bun.stringWidth(plain(row.label)))), Math.max(8, Math.floor(width / 2)));
  const rows = visible.map((row, at) => rowText(row, at === selected, look, labelWidth, width));
  if (look.hints) {
    const back = sgr(look.palette.panel);
    rows.push(`${back}${fill(back, width)}`, footer(look, place, visible[selected]?.tint === CAUTION, width));
  }
  const n = rows.length;
  return `${ESC}[?7l${`${ESC}D`.repeat(n)}${ESC}[${n}A${ESC}7${rows.map((row) => `${ESC}[1B\r${row}`).join("")}${ESC}[J${ESC}8${ESC}[?7h`;
}
