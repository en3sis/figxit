import type { Palette } from "./palette";
import { CAUTION } from "./verbs";

export interface Row {
  label: string;
  detail?: string;
  icon?: string;
  tint?: string;
  group?: string;
  heading?: boolean;
}

export type Layout = "panel" | "gutter";

export interface Look {
  cols: number;
  lines: number;
  rows: number;
  icons: "unicode" | "nerd" | "ascii";
  hints: boolean;
  palette: Palette;
  enter: "run" | "insert";
  layout?: Layout;
}

export interface Place {
  index: number;
  total: number;
  note?: string;
  typed?: string;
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
const BAR = ["▌", "|"];
const RULE = ["─", "-"];
const SPAN = { min: 36, max: 72 };
const GUTTER = 2;

const keyGroups = (look: Look, caution: boolean): [string, string][] => [
  [look.icons === "ascii" ? "Up/Down" : "↑↓", "move"],
  ["tab", "insert"],
  ["enter", look.enter === "insert" || caution ? "insert" : "run"],
  ["esc", "close"],
];

const counter = (place: Place) => (place.index >= 0 ? `${place.index + 1}/${place.total}` : String(place.total));

export function footer(look: Look, place: Place, caution: boolean, width: number): string {
  const ascii = look.icons === "ascii";
  const colors = look.palette;
  const back = sgr(colors.panel);
  const key = (text: string) => `${RESET}${back}${sgr(colors.text)}${text}`;
  const muted = (text: string) => `${RESET}${back}${sgr(colors.dim)}${text}`;
  const groups = keyGroups(look, caution);
  const count = counter(place);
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

const KINDS: [string, string[]][] = [
  ["files", ["folder.fill", "doc.fill"]],
  ["branches", ["arrow.triangle.branch"]],
  ["tags", ["tag.fill"]],
  ["history", ["clock.arrow.circlepath"]],
  ["options", ["flag.fill"]],
  ["targets", ["play.fill", "hammer.fill", "checkmark.circle.fill", "wand.and.stars", "trash.fill", "arrow.down.circle.fill", "paperplane.fill", "gearshape.2.fill", "book.fill", "cylinder.fill", "questionmark.circle.fill", "stop.fill"]],
  ["commands", ["terminal.fill"]],
];

export function kindOf(rows: Row[]): string {
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (row.heading || row.icon === "sf:return") continue;
    const icon = row.icon?.replace(/^sf:/, "") ?? "";
    const kind = row.group ? "targets" : row.icon?.startsWith("brand:") ? "commands" : KINDS.find(([, icons]) => icons.includes(icon))?.[0];
    if (kind) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  const best = [...counts].sort((a, b) => b[1] - a[1])[0];
  return best?.[0] ?? "suggestions";
}

export function closing(look: Look, place: Place, caution: boolean, width: number, span = width, kind = "suggestions"): string {
  const ascii = look.icons === "ascii";
  const colors = look.palette;
  const muted = (text: string) => `${RESET}${sgr(colors.dim)}${text}`;
  const rule = RULE[ascii ? 1 : 0]!;
  const dot = ` ${ascii ? "." : "·"} `;
  const groups = keyGroups(look, caution);
  const full = groups.map(([name, action]) => `${name} ${action}`).join(dot);
  const short = groups.slice(1).map(([name]) => name).join(dot);
  const count = counter(place);
  const head = `figxit ${count} ${rule.repeat(2)} ${kind} `;
  const room = width - GUTTER;
  const least = Bun.stringWidth(head) + 2;
  const natural = Math.max(least, Math.min(span - GUTTER, room));
  const shorter = Math.max(least, Math.min(natural, room - 1 - Bun.stringWidth(short)));
  const [length, hints] = natural + 1 + Bun.stringWidth(full) <= room ? [natural, full] : shorter + 1 + Bun.stringWidth(short) <= room ? [shorter, short] : [natural, ""];
  const tail = length - Bun.stringWidth(head);
  const text = `${" ".repeat(GUTTER)}${muted("figxit ")}${RESET}${sgr(colors.text)}${count}${muted(` ${rule.repeat(2)} ${kind} ${rule.repeat(tail)}`)}${hints ? muted(` ${hints}`) : ""}`;
  return `${text}${fill("", 0)}`;
}

export function noteLine(look: Look, note: string, width: number): string {
  const text = clip(plain(note), Math.max(0, width - GUTTER), look.icons === "ascii");
  return `${" ".repeat(GUTTER)}${sgr(look.palette.dim)}${text}${fill("", 0)}`;
}

export function shown(items: number, look: Look): number {
  if (look.lines < 4 || look.cols < 20) return 0;
  return Math.min(items, look.rows, look.lines - 2 - (look.hints ? 2 : 0));
}

export function typedAt(label: string, typed: string | undefined): Set<number> {
  const found = new Set<number>();
  if (!typed) return found;
  const chars = [...label.toLowerCase()];
  const want = [...typed.toLowerCase()];
  const text = chars.join("");
  const start = text.indexOf(want.join(""));
  if (start >= 0) {
    const from = [...text.slice(0, start)].length;
    for (let at = 0; at < want.length; at++) found.add(from + at);
    return found;
  }
  let next = 0;
  for (let at = 0; at < chars.length && next < want.length; at++) {
    if (chars[at] === want[next]) {
      found.add(at);
      next++;
    }
  }
  return next === want.length ? found : new Set();
}

function marked(label: string, hits: Set<number>, mark: string, restore: string): string {
  if (hits.size === 0 || !mark) return label;
  return [...label].map((char, at) => (hits.has(at) ? `${sgr(mark)}${char}${RESET}${restore}` : char)).join("");
}

export function rowText(row: Row, selected: boolean, look: Look, labelWidth: number, width: number, typed?: string): string {
  const gutter = look.layout === "gutter";
  const ascii = look.icons === "ascii";
  const caution = row.tint === CAUTION;
  const colors = look.palette;
  const mark = glyph(row.icon, look.icons);
  const lead = gutter ? GUTTER + 2 : PAD;
  const label = clip(plain(row.label), labelWidth, ascii);
  const room = width - lead - Bun.stringWidth(mark) - 1 - labelWidth - 2 - (gutter ? 0 : PAD);
  const detail = room > 3 ? clip(plain(row.detail ?? ""), room, ascii) : "";
  const back = sgr(selected ? colors.select : gutter ? "" : colors.panel);
  const tone = caution && !selected ? sgr(colors.danger) : selected ? "" : sgr(colors.text);
  const icon = caution ? `${sgr(colors.danger)}${mark}${RESET}${back}${tone}` : mark;
  const bar = sgr(selected ? [colors.select, caution ? colors.danger : ""].filter(Boolean).join(";") : caution ? colors.danger : colors.dim);
  const start = gutter ? `${RESET}${" ".repeat(GUTTER)}${bar}${BAR[ascii ? 1 : 0]}${RESET}${back}${tone} ` : `${back}${tone}${" ".repeat(PAD)}`;
  const hits = gutter ? typedAt(plain(row.label), typed) : new Set<number>();
  const highlight = selected ? "1;4" : ["1", colors.accent].filter(Boolean).join(";");
  const name = marked(label, hits, highlight, `${back}${tone}`) + " ".repeat(Math.max(0, labelWidth - Bun.stringWidth(label)));
  const body = `${start}${icon} ${name}${detail ? `${RESET}${back}  ${sgr(colors.dim)}${detail}` : ""}`;
  const used = lead + Bun.stringWidth(mark) + 1 + labelWidth + (detail ? 2 + Bun.stringWidth(detail) : 0);
  return `${body}${fill(back, width - used)}`;
}

export function headingText(row: Row, look: Look, width: number, indent: number): string {
  const back = sgr(look.layout === "gutter" ? "" : look.palette.panel);
  const title = clip(plain(row.label), Math.max(0, width - indent), look.icons === "ascii");
  return `${back}${" ".repeat(indent)}${sgr(look.palette.heading)}${title}${fill(back, width - indent - Bun.stringWidth(title))}`;
}

function fill(back: string, room: number): string {
  return back ? `${RESET}${back}${" ".repeat(Math.max(0, room))}${ESC}[K${RESET}` : `${RESET}${ESC}[K`;
}

export function grouped<T extends { group?: string }>(items: T[]): T[] {
  if (!items.some((item) => item.group)) return items;
  const buckets = new Map<string, T[]>([["", []]]);
  for (const item of items) {
    const key = item.group ?? "";
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key)!.push(item);
  }
  return [...buckets.values()].flat();
}

export interface View {
  top: number;
  lines: Row[];
  selected: number;
}

export function windowed(items: Row[], selected: number, top: number, rows: number): View {
  const all: Row[] = [];
  const at: number[] = [];
  let group: string | undefined;
  for (const item of items) {
    if (item.group && item.group !== group) all.push({ label: item.group, heading: true });
    group = item.group;
    at.push(all.length);
    all.push(item);
  }
  const sticky = (line: number) => (rows >= 2 && line > 0 && all[line] && !all[line]!.heading && all[line]!.group ? all[line]!.group! : null);
  const end = (line: number) => line + rows - (sticky(line) ? 1 : 0);
  const pos = at[Math.max(0, Math.min(selected, at.length - 1))] ?? 0;
  let first = Math.max(0, Math.min(top, all.length - 1));
  if (pos < first) first = pos;
  while (pos >= end(first)) first++;
  while (first > 0 && end(first) > all.length && pos < end(first - 1)) first--;
  const head = sticky(first);
  const lines = [...(head ? [{ label: head, heading: true }] : []), ...all.slice(first, end(first))];
  return { top: first, lines, selected: lines.indexOf(items[selected]!) };
}

export function body(lines: Row[], selected: number, place: Place, look: Look): string[] {
  const count = shown(lines.length, look);
  if (count === 0) return [];
  const width = look.cols - 1;
  const visible = lines.slice(0, count);
  const entries = visible.filter((row) => !row.heading);
  const labelWidth = Math.min(Math.max(1, ...entries.map((row) => Bun.stringWidth(plain(row.label)))), Math.max(8, Math.floor(width / 2)));
  const gutter = look.layout === "gutter";
  const indent = (gutter ? GUTTER + 2 : PAD) + Bun.stringWidth(glyph(entries[0]?.icon, look.icons)) + 1;
  const out = visible.map((row, at) => (row.heading ? headingText(row, look, width, indent) : rowText(row, at === selected, look, labelWidth, width, place.typed)));
  if (look.hints) {
    const caution = visible[selected]?.tint === CAUTION;
    if (gutter) {
      const details = entries.map((row) => Bun.stringWidth(plain(row.detail ?? "")));
      const span = indent + labelWidth + (Math.max(0, ...details) ? 2 + Math.max(0, ...details) : 0);
      if (place.note) out.push(noteLine(look, place.note, width));
      out.push(closing(look, place, caution, width, Math.max(SPAN.min, Math.min(SPAN.max, span)), kindOf(entries)));
    }
    else {
      const back = sgr(look.palette.panel);
      out.push(`${back}${fill(back, width)}`, footer(look, place, caution, width));
    }
  }
  return out;
}

export function frame(lines: Row[], selected: number, place: Place, look: Look): string {
  const rows = body(lines, selected, place, look);
  if (rows.length === 0) return "";
  const n = rows.length;
  return `${ESC}[?7l${`${ESC}D`.repeat(n)}${ESC}[${n}A${ESC}7${rows.map((row) => `${ESC}[1B\r${row}`).join("")}${ESC}[J${ESC}8${ESC}[?7h`;
}
