import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { adoptEarlier, settings, setSetting, uiName, userConfig, valid, type Key } from "./config";
import { fontHint } from "./fonts";
import * as say from "./say";
import { selfCommand, tilde } from "./paths";
import { shellQuote, SHELLS, commandPath } from "./shells";
import { firstRun, menu, themeNote, type MenuDeps } from "./menu";
import { terminal, type Io } from "./prompt";
import { iconSet } from "./ui";

export interface Deps {
  names: string[];
  findShell(name: string): { path: string; version: string; old: boolean } | null;
  setupFile(name: string): string;
  setupIn(name: string): { file: string; command: string } | null;
  loginShell(): string;
  executable(path: string): boolean;
  which(name: string): string | null;
  initFails(command: string[], shell: string): string | null;
  prepare(step: Step): Promise<string | null>;
  doctor(): Promise<number>;
  nerdFont(): boolean;
  history?(): string | null;
  ask?(question: string): Promise<boolean>;
  install?(command: string): Promise<boolean>;
}

export interface Shell {
  name: string;
  version: string;
  file: string;
  found: boolean;
  stale: string | null;
  old: boolean;
  login: boolean;
}

export type Step = "helper" | "access";

export interface Change {
  action: "add" | "fix" | "keep" | "write" | "run";
  step?: Step;
  file: string;
  text: string;
  key?: Key;
  value?: string;
  shell?: string;
  from?: string;
}

export const USAGE = `Usage:  figxit setup [OPTIONS]

Open the settings. With options, apply them without the screen

Options:
  --shell   Shells to set up, like zsh,bash (default: login shell)
  --ui      inline or ide (default: current)
  --icons   nerd, unicode, none or ascii (default: from the fonts found)
  --yes     Apply without asking`;

export function detect(deps: Deps): Shell[] {
  const login = deps.loginShell();
  return deps.names.flatMap((name) => {
    const shell = deps.findShell(name);
    if (!shell) return [];
    const found = deps.setupIn(name);
    const path = found && commandPath(found.command);
    const stale = path?.startsWith("/") && !runs(path, deps) ? found!.command : null;
    return [{ name, version: shell.version, file: found?.file ?? deps.setupFile(name), found: found !== null, stale, old: shell.old, login: name === login }];
  });
}

function runs(path: string, deps: Pick<Deps, "executable">): boolean {
  return path.endsWith(".ts") ? existsSync(path) : deps.executable(path);
}

export function figxitCommand(onPath: string | null, main = Bun.main, runtime = process.execPath): string[] {
  if (onPath) return [onPath];
  return selfCommand(main, runtime);
}

export function unresolved(command: string[], deps: Pick<Deps, "executable">): string | null {
  return command.find((path) => !path.startsWith("/") || !runs(path, deps)) ?? null;
}

function lineWord(word: string, shell: string): string {
  const inHome = word.startsWith(`${homedir()}/`) ? word.slice(homedir().length) : null;
  if (inHome && /^[\w./+ -]+$/.test(inHome)) return `"$HOME${inHome}"`;
  return /^[\w./+-]+$/.test(word) ? word : shellQuote(word, shell);
}

export function initLine(shell: string, command: string[]): string {
  const quoted = command.map((word) => lineWord(word, shell)).join(" ");
  return shell === "fish" ? `status is-interactive; and ${quoted} init fish | source` : `eval "$(${quoted} init ${shell})"`;
}

function setting(key: Key, value: string): Change {
  const current = settings()[key];
  const same = current.source === "user" && current.value === value;
  return { action: same ? "keep" : "write", file: userConfig(), text: `${key} = ${value}`, key, value };
}

export function plan(chosen: Shell[], ui: string, command: string[], platform = process.platform, icons?: string): Change[] {
  const changes = chosen.map((shell): Change => {
    const text = initLine(shell.name, command);
    if (shell.stale) return { action: "fix", file: shell.file, text, shell: shell.name, from: shell.stale };
    if (shell.found) return { action: "keep", file: shell.file, text: "already set up", shell: shell.name };
    return { action: "add", file: shell.file, text, shell: shell.name };
  });
  changes.push(setting("ui", ui));
  if (icons) changes.push(setting("icons", icons));
  if (ui === "ide") {
    changes.push({ action: "run", file: "", text: "start the IDE-style helper", step: "helper" });
    if (platform === "darwin") changes.push({ action: "run", file: "", text: "ask for Accessibility access", step: "access" });
  }
  return changes;
}

export function popupNote(platform: string, env: Record<string, string | undefined> = process.env): string {
  if (platform === "darwin") return "Needs Accessibility";
  const desktop = `${env.XDG_CURRENT_DESKTOP ?? ""}:${env.HYPRLAND_INSTANCE_SIGNATURE ? "Hyprland" : ""}`;
  return /KDE|GNOME|Hyprland/i.test(desktop) ? "" : "Needs KDE Plasma, GNOME or Hyprland";
}

function lastByte(file: string): number | null {
  try {
    const size = statSync(file).size;
    if (size === 0) return null;
    const fd = openSync(file, "r");
    const byte = Buffer.alloc(1);
    readSync(fd, byte, 0, 1, size - 1);
    closeSync(fd);
    return byte[0]!;
  } catch {
    return null;
  }
}

