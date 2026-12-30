import { type Action, DEFAULT_KEYS, type KeyTable } from "./keys";
import { pictureLogo, type Graphics } from "./logo";
import { asForeground, fileColor, type Palette } from "./palette";
import FILETYPES from "./filetypes.json";
import { typedAt } from "./row";
import { CAUTION } from "./verbs";

export interface Row {
  label: string;
  detail?: string;
  icon?: string;
  tint?: string;
  group?: string;
  run?: boolean;
  heading?: boolean;
}

export interface Look {
  cols: number;
  lines: number;
  rows: number;
  style: "plain" | "card";
  icons: "unicode" | "nerd" | "ascii";
  highGlyphs?: boolean;
  bare?: boolean;
  hints: boolean;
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
  title?: string;
  longest?: string;
  note?: string;
  typed?: string;
  update?: Update | null;
  said?: boolean;
}

const ESC = "\x1b";
const RESET = `${ESC}[0m`;
const SYNC_ON = `${ESC}[?2026h`;
const SYNC_OFF = `${ESC}[?2026l`;
const sgr = (codes: string) => (codes ? `${ESC}[${codes}m` : "");

const GLYPHS: Record<string, [string, string, string]> = {
  "arrow.down.circle.fill": ["v", "\u{f0120}", "v"],
  "arrow.triangle.branch": ["*", "\u{f062c}", "*"],
  "arrowshape.turn.up.right.fill": ["/", "\u{f024b}", "/"],
  "book.fill": ["?", "\u{f0b64}", "?"],
  "bookmark.fill": ["o", "\u{f0718}", "o"],
  checklist: ["~", "\u{f140c}", "~"],
  checkmark: ["+", "\u{f012c}", "+"],
  "checkmark.circle.fill": ["+", "\u{f0096}", "+"],
  "clock.arrow.circlepath": ["«", "\u{f02da}", "h"],
  "cloud.fill": ["@", "\u{f0163}", "@"],
  "cylinder.fill": ["=", "\u{f1632}", "="],
  display: ["@", "\u{f0379}", "@"],
  "doc.fill": ["•", "\u{f0214}", "-"],
  "flag.fill": ["-", "\u{f023d}", "-"],
  "folder.fill": ["/", "\u{f024b}", "/"],
  "gearshape.2.fill": ["*", "\u{f08bb}", "*"],
  "greaterthan.square.fill": ["$", "\u{f018d}", "$"],
  "hammer.fill": ["#", "\u{f01a7}", "#"],
  "info.circle.fill": ["?", "\u{f0349}", "?"],
  "paperplane.fill": ["^", "\u{f14df}", "^"],
  "play.fill": [">", "\u{f0f1b}", ">"],
  "plus.circle.fill": ["+", "\u{f0415}", "+"],
  "questionmark.circle.fill": ["?", "\u{f02d6}", "?"],
  scope: ["◊", "\u{f04ce}", "o"],
  "scroll.fill": ["¶", "\u{f0bc3}", "%"],
  "stop.fill": ["×", "\u{f0425}", "x"],
  "tag.fill": ["#", "\u{f04fc}", "#"],
  "trash.fill": ["×", "\u{f0a7a}", "x"],
};
const OTHER = { unicode: "$", nerd: "\u{f07b7}", ascii: "$" };

export function plain(text: string): string {
  return text.replace(/[\x00-\x1f\x7f-\x9f]/g, " ");
}

const FOLDERS = new Set(["folder.fill", "arrowshape.turn.up.right.fill"]);
const nerd = (hex: string | undefined) => (hex ? String.fromCodePoint(parseInt(hex, 16)) : undefined);
const low = (char: string) => char >= "\ue000" && char <= "\uf8ff";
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

