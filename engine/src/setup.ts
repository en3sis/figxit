import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { adoptEarlier, settings, setSetting, sourceText, userConfig, valid, type Key } from "./config";
import { fontHint } from "./fonts";
import { selfCommand, tilde } from "./paths";
import { shellQuote } from "./shells";
import { firstRun, menu, themeNote, type MenuDeps } from "./menu";
import { lookNow, terminal, type Io, type Look } from "./prompt";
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

export const USAGE = `Usage: figxit setup [--shell zsh,bash,fish] [--ui inline|popup] [--icons nerd|unicode|ascii] [--yes]

With no options, figxit setup opens the settings: shells, look, keys, history and updates.
The first time, it shows what it will set up and asks once.
Options apply at once, without the settings screen.
  --shell   Shells to set up, comma separated. Default: your login shell
  --ui      inline or popup, the IDE-style list. Default: the style in use now
  --icons   nerd, unicode or ascii. Default: nerd when a Nerd Font is found, else unicode
  --yes     Apply without asking. Needed when input is not a terminal`;

export function detect(deps: Deps): Shell[] {
  const login = deps.loginShell();
  return deps.names.flatMap((name) => {
    const shell = deps.findShell(name);
    if (!shell) return [];
    const found = deps.setupIn(name);
    const stale = found && found.command.startsWith("/") && !runs(found.command, deps) ? found.command : null;
    return [{ name, version: shell.version, file: found?.file ?? deps.setupFile(name), found: found !== null, stale, old: shell.old, login: name === login }];
  });
}

function runs(path: string, deps: Pick<Deps, "executable">): boolean {
  return path.endsWith(".ts") ? existsSync(path) : deps.executable(path);
}

export function figxitCommand(onPath: string | null, main = Bun.main, runtime = process.execPath): string[] {
  if (onPath) return ["figxit"];
  return selfCommand(main, runtime);
}

export function unresolved(command: string[], deps: Pick<Deps, "executable">): string | null {
  if (command[0] === "figxit") return null;
  return command.find((path) => !path.startsWith("/") || !runs(path, deps)) ?? null;
}

export function initLine(shell: string, command: string[]): string {
  const quoted = command.map((word) => (/^[\w./+-]+$/.test(word) ? word : shellQuote(word, shell))).join(" ");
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
  if (ui === "popup") {
    changes.push({ action: "run", file: "", text: "start the IDE-style helper", step: "helper" });
    if (platform === "darwin") changes.push({ action: "run", file: "", text: "ask for Accessibility access", step: "access" });
  }
  return changes;
}

export function popupNote(platform: string, env: Record<string, string | undefined> = process.env): string {
  if (platform === "darwin") return "asks for Accessibility access on macOS";
  const desktop = `${env.XDG_CURRENT_DESKTOP ?? ""}:${env.HYPRLAND_INSTANCE_SIGNATURE ? "Hyprland" : ""}`;
  return /KDE|GNOME|Hyprland/i.test(desktop) ? "" : "needs KDE Plasma, GNOME or Hyprland";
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
      if (at < 0) return `the old figxit line in ${tilde(change.file)} was not found`;
      lines[at] = Buffer.from(change.text).toString("latin1");
      writeFileSync(change.file, lines.join("\n"), "latin1");
    }
    return null;
  } catch (error) {
    return `can't write ${tilde(change.file)}: ${(error as Error).message}`;
  }
}

const VERBS = { add: "add to", fix: "fix in", keep: "keep", write: "write", run: "then" };

export function reviewLines(changes: Change[]): string[] {
  const wide = Math.max(...changes.map((change) => tilde(change.file).length));
  return changes.map((change) => (change.action === "run" ? `${VERBS.run.padEnd(6)} ${change.text}` : `${VERBS[change.action].padEnd(6)} ${tilde(change.file).padEnd(wide)}  ${change.text}`));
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
      if (!ui || !valid("ui", ui)) return "--ui takes inline or popup";
      flags.ui = ui;
    } else if (name === "--icons") {
      const icons = value();
      if (!icons || icons === "auto" || !valid("icons", icons)) return "--icons takes nerd, unicode or ascii";
      flags.icons = icons;
    } else return `unknown option ${args[at]}`;
  }
  return flags;
}

async function finish(changes: Change[], chosen: string[], deps: Deps, look: Look, command: string[]): Promise<number> {
  const paint = (code: string, text: string) => (look.color && code ? `\x1b[${code}m${text}\x1b[0m` : text);
  for (const change of changes) {
    const error = change.shell && change.action !== "keep" ? deps.initFails(command, change.shell) : null;
    if (error) {
      console.error(`figxit setup: ${command.join(" ")} init ${change.shell} fails, so nothing was written: ${error}`);
      return 1;
    }
  }
  const lines = reviewLines(changes);
  let failed = false;
  for (const [at, change] of changes.entries()) {
    const error = change.action === "keep" ? null : change.step ? await deps.prepare(change.step) : apply(change);
    if (error) {
      failed = true;
      console.error(`figxit setup: ${error}`);
    } else console.log(change.action === "keep" ? paint(look.dim, `  ${lines[at]}`) : `${paint(look.accent, "✓")} ${lines[at]}`);
  }
  if (failed) return 1;
  const imported = deps.history?.();
  if (imported) console.log(`${paint(look.accent, "✓")} ${imported}`);
  const reload = chosen.includes(deps.loginShell()) || chosen.length === 0 ? deps.loginShell() : chosen[0];
  console.log(`\n${paint(look.accent, "✓")} Done. Open a new terminal, or run exec ${reload}\n`);
  if (changes.some((change) => change.key === "icons" && change.value === "nerd") && !deps.nerdFont()) console.log(`${fontHint()}\n`);
  await deps.doctor();
  return 0;
}

