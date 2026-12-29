import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { keyName } from "./inline";
import { settings, setSetting, type Key } from "./config";
import { fontCommand } from "./fonts";
import { themeNote, type MenuDeps } from "./menu";
import { omarchyColors, palette, type Palette } from "./palette";
import { tilde } from "./paths";
import type { Io } from "./prompt";
import { cut, pad } from "./screen";
import { apply, detect, plan, popupNote, type Shell } from "./setup";
import * as say from "./say";
import { SHELLS } from "./shells";
import { buttonLine, buttons, spin, stepIcon, stepLine } from "./steps";
import { depth, iconSet } from "./ui";

type Name = "Shells" | "List" | "Icons" | "Theme" | "History";

interface Picks {
  shells: string[];
  ui: string;
  icons: string;
  theme: string;
  history: string;
}

interface QuickRow {
  name: Name;
  value: string;
  note: string;
  turn(by: number): void;
}

export interface Quick {
  code: number;
  settings: boolean;
}

const NAME = 11;
const VALUE = 16;
const NARROW = 56;
const KEY: Record<Exclude<Name, "Shells">, Key & keyof Picks> = { List: "ui", Icons: "icons", Theme: "theme", History: "history" };
const NAMES: Record<string, Record<string, string>> = {
  ui: { inline: "Inline", ide: "IDE-style" },
  icons: { nerd: "Nerd", unicode: "Symbols", none: "None", ascii: "ASCII" },
  theme: { auto: "System", en3sis: "en3sis", omarchy: "Omarchy", terminal: "Terminal" },
  history: { on: "On", off: "Off" },
};

const tones = (color: boolean) => (code: string, text: string) => (color && code ? `\x1b[${code}m${text}\x1b[0m` : text);

export function shellChoices(shells: Shell[], login: string): string[][] {
  const usable = shells.filter((shell) => !shell.old);
  const names = usable.map((shell) => shell.name);
  const loaded = usable.filter((shell) => shell.found).map((shell) => shell.name);
  const first = loaded.length ? loaded : names.filter((name) => name === login);
  const rest = loaded.length ? [names] : [names, ...names.map((name) => [name])];
  return [first, ...rest].filter((choice, at, all) => choice.length > 0 && all.findIndex((other) => other.join() === choice.join()) === at);
}

function shellNote(chosen: Shell[]): string {
  const missing = chosen.filter((shell) => !shell.found || shell.stale);
  if (chosen.length === 0) return "No supported shell found";
  return missing.length ? `Adds one line to ${missing.map((shell) => tilde(shell.file)).join(" and ")}` : "Already set up";
}

function iconNote(icons: string, deps: MenuDeps): string {
  if (icons === "none") return "Names only";
  if (icons === "ascii") return "Plain letters";
  if (icons !== "nerd") return "Works with any font";
  if (deps.nerdFont()) return "Nerd Font found";
  return offersFont(deps) ? "No Nerd Font found · asks to install it" : "Needs a Nerd Font in your terminal";
}

function offersFont(deps: MenuDeps): string | null {
  const command = fontCommand();
  return command && deps.quietly && deps.which(command.split(" ")[0]!) ? command : null;
}

function ideNote(deps: MenuDeps): string {
  return deps.noDesktop?.() ? "Needs a desktop · Inline here" : popupNote(process.platform) || "Floats at the cursor";
}

export function rule(name: string, width: number, colors: Palette | null): string {
  const p = tones(colors !== null);
  return `  ${p("1", name)} ${p(colors?.faint ?? "", "─".repeat(Math.max(4, Math.min(width, 100) - 5 - name.length)))}`;
}

export function nextLines(list: [string, string, string][], width: number, colors: Palette | null, nerd: boolean): string[] {
  const p = tones(colors !== null);
  const room = Math.max(...list.map(([, command]) => command.length)) + 3;
  return ["", rule("Next", width, colors), "", ...list.map(([name, command, note]) => cut(`  ${p(colors?.accent ?? "", stepIcon(name, nerd))}${nerd ? "  " : " "}${pad(name, NAME)}${p(colors?.accent ?? "", pad(command, room))}${width < NARROW ? "" : p(colors?.dim ?? "", note)}`.trimEnd(), width - 1))];
}

export function figxitName(deps: Pick<MenuDeps, "which">, command: string[]): string {
  if (deps.which("figxit")) return "figxit";
  const link = join(process.env.FIGXIT_BIN ?? join(homedir(), ".local/bin"), "figxit");
  return existsSync(link) ? tilde(link) : command.map((word) => tilde(word)).join(" ");
}

