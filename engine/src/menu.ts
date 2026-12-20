import { rmSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { ICONS } from "./brands";
import { settings, setSetting, unsetSetting, type Key } from "./config";
import { body, type Look as ListLook, type Row } from "./inline";
import { omarchyColors, palette, type Background, type Palette } from "./palette";
import { tilde } from "./paths";
import type { Io } from "./prompt";
import { apply, detect, plan, popupNote, type Deps, type Shell } from "./setup";
import { depth, iconSet } from "./ui";
import { withoutInit } from "./uninstall";

export interface MenuDeps extends Deps {
  status?(): Promise<string>;
  accessAllowed?(): Promise<boolean>;
  askAccess?(): Promise<void>;
}

type Item =
  | { kind: "shell"; shell: Shell }
  | { kind: "value"; key: Key; label: string; values: string[]; names: Record<string, string>; note(value: string): string }
  | { kind: "text"; key: "history-ignore"; label: string }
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
  helper: string;
  access: "unknown" | "allowed" | "off" | "waiting";
  status: string;
  done: string[];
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
  if (value === "auto") return omarchy ? "uses the Omarchy theme" : "uses en3sis, no Omarchy theme found";
  if (value === "omarchy") return omarchy ? "follows the Omarchy theme" : "no Omarchy theme found, shows en3sis";
  if (value === "terminal") return "the terminal's own colors";
  return "Figxit's colors";
}

function sections(deps: MenuDeps, state: State): Section[] {
  const nerd = deps.nerdFont();
  const popup = current("ui") === "popup";
  const value = (key: Key, label: string, names: Record<string, string>, note: (value: string) => string = () => "", values = Object.keys(names)): Item => ({ kind: "value", key, label, values, names, note });
  const shown = (key: Key, names: Record<string, string>) => names[current(key)] ?? current(key);
  const UI = { inline: "Inline", popup: "IDE-style" };
  const THEMES = { auto: "Auto", en3sis: "en3sis", omarchy: "Omarchy", terminal: "Terminal" };
  const ICON_SETS = { auto: "Auto", nerd: "Nerd Font", unicode: "Simple", ascii: "ASCII" };
  const ENTER = { run: "Runs the line", insert: "Inserts the row" };
  const UPDATES = { notify: "Notify", auto: "Install", off: "Off" };
  const loaded = state.shells.filter((shell) => shell.found && !shell.stale).map((shell) => shell.name);
  const stale = state.shells.some((shell) => shell.stale);
  const ignore = settings()["history-ignore"].value;
  const all: Section[] = [
    {
      name: "Shells",
      items: state.shells.map((shell): Item => ({ kind: "shell", shell })),
      summary: stale ? "! a line points to a missing figxit" : loaded.length ? `${loaded.join(", ")} load${loaded.length === 1 ? "s" : ""} figxit` : "no shell loads figxit",
      problem: stale || loaded.length === 0,
    },
    {
      name: "Look",
      items: [
        value("ui", "List style", UI, (ui) => (ui === "inline" ? "under the prompt, works over SSH and in tmux" : (process.platform === "linux" && popupNote(process.platform)) || "a floating list at the cursor")),
        value("theme", "Theme", THEMES, themeNote),
        value("icons", "Icons", ICON_SETS, (icons) =>
          icons === "auto" ? (nerd ? "Nerd Font icons, a Nerd Font was found" : "simple symbols, no Nerd Font found") : icons === "nerd" && !nerd ? "needs a Nerd Font, none found" : icons === "ascii" ? "for basic terminals" : "",
        ),
        value("panel", "Panel", { tint: "Tint", none: "None" }, () => "background behind the list"),
        value("hints", "Key hints", ON_OFF, () => "keys under the list"),
        value("rows", "Rows", Object.fromEntries(ROWS.map((rows) => [rows, rows === "auto" ? "Auto" : rows])), (rows) => (rows === "auto" ? "follows the terminal height" : "rows at most")),
        value("preview", "Preview", ON_OFF, () => "rest of the selected name after the cursor, zsh"),
      ],
      summary: `${shown("ui", UI)} · ${shown("theme", THEMES)} theme · ${shown("icons", ICON_SETS)} icons`,
    },
    {
      name: "Keys",
      items: [value("enter", "Enter", ENTER, (enter) => (enter === "run" ? "on a selected row: insert it, then run" : "on a selected row: insert it only"))],
      summary: `Enter ${shown("enter", ENTER).toLowerCase()}`,
    },
    {
      name: "History",
      items: [value("history", "Record", ON_OFF, (on) => (on === "on" ? "orders the list by what you run" : "nothing is recorded")), { kind: "text", key: "history-ignore", label: "Never record" }],
      summary: `${current("history") === "on" ? "Recording" : "Not recording"}${ignore ? `, never ${ignore}` : ""}`,
    },
    {
      name: "Updates",
      items: [value("updates", "Updates", UPDATES, (mode) => (mode === "notify" ? "says at the prompt when one is out" : mode === "auto" ? "installs in the background" : "never checks"))],
      summary: shown("updates", UPDATES),
    },
  ];
  if (popup) {
    const helperDown = state.helper !== "running" && state.helper !== "starting";
    all.push({
      name: "IDE-style",
      items: [
        { kind: "check", label: "App", check: "helper" },
        ...(process.platform === "darwin" ? [{ kind: "check", label: "Accessibility", check: "access" } as Item] : []),
        value("popup-theme", "Popup theme", { system: "System", light: "Light", dark: "Dark" }),
        value("compact", "Compact rows", ON_OFF),
        value("editor-terminals", "Editor terminals", ON_OFF, () => "VS Code, Cursor and other Electron apps"),
        value("zed-terminals", "Zed terminals", ON_OFF, () => "Zed and Herdr.app"),
      ],
      summary: helperDown ? "! the app is not running" : state.access === "off" ? "! Accessibility is not allowed" : state.helper === "starting" ? "starting the app" : "app running",
      problem: helperDown || state.access === "off",
    });
  }
  return all;
}