export async function setup(args: string[], deps: MenuDeps, io?: Io): Promise<number> {
  const flags = parseFlags(args);
  if (typeof flags === "string") {
    console.error(`figxit setup: ${flags}\n\n${USAGE}`);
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
    for (const shell of shells) console.log(`${shell.name.padEnd(24)}  ${shell.found ? `loaded from ${tilde(shell.file)}` : "off"}`);
    const all = settings();
    for (const key of Object.keys(all) as (keyof typeof all)[]) console.log(`${`${key} = ${all[key].value}`.padEnd(24)}  ${sourceText(all[key])}`);
    console.error(`\nfigxit setup: input is not a terminal. Change a value with figxit config set <key> <value>, or set up shells with figxit setup --yes`);
    return 1;
  }
  for (const name of flags.shells ?? []) {
    const shell = shells.find((found) => found.name === name);
    if (!deps.names.includes(name)) {
      console.error(`figxit setup: ${name} is not supported, use ${deps.names.join(", ")}`);
      return 2;
    }
    const problem = !shell ? `${name} was not found` : shell.old ? `${name} ${shell.version} is too old` : null;
    if (problem) {
      console.error(`figxit setup: ${problem}`);
      return 1;
    }
  }
  const login = deps.loginShell();
  const wanted = flags.shells ?? [login];
  adoptEarlier();
  const ui = flags.ui ?? settings().ui.value;
  const command = figxitCommand(deps.which("figxit"));
  const missing = unresolved(command, deps);
  if (missing) {
    console.error(`figxit setup: ${missing} cannot be run, so the init line would fail. Put figxit on your PATH and run setup again`);
    return 1;
  }
  const look = lookNow(io !== undefined || (Boolean(process.stdout.isTTY) && !process.env.NO_COLOR));
  if (direct) {
    const chosen = shells.filter((shell) => wanted.includes(shell.name));
    const problem = chosen.length === 0 ? `${login} was not found` : chosen.find((shell) => shell.old) ? `${login} ${chosen[0]!.version} is too old` : null;
    if (problem) {
      console.error(`figxit setup: ${problem}, pick shells with --shell`);
      return 1;
    }
    return finish(plan(chosen, ui, command, process.platform, flags.icons), wanted, deps, look, command);
  }
  if (shells.length === 0) {
    console.error("figxit setup: no zsh, bash or fish was found");
    return 1;
  }
  const own = io ? null : await terminal();
  const screenIo = io ?? own!.io;
  const color = io !== undefined || (Boolean(process.stdout.isTTY) && !process.env.NO_COLOR);
  let result: { done: string[]; code: number };
  try {
    if (shells.every((shell) => !shell.found)) {
      const chosen = shells.filter((shell) => shell.name === login && !shell.old);
      const choice = await firstRun(screenIo, summary(chosen, ui, deps.nerdFont()), color);
      if (choice === "cancel" || choice === "interrupt") {
        own?.restore();
        console.log("Cancelled. Nothing was written.");
        return choice === "interrupt" ? 130 : 1;
      }
      if (choice === "setup") {
        own?.restore();
        return finish(plan(chosen, ui, command, process.platform), chosen.map((shell) => shell.name), deps, look, command);
      }
    }
    result = await menu(screenIo, deps, command, color);
  } finally {
    own?.restore();
  }
  const paint = (code: string, text: string) => (look.color && code ? `\x1b[${code}m${text}\x1b[0m` : text);
  for (const line of result.done) console.log(line.startsWith("! ") ? `figxit setup: ${line.slice(2)}` : `${paint(look.accent, "✓")} ${line}`);
  if (result.done.some((line) => / figxit (to|from|in) /.test(line))) console.log(`\nOpen a new terminal, or run exec ${deps.loginShell()}`);
  if (result.done.includes("icons = nerd") && !deps.nerdFont()) console.log(fontHint());
  if (result.done.length === 0) console.log("Nothing changed.");
  return result.code;
}

function summary(chosen: Shell[], ui: string, nerd: boolean): [string, string, string][] {
  const icons = iconSet(settings().icons.value, false, () => nerd);
  return [
    ["Shells", chosen.map((shell) => shell.name).join(", ") || "none", chosen.length ? `adds one line to ${chosen.map((shell) => tilde(shell.file)).join(" and ")}` : "no supported shell found"],
    ["List", ui === "popup" ? "IDE-style" : "Inline", ui === "popup" ? popupNote(process.platform) || "a floating list at the cursor" : "under the prompt, works over SSH and in tmux"],
    ["Icons", icons === "nerd" ? "Nerd Font" : "Simple", icons === "nerd" ? "a Nerd Font was found" : "no Nerd Font found, works with any font"],
    ["Theme", settings().theme.value === "auto" ? "Auto" : settings().theme.value, themeNote(settings().theme.value)],
    ["History", settings().history.value === "on" ? "On" : "Off", "imports your shell and atuin history"],
  ];
}