export function apply(change: Change): string | null {
  try {
    if (change.action === "write") return setSetting(change.key!, change.value!);
    if (change.action === "add") {
      mkdirSync(dirname(change.file), { recursive: true });
      const last = lastByte(change.file);
      appendFileSync(change.file, `${last !== null && last !== 10 ? "\n" : ""}${change.text}\n`);
    }
    if (change.action === "fix") {
      const lines = readFileSync(change.file, "latin1").split("\n");
      const at = lines.findIndex((line) => !line.trimStart().startsWith("#") && line.includes(change.from!) && line.includes(`init ${change.shell}`));
      if (at < 0) return `old figxit line not found in ${tilde(change.file)}`;
      lines[at] = Buffer.from(change.text).toString("latin1");
      writeFileSync(change.file, lines.join("\n"), "latin1");
    }
    return null;
  } catch (error) {
    return `can't write ${tilde(change.file)}: ${(error as Error).message}`;
  }
}

interface Flags {
  shells?: string[];
  ui?: string;
  icons?: string;
  yes: boolean;
  help: boolean;
}

function parseFlags(args: string[]): Flags | string {
  const flags: Flags = { yes: false, help: false };
  for (let at = 0; at < args.length; at++) {
    const [name, inline] = args[at]!.split(/=(.*)/s);
    const value = () => inline ?? args[++at];
    if (name === "--yes" || name === "-y") flags.yes = true;
    else if (name === "--help" || name === "-h") flags.help = true;
    else if (name === "--shell" || name === "--shells") {
      const list = value();
      if (!list) return "--shell takes a list, like zsh,bash";
      flags.shells = list.split(",").map((shell) => shell.trim()).filter(Boolean);
    } else if (name === "--ui") {
      const ui = value();
      if (!ui || !valid("ui", ui)) return "--ui takes inline or ide";
      flags.ui = uiName(ui);
    } else if (name === "--icons") {
      const icons = value();
      if (!icons || icons === "auto" || !valid("icons", icons)) return "--icons takes nerd, unicode, none or ascii";
      flags.icons = icons;
    } else return `unknown option ${args[at]}`;
  }
  return flags;
}

function changeText(change: Change): string {
  if (change.action === "add") return `Added figxit to ${tilde(change.file)}`;
  if (change.action === "fix") return `Fixed figxit in ${tilde(change.file)}`;
  if (change.action === "write") return `Set ${change.key} to ${change.value}`;
  if (change.step === "helper") return "Started the IDE-style helper";
  return change.shell ? `${tilde(change.file)} already loads figxit` : "";
}

export function doneText(line: string): string {
  const set = /^([a-z-]+) = (.*)$/.exec(line);
  return set ? `Set ${set[1]} to ${set[2] || "nothing"}` : line;
}

function reloadLine(shell: string) {
  console.log(`\nOpen a new terminal or run ${say.command(SHELLS[shell]?.reload ?? `exec ${shell}`)}`);
}

async function fontLine(deps: Deps, asking: boolean) {
  const [text, fix] = fontHint();
  say.problem(text, fix);
  if (!fix || !asking || !deps.ask || !deps.install || !deps.which(fix.split(" ")[0]!) || !(await deps.ask("Install the Symbols Nerd Font now?"))) return;
  if (await deps.install(fix)) say.done("Installed the Symbols Nerd Font");
  else say.fail("figxit setup", `${fix} failed. Run it again to see why`);
}

async function finish(changes: Change[], chosen: string[], deps: Deps, command: string[], asking = false): Promise<number> {
  for (const change of changes) {
    const error = change.shell && change.action !== "keep" ? deps.initFails(command, change.shell) : null;
    if (error) {
      say.fail("figxit setup", `${command.join(" ")} init ${change.shell} fails: ${error}`);
      return 1;
    }
  }
  let failed = false;
  for (const change of changes) {
    const error = change.action === "keep" ? null : change.step ? await deps.prepare(change.step) : apply(change);
    if (error) {
      failed = true;
      say.fail("figxit setup", error);
    } else if (change.action !== "keep" && change.step !== "access") say.done(changeText(change));
    else if (change.shell) say.note(`· ${changeText(change)}`);
  }
  if (failed) return 1;
  const imported = deps.history?.();
  if (imported) say.done(imported);
  reloadLine(chosen.includes(deps.loginShell()) || chosen.length === 0 ? deps.loginShell() : chosen[0]!);
  if (changes.some((change) => change.key === "icons" && change.value === "nerd") && !deps.nerdFont()) await fontLine(deps, asking);
  console.log("");
  await deps.doctor();
  return 0;
}