function paint(color: boolean) {
  return (code: string, text: string) => (color && code ? `\x1b[${code}m${text}\x1b[0m` : text);
}

function pad(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - Bun.stringWidth(text)));
}

function shellRow(shell: Shell): { mark: boolean; note: string } {
  if (shell.old) return { mark: false, note: "too old" };
  if (shell.stale) return { mark: true, note: "points to a missing figxit, space to fix" };
  return shell.found ? { mark: true, note: "loaded, space to remove" } : { mark: false, note: "off, space to add" };
}

function itemText(item: Item, here: boolean, state: State, colors: Palette, p: (code: string, text: string) => string): string {
  const all = settings();
  const mark = here ? p(colors.accent, "›") : " ";
  if (item.kind === "shell") {
    const row = shellRow(item.shell);
    const dot = row.mark ? p(colors.accent, "●") : p(colors.faint, "○");
    return `${mark} ${dot} ${pad(item.shell.name, 5)} ${pad(item.shell.version, 7)} ${p(colors.dim, pad(tilde(item.shell.file), 36))} ${p(colors.dim, row.note)}`;
  }
  if (item.kind === "value") {
    const value = current(item.key);
    const name = item.names[value] ?? value;
    const shown = here ? p(`1;${colors.accent}`, `‹ ${name} ›`) : p("1", name);
    const note = all[item.key].source === "env" ? `set by FIGXIT_${item.key.toUpperCase()}, which wins` : here && item.key === "theme" ? `${item.note(value)}. ←→ recolors this screen` : item.note(value);
    return `${mark} ${pad(item.label, LABEL)}${shown}${" ".repeat(Math.max(1, VALUE - Bun.stringWidth(here ? `‹ ${name} ›` : name)))}${p(colors.dim, note)}`;
  }
  if (item.kind === "text") {
    const value = state.editing ?? all["history-ignore"].value;
    const shown = state.editing !== null ? `${value}${p(colors.accent, "▏")}` : p("1", value || "nothing");
    const note = state.editing !== null ? "enter to keep, esc to undo" : "commands to skip, like vault *, op *. enter to edit";
    return `${mark} ${pad(item.label, LABEL)}${shown}${" ".repeat(Math.max(1, VALUE - Bun.stringWidth(value || "nothing") - (state.editing !== null ? 1 : 0)))}${p(colors.dim, note)}`;
  }
  const [ok, value, note] =
    item.check === "helper"
      ? state.helper === "running"
        ? [true, "Running", ""]
        : state.helper === "starting"
          ? [null, "Starting", ""]
          : [false, "Not running", state.helper ? `${state.helper}. enter to try again` : "enter to start it"]
      : state.access === "allowed"
        ? [true, "Allowed", "split panes and editors work"]
        : state.access === "waiting"
          ? [null, "Waiting", "turn on Figxit in System Settings > Privacy & Security > Accessibility"]
          : [false, "Not allowed", "needed in split panes and editors. enter to open System Settings"];
  const sign = ok === true ? p(colors.accent, "✓") : ok === false ? p(colors.danger, "!") : p(colors.dim, "…");
  return `${mark} ${pad(item.label, LABEL)}${sign} ${p("1", value)}${" ".repeat(Math.max(1, VALUE - 2 - Bun.stringWidth(value)))}${p(colors.dim, note)}`;
}

