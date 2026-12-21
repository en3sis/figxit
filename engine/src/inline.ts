import { type Action, DEFAULT_KEYS, type KeyTable } from "./keys";
import { pictureLogo, type Graphics } from "./logo";
import { fileColor, type Palette } from "./palette";
import FILETYPES from "./filetypes.json";
import { CAUTION } from "./verbs";

export interface Row {
  label: string;
  detail?: string;
  icon?: string;
  tint?: string;
  group?: string;
  heading?: boolean;
}

export interface Look {
  cols: number;
  lines: number;
  rows: number;
  icons: "unicode" | "nerd" | "ascii";
  hints: boolean;
  badge?: "logo-name" | "logo" | "name" | "none";
  graphics?: Graphics;
  palette: Palette;
  enter: "run" | "insert";
  keys?: KeyTable;
}

export interface Update {
  state: "available" | "updated";
  version: string;
}

interface Place {
  index: number;
  total: number;
  note?: string;
  typed?: string;
  update?: Update | null;
}

const ESC = "\x1b";
const RESET = `${ESC}[0m`;
const SYNC_ON = `${ESC}[?2026h`;
const SYNC_OFF = `${ESC}[?2026l`;
const sgr = (codes: string) => (codes ? `${ESC}[${codes}m` : "");

const GLYPHS: Record<string, [string, string, string]> = {
  "arrow.down.circle.fill": ["v", "\uf019", "v"],
  "arrow.triangle.branch": ["*", "\u{f02a2}", "*"],
  "arrowshape.turn.up.right.fill": ["/", "\uf07b", "/"],
  "book.fill": ["?", "\uf02d", "?"],
  checklist: ["~", "\uf0e7", "~"],
  "checkmark.circle.fill": ["+", "\uf058", "+"],
  "clock.arrow.circlepath": ["·", "\u{f0954}", "h"],
  "cloud.fill": ["@", "\uf0c2", "@"],
  "cylinder.fill": ["=", "\uf1c0", "="],
  "doc.fill": ["•", "\uf15b", "-"],
  "flag.fill": ["-", "\uf024", "-"],
  "folder.fill": ["/", "\uf07b", "/"],
  "gearshape.2.fill": ["*", "\uf013", "*"],
  "hammer.fill": ["#", "\uf1b2", "#"],
  magnifyingglass: ["?", "\uf002", "?"],
  "paperplane.fill": ["^", "\uf135", "^"],
  "play.fill": [">", "\uf04b", ">"],
  "plus.circle.fill": ["+", "\uf067", "+"],
  "questionmark.circle.fill": ["?", "\uf059", "?"],
  return: ["»", "\uf0a9", "<"],
  scope: ["◊", "\uf005", "o"],
  "smallcircle.filled.circle": ["o", "\uf417", "o"],
  "stop.fill": ["×", "\uf04d", "x"],
  "tag.fill": ["#", "\uf02b", "#"],
  "terminal.fill": ["›", "›", "$"],
  "trash.fill": ["×", "\uf1f8", "x"],
};

export function plain(text: string): string {
  return text.replace(/[\x00-\x1f\x7f-\x9f]/g, " ");
}

const FOLDERS = new Set(["folder.fill", "arrowshape.turn.up.right.fill"]);
const nerd = (hex: string | undefined) => (hex ? String.fromCodePoint(parseInt(hex, 16)) : undefined);
const table = (map: Record<string, string>, key: string) => (Object.hasOwn(map, key) ? map[key] : undefined);

function isFolder(icon: string | undefined): boolean {
  return FOLDERS.has(icon?.replace(/^sf:/, "") ?? "");
}

