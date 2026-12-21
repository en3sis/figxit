import { rmSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { ICONS } from "./brands";
import { keys, settings, setSetting, unsetSetting, type Key } from "./config";
import { badge, body, keyBar, keyName, type Look as ListLook, type Row } from "./inline";
import { omarchyColors, palette, type Background, type Palette } from "./palette";
import { tilde } from "./paths";
import type { Io } from "./prompt";
import { apply, detect, plan, popupNote, type Deps, type Shell } from "./setup";
import { graphicsFor, TMUX_CLIENT } from "./logo";
import { fontCommand } from "./fonts";

const fontInstallable = () => Boolean(fontCommand() && Bun.which(fontCommand()!.split(" ")[0]!));
import { depth, iconSet } from "./ui";
import { DEFAULT_KEYS, type Action } from "./keys";
import { withoutInit } from "./uninstall";

export interface MenuDeps extends Deps {
  status?(): Promise<string>;
  accessAllowed?(): Promise<boolean>;
  askAccess?(): Promise<void>;
}

type Item =
  | { kind: "shell"; shell: Shell }
  | { kind: "value"; key: Key; label: string; values: string[]; names: Record<string, string>; note(value: string): string }
  | { kind: "text"; key: ListKey; label: string }
  | { kind: "keys"; label: string; options: KeyOption[] }
  | { kind: "check"; label: string; check: "helper" | "access" };

interface Section {
  name: string;
  items: Item[];
  summary: string;
  problem?: boolean;
}

interface State {
  shells: Shell[];
  open: number | null;
  section: number;
  at: number;
  editing: string | null;
  ignore: { open: boolean; key: ListKey; at: number; edit: number | null };
  helper: string;
  access: "unknown" | "allowed" | "off" | "waiting";
  status: string;
  done: string[];
}

interface KeyOption {
  name: string;
  keys: Partial<Record<Key, string>>;
  note: string;
}

const MOVE: KeyOption[] = [
  { name: "Arrows", keys: { "keys-next": "down", "keys-previous": "up" }, note: "Up and Down" },
  { name: "Arrows + Ctrl-J/K", keys: { "keys-next": "down,ctrl-j", "keys-previous": "up,ctrl-k" }, note: "Ctrl-J next, Ctrl-K previous, like Vim" },
  { name: "Arrows + Ctrl-N/P", keys: { "keys-next": "down,ctrl-n", "keys-previous": "up,ctrl-p" }, note: "Ctrl-N next, Ctrl-P previous, like Emacs" },
];
const INSERT: KeyOption[] = [
  { name: "Tab", keys: { "keys-insert": "tab" }, note: "Puts the row on the line" },
  { name: "Tab + Right", keys: { "keys-insert": "tab,right" }, note: "Right arrow also puts the row on the line" },
];
const CLOSE: KeyOption[] = [
  { name: "Esc", keys: { "keys-close": "escape" }, note: "Closes the list" },
  { name: "Esc + Ctrl-G", keys: { "keys-close": "escape,ctrl-g" }, note: "Ctrl-G also closes the list" },
];

const sameKeys = (a: string, b: string) => a.split(",").map((name) => name.trim().toLowerCase()).join(",") === b;

function chosenOption(options: KeyOption[]): number {
  return options.findIndex((option) => Object.entries(option.keys).every(([key, value]) => sameKeys(current(key as Key), value!)));
}

function customKeys(options: KeyOption[]): string {
  return Object.keys(options[0]!.keys).map((key) => `${key.slice(5)} ${current(key as Key)}`).join(" · ");
}

const ON_OFF = { on: "On", off: "Off" };
const ROWS = ["auto", "4", "6", "8", "10", "12", "16", "20"];
const LABEL = 16;
const VALUE = 20;

function current(key: Key): string {
  const setting = settings()[key];
  if (key === "rows" && setting.source === "default") return "auto";
  return setting.value;
}

export function themeNote(value: string): string {
  const omarchy = omarchyColors() !== null;
  if (value === "auto") return omarchy ? "Follows the system theme" : "No system theme found, uses en3sis";
  if (value === "omarchy") return omarchy ? "Follows the Omarchy theme" : "No Omarchy theme found";
  if (value === "terminal") return "Uses the terminal's 16 colors";
  return "Blue on a gray panel";
}

function sections(deps: MenuDeps, state: State): Section[] {
  const nerd = deps.nerdFont();
  const popup = current("ui") === "popup";
  const value = (key: Key, label: string, names: Record<string, string>, note: (value: string) => string = () => "", values = Object.keys(names)): Item => ({ kind: "value", key, label, values, names, note });
  const shown = (key: Key, names: Record<string, string>) => names[current(key)] ?? current(key);
  const UI = { inline: "Inline", popup: "IDE-style" };
  const THEMES = { auto: "System", en3sis: "en3sis", omarchy: "Omarchy", terminal: "Terminal" };
  const ICON_SETS = { auto: "Auto", nerd: "Nerd Font", unicode: "Symbols", ascii: "ASCII" };
  const ENTER = { run: "Runs the line", insert: "Inserts the row" };
  const UPDATES = { notify: "Notify", auto: "Install", off: "Off" };
  const iconsInUse = ICON_SETS[iconSet(current("icons"), false, () => nerd)];
  const themeInUse = current("theme") === "terminal" ? "terminal" : current("theme") !== "en3sis" && omarchyColors() ? "Omarchy" : "en3sis";
  const count = entries("history-ignore").length;
  const loaded = state.shells.filter((shell) => shell.found && !shell.stale).map((shell) => shell.name);
  const stale = state.shells.some((shell) => shell.stale);
  const all: Section[] = [
    {
      name: "Shells",
      items: state.shells.map((shell): Item => ({ kind: "shell", shell })),
      summary: stale ? "! A shell points to a missing figxit" : loaded.length ? list(loaded) : "None set up",
      problem: stale || loaded.length === 0,
    },
    {
      name: "Look",
      items: [
        value("ui", "List style", UI, (ui) => (ui === "inline" ? "Opens under the prompt" : (process.platform === "linux" && popupNote(process.platform)) || "Floats at the cursor")),
        value("theme", "Theme", THEMES, themeNote, Object.keys(THEMES).filter((theme) => theme !== "omarchy" || omarchyColors() || current("theme") === "omarchy")),
        value("icons", "Icons", ICON_SETS, (icons) =>
          icons === "auto" ? (nerd ? "Nerd Font found" : "Symbols, no Nerd Font found") : icons === "nerd" ? (nerd ? "Uses your Nerd Font" : fontInstallable() ? "No Nerd Font found. Install offered on exit" : "No Nerd Font found") : icons === "ascii" ? "Plain letters" : "Works with any font",
        Object.keys(ICON_SETS).filter((set) => set !== "ascii" || current("icons") === "ascii")),
        value("panel", "Panel", { tint: "Tint", none: "None" }, (panel) => (panel === "tint" ? "Shades the list" : "No background")),
        value("hints", "Key hints", ON_OFF, (hints) => (hints === "on" ? "Shows keys under the list" : "Hides keys")),
        value("badge", "Badge", { "logo-name": "Logo + FIGXIT", logo: "Logo", name: "FIGXIT", none: "None" }, (badge) => (badge === "none" ? "Hides the badge" : "Shows before the count")),
        value("rows", "Rows", Object.fromEntries(ROWS.map((rows) => [rows, rows === "auto" ? "Auto" : rows])), (rows) => (rows === "auto" ? "40% of the height, at least 8" : `At most ${rows}`)),
        value("preview", "Ghost text", ON_OFF, (preview) => (preview === "on" ? "Grays the rest of the name after the cursor, zsh only" : "Off")),
      ],
      summary: `${shown("ui", UI)} · ${themeInUse} · ${iconsInUse}`,
    },
    {
      name: "Keys",
      items: [
        { kind: "keys", label: "Move", options: MOVE },
        { kind: "keys", label: "Insert", options: INSERT },
        value("enter", "Enter", ENTER, (enter) => (enter === "run" ? "Inserts the row and runs" : "Inserts the row")),
        { kind: "keys", label: "Close", options: CLOSE },
      ],
      summary: [chosenOption(MOVE) < 0 ? "Custom keys" : MOVE[chosenOption(MOVE)]!.name, current("enter") === "run" ? "Enter runs" : "Enter inserts"].join(" · "),
    },
    {
      name: "History",
      items: [value("history", "Record", ON_OFF, (on) => (on === "on" ? "Ranks commands you run" : "Stops recording")), { kind: "text", key: "history-ignore", label: LISTS["history-ignore"].label }],
      summary: `${current("history") === "on" ? "On" : "Off"}${count ? ` · skips ${count} pattern${count === 1 ? "" : "s"}` : ""}`,
    },
    {
      name: "Files",
      items: (["files-first", "folders-first"] as const).map((key): Item => ({ kind: "text", key, label: LISTS[key].label })),
      summary: entries("files-first").length + entries("folders-first").length ? [...entries("files-first").map((name) => `${name} files first`), ...entries("folders-first").map((name) => `${name} folders first`)].join(" · ") : "Each command decides",
    },
    {
      name: "Updates",
      items: [value("updates", "Updates", UPDATES, (mode) => (mode === "notify" ? "Tells you at the prompt" : mode === "auto" ? "Installs in the background" : "Never checks"))],
      summary: UPDATES[current("updates") as keyof typeof UPDATES],
    },
  ];
  if (popup) {
    const helperDown = state.helper !== "running" && state.helper !== "starting";
    all.push({
      name: "IDE-style",
      items: [
        { kind: "check", label: "App", check: "helper" },
        ...(process.platform === "darwin" ? [{ kind: "check", label: "Accessibility", check: "access" } as Item] : []),
        value("popup-theme", "Popup theme", { system: "System", light: "Light", dark: "Dark" }, (theme) => (theme === "system" ? "Follows the system" : `Always ${theme}`)),
        value("compact", "Compact rows", ON_OFF, (compact) => (compact === "on" ? "Smaller rows" : "Regular rows")),
        value("editor-terminals", "Editor terminals", ON_OFF, (on) => (on === "on" ? "Works in VS Code and Cursor" : "Off in VS Code and Cursor")),
        value("zed-terminals", "Zed terminals", ON_OFF, (on) => (on === "on" ? "Works in Zed and Herdr.app" : "Off in Zed and Herdr.app")),
      ],
      summary: helperDown ? "! App not running" : state.access === "off" ? "! Accessibility not allowed" : state.helper === "starting" ? "Starting" : "Running",
      problem: helperDown || state.access === "off",
    });
  }
  return all;
}

let tmuxClient: string | null = null;

function screenGraphics() {
  if (tmuxClient === null) tmuxClient = process.env.TMUX ? (Bun.spawnSync(["tmux", "display", "-p", TMUX_CLIENT], { stderr: "ignore" }).stdout?.toString().trim() ?? "") : "";
  return graphicsFor(process.env.TERM_PROGRAM ?? "", process.env.TERM ?? "", tmuxClient, depth(process.env.TERM ?? "", process.env.COLORTERM ?? "") === "true");
}

const CONTROL = /(\x1b\[[0-9;?]*[A-Za-z]|\x1bPtmux;(?:\x1b\x1b|[^\x1b])*\x1b\\|\x1b_[^\x1b]*\x1b\\|\x1b\][^\x07]*\x07)/;

function cut(text: string, width: number): string {
  const parts = text.split(CONTROL);
  const shown = parts.filter((part) => !CONTROL.test(part)).join("");
  if (Bun.stringWidth(shown) <= width) return text;
  let out = "";
  let used = 0;
  for (const part of parts) {
    if (CONTROL.test(part)) {
      out += part;
      continue;
    }
    for (const char of part) {
      const size = Bun.stringWidth(char);
      if (used + size > width - 1) return `${out}…\x1b[0m`;
      out += char;
      used += size;
    }
  }
  return out;
}

function fitted(text: string, room: number): string {
  const parts = text.split(" · ");
  while (parts.length > 1 && Bun.stringWidth(parts.join(" · ")) > room) parts.pop();
  const kept = parts.join(" · ");
  return Bun.stringWidth(kept) <= room ? kept : "";
}

function list(names: string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

type ListKey = "history-ignore" | "files-first" | "folders-first";

const LISTS: Record<ListKey, { label: string; noun: string; intro: string[]; explain(entry: string): string; typable(key: string): boolean }> = {
  "history-ignore": {
    label: "Never record",
    noun: "pattern",
    intro: ["Matching lines are not stored. Secrets never are", "* matches anything. A pattern without * skips every line that contains it."],
    explain: skips,
    typable: (key) => key !== "#" && key !== ",",
  },
  "files-first": {
    label: "Files first",
    noun: "command",
    intro: ["These commands list files before folders", "Commands that read only files, like cat and less, already do"],
    explain: (name) => `${name} lists files first`,
    typable: (key) => /^[\w.+@-]$/.test(key),
  },
  "folders-first": {
    label: "Folders first",
    noun: "command",
    intro: ["These commands list folders before files", "Wins over Files first"],
    explain: (name) => `${name} lists folders first`,
    typable: (key) => /^[\w.+@-]$/.test(key),
  },
};

function entries(key: ListKey): string[] {
  return settings()[key].value.split(",").map((part) => part.trim()).filter(Boolean);
}

function counted(count: number, noun: string): string {
  return count === 0 ? "None" : `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export function skips(pattern: string): string {
  const parts = pattern.split("*");
  if (parts.length === 1) return `Skips lines with "${pattern}"`;
  if (parts.every((part) => part === "")) return "Skips every line";
  if (parts.length === 2 && parts[1] === "") return `Skips lines starting "${parts[0]}"`;
  if (parts.length === 2 && parts[0] === "") return `Skips lines ending "${parts[1]}"`;
  if (parts.length === 3 && parts[0] === "" && parts[2] === "") return `Skips lines with "${parts[1]}"`;
  return `Skips lines like "${pattern}"`;
}

function paint(color: boolean) {
  return (code: string, text: string) => (color && code ? `\x1b[${code}m${text}\x1b[0m` : text);
}

function pad(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - Bun.stringWidth(text)));
}

function shellRow(shell: Shell): { mark: boolean; note: string } {
  if (shell.old) return { mark: false, note: "Too old" };
  if (shell.stale) return { mark: true, note: "Points to a missing figxit" };
  return shell.found ? { mark: true, note: "Set up" } : { mark: false, note: "Not set up" };
}

function itemText(item: Item, here: boolean, state: State, colors: Palette, p: (code: string, text: string) => string): string {
  const all = settings();
  const mark = here ? p(colors.accent, "›") : " ";
  if (item.kind === "shell") {
    const row = shellRow(item.shell);
    const dot = row.mark ? p(colors.accent, "•") : p(colors.faint, "·");
    return `${mark} ${dot} ${pad(item.shell.name, 5)} ${pad(item.shell.version, 7)} ${p(colors.dim, pad(tilde(item.shell.file), 36))} ${p(colors.dim, row.note)}`;
  }
  if (item.kind === "value") {
    const value = current(item.key);
    const name = item.names[value] ?? value;
    const shown = here ? p(`1;${colors.accent}`, `‹ ${name} ›`) : p("1", name);
    const note = all[item.key].source === "env" ? `Set by FIGXIT_${item.key.toUpperCase()}` : item.note(value);
    return `${mark} ${pad(item.label, LABEL)}${shown}${" ".repeat(Math.max(1, VALUE - Bun.stringWidth(here ? `‹ ${name} ›` : name)))}${p(colors.dim, note)}`;
  }
  if (item.kind === "keys") {
    const at = chosenOption(item.options);
    const name = at < 0 ? "Custom" : item.options[at]!.name;
    const shown = here ? p(`1;${colors.accent}`, `‹ ${name} ›`) : p("1", name);
    const note = at < 0 ? customKeys(item.options) : item.options[at]!.note;
    return `${mark} ${pad(item.label, LABEL)}${shown}${" ".repeat(Math.max(1, VALUE - Bun.stringWidth(here ? `‹ ${name} ›` : name)))}${p(colors.dim, note)}`;
  }
  if (item.kind === "text") {
    const list = entries(item.key);
    const value = counted(list.length, LISTS[item.key].noun);
    const note = list.join(", ");
    return `${mark} ${pad(item.label, LABEL)}${p("1", value)}${" ".repeat(Math.max(1, VALUE - Bun.stringWidth(value)))}${p(colors.dim, note)}`;
  }
  const [ok, value, note] =
    item.check === "helper"
      ? state.helper === "running"
        ? [true, "Running", ""]
        : state.helper === "starting"
          ? [null, "Starting", ""]
          : [false, "Not running", state.helper ? `${state.helper} · enter retries` : "Enter starts it"]
      : state.access === "allowed"
        ? [true, "Allowed", ""]
        : state.access === "waiting"
          ? [null, "Waiting", "Turn on Figxit in Privacy & Security > Accessibility"]
          : [false, "Not allowed", "Needed in split panes · enter opens Settings"];
  const sign = ok === true ? p(colors.accent, "•") : ok === false ? p(colors.danger, "!") : p(colors.dim, "…");
  return `${mark} ${pad(item.label, LABEL)}${sign} ${p("1", value)}${" ".repeat(Math.max(1, VALUE - 2 - Bun.stringWidth(value)))}${p(colors.dim, note)}`;
}

export function screenLines(deps: MenuDeps, state: State, width: number, height: number, shade: Background, color: boolean, ink = ""): string[] {
  const all = settings();
  const level = depth(process.env.TERM ?? "", process.env.COLORTERM ?? "");
  const colors = palette({ theme: all.theme.value, depth: level, background: shade, tint: all.panel.value === "tint", ink });
  const tint = color && all.panel.value === "tint" ? `\x1b[${colors.panel}m` : "";
  const p = paint(color);
  const list = sections(deps, state);
  const open = state.open === null ? null : list[state.open] ?? null;
  const fixes = list.filter((section) => section.problem).length;
  const trail = open ? (state.ignore.open ? [open.name, LISTS[state.ignore.key].label] : [open.name]) : [];
  const icons = iconSet(all.icons.value, level === "basic", () => deps.nerdFont());
  const path = ["Settings", ...trail];
  const [brand, brandWidth] = color ? badge({ badge: "logo-name", icons, palette: colors, graphics: screenGraphics() }) : ["FIGXIT", 6];
  const title = `${brand}\x1b[0m  ${path.map((part, at) => (at === path.length - 1 ? p(`1;${colors.accent}`, part) : p(colors.dim, part))).join(` ${p(colors.dim, "›")} `)}`;
  const titleWidth = brandWidth + 2 + Bun.stringWidth(path.join(" › "));
  const status = fitted(fixes > 0 ? `! ${fixes} thing${fixes === 1 ? "" : "s"} to fix` : state.status, width - titleWidth - 2);
  const out: { text: string; band: boolean }[] = [
    { text: `${title}${" ".repeat(Math.max(2, width - titleWidth - Bun.stringWidth(status)))}${p(fixes > 0 ? colors.danger : colors.dim, status)}`, band: false },
    { text: p(colors.dim, open?.name === "Keys" ? "Changes save as you make them. New shells use new keys" : "Changes save as you make them"), band: false },
    { text: "", band: false },
  ];
  if (open && state.ignore.open) {
    const shape = LISTS[state.ignore.key];
    for (const line of shape.intro) out.push({ text: p(colors.dim, line), band: false });
    out.push({ text: "", band: false });
    const list = entries(state.ignore.key);
    const rows = state.ignore.edit === list.length ? [...list, ""] : list;
    for (const [index, pattern] of rows.entries()) {
      const here = index === state.ignore.at;
      const mark = here ? p(colors.accent, "›") : " ";
      if (state.ignore.edit === index) {
        const typed = state.editing ?? "";
        out.push({ text: `${mark} ${typed}${p(colors.accent, "_")}${" ".repeat(Math.max(2, LABEL + 4 - Bun.stringWidth(typed) - 1))}${p(colors.dim, typed.trim() ? shape.explain(typed.trim()) : `Type a ${shape.noun}`)}`, band: here });
      } else out.push({ text: `${mark} ${p("1", pad(pattern, LABEL + 2))}  ${p(colors.dim, shape.explain(pattern))}`, band: here });
    }
    if (state.ignore.edit !== list.length) {
      const here = state.ignore.at === list.length;
      out.push({ text: `${here ? p(colors.accent, "›") : " "} ${p(colors.accent, "+")} ${here ? p("1", `Add a ${shape.noun}`) : `Add a ${shape.noun}`}`, band: here });
    }
  } else if (open) {
    const at = Math.min(state.at, open.items.length - 1);
    for (const [index, item] of open.items.entries()) out.push({ text: itemText(item, index === at, state, colors, p), band: index === at });
  } else {
    for (const [index, section] of list.entries()) {
      const here = index === state.section;
      const mark = here ? p(colors.accent, "›") : " ";
      const summary = section.summary.startsWith("! ") ? `${p(colors.danger, "!")} ${p(colors.dim, section.summary.slice(2))}` : p(colors.dim, section.summary);
      out.push({ text: `${mark} ${p("1", pad(section.name, LABEL))}${summary}`, band: here });
    }
  }
  const key = (name: "move" | "enter" | "esc") => keyName(icons, name);
  const sides = icons === "nerd" ? "←→" : "Left/Right";
  const groups: [string, string][] =
    state.editing !== null
      ? [[key("enter"), "keep"], [key("esc"), "undo"]]
      : state.ignore.open
        ? [[key("move"), "move"], [key("enter"), state.ignore.at === entries(state.ignore.key).length ? "add" : "edit"], ["del", "remove"], [key("esc"), "back"]]
        : open
          ? [[key("move"), "move"], open.name === "Shells" ? ["space", "add or remove"] : [sides, "change"], [key("enter"), "done"]]
          : [[key("move"), "move"], [key("enter"), "open"], [key("esc"), "done"]];
  const look: ListLook = { cols: width, lines: height, rows: 4, icons, hints: true, badge: "none", palette: colors, enter: "run" };
  const bar = color ? keyBar(look, groups, width) : `  ${groups.map(([name, action]) => `${name} ${action}`).join(" · ")}`;
  const preview = open?.name === "Look" ? [{ text: "", band: false }, ...previewCard(deps, colors, width, p).map((text) => ({ text, band: false }))] : [];
  const tail = [...preview, { text: "", band: false }, { text: bar, band: false }];
  const room = Math.max(4, height - tail.length);
  const top = out.length <= room ? 0 : Math.min(Math.max(0, out.findIndex((line) => line.band) - Math.floor(room / 2)), out.length - room);
  const shown = [...out.slice(0, 3), ...out.slice(Math.max(3, top + 3), top + room)];
  return [...shown, ...tail].map(({ text, band }) => {
    const back = band && color ? `\x1b[${colors.band}m` : tint;
    return `${back}${cut(text, width).replaceAll("\x1b[0m", `\x1b[0m${back}`)}\x1b[K\x1b[0m`;
  });
}

function previewCard(deps: MenuDeps, colors: Palette, width: number, p: (code: string, text: string) => string): string[] {
  const outer = Math.max(20, Math.min(width, 84));
  const inner = outer - 4;
  const side = p(colors.faint, "│");
  const label = " Preview ";
  return [
    `${p(colors.faint, "─")}${p(`1;${colors.dim}`, label)}${p(colors.faint, "─".repeat(outer - 1 - label.length))}`,
    ...previewLines(deps, colors, inner).map((line) => `${side} ${line}\x1b[0m${" ".repeat(Math.max(0, inner - Bun.stringWidth(line)))} ${side}`),
    p(colors.faint, "─".repeat(outer)),
  ];
}

function previewLines(deps: MenuDeps, colors: Palette, width: number): string[] {
  const all = settings();
  const icons = iconSet(all.icons.value, depth(process.env.TERM ?? "", process.env.COLORTERM ?? "") === "basic", () => deps.nerdFont());
  const look: ListLook = { cols: width, lines: 40, rows: 4, icons, hints: all.hints.value === "on", badge: all.badge.value as ListLook["badge"], graphics: screenGraphics(), palette: colors, enter: all.enter.value as ListLook["enter"], keys: keys(all) };
  const rows: Row[] = [
    { label: "ls", detail: "Run", icon: "sf:return" },
    { label: "lsof", detail: "command", ...ICONS.command },
    { label: "docs/", detail: "folder", ...ICONS.folder },
    { label: "Makefile", detail: "file", ...ICONS.file },
  ];
  const ghost = all.preview.value === "on" ? `\x1b[${colors.dim}mof\x1b[0m` : "";
  return [`\x1b[1m›\x1b[0m ls${ghost}`, ...body(rows, 1, { index: 1, total: rows.length, typed: "ls" }, look)];
}

function toggleShell(deps: MenuDeps, shell: Shell, command: string[]): string | null {
  if (shell.old) return null;
  if (shell.found && !shell.stale) {
    const found = deps.setupIn(shell.name);
    if (!found) return null;
    const rest = withoutInit(found.file, found.command, shell.name);
    if (rest === null) return null;
    if (basename(found.file) === "figxit.fish" && rest.trim() === "") rmSync(found.file, { force: true });
    else writeFileSync(found.file, rest);
    return `Removed figxit from ${tilde(found.file)}`;
  }
  const failed = deps.initFails(command, shell.name);
  if (failed) return `! ${command.join(" ")} init ${shell.name} fails, so nothing was written: ${failed}`;
  const change = plan([shell], current("ui"), command)[0]!;
  const error = apply(change);
  if (error) return `! ${error}`;
  return `${change.action === "fix" ? "Fixed figxit in" : "Added figxit to"} ${tilde(change.file)}`;
}

function setKeys(key: Key, value: string): string | null {
  if (sameKeys(current(key), value)) return null;
  if (value !== DEFAULT_KEYS[key.slice(5) as Action].join(",")) return setValue(key, value);
  const error = unsetSetting(key);
  return error ? `! ${error}` : `${key} = ${value}`;
}

function setValue(key: Key, value: string): string | null {
  const error = key === "rows" && value === "auto" ? unsetSetting(key) : setSetting(key, value);
  return error ? `! ${error}` : `${key} = ${value}`;
}

export async function menu(io: Io, deps: MenuDeps, command: string[], color: boolean): Promise<{ done: string[]; code: number }> {
  const state: State = { shells: detect(deps), open: null, section: 0, at: 0, editing: null, ignore: { open: false, key: "history-ignore", at: 0, edit: null }, helper: "", access: "unknown", status: "", done: [] };
  const draw = () => io.write(`\x1b[?2026h\x1b[H${screenLines(deps, state, io.width(), io.height(), io.background ?? "", color, io.ink).join("\r\n")}${color && settings().panel.value === "tint" ? `\x1b[${palette({ theme: settings().theme.value, depth: depth(process.env.TERM ?? "", process.env.COLORTERM ?? ""), background: io.background ?? "", tint: true }).panel}m` : ""}\x1b[J\x1b[0m\x1b[?2026l`);
  const refresh = async () => {
    if (current("ui") === "popup") {
      if (state.helper === "") state.helper = "starting";
      draw();
      const error = await deps.prepare("helper");
      state.helper = error ?? "running";
      if (process.platform === "darwin" && deps.accessAllowed && state.access !== "waiting") state.access = (await deps.accessAllowed()) ? "allowed" : "off";
      draw();
    }
  };
  const note = (text: string | null) => {
    if (!text) return;
    const key = /^([a-z-]+) = /.exec(text)?.[1];
    state.done = state.done.filter((line) => line !== text && (!key || !line.startsWith(`${key} = `)));
    state.done.push(text);
  };
  deps.status?.().then((status) => ((state.status = status), draw()));
  draw();
  void refresh();
  const keys = io.keys;
  for (;;) {
    const { value: key, done } = await keys.next();
    if (done) return { done: state.done, code: 0 };
    const list = sections(deps, state);
    if (state.open === null && state.editing === null) {
      if (key === "interrupt") return { done: state.done, code: 130 };
      if (key === "cancel" || key === "q") return { done: state.done, code: 0 };
      if (key === "up" || key === "k") state.section = (state.section + list.length - 1) % list.length;
      else if (key === "down" || key === "j" || key === "tab") state.section = (state.section + 1) % list.length;
      else if (key === "enter" || key === "right" || key === "l" || key === "space") {
        state.open = state.section;
        state.at = 0;
      }
      draw();
      continue;
    }
    const selectable = list[state.open ?? 0]?.items ?? [];
    const item = selectable[Math.min(state.at, selectable.length - 1)]!;
    if (state.ignore.open) {
      const ignore = state.ignore;
      const list = entries(ignore.key);
      if (key === "interrupt") return { done: state.done, code: 130 };
      if (state.editing !== null && ignore.edit !== null) {
        if (key === "enter") {
          const next = [...list];
          const typed = state.editing.trim();
          if (typed && !next.includes(typed)) next.splice(ignore.edit, 1, typed);
          else if (!typed) next.splice(ignore.edit, 1);
          else if (ignore.edit < list.length && list[ignore.edit] !== typed) next.splice(ignore.edit, 1);
          note(setValue(ignore.key, next.join(", ")));
          ignore.at = Math.min(ignore.edit + (typed && ignore.edit === list.length ? 1 : 0), entries(ignore.key).length);
          ignore.edit = null;
          state.editing = null;
        } else if (key === "cancel") {
          ignore.edit = null;
          state.editing = null;
        } else if (key === "backspace") state.editing = [...state.editing].slice(0, -1).join("");
        else if ([...key].length === 1 || key === "space") {
          const typed = key === "space" ? " " : key;
          if (LISTS[ignore.key].typable(typed)) state.editing += typed;
        }
        draw();
        continue;
      }
      if (key === "cancel" || key === "q" || key === "left" || key === "h") ignore.open = false;
      else if (key === "up" || key === "k") ignore.at = (ignore.at + list.length) % (list.length + 1);
      else if (key === "down" || key === "j" || key === "tab") ignore.at = (ignore.at + 1) % (list.length + 1);
      else if (key === "enter" || key === "right") {
        ignore.edit = ignore.at;
        state.editing = list[ignore.at] ?? "";
      } else if ((key === "delete" || key === "backspace") && ignore.at < list.length) {
        note(setValue(ignore.key, list.filter((_, index) => index !== ignore.at).join(", ")));
        ignore.at = Math.min(ignore.at, entries(ignore.key).length);
      }
      draw();
      continue;
    }
    if (key === "interrupt") return { done: state.done, code: 130 };
    if (key === "cancel" || key === "q" || ((key === "left" || key === "h") && item.kind !== "value" && item.kind !== "keys") || (key === "enter" && (item.kind === "value" || item.kind === "keys" || item.kind === "shell"))) {
      state.open = null;
      state.section = Math.min(state.section, sections(deps, state).length - 1);
    } else if (key === "up" || key === "k") state.at = (state.at + selectable.length - 1) % selectable.length;
    else if (key === "down" || key === "j" || key === "tab") state.at = (state.at + 1) % selectable.length;
    else if (item.kind === "shell" && key === "space") {
      note(toggleShell(deps, item.shell, command));
      state.shells = detect(deps);
    } else if (item.kind === "value" && ["left", "right", "h", "l", "space"].includes(key)) {
      const values = item.values;
      const step = key === "left" || key === "h" ? -1 : 1;
      const next = values[(values.indexOf(current(item.key)) + step + values.length) % values.length]!;
      note(setValue(item.key, next));
      if (item.key === "ui") {
        state.helper = "";
        void refresh();
      }
    } else if (item.kind === "keys" && ["left", "right", "h", "l", "space"].includes(key)) {
      const options = item.options;
      const step = key === "left" || key === "h" ? -1 : 1;
      const at = chosenOption(options);
      const next = options[at < 0 ? 0 : (at + step + options.length) % options.length]!;
      for (const [name, keys] of Object.entries(next.keys)) note(setKeys(name as Key, keys!));
    } else if (item.kind === "text" && (key === "enter" || key === "right" || key === "space")) state.ignore = { open: true, key: item.key, at: 0, edit: null };
    else if (item.kind === "check" && key === "enter") {
      if (item.check === "helper") {
        state.helper = "";
        void refresh();
      } else if (deps.askAccess && deps.accessAllowed && state.access !== "allowed") {
        state.access = "waiting";
        void deps.askAccess();
        void (async () => {
          for (let second = 0; second < 180 && state.access === "waiting"; second++) {
            await Bun.sleep(1000);
            if (await deps.accessAllowed!()) {
              state.access = "allowed";
              draw();
            }
          }
        })();
      }
    }
    draw();
  }
}

export function firstRunLines(rows: [string, string, string][], cursor: number, color: boolean, brand = "FIGXIT"): string[] {
  const p = (code: string, text: string) => (color && code ? `\x1b[${code}m${text}\x1b[0m` : text);
  const choices = ["Set up", "Settings", "Cancel"];
  return [
    `${brand}\x1b[0m  ${p("1", "Setup")}`,
    "",
    "Setup will:",
    "",
    ...rows.map(([label, value, note]) => `  ${p("2", pad(label, 9))} ${p("1", pad(value, 18))} ${p("2", note)}`),
    "",
    ...choices.map((choice, at) => (at === cursor ? `${p("1;34", "›")} ${p("1", choice)}` : `  ${choice}`)),
    "",
    p("2", "Up/Down move · enter choose · esc cancel"),
  ].map((line) => `${line}\x1b[K`);
}

export async function firstRun(io: Io, rows: [string, string, string][], color: boolean): Promise<"setup" | "settings" | "cancel" | "interrupt"> {
  let cursor = 0;
  const colors = palette({ theme: settings().theme.value, depth: depth(process.env.TERM ?? "", process.env.COLORTERM ?? ""), background: io.background ?? "", tint: false, ink: io.ink });
  const brand = color ? badge({ badge: "logo-name", icons: "unicode", palette: colors, graphics: screenGraphics() })[0] : "FIGXIT";
  for (;;) {
    io.write(`\x1b[H${firstRunLines(rows, cursor, color, brand).join("\r\n")}\x1b[J`);
    const { value: key, done } = await io.keys.next();
    if (done || key === "cancel" || key === "q") return "cancel";
    if (key === "interrupt") return "interrupt";
    if (key === "up" || key === "k") cursor = (cursor + 2) % 3;
    if (key === "down" || key === "j") cursor = (cursor + 1) % 3;
    if (key === "enter") return (["setup", "settings", "cancel"] as const)[cursor]!;
  }
}