function painter(io: Io) {
  let height = 0;
  return (lines: string[]) => {
    const room = Math.max(3, io.height() - 1);
    const fitting = lines.length > room ? lines.filter((line) => line !== "").slice(-room) : lines;
    io.write(`\x1b[?2026h${height > 1 ? `\x1b[${height - 1}A` : ""}\r\x1b[J${fitting.map((line) => cut(line, io.width() - 1)).join("\r\n")}\x1b[?2026l`);
    height = fitting.length;
  };
}

export async function quickConfig(io: Io, deps: MenuDeps, command: string[], color: boolean, release: () => void): Promise<Quick> {
  const shells = detect(deps);
  const login = deps.loginShell();
  const choices = shellChoices(shells, login);
  const all = settings();
  const level = depth(process.env.TERM ?? "", process.env.COLORTERM ?? "");
  const picks: Picks = {
    shells: choices[0] ?? [],
    ui: all.ui.value,
    icons: all.icons.value === "none" ? "none" : iconSet(all.icons.value, level === "basic", deps.nerdFont),
    theme: all.theme.value,
    history: all.history.value,
  };
  const before = { ...picks };
  const values: Record<string, string[]> = {
    ui: ["inline", "ide"],
    icons: ["nerd", "unicode", "none", ...(picks.icons === "ascii" ? ["ascii"] : [])],
    theme: ["auto", "en3sis", ...(omarchyColors() || picks.theme === "omarchy" ? ["omarchy"] : []), "terminal"],
    history: ["on", "off"],
  };
  const chosen = () => shells.filter((shell) => picks.shells.includes(shell.name));
  const paletteNow = () => (color ? palette({ theme: picks.theme, depth: level, background: io.background ?? "", tint: false, ink: io.ink }) : null);
  const nerd = () => color && picks.icons === "nerd";
  const turned = <T>(list: T[], at: number, by: number) => list[(Math.max(0, at) + by + list.length) % list.length]!;
  const setting = (name: Exclude<Name, "Shells">, note: string): QuickRow => ({
    name,
    value: NAMES[KEY[name]]![picks[KEY[name]]] ?? picks[KEY[name]],
    note,
    turn: (by) => void (picks[KEY[name]] = turned(values[KEY[name]]!, values[KEY[name]]!.indexOf(picks[KEY[name]]), by)),
  });
  const rows = (): QuickRow[] => [
    {
      name: "Shells",
      value: picks.shells.join(", ") || "none",
      note: shellNote(chosen()),
      turn: (by) => {
        if (choices.length) picks.shells = turned(choices, choices.findIndex((choice) => choice.join() === picks.shells.join()), by);
      },
    },
    setting("List", picks.ui === "ide" ? ideNote(deps) : "Opens under the prompt"),
    setting("Icons", iconNote(picks.icons, deps)),
    setting("Theme", themeNote(picks.theme)),
    setting("History", picks.history === "on" ? "Imports shell and atuin history" : "Stops recording"),
  ];
  const paint = painter(io);
  const line = (row: QuickRow, mark: string, tone: "accent" | "dim", note: string, here = false): string => {
    const colors = paletteNow();
    const p = tones(colors !== null);
    const accent = colors?.accent ?? "";
    const icon = nerd() ? stepIcon(row.name, true) : mark;
    const value = here ? `${p(accent, "‹")} ${p("1", row.value)} ${p(accent, "›")}` : p("1", row.value);
    const text = `  ${p(tone === "accent" ? accent : (colors?.dim ?? ""), icon)}${nerd() ? "  " : " "}${pad(row.name, NAME)}${pad(value, VALUE)}${io.width() < NARROW ? "" : p(colors?.dim ?? "", note)}`;
    if (!here || !colors?.band) return text;
    const band = `\x1b[${colors.band}m`;
    return `${band}${pad(text, io.width() - 1).replaceAll("\x1b[0m", `\x1b[0m${band}`)}\x1b[0m`;
  };
  const hints = (list: [string, string][]) => {
    const colors = paletteNow();
    const named: Record<string, string> = nerd() ? { "up/down": keyName("nerd", "move"), "left/right": "\u{f0e73}", enter: keyName("nerd", "enter") } : {};
    return `  ${list.map(([key, does]) => `${named[key] ?? key} ${tones(colors !== null)(colors?.dim ?? "", does)}`).join("   ")}`;
  };
  const title = () => ["", rule("Quick Config", io.width(), paletteNow()), ""];
  const LAST = 5;
  let at = LAST;
  let button = 0;
  for (;;) {
    const list = rows();
    const actions: [string, string][] = at === LAST ? [["up/down", "change a row"], ["enter", button ? "set up, then open" : "set up"], ["esc", "skip"]] : [["left/right", "change"], ["up/down", "move"], ["enter", "keep"], ["esc", "skip"]];
    paint([...title(), ...list.map((row, index) => line(row, index === at ? "›" : " ", index === at ? "accent" : "dim", row.note, index === at)), "", buttonLine([{ label: "Done" }, { label: "Open Settings" }], at === LAST ? button : -1, paletteNow()), "", hints(actions)]);
    const { value: key, done } = await io.keys.next();
    if (done || key === "cancel" || key === "q" || key === "interrupt") {
      const loads = shells.some((shell) => shell.found && !shell.stale);
      const colors = paletteNow();
      paint([...title(), `  ${tones(color)(colors?.faint ?? "", "·")} Skipped${loads ? "" : " · no shell loads Figxit yet"}`, ...nextLines([["Set up", `${figxitName(deps, command)} setup`, "Opens this again"]], io.width(), colors, nerd()), "", ""]);
      release();
      return { code: key === "interrupt" ? 130 : 1, settings: false };
    }
    if (key === "up" || key === "k") at = (at + LAST) % (LAST + 1);
    else if (key === "down" || key === "j" || key === "tab") at = (at + 1) % (LAST + 1);
    else if (["left", "right", "h", "l", "space"].includes(key)) {
      const by = key === "left" || key === "h" ? -1 : 1;
      if (at === LAST) button = 1 - button;
      else list[at]!.turn(by);
    } else if (key === "enter") {
      if (at === LAST) break;
      at = LAST;
      button = 0;
    }
  }

  const ask = async (question: string, details: string[], labels: string[], escape: string): Promise<boolean | null> => {
    let cursor = 0;
    for (;;) {
      const colors = paletteNow();
      const p = tones(colors !== null);
      paint([...title(), ...rows().map((row) => line(row, "·", "dim", row.note)), "", `  ${p("1", question)}`, ...details.map((detail) => `  ${p(detail.startsWith("sudo ") || details.length > 1 ? (colors?.accent ?? "") : (colors?.dim ?? ""), detail)}`), "", ...buttons(labels.map((label) => ({ label })), cursor, escape, colors, hints)]);
      const { value: key, done } = await io.keys.next();
      if (key === "interrupt") return null;
      if (done || key === "cancel" || key === "q") return false;
      if (key === "enter") return cursor === 0;
      if (["left", "right", "up", "down", "h", "j", "k", "l", "tab"].includes(key)) cursor = 1 - cursor;
    }
  };
  const interrupted = (): Quick => {
    paint([...title(), "  Nothing changed", ""]);
    release();
    return { code: 130, settings: false };
  };

  const font = picks.icons === "nerd" && !deps.nerdFont() ? offersFont(deps) : null;
  let installFont = false;
  if (font) {
    const answer = await ask("Install the Symbols Nerd Font?", [process.platform === "darwin" ? `Runs ${font}` : "Downloads one file to ~/.local/share/fonts"], ["Install", "Use Symbols"], "use Symbols");
    if (answer === null) return interrupted();
    installFont = answer;
    if (!answer) picks.icons = "unicode";
  }
  const desktop = picks.ui === "ide" && !deps.noDesktop?.();
  const packages = desktop ? (deps.packages?.() ?? null) : null;
  let installPackages = false;
  if (packages) {
    const count = packages.packages.length;
    const answer = await ask(`Install ${count} package${count === 1 ? "" : "s"} for IDE-style?`, wrapped(packages.command, io.width() - 4), ["Install", "Use Inline"], "use Inline");
    if (answer === null) return interrupted();
    installPackages = answer;
    if (!answer) picks.ui = "inline";
  }

  const changes = plan(chosen(), picks.ui, command).filter((change) => !change.step);
  for (const change of changes) {
    const error = change.shell && change.action !== "keep" ? deps.initFails(command, change.shell) : null;
    if (!error) continue;
    paint([""]);
    release();
    say.fail("figxit setup", `${command.join(" ")} init ${change.shell} fails: ${error}`);
    return { code: 1, settings: false };
  }
  const errors: string[] = [];
  const failed = new Set<Name>();
  const tried = (name: Name, error: string | null) => {
    if (!error) return;
    errors.push(error);
    failed.add(name);
  };
  for (const change of changes) if (change.action !== "keep") tried(change.shell ? "Shells" : "List", apply(change));
  for (const [name, key] of Object.entries(KEY) as [Exclude<Name, "Shells">, Key & keyof Picks][]) if (key !== "ui" && picks[key] !== before[key]) tried(name, setSetting(key, picks[key]));
  if (picks.history === "on") deps.history?.();
  const remembered = picks.history === "on" ? (deps.remembered?.() ?? 0) : 0;
  const written = changes.filter((change) => change.shell && change.action !== "keep").map((change) => tilde(change.file));
  const results: Record<Name, string> = {
    Shells: written.length ? `Added to ${written.join(" and ")}` : "Already set up",
    List: picks.ui === "ide" ? (deps.noDesktop?.() ? "Inline here" : "Floats at the cursor") : "Opens under the prompt",
    Icons: installFont ? "Installs the font" : iconNote(picks.icons, deps),
    Theme: themeNote(picks.theme),
    History: picks.history === "off" ? "Stops recording" : remembered ? `${remembered.toLocaleString("en-US")} commands` : "Ranks commands you run",
  };
  const danger = paletteNow()?.danger ?? "";
  paint([...title(), ...rows().map((row) => (failed.has(row.name) ? `  ${tones(color)(danger, "!")} ${pad(row.name, NAME)}Not saved` : line(row, "•", "accent", results[row.name]))), ""]);
  release();
  for (const error of errors) say.fail("figxit setup", error);
  if (errors.length) return { code: 1, settings: false };

  let spaced = false;
  const told = (mark: "done" | "problem", name: string, value: string) => {
    if (!spaced) console.log("");
    spaced = true;
    console.log(stepLine(mark, name, value, nerd()));
  };
  const working = <T>(name: string, work: Promise<T>) => {
    if (!spaced) console.log("");
    spaced = true;
    return color ? spin(name, work) : work;
  };
  if (font && installFont) {
    const problem = await working("Font", deps.quietly!(font));
    if (problem === null) told("done", "Font", "Symbols Nerd Font");
    else {
      setSetting("icons", "unicode");
      picks.icons = "unicode";
      told("problem", "Font", `not installed · Symbols in use`);
      console.log(indented(problem));
    }
  }
  let ide = desktop && picks.ui === "ide";
  const inline = () => {
    ide = false;
    const error = setSetting("ui", "inline");
    if (error) say.fail("figxit setup", error);
    else told("done", "List", "Inline");
  };
  while (ide && packages && installPackages) {
    if (!spaced) console.log("");
    spaced = true;
    const problem = (await deps.unlock?.(packages.command)) === false ? "sudo did not accept the password" : await working("Packages", deps.quietly!(packages.command)).then((failure) => failure ?? deps.addHelper?.() ?? null);
    if (problem === null) {
      told("done", "Packages", `${packages.packages.length} installed`);
      break;
    }
    told("problem", "Packages", "not installed");
    console.log(`${indented(problem)}\n`);
    if (!(await deps.again?.())) inline();
  }
  if (ide) {
    const problem = await working("Helper", deps.prepare("helper"));
    if (problem) {
      told("problem", "Helper", "not running");
      console.log(indented(problem));
    } else {
      told("done", "Helper", "running");
      if (process.platform === "darwin" && deps.access) {
        const allowed = await deps.access();
        told(allowed ? "done" : "problem", "Access", allowed ? "allowed" : "off · figxit access");
      }
    }
  }
  return { code: 0, settings: button === 1 };
}

function indented(text: string): string {
  return text.trim().split("\n").slice(-6).map((line) => `    ${line}`).join("\n");
}

export function wrapped(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line);
      line = "";
    }
    line += (line ? " " : "") + word;
  }
  return [...lines, line];
}

export function next(deps: MenuDeps, command: string[], width: number, colors: Palette | null, nerd: boolean): string[] {
  const loaded = detect(deps).filter((shell) => shell.found && !shell.stale).map((shell) => shell.name);
  const name = figxitName(deps, command);
  if (loaded.length === 0) return nextLines([["Set up", `${name} setup`, "No shell loads Figxit yet"]], width, colors, nerd);
  const shell = loaded.includes(deps.loginShell()) ? deps.loginShell() : loaded[0]!;
  return nextLines([["Start", SHELLS[shell]?.reload ?? `exec ${shell}`, "Or open a new terminal"], ["Settings", `${name} config`, "Changes any of this"], ["Status", `${name} status`, "Shows what is running"]], width, colors, nerd);
}
