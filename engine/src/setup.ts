import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { adoptEarlier, settings, setSetting, userConfig, valid, type Key } from "./config";
import { fontHint } from "./fonts";
import { glyph } from "./inline";
import { selfCommand, tilde } from "./paths";
import { shellQuote } from "./shells";
import { ask, lookNow, screen, terminal, type Io, type Look } from "./prompt";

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

With no options, figxit setup asks which shells load figxit and how the list looks.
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

function shellNote(shell: Shell): string {
  if (shell.old) return "too old";
  if (shell.stale) return "points to a missing figxit, will be fixed";
  if (shell.found) return "already set up";
  return shell.login ? "login shell" : "";
}

export function iconsPreview(set: "nerd" | "unicode"): string {
  return [["sf:folder.fill", "docs/"], ["sf:doc.fill", "Makefile"], ["sf:hammer.fill", "build"]].map(([icon, name]) => `${glyph(icon, set, name)} ${name}`).join("   ");
}

export async function wizard(io: Io, look: Look, shells: Shell[], wanted: string[], ui: string, command: string[], nerd = false, icons?: string): Promise<Change[] | "cancel" | "interrupt"> {
  const steps = icons ? 3 : 4;
  const draw = screen(io);
  const finish = (answer: "cancel" | "interrupt") => {
    draw.erase();
    return answer;
  };
  const versions = Math.max(...shells.map((shell) => shell.version.length));
  const first = await ask(io, look, draw, {
    step: 1,
    steps,
    question: "Which shells should load figxit?",
    options: shells.map((shell) => ({ text: `${shell.name.padEnd(5)} ${shell.version.padEnd(versions)}  ${tilde(shell.file)}`, note: shellNote(shell), locked: shell.old })),
    multi: true,
    hint: "↑↓ move · space toggle · enter next · esc cancel",
  }, 0, new Set(shells.flatMap((shell, at) => (wanted.includes(shell.name) && !shell.old ? [at] : []))));
  if (typeof first === "string") return finish(first);
  const chosen = shells.filter((_, at) => first.picked.has(at));
  const styles = ["inline", "popup"];
  const note = popupNote(process.platform);
  const second = await ask(io, look, draw, {
    step: 2,
    steps,
    question: "How should the list appear?",
    options: [
      { text: "Inline: under the prompt, works everywhere (SSH, tmux)" },
      { text: "IDE-style: floating autocomplete at the cursor", ...(note ? { more: note } : {}) },
    ],
    multi: false,
    hint: "↑↓ move · enter choose · esc cancel",
  }, Math.max(0, styles.indexOf(ui)), new Set());
  if (typeof second === "string") return finish(second);
  const sets = ["nerd", "unicode"] as const;
  const third = icons ? { cursor: -1 } : await ask(io, look, draw, {
    step: 3,
    steps,
    question: "Which icons should the list use?",
    options: [
      { text: "Nerd Font icons: a symbol for each file type and folder", note: nerd ? "a Nerd Font was found" : "needs a Nerd Font, none found", more: iconsPreview("nerd") },
      { text: "Simple symbols: work with any font", more: iconsPreview("unicode") },
    ],
    multi: false,
    hint: "↑↓ move · enter choose · esc cancel",
  }, nerd ? 0 : 1, new Set());
  if (typeof third === "string") return finish(third);
  const changes = plan(chosen, styles[second.cursor]!, command, process.platform, icons ?? sets[third.cursor]);
  const fourth = await ask(io, look, draw, {
    step: steps,
    steps,
    question: "Apply these changes?",
    before: reviewLines(changes).map((line, at) => [[changes[at]!.action === "keep" ? look.dim : "", `  ${line}`]]),
    options: [{ text: "Apply" }, { text: "Cancel" }],
    multi: false,
    hint: "↑↓ move · enter choose · esc cancel",
  }, 0, new Set());
  if (typeof fourth === "string") return finish(fourth);
  draw.erase();
  return fourth.cursor === 0 ? changes : "cancel";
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

export async function setup(args: string[], deps: Deps, io?: Io): Promise<number> {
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
  if (!flags.yes && !interactive) {
    console.error(`figxit setup: input is not a terminal, so pass --yes to apply without asking\n\n${USAGE}`);
    return 1;
  }
  const shells = detect(deps);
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
  if (flags.yes) {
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
  const own = io ? null : terminal();
  let result: Awaited<ReturnType<typeof wizard>>;
  try {
    result = await wizard(io ?? own!.io, look, shells, [...wanted, ...shells.filter((shell) => shell.found).map((shell) => shell.name)], ui, command, deps.nerdFont(), flags.icons);
  } finally {
    own?.restore();
  }
  if (typeof result === "string") {
    console.log("Cancelled. Nothing was written.");
    return result === "interrupt" ? 130 : 1;
  }
  return finish(result, result.flatMap((change) => (change.shell ? [change.shell] : [])), deps, look, command);
}