function fileGlyph(icon: string, label: string): string | undefined {
  const name = label.replace(/\/+$/, "").split("/").pop()!.toLowerCase();
  if (FOLDERS.has(icon)) return nerd(table(FILETYPES.folders, name) ?? (icon === "folder.fill" ? table(FILETYPES.names, name) : undefined));
  if (icon !== "doc.fill") return undefined;
  const named = table(FILETYPES.names, name);
  if (named) return nerd(named);
  for (let at = name.indexOf(".", 1); at > 0; at = name.indexOf(".", at + 1)) {
    const found = table(FILETYPES.extensions, name.slice(at + 1));
    if (found) return nerd(found);
  }
  return undefined;
}

export function glyph(icon: string | undefined, icons: Look["icons"], label?: string): string {
  const name = icon?.replace(/^sf:/, "") ?? "";
  if (icons === "nerd" && label) {
    const typed = fileGlyph(name, label);
    if (typed) return typed;
  }
  const found = GLYPHS[icon?.startsWith("brand:") ? "terminal.fill" : (icon?.replace(/^sf:/, "") ?? "")];
  const column = icons === "unicode" ? 0 : icons === "nerd" ? 1 : 2;
  return found?.[column] ?? (icons === "ascii" ? "-" : "•");
}

function clip(text: string, width: number, ascii: boolean): string {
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

function middle(text: string, width: number, more: string): string {
  const chars = [...text];
  const front = Math.ceil((width - 1) / 2);
  const back = width - 1 - front;
  return chars.slice(0, front).join("") + more + (back > 0 ? chars.slice(-back).join("") : "");
}

export function fit(text: string, width: number, ascii: boolean): string {
  if (Bun.stringWidth(text) <= width) return text;
  const parts = text.split("/");
  if (parts.length < 2 || width < 4) return clip(text, width, ascii);
  let at = parts.length - 1;
  let tail = parts[at]!;
  if (tail === "" && at > 0) tail = `${parts[--at]}/`;
  if (Bun.stringWidth(tail) + 3 > width) return middle(tail, width, ascii ? "~" : "…");
  while (at > 1 && Bun.stringWidth(parts[at - 1]!) + 1 + Bun.stringWidth(tail) + 3 <= width) tail = `${parts[--at]}/${tail}`;
  return `${clip(parts.slice(0, at).join("/"), width - Bun.stringWidth(tail) - 1, ascii)}/${tail}`;
}

const BAR: Record<Look["icons"], string> = { nerd: "▌", unicode: "│", ascii: "|" };
const RULE = ["─", "-"];
const DOT = ["·", "."];
const LEFT = 2;
const EDGE = 2;
const GAP = 3;
const MARK = 4;
const DETAIL_MIN = 12;
export function badge(look: Pick<Look, "badge" | "icons" | "palette" | "graphics">): [string, number] {
  const kind = look.badge ?? "logo-name";
  if (kind === "none") return ["", 0];
  const colors = look.palette;
  const [chevron, bars] = look.icons === "ascii" ? [">", "="] : look.icons === "unicode" ? ["›", "="] : ["❯", "≡"];
  const picture = look.icons === "ascii" ? "" : pictureLogo(look.graphics ?? "", colors.badge, colors.logo);
  const logo = picture ? `${RESET}${sgr(colors.badge)}${picture}` : `${seg(chevron, colors.badge, "")}${seg(bars, join(colors.badge, colors.logo), "")}`;
  const parts = kind === "name" ? [seg(" FIGXIT ", colors.badge, "")] : [seg(" ", colors.badge, ""), logo, seg(kind === "logo" ? " " : " FIGXIT ", colors.badge, "")];
  return [parts.join(""), kind === "name" ? 8 : kind === "logo" ? 4 : 11];
}

const join = (...codes: string[]) => codes.filter(Boolean).join(";");
const seg = (text: string, fg: string, bg: string) => (text ? `${RESET}${sgr(bg)}${sgr(fg)}${text}` : "");

function fill(back: string, room: number): string {
  return back ? `${RESET}${back}${" ".repeat(Math.max(0, room))}${ESC}[K${RESET}` : `${RESET}${ESC}[K`;
}

const KEYS: Record<Look["icons"], [string, string, string, string]> = {
  nerd: ["\uf0dc", "\u{f0312}", "\u{f0311}", "esc"],
  unicode: ["Up/Down", "tab", "enter", "esc"],
  ascii: ["Up/Down", "tab", "enter", "esc"],
};

const NAMES: Record<Look["icons"], Record<string, string>> = {
  nerd: { tab: "\u{f0312}", enter: "\u{f0311}", escape: "esc", up: "↑", down: "↓", left: "←", right: "→" },
  unicode: { tab: "tab", enter: "enter", escape: "esc", up: "Up", down: "Down", left: "Left", right: "Right" },
  ascii: { tab: "tab", enter: "enter", escape: "esc", up: "Up", down: "Down", left: "Left", right: "Right" },
};

type Hint = [string, string, Action | "move"];

const keyGroups = (look: Look, caution: boolean): Hint[] => {
  const keys = look.keys ?? DEFAULT_KEYS;
  const first = (action: Action) => keys[action][0];
  const shown = (action: Action, word: string): Hint[] => (first(action) ? [[NAMES[look.icons][first(action)!] ?? first(action)!, word, action]] : []);
  const moves: Hint[] = first("next") === "down" && first("previous") === "up" ? [[KEYS[look.icons][0], "move", "move"]] : [...shown("next", "next"), ...shown("previous", "previous")];
  return [...moves, ...shown("insert", "insert"), ...shown("run", look.enter === "insert" || caution ? "insert" : "run"), ...shown("close", "close")];
};

const BOX: Record<Look["icons"], string> = { nerd: "\ued75", unicode: "", ascii: "" };

function updateMarks(icons: Look["icons"], update: Update): [string, string] {
  const box = BOX[icons] ? `${BOX[icons]} ` : "";
  const version = `v${update.version}`;
  return [update.state === "available" ? `${box}${version} available` : `${box}updated to ${version}`, `${box}${version}`];
}

const counter = (place: Place) => (place.index >= 0 ? `${place.index + 1}/${place.total}` : String(place.total));

function airy(look: Look): boolean {
  return look.lines - 1 - (look.hints ? 2 : 1) - 3 >= Math.min(look.rows, 3);
}

export function capacity(look: Look): number {
  if (look.lines < 4 || look.cols < 20) return 0;
  const chrome = (look.hints ? 2 : 1) + (airy(look) ? 3 : 0);
  return Math.max(0, Math.min(look.rows, look.lines - 4, look.lines - 1 - chrome));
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

function rowText(row: Row, selected: boolean, look: Look, nameWidth: number, width: number, typed?: string): string {
  const ascii = look.icons === "ascii";
  const caution = row.tint === CAUTION;
  const colors = look.palette;
  const panel = sgr(colors.panel);
  const back = selected ? colors.band || colors.panel : colors.panel;
  const mark = glyph(row.icon, look.icons, row.label);
  const name = fit(plain(row.label), nameWidth, ascii);
  const lead = LEFT + 2 + Bun.stringWidth(mark) + 1 + nameWidth;
  const room = width - EDGE - lead - GAP;
  const detail = room >= DETAIL_MIN ? clip(plain(row.detail ?? ""), room, ascii) : "";
  const folder = isFolder(row.icon) && !caution;
  const tone = join(selected ? "1" : "", caution ? colors.danger : folder ? colors.folder : colors.text);
  const hit = folder ? join("1;4", colors.folder) : join("1", caution ? colors.danger : colors.accent);
  const hits = typedAt(name, typed);
  const label = [...name].map((char, at) => seg(char, hits.has(at) ? hit : tone, back)).join("");
  const iconTone = caution ? colors.danger : folder ? colors.folder : (row.icon === "sf:doc.fill" && fileColor(colors.files, plain(row.label))) || (selected ? colors.text : colors.dim);
  const parts = [
    seg(" ".repeat(LEFT), "", colors.panel),
    seg(BAR[look.icons], caution ? colors.danger : selected ? colors.accent : colors.faint, back),
    seg(" ", "", back),
    seg(mark, iconTone, back),
    seg(" ", "", back),
    label,
    seg(" ".repeat(nameWidth - Bun.stringWidth(name)), "", back),
    detail ? seg(" ".repeat(GAP), "", back) + seg(detail, selected ? colors.text : colors.dim, back) : "",
  ];
  const used = lead + (detail ? GAP + Bun.stringWidth(detail) : 0);
  return `${panel}${parts.join("")}${fill(sgr(back), width - used)}`;
}

function headingText(row: Row, look: Look, width: number): string {
  const colors = look.palette;
  const title = clip(plain(row.label).toUpperCase(), Math.max(0, width - LEFT - EDGE - 2), look.icons === "ascii");
  const rule = Math.max(0, width - EDGE - LEFT - Bun.stringWidth(title) - 1);
  const used = LEFT + Bun.stringWidth(title) + 1 + rule;
  return `${seg(" ".repeat(LEFT), "", colors.panel)}${seg(title, colors.dim, colors.panel)}${seg(" ", "", colors.panel)}${seg(RULE[look.icons === "ascii" ? 1 : 0]!.repeat(rule), colors.faint, colors.panel)}${fill(sgr(colors.panel), width - used)}`;
}

function noteLine(look: Look, note: string, width: number): string {
  const text = clip(plain(note), Math.max(0, width - LEFT - EDGE), look.icons === "ascii");
  return `${seg(" ".repeat(LEFT), "", look.palette.panel)}${seg(text, look.palette.dim, look.palette.panel)}${fill(sgr(look.palette.panel), width - LEFT - Bun.stringWidth(text))}`;
}

function hintText(look: Look, groups: [string, string][]): [string, number] {
  const colors = look.palette;
  const panel = colors.panel;
  const between = look.icons === "nerd" ? "  " : ` ${DOT[look.icons === "ascii" ? 1 : 0]} `;
  const dot = seg(between, colors.faint, panel);
  const keyTone = join("1", colors.text);
  return [
    groups.map(([key, action]) => `${seg(key, keyTone, panel)}${action ? seg(` ${action}`, colors.dim, panel) : ""}`).join(dot),
    groups.reduce((sum, [key, action]) => sum + Bun.stringWidth(key) + (action ? 1 + Bun.stringWidth(action) : 0), 0) + (groups.length - 1) * between.length,
  ];
}

export function keyBar(look: Look, groups: [string, string][], width: number): string {
  const panel = look.palette.panel;
  const [mark, size] = badge(look);
  const [hints, room] = hintText(look, groups);
  const fits = size + (size ? 2 : 0) + room <= width;
  const used = size + (size && fits ? 2 : 0) + (fits ? room : 0);
  return `${mark}${fits ? `${size ? seg("  ", "", panel) : ""}${hints}` : ""}${fill(sgr(panel), width - used)}`;
}

export function keyName(icons: Look["icons"], key: "move" | "tab" | "enter" | "esc"): string {
  return KEYS[icons][["move", "tab", "enter", "esc"].indexOf(key)]!;
}

export function footer(look: Look, place: Place, caution: boolean, width: number): string {
  const colors = look.palette;
  const panel = colors.panel;
  const groups = keyGroups(look, caution);
  const short = groups.filter(([, , action]) => ["insert", "run", "close"].includes(action)).map(([key, word, action]): [string, string] => [key, action === "run" && caution ? word : ""]);
  const runs = groups.filter(([, , action]) => action === "run").map(([key, word]): [string, string] => [key, word]);
  const none: [string, number] = ["", 0];
  const [full, brief, last] = [hintText(look, groups.map(([key, word]): [string, string] => [key, word])), hintText(look, short), runs.length ? hintText(look, runs) : none];
  const marks = place.update ? updateMarks(look.icons, place.update) : null;
  const forms: [string, [string, number]][] = marks
    ? [[marks[0], full], [marks[0], brief], [marks[1], brief], ...(caution ? ([[marks[1], last], ["", brief], ["", last]] as [string, [string, number]][]) : [[marks[1], none] as [string, [string, number]]]), ["", none]]
    : [["", full], ["", brief], ...(caution ? [["", last] as [string, [string, number]]] : []), ["", none]];
  const count = counter(place);
  const [shownBadge, badgeWidth] = badge(look);
  const lead = LEFT + (badgeWidth ? badgeWidth + 2 : 0) + count.length;
  const fits = ([mark, [, size]]: [string, [string, number]]) => lead + (mark ? 2 + Bun.stringWidth(mark) : 0) + (size ? GAP + size : 0) <= width - EDGE;
  const [mark, [hints, size]] = forms.find(fits) ?? ["", none];
  const markTone = place.update?.state === "available" ? colors.accent : colors.dim;
  const used = lead + (mark ? 2 + Bun.stringWidth(mark) : 0) + (hints ? GAP + size : 0);
  const text = `${seg(" ".repeat(LEFT), "", panel)}${badgeWidth ? shownBadge + seg("  ", "", panel) : ""}${seg(count, colors.text, panel)}${mark ? seg("  ", "", panel) + seg(mark, markTone, panel) : ""}${hints ? seg(" ".repeat(GAP), "", panel) + hints : ""}`;
  return `${text}${fill(sgr(panel), width - used)}`;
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

interface View {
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
  const count = Math.min(lines.length, capacity(look));
  if (count === 0) return [];
  const width = look.cols;
  const visible = lines.slice(0, count);
  const entries = visible.filter((row) => !row.heading);
  const nameWidth = Math.max(1, Math.min(width - LEFT - MARK - EDGE, Math.max(1, ...entries.map((row) => Bun.stringWidth(plain(row.label))))));
  const blank = `${sgr(look.palette.panel)}${fill(sgr(look.palette.panel), width)}`;
  const air = airy(look);
  const out = air ? [blank] : [];
  for (const [at, row] of visible.entries()) out.push(row.heading ? headingText(row, look, width) : rowText(row, at === selected, look, nameWidth, width, place.typed));
  if (air && (place.note || look.hints)) out.push(blank);
  if (place.note) out.push(noteLine(look, place.note, width));
  if (look.hints) out.push(footer(look, place, visible[selected]?.tint === CAUTION, width));
  if (air) out.push(blank);
  return out;
}

export function frame(lines: Row[], selected: number, place: Place, look: Look): string {
  const rows = body(lines, selected, place, look);
  if (rows.length === 0) return "";
  const drawn = rows.map((row, at) => `${ESC}[1B\r${at === rows.length - 1 ? `${ESC}[J` : ""}${row}`).join("");
  return `${SYNC_ON}${ESC}[?7l${`${ESC}D`.repeat(rows.length)}${ESC}[${rows.length}A${ESC}7${drawn}${ESC}8${ESC}[?7h${SYNC_OFF}`;
}

export function preview(item: { label: string; insert?: string; run?: unknown; download?: unknown } | undefined, word: string): string {
  if (!item || item.run || item.download) return "";
  const text = [...plain((item.insert ?? item.label).trimEnd())];
  const typed = [...word];
  if (text.length <= typed.length || text.slice(0, typed.length).join("") !== word) return "";
  return text.slice(typed.length).join("");
}

export function previewStyle(dim: string): string {
  const parts = dim.split(";").map(Number);
  if (parts[0] === 38 && parts[1] === 2) return `fg=#${parts.slice(2, 5).map((part) => part.toString(16).padStart(2, "0")).join("")}`;
  if (parts[0] === 38 && parts[1] === 5) return `fg=${parts[2]}`;
  return "fg=8";
}