export async function setup(args: string[], deps: MenuDeps, io?: Io): Promise<number> {
  const flags = parseFlags(args);
  if (typeof flags === "string") {
    say.fail("figxit setup", flags, "figxit setup --help");
    return 2;
  }
  if (flags.help) {
    console.log(USAGE);
    return 0;
  }
  const interactive = io !== undefined || (Boolean(process.stdin.isTTY) && Boolean(process.stdout.isTTY));
  const direct = flags.yes || flags.shells !== undefined || flags.ui !== undefined || flags.icons !== undefined;
  const shells = detect(deps);
  if (!direct && !interactive) {
    say.rows(shells.map((shell) => (shell.found ? { state: "ok", name: shell.name, value: tilde(shell.file) } : { state: "off", name: shell.name, value: "not set up" })));
    say.fail("figxit setup", "input is not a terminal", "figxit setup --yes");
    return 1;
  }
  for (const name of flags.shells ?? []) {
    const shell = shells.find((found) => found.name === name);
    if (!deps.names.includes(name)) {
      say.fail("figxit setup", `${name} is not supported, use ${deps.names.slice(0, -1).join(", ")} or ${deps.names.at(-1)}`);
      return 2;
    }
    const problem = !shell ? `${name} not found` : shell.old ? `${name} ${shell.version} is too old` : null;
    if (problem) {
      say.fail("figxit setup", problem);
      return 1;
    }
  }
  const login = deps.loginShell();
  const wanted = flags.shells ?? [login];
  adoptEarlier();
  await (await import("./migrate")).leaveOldApp();
  const ui = flags.ui ?? settings().ui.value;
  const command = figxitCommand(deps.which("figxit"));
  const missing = unresolved(command, deps);
  if (missing) {
    say.fail("figxit setup", `${missing} can't be run. Put figxit on your PATH`);
    return 1;
  }
  if (direct) {
    const chosen = shells.filter((shell) => wanted.includes(shell.name));
    const problem = chosen.length === 0 ? `${login} not found` : chosen.find((shell) => shell.old) ? `${login} ${chosen[0]!.version} is too old` : null;
    if (problem) {
      say.fail("figxit setup", problem, "figxit setup --shell <shell>");
      return 1;
    }
    return finish(plan(chosen, ui, command, process.platform, flags.icons), wanted, deps, command);
  }
  if (shells.length === 0) {
    say.fail("figxit setup", "no zsh, bash or fish found");
    return 1;
  }
  const own = io ? null : await terminal(false);
  const screenIo = io ?? own!.io;
  const color = io !== undefined || (Boolean(process.stdout.isTTY) && !process.env.NO_COLOR);
  let result: { done: string[]; code: number };
  try {
    for (;;) {
      const first = detect(deps).every((shell) => !shell.found);
      if (first) {
        const chosen = shells.filter((shell) => shell.name === login && !shell.old);
        const choice = await firstRun(screenIo, summary(chosen, settings().ui.value, deps.nerdFont()), color);
        if (choice === "cancel" || choice === "interrupt") {
          own?.restore();
          console.log("Nothing changed");
          comeBack(deps, command);
          return choice === "interrupt" ? 130 : 1;
        }
        if (choice === "setup") {
          own?.restore();
          return finish(plan(chosen, settings().ui.value, command, process.platform), chosen.map((shell) => shell.name), deps, command, true);
        }
      }
      screenIo.full?.(true);
      result = await menu(screenIo, deps, command, color);
      screenIo.full?.(false);
      if (!first || result.done.length > 0 || result.code !== 0) break;
    }
  } finally {
    own?.restore();
  }
  for (const line of result.done) {
    if (line.startsWith("! ")) say.fail("figxit config", line.slice(2));
    else say.done(doneText(line));
  }
  if (result.done.some((line) => / figxit (to|from|in) /.test(line))) reloadLine(deps.loginShell());
  if (result.done.includes("icons = nerd") && !deps.nerdFont()) await fontLine(deps, true);
  if (result.done.some((line) => line.startsWith("zed-terminals = "))) await deps.applyInput?.();
  if (result.done.length === 0) console.log("Nothing changed");
  if (detect(deps).every((shell) => !shell.found)) comeBack(deps, command);
  return result.code;
}

function comeBack(deps: Deps, command: string[]): void {
  const run = deps.which("figxit") ? "figxit" : command.map((word) => tilde(word)).join(" ");
  console.log(`No shell loads Figxit yet. Run ${run} setup to add it.`);
}

function summary(chosen: Shell[], ui: string, nerd: boolean): [string, string, string][] {
  const none = settings().icons.value === "none";
  const icons = iconSet(settings().icons.value, false, () => nerd);
  return [
    ["Shells", chosen.map((shell) => shell.name).join(", ") || "none", chosen.length ? `Adds one line to ${chosen.map((shell) => tilde(shell.file)).join(" and ")}` : "No supported shell found"],
    ["List", ui === "ide" ? "IDE-style" : "Inline", ui === "ide" ? popupNote(process.platform) || "Floats at the cursor" : "Opens under the prompt"],
    ["Icons", none ? "None" : icons === "nerd" ? "Nerd" : "Symbols", none ? "Names only" : icons === "nerd" ? "Nerd Font found" : "No Nerd Font found"],
    ["Theme", settings().theme.value === "auto" ? "System" : settings().theme.value, themeNote(settings().theme.value)],
    ["History", settings().history.value === "on" ? "On" : "Off", "Imports shell and atuin history"],
  ];
}