export function screenLines(deps: MenuDeps, state: State, width: number, height: number, shade: Background, color: boolean): string[] {
  const all = settings();
  const level = depth(process.env.TERM ?? "", process.env.COLORTERM ?? "");
  const colors = palette({ theme: all.theme.value, depth: level, background: shade, tint: all.panel.value === "tint" });
  const tint = color && all.panel.value === "tint" ? `\x1b[${colors.panel}m` : "";
  const p = paint(color);
  const list = sections(deps, state);
  const open = state.open === null ? null : list[state.open] ?? null;
  const fixes = list.filter((section) => section.problem).length;
  const status = fixes > 0 ? `! ${fixes} thing${fixes === 1 ? "" : "s"} to fix` : state.status;
  const title = open ? `${p("1", "figxit setup")} ${p(colors.dim, "›")} ${p("1", open.name)}` : p("1", "figxit setup");
  const titleWidth = Bun.stringWidth(open ? `figxit setup › ${open.name}` : "figxit setup");
  const out: { text: string; band: boolean }[] = [
    { text: `${title}${" ".repeat(Math.max(2, width - titleWidth - Bun.stringWidth(status)))}${p(fixes > 0 ? colors.danger : colors.dim, status)}`, band: false },
    { text: "", band: false },
  ];
  if (open) {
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
  const footer =
    state.editing !== null
      ? "type the commands, comma separated · enter keep · esc undo"
      : open
        ? `↑↓ move · ${open.name === "Shells" ? "space add or remove" : "←→ change"} · esc back`
        : "↑↓ move · enter open · esc done";
  const preview = open?.name === "Look" || open?.name === "Keys" ? [{ text: "", band: false }, { text: p(colors.faint, "─".repeat(Math.max(10, Math.min(width - 2, 78)))), band: false }, { text: p(colors.dim, "preview"), band: false }, ...previewLines(deps, colors, width).map((text) => ({ text, band: false }))] : [];
  const tail = [...preview, { text: "", band: false }, { text: `${p(colors.dim, footer)}${" ".repeat(Math.max(2, width - Bun.stringWidth(footer) - 20))}${p(colors.dim, open ? "saved as you change" : "")}`, band: false }];
  const room = Math.max(4, height - tail.length);
  const top = out.length <= room ? 0 : Math.min(Math.max(0, out.findIndex((line) => line.band) - Math.floor(room / 2)), out.length - room);
  const shown = [...out.slice(0, 2), ...out.slice(Math.max(2, top + 2), top + room)];
  return [...shown, ...tail].map(({ text, band }) => {
    const back = band && color ? `\x1b[${colors.band}m` : tint;
    return `${back}${text.replaceAll("\x1b[0m", `\x1b[0m${back}`)}\x1b[K\x1b[0m`;
  });
}

function previewLines(deps: MenuDeps, colors: Palette, width: number): string[] {
  const all = settings();
  const icons = iconSet(all.icons.value, depth(process.env.TERM ?? "", process.env.COLORTERM ?? "") === "basic", () => deps.nerdFont());
  const look: ListLook = { cols: Math.min(width, 80), lines: 40, rows: 4, icons, hints: all.hints.value === "on", palette: colors, enter: all.enter.value as ListLook["enter"] };
  const rows: Row[] = [
    { label: "ls", detail: "Run", icon: "sf:return" },
    { label: "lsof", detail: "command", ...ICONS.command },
    { label: "docs/", detail: "folder", ...ICONS.folder },
    { label: "Makefile", detail: "file", ...ICONS.file },
  ];
  return [`\x1b[1m❯\x1b[0m ls`, ...body(rows, 0, { index: 0, total: rows.length, typed: "ls" }, look)];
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
    return `removed figxit from ${tilde(found.file)}`;
  }
  const failed = deps.initFails(command, shell.name);
  if (failed) return `! ${command.join(" ")} init ${shell.name} fails, so nothing was written: ${failed}`;
  const change = plan([shell], current("ui"), command)[0]!;
  const error = apply(change);
  if (error) return `! ${error}`;
  return `${change.action === "fix" ? "fixed figxit in" : "added figxit to"} ${tilde(change.file)}`;
}

function setValue(key: Key, value: string): string | null {
  const error = key === "rows" && value === "auto" ? unsetSetting(key) : setSetting(key, value);
  return error ? `! ${error}` : `${key} = ${value}`;
}

export async function menu(io: Io, deps: MenuDeps, command: string[], color: boolean): Promise<{ done: string[]; code: number }> {
  const state: State = { shells: detect(deps), open: null, section: 0, at: 0, editing: null, helper: "", access: "unknown", status: "", done: [] };
  const draw = () => io.write(`\x1b[?2026h\x1b[H${screenLines(deps, state, io.width(), io.height(), io.background ?? "", color).join("\r\n")}${color && settings().panel.value === "tint" ? `\x1b[${palette({ theme: settings().theme.value, depth: depth(process.env.TERM ?? "", process.env.COLORTERM ?? ""), background: io.background ?? "", tint: true }).panel}m` : ""}\x1b[J\x1b[0m\x1b[?2026l`);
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
    if (state.editing !== null) {
      if (key === "enter") {
        note(setValue("history-ignore", state.editing.trim()));
        state.editing = null;
      } else if (key === "cancel") state.editing = null;
      else if (key === "interrupt") return { done: state.done, code: 130 };
      else if (key === "backspace") state.editing = [...state.editing].slice(0, -1).join("");
      else if (key === "space") state.editing += " ";
      else if ([...key].length === 1 && key !== "#") state.editing += key;
      draw();
      continue;
    }
    if (key === "interrupt") return { done: state.done, code: 130 };
    if (key === "cancel" || key === "q" || ((key === "left" || key === "h") && item.kind !== "value")) {
      state.open = null;
      state.section = Math.min(state.section, sections(deps, state).length - 1);
    } else if (key === "up" || key === "k") state.at = (state.at + selectable.length - 1) % selectable.length;
    else if (key === "down" || key === "j" || key === "tab") state.at = (state.at + 1) % selectable.length;
    else if (item.kind === "shell" && (key === "space" || key === "enter")) {
      note(toggleShell(deps, item.shell, command));
      state.shells = detect(deps);
    } else if (item.kind === "value" && ["left", "right", "h", "l", "enter", "space"].includes(key)) {
      const values = item.values;
      const step = key === "left" || key === "h" ? -1 : 1;
      const next = values[(values.indexOf(current(item.key)) + step + values.length) % values.length]!;
      note(setValue(item.key, next));
      if (item.key === "ui") {
        state.helper = "";
        void refresh();
      }
    } else if (item.kind === "text" && key === "enter") state.editing = settings()["history-ignore"].value;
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

export function firstRunLines(rows: [string, string, string][], cursor: number, color: boolean): string[] {
  const p = (code: string, text: string) => (color && code ? `\x1b[${code}m${text}\x1b[0m` : text);
  const choices = ["Set up", "Change settings first", "Cancel"];
  return [
    p("1", "figxit setup"),
    "",
    "Figxit will set up:",
    "",
    ...rows.map(([label, value, note]) => `  ${p("2", pad(label, 9))} ${p("1", pad(value, 18))} ${p("2", note)}`),
    "",
    ...choices.map((choice, at) => (at === cursor ? `${p("1;34", "›")} ${p("1", choice)}` : `  ${choice}`)),
    "",
    p("2", "↑↓ move · enter choose · esc cancel"),
  ].map((line) => `${line}\x1b[K`);
}

export async function firstRun(io: Io, rows: [string, string, string][], color: boolean): Promise<"setup" | "settings" | "cancel" | "interrupt"> {
  let cursor = 0;
  for (;;) {
    io.write(`\x1b[H${firstRunLines(rows, cursor, color).join("\r\n")}\x1b[J`);
    const { value: key, done } = await io.keys.next();
    if (done || key === "cancel" || key === "q") return "cancel";
    if (key === "interrupt") return "interrupt";
    if (key === "up" || key === "k") cursor = (cursor + 2) % 3;
    if (key === "down" || key === "j") cursor = (cursor + 1) % 3;
    if (key === "enter") return (["setup", "settings", "cancel"] as const)[cursor]!;
  }
}