export function glyph(icon: string | undefined, icons: Look["icons"], label?: string, highGlyphs = false): string {
  const name = icon?.replace(/^sf:/, "") ?? "";
  if (icons === "nerd" && label) {
    const typed = fileGlyph(name, label);
    if (typed && !(highGlyphs && low(typed))) return typed;
  }
  const column = icons === "unicode" ? 0 : icons === "nerd" ? 1 : 2;
  return GLYPHS[name]?.[column] ?? OTHER[icons];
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

const CARET: Record<Look["icons"], string> = { nerd: "❯", unicode: "›", ascii: ">" };
const FRAME: Record<Look["icons"], string> = { nerd: "╭╮╰╯─│", unicode: "┌┐└┘─│", ascii: "++++-|" };
const WIDEST = 160;
const EDGE = 3;
const GAP = 3;
const DETAIL_MIN = 12;
const COLUMN_SHARE = 0.4;
const INDENT = 3;
const leadOf = (look: Look) => (look.bare ? INDENT : INDENT + 3);

export function badge(look: Pick<Look, "icons" | "palette"> & { graphics: Graphics }): [string, number] {
  const colors = look.palette;
  const [chevron, bars] = look.icons === "ascii" ? [">", "="] : look.icons === "unicode" ? ["›", "="] : ["❯", "≡"];
  const picture = look.icons === "ascii" ? "" : pictureLogo(look.graphics, colors.badge, colors.logo);
  const logo = picture ? `${RESET}${sgr(colors.badge)}${picture}` : `${seg(chevron, colors.badge, "")}${seg(bars, join(colors.badge, colors.logo), "")}`;
  return [`${seg(" ", colors.badge, "")}${logo}${seg(" FIGXIT ", colors.badge, "")}`, 11];
}

const join = (...codes: string[]) => codes.filter(Boolean).join(";");
const seg = (text: string, fg: string, bg: string) => (text ? `${RESET}${sgr(bg)}${sgr(fg)}${text}` : "");

function fill(back: string, room: number): string {
  return back ? `${RESET}${back}${" ".repeat(Math.max(0, room))}${ESC}[K${RESET}` : `${RESET}${ESC}[K`;
}

const KEYS: Record<Look["icons"], [string, string, string, string]> = {
  nerd: ["\u{f0e79}", "\u{f0312}", "\u{f0311}", "esc"],
  unicode: ["Up/Down", "tab", "enter", "esc"],
  ascii: ["Up/Down", "tab", "enter", "esc"],
};

const NAMES: Record<Look["icons"], Record<string, string>> = {
  nerd: { tab: "\u{f0312}", enter: "\u{f0311}", escape: "esc", up: "↑", down: "↓", left: "←", right: "→" },
  unicode: { tab: "tab", enter: "enter", escape: "esc", up: "Up", down: "Down", left: "Left", right: "Right" },
  ascii: { tab: "tab", enter: "enter", escape: "esc", up: "Up", down: "Down", left: "Left", right: "Right" },
};

type Hint = [string, string, Action];

const keyGroups = (look: Look, caution: boolean): Hint[] => {
  const keys = look.keys ?? DEFAULT_KEYS;
  const first = (action: Action) => keys[action][0];
  const shown = (action: Action, word: string): Hint[] => (first(action) ? [[NAMES[look.icons][first(action)!] ?? first(action)!, word, action]] : []);
  const arrows = first("next") === "down" && first("previous") === "up";
  const inserts = look.enter === "insert" || caution;
  const run = shown("run", inserts ? "insert" : "run");
  return [...(arrows ? [] : [...shown("next", "next"), ...shown("previous", "previous")]), ...run, ...(inserts && run.length ? [] : shown("insert", "insert")), ...shown("close", "close")];
};

const BOX: Record<Look["icons"], string> = { nerd: "\ued75", unicode: "", ascii: "" };

function updateMarks(look: Pick<Look, "icons" | "highGlyphs">, update: Update): [string, string] {
  const box = BOX[look.icons] && !look.highGlyphs ? `${BOX[look.icons]} ` : "";
  const version = `v${update.version}`;
  return [update.state === "available" ? `${box}${version} available` : `${box}updated to ${version}`, `${box}${version}`];
}

const counter = (place: Place) => (place.index >= 0 ? `${place.index + 1}/${place.total}` : String(place.total));

function chromeOf(look: Look, air: boolean): number {
  if (look.style === "card") return 2;
  return (look.hints ? 1 : 0) + (air ? 2 + (look.palette.panel ? 1 : 0) : 0);
}

function airy(look: Look): boolean {
  return look.style !== "card" && look.lines - 2 - chromeOf(look, true) >= Math.min(look.rows, 3);
}

export function capacity(look: Look): number {
  if (look.lines < 4 || look.cols < 20) return 0;
  return Math.max(0, Math.min(look.rows, look.lines - 4, look.lines - 2 - chromeOf(look, airy(look))));
}

function closed(text: string, used: number, look: Look, width: number, back: string, cap = ""): string {
  const colors = look.palette;
  const panel = sgr(colors.panel);
  const card = look.style === "card";
  const last = card ? seg(FRAME[look.icons][5]!, colors.faint, colors.panel) : `${cap || seg(" ", "", colors.panel)}${seg(" ", "", colors.panel)}`;
  const room = width - used - (card ? 1 : 2);
  const erase = width < look.cols || !card ? `${ESC}[K` : "";
  return `${text}${seg(" ".repeat(Math.max(0, room)), "", back)}${last}${RESET}${panel}${erase}${RESET}`;
}

function opened(look: Look, size: number): string {
  const colors = look.palette;
  return look.style === "card" ? seg(FRAME[look.icons][5]!, colors.faint, colors.panel) + seg(" ".repeat(size - 1), "", colors.panel) : seg(" ".repeat(size), "", colors.panel);
}

function actionOf(row: Row, look: Pick<Look, "enter">): string {
  if (row.tint === CAUTION) return row.run ? "close" : "insert";
  return row.run ? "run" : look.enter;
}

const DESKTOP: Record<string, string> = { ...NAMES.unicode, enter: "↵", tab: "⇥" };

export function desktopAction(row: Row, enter: Look["enter"], keys: KeyTable): string | undefined {
  const first = keys.run[0];
  return first && `${DESKTOP[first] ?? first} ${actionOf(row, { enter })}`;
}

function actionFor(row: Row | undefined, look: Look, column: number, width: number): string | null {
  const first = (look.keys ?? DEFAULT_KEYS).run[0];
  if (!row || row.heading || !look.hints || !first) return null;
  const action = ` ${NAMES[look.icons][first] ?? first} ${actionOf(row, look)} `;
  const detail = Bun.stringWidth(plain(row.detail ?? ""));
  const needed = leadOf(look) + Math.max(column, Bun.stringWidth(plain(row.label))) + (detail ? GAP + Math.min(DETAIL_MIN, detail) : 0) + (look.bare && row.tint === CAUTION ? 6 : 0) + GAP + Bun.stringWidth(action);
  return needed <= width - EDGE ? action : null;
}

function rowText(row: Row, selected: boolean, look: Look, column: number, width: number, typed?: string): string {
  const ascii = look.icons === "ascii";
  const caution = row.tint === CAUTION;
  const colors = look.palette;
  const band = selected ? colors.band : "";
  const back = band || colors.panel;
  const round = band.startsWith("48;") && look.style === "plain" && look.icons === "nerd" && !look.highGlyphs;
  const caret = selected && !band ? seg(CARET[look.icons], join("1", colors.accent), colors.panel) : "";
  const lead = leadOf(look);
  const note = look.bare && caution ? "  prod" : "";
  const action = selected ? actionFor(row, look, column, width) : null;
  const full = action && row.run && row.detail === "Run" ? "" : plain(row.detail ?? "");
  const taken = action ? Bun.stringWidth(action) + GAP : 0;
  const describe = (nameWidth: number) => {
    const room = width - EDGE - lead - nameWidth - GAP - note.length - taken;
    return room >= Math.min(DETAIL_MIN, Bun.stringWidth(full)) ? clip(full, room, ascii) : "";
  };
  const wide = Bun.stringWidth(plain(row.label)) > column;
  const name = fit(plain(row.label), wide && !selected && describe(column) ? column : width - EDGE - lead, ascii);
  const nameWidth = Math.max(column, Bun.stringWidth(name));
  const detail = describe(nameWidth);
  const folder = isFolder(row.icon) && !caution;
  const color = caution ? colors.danger : folder ? colors.folder : colors.text;
  const tone = join("1", color);
  const hit = caution || folder || colors.accent === color ? join("1;4", color) : join("1", colors.accent);
  const hits = typedAt(name, typed);
  const runs: [string, boolean][] = [];
  [...name].forEach((char, at) => {
    const last = runs.at(-1);
    if (last && last[1] === hits.has(at)) last[0] += char;
    else runs.push([char, hits.has(at)]);
  });
  const label = runs.map(([text, matched]) => seg(text, matched ? hit : tone, back)).join("");
  const mark = glyph(row.icon, look.icons, row.label, look.highGlyphs);
  const iconTone = caution ? colors.danger : folder ? colors.folder : (row.icon === "sf:doc.fill" && fileColor(colors.files, plain(row.label))) || (selected ? colors.accent : colors.dim);
  const start = `${opened(look, 1)}${round ? seg("\ue0b6", asForeground(band), colors.panel) : caret || seg(" ", "", back)}${seg(" ", "", back)}${look.bare ? "" : seg(mark, iconTone, back) + seg("  ", "", back)}`;
  const text = `${start}${label}${seg(" ".repeat(nameWidth - Bun.stringWidth(name)), "", back)}${detail ? seg(" ".repeat(GAP), "", back) + seg(detail, selected && !wide ? colors.text : colors.dim, back) : ""}`;
  const described = lead + nameWidth + (detail ? GAP + Bun.stringWidth(detail) + note.length : 0);
  const end = width - (look.style === "card" ? 1 : round ? EDGE : 2);
  const segment = (caution ? colors.warn : colors.act) || back;
  const ending = action ? seg(" ".repeat(end - Bun.stringWidth(action) - described), "", back) + seg(action, join("1", colors.text), segment) : "";
  const tail = (detail ? seg(note, colors.danger, back) : "") + ending;
  const used = action ? end : described;
  if (look.style === "card") return closed(text + tail, used, look, width, back);
  return closed(text + tail, used + (round ? 1 : 0), look, width, back, `${round ? seg("\ue0b4", asForeground(action ? segment : band), colors.panel) : ""}${seg(" ", "", colors.panel)}`);
}

function textLine(text: string, look: Look, width: number): string {
  const shown = clip(plain(text), width - INDENT - EDGE, look.icons === "ascii");
  return closed(`${opened(look, INDENT)}${seg(shown, look.palette.dim, look.palette.panel)}`, INDENT + Bun.stringWidth(shown), look, width, look.palette.panel);
}

function headingText(row: Row, look: Look, width: number): string {
  const { dim, faint, panel } = look.palette;
  const room = width - INDENT - EDGE;
  const title = clip(plain(row.label).toUpperCase(), room, look.icons === "ascii");
  const rule = FRAME[look.icons][4]!.repeat(Math.max(0, room - Bun.stringWidth(title) - 1));
  return closed(`${opened(look, INDENT)}${seg(title, dim, panel)}${rule ? seg(` ${rule}`, faint, panel) : ""}`, INDENT + Bun.stringWidth(title) + (rule ? 1 + rule.length : 0), look, width, panel);
}

type Part = [string, number];
const NOTHING: Part = ["", 0];

function edgeLine(look: Look, width: number, corners: string, left: Part, right: Part): string {
  const colors = look.palette;
  const rule = FRAME[look.icons][4]!;
  const line = (text: string) => seg(text, colors.faint, colors.panel);
  const set = ([text, size]: Part): Part => (size ? [`${seg(" ", "", colors.panel)}${text}${seg(" ", "", colors.panel)}`, size + 2] : NOTHING);
  const [[before, first], [after, second]] = [set(left), set(right)];
  const middle = line(rule.repeat(Math.max(0, width - 4 - first - second)));
  return `${line(corners[0]! + rule)}${before}${middle}${after}${line(rule + corners[1]!)}${RESET}${sgr(colors.panel)}${width < look.cols ? `${ESC}[K` : ""}${RESET}`;
}

function hintText(look: Look, groups: [string, string][]): Part {
  const colors = look.palette;
  const between = "   ";
  return [
    groups.map(([key, action]) => `${seg(key, colors.text, colors.panel)}${action ? seg(` ${action}`, colors.dim, colors.panel) : ""}`).join(seg(between, "", colors.panel)),
    groups.reduce((sum, [key, action]) => sum + Bun.stringWidth(key) + (action ? 1 + Bun.stringWidth(action) : 0), 0) + Math.max(0, groups.length - 1) * between.length,
  ];
}

export function keyBar(look: Look, groups: [string, string][], width: number): string {
  const panel = look.palette.panel;
  const [hints, size] = hintText(look, groups);
  return size <= width ? `${hints}${fill(sgr(panel), width - size)}` : fill(sgr(panel), width);
}

export function keyName(icons: Look["icons"], key: "move" | "tab" | "enter" | "esc"): string {
  return KEYS[icons][["move", "tab", "enter", "esc"].indexOf(key)]!;
}

function offer(look: Look, update: Update | null | undefined): Hint[] {
  const key = (look.keys ?? DEFAULT_KEYS).update[0];
  return update && key ? [[NAMES[look.icons][key] ?? key, update.state === "available" ? "update" : "changelog", "update"]] : [];
}

function footerParts(look: Look, place: Place, caution: boolean, fits: (hints: number, mark: number) => boolean): { hints: Part; mark: Part } {
  const groups = keyGroups(look, caution).filter(([, , action]) => !place.said || action !== "run");
  const pairs = (list: Hint[], word: (hint: Hint) => string) => hintText(look, list.map((hint): [string, string] => [hint[0], word(hint)]));
  const runs = groups.filter(([, , action]) => action === "run");
  const full = (list: Hint[]) => pairs(list, ([, word]) => word);
  const brief = (list: Hint[]) => pairs(list.filter(([, , action]) => action !== "next" && action !== "previous"), ([, word, action]) => (action === "update" || (action === "run" && caution) ? word : ""));
  const last = runs.length ? pairs(runs, ([, word]) => word) : NOTHING;
  const tone = place.update?.state === "available" ? look.palette.accent : look.palette.dim;
  const marks = place.update ? updateMarks(look, place.update).map((text): Part => [seg(text, tone, look.palette.panel), Bun.stringWidth(text)]) : null;
  const offered = [...groups, ...offer(look, place.update)];
  const forms: [Part, Part][] = marks
    ? [[full(offered), marks[0]!], [full(offered), marks[1]!], [brief(offered), marks[1]!], [brief(groups), marks[1]!], ...(caution ? ([[last, marks[1]!], [brief(groups), NOTHING], [last, NOTHING]] as [Part, Part][]) : ([[NOTHING, marks[1]!]] as [Part, Part][]))]
    : [[full(groups), NOTHING], [brief(groups), NOTHING], ...(caution ? ([[last, NOTHING]] as [Part, Part][]) : [])];
  const [hints, mark] = forms.find(([hints, mark]) => fits(hints[1], mark[1])) ?? [NOTHING, NOTHING];
  return { hints, mark };
}

export function footer(look: Look, place: Place, caution: boolean, width: number): string {
  const colors = look.palette;
  const count = counter(place);
  const right = (mark: number) => (mark ? mark + 2 : 0) + count.length;
  const { hints, mark } = footerParts(look, place, caution, (hints, mark) => INDENT + (hints ? hints + GAP : 0) + right(mark) <= width - EDGE);
  const space = width - EDGE - INDENT - hints[1] - right(mark[1]);
  const text = `${opened(look, INDENT)}${hints[0]}${seg(" ".repeat(Math.max(0, space)), "", colors.panel)}${mark[1] ? mark[0] + seg("  ", "", colors.panel) : ""}${seg(count, colors.dim, colors.panel)}`;
  return closed(text, width - EDGE, look, width, colors.panel);
}

function cardTop(look: Look, place: Place, width: number): string {
  const colors = look.palette;
  const count = counter(place);
  const title = clip(plain(place.title ?? ""), width - count.length - 10, look.icons === "ascii");
  return edgeLine(look, width, FRAME[look.icons].slice(0, 2), [seg(title, join("1", colors.text), colors.panel), Bun.stringWidth(title)], [seg(count, colors.dim, colors.panel), count.length]);
}

function cardBottom(look: Look, place: Place, caution: boolean, width: number): string {
  const taken = (size: number) => (size ? size + 2 : 0);
  const { hints, mark } = look.hints ? footerParts(look, place, caution, (hints, mark) => 5 + taken(hints) + taken(mark) <= width) : { hints: NOTHING, mark: NOTHING };
  return edgeLine(look, width, FRAME[look.icons].slice(2, 4), mark, hints);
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

export function longestName(rows: Row[], held = ""): string {
  return rows.reduce((longest, row) => (!row.heading && Bun.stringWidth(plain(row.label)) > Bun.stringWidth(longest) ? plain(row.label) : longest), held);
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
  const width = Math.min(look.cols, WIDEST);
  const visible = lines.slice(0, count);
  const caution = visible[selected]?.tint === CAUTION;
  const column = Math.min(Math.floor(width * COLUMN_SHARE), Bun.stringWidth(place.longest ?? longestName(visible)));
  place = { ...place, said: actionFor(visible[selected], look, column, width) !== null };
  const rows = visible.map((row, at) => (row.heading ? headingText(row, look, width) : rowText(row, at === selected, look, column, width, place.typed)));
  if (place.note) rows.push(textLine(place.note, look, width));
  if (look.style === "card") return [cardTop(look, place, width), ...rows, cardBottom(look, place, caution, width)];
  const blank = fill(sgr(look.palette.panel), look.cols);
  const air = airy(look);
  if (air && place.note) rows.splice(-1, 0, blank);
  if (air && look.hints && !place.note) rows.push(blank);
  if (look.hints) rows.push(footer(look, place, caution, width));
  return air ? [blank, ...rows, ...(look.palette.panel ? [blank] : [])] : rows;
}

export function frame(lines: Row[], selected: number, place: Place, look: Look): string {
  return draw(body(lines, selected, place, look));
}

export function draw(rows: string[]): string {
  if (rows.length === 0) return "";
  const drawn = rows.map((row, at) => `${ESC}[1B\r${at === rows.length - 1 ? `${ESC}[J` : ""}${row}`).join("");
  return `${SYNC_ON}${ESC}[?7l${`${ESC}D`.repeat(rows.length)}${ESC}[${rows.length}A${ESC}7${drawn}${ESC}8${ESC}[?7h${SYNC_OFF}`;
}

export function preview(item: { label: string; insert?: string; run?: unknown } | undefined, word: string): string {
  if (!item || item.run) return "";
  const text = [...plain((item.insert ?? item.label).trimEnd())];
  const typed = [...word];
  if (text.length <= typed.length || text.slice(0, typed.length).join("") !== word) return "";
  return text.slice(typed.length).join("");
}

export function completed(item: { label: string; insert?: string; run?: unknown } | undefined, word: string): number {
  if (!item || item.run || plain((item.insert ?? item.label).trimEnd()) === word) return 0;
  return [...word].length;
}

export function previewStyle(dim: string): string {
  const parts = dim.split(";").map(Number);
  if (parts[0] === 38 && parts[1] === 2) return `fg=#${parts.slice(2, 5).map((part) => part.toString(16).padStart(2, "0")).join("")}`;
  if (parts[0] === 38 && parts[1] === 5) return `fg=${parts[2]}`;
  return "fg=8";
}
