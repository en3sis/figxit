import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { settings, setSetting, userConfig, valid } from "./config";
import { body, windowed, type Layout, type Row } from "./inline";
import { accent, palette } from "./palette";
import { depth, look as listLook } from "./render";
import { CAUTION, verbIcon } from "./verbs";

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
  shell?: string;
  from?: string;
}

export interface Io {
  keys: AsyncIterator<string>;
  write(text: string): void;
  width(): number;
}

interface Look {
  accent: string;
  select: string;
  dim: string;
  color: boolean;
}

type Segment = [string, string];

export const USAGE = `Usage: figxit setup [--shell zsh,bash,fish] [--ui inline|popup] [--layout panel|gutter] [--yes]

With no options, figxit setup asks which shells load figxit and how the list looks.
  --shell   Shells to set up, comma separated. Default: your login shell
  --ui      inline (default) or popup, the IDE-style list
  --layout  panel (default) or gutter, the look of the inline list
  --yes     Apply without asking. Needed when input is not a terminal`;

const shown = (path: string) => (path.startsWith(homedir() + "/") ? "~" + path.slice(homedir().length) : path);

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
  if (main.startsWith("/$bunfs/")) return [runtime];
  return [runtime, main];
}

export function unresolved(command: string[], deps: Pick<Deps, "executable">): string | null {
  if (command[0] === "figxit") return null;
  return command.find((path) => !path.startsWith("/") || !runs(path, deps)) ?? null;
}

function quote(word: string, shell: string): string {
  if (/^[\w./+-]+$/.test(word)) return word;
  return shell === "fish" ? `'${word.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'` : `'${word.replaceAll("'", "'\\''")}'`;
}

export function initLine(shell: string, command: string[]): string {
  const quoted = command.map((word) => quote(word, shell)).join(" ");
  return shell === "fish" ? `status is-interactive; and ${quoted} init fish | source` : `eval "$(${quoted} init ${shell})"`;
}

export function plan(chosen: Shell[], ui: string, command: string[], platform = process.platform, layout: Layout = "panel"): Change[] {
  const changes = chosen.map((shell): Change => {
    const text = initLine(shell.name, command);
    if (shell.stale) return { action: "fix", file: shell.file, text, shell: shell.name, from: shell.stale };
    if (shell.found) return { action: "keep", file: shell.file, text: "already set up", shell: shell.name };
    return { action: "add", file: shell.file, text, shell: shell.name };
  });
  const current = settings();
  const write = (key: "ui" | "layout", value: string) => {
    const same = current[key].source === "user" && current[key].value === value;
    changes.push({ action: same ? "keep" : "write", file: userConfig(), text: `${key} = ${value}` });
  };
  write("ui", ui);
  if (ui === "inline") write("layout", layout);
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
    if (change.action === "write") {
      const [key, value] = change.text.split(" = ");
      return setSetting(key as "ui" | "layout", value!);
    }
    if (change.action === "add") {
      mkdirSync(dirname(change.file), { recursive: true });
      const last = lastByte(change.file);
      appendFileSync(change.file, `${last !== null && last !== 10 ? "\n" : ""}${change.text}\n`);
    }
    if (change.action === "fix") {
      const lines = readFileSync(change.file, "latin1").split("\n");
      const at = lines.findIndex((line) => !line.trimStart().startsWith("#") && line.includes(change.from!) && line.includes(`init ${change.shell}`));
      if (at < 0) return `the old figxit line in ${shown(change.file)} was not found`;
      lines[at] = Buffer.from(change.text).toString("latin1");
      writeFileSync(change.file, lines.join("\n"), "latin1");
    }
    return null;
  } catch (error) {
    return `can't write ${shown(change.file)}: ${(error as Error).message}`;
  }
}

const VERBS = { add: "add to", fix: "fix in", keep: "keep", write: "write", run: "then" };

export function reviewLines(changes: Change[]): string[] {
  const wide = Math.max(...changes.map((change) => shown(change.file).length));
  return changes.map((change) => (change.action === "run" ? `${VERBS.run.padEnd(6)} ${change.text}` : `${VERBS[change.action].padEnd(6)} ${shown(change.file).padEnd(wide)}  ${change.text}`));
}

export function parseKeys(text: string): string[] {
  const keys: string[] = [];
  let at = 0;
  while (at < text.length) {
    const sequence = /^\x1b(?:\[[0-9;]*([A-Za-z~])|O([A-Za-z]))/.exec(text.slice(at));
    if (sequence) {
      const final = sequence[1] ?? sequence[2];
      keys.push(final === "A" ? "up" : final === "B" ? "down" : "other");
      at += sequence[0].length;
      continue;
    }
    const char = text[at++]!;
    if (char === "\r" || char === "\n") keys.push("enter");
    else if (char === " ") keys.push("space");
    else if (char === "\x03") keys.push("interrupt");
    else if (char === "\x1b" || char === "\x04" || char === "q") keys.push("cancel");
    else if (char === "k") keys.push("up");
    else if (char === "j") keys.push("down");
    else keys.push("other");
  }
  return keys;
}

function currentLayout(): Layout {
  return settings().layout.value as Layout;
}

function lookNow(color: boolean): Look {
  const theme = settings().theme.value;
  const level = depth(process.env.TERM ?? "", process.env.COLORTERM ?? "");
  const colors = palette(theme, level);
  return { accent: accent(theme, level), select: colors.select, dim: colors.dim, color };
}

export const SAMPLE: Row[] = [
  { label: "dev", detail: "Start the dev server", group: "Develop", ...verbIcon("dev") },
  { label: "test", detail: "Run the tests", group: "Develop", ...verbIcon("test") },
  { label: "release", detail: "Publish a release", group: "Deploy", ...verbIcon("release"), tint: CAUTION },
];

export function preview(layout: Layout, width: number, env: Record<string, string | undefined> = process.env): string[] {
  const shape = { ...listLook(Math.max(20, Math.min(width, 90)), 40, env.TERM ?? "", env.COLORTERM ?? "", env.COLORFGBG ?? "", layout), hints: true, rows: 6 };
  const view = windowed(SAMPLE, 0, 0, shape.rows);
  return ["~/project > make", ...body(view.lines, view.selected, { index: 0, total: SAMPLE.length }, shape)];
}

function render(segments: Segment[], width: number, look: Look): string {
  let left = width;
  let out = "";
  for (const [code, text] of segments) {
    if (left <= 0) break;
    const part = [...text].slice(0, left).join("");
    left -= [...part].length;
    out += look.color && code ? `\x1b[${code}m${part}\x1b[0m` : part;
  }
  return out;
}

function screen(io: Io) {
  let drawn = 0;
  const home = () => (drawn > 1 ? `\x1b[${drawn - 1}F` : "\r") + "\x1b[J";
  return {
    draw(lines: string[]) {
      io.write(home() + lines.join("\r\n"));
      drawn = lines.length;
    },
    erase() {
      if (drawn) io.write(home());
      drawn = 0;
    },
  };
}

interface Question {
  step: number;
  total: number;
  question: string;
  before?: Segment[][];
  after?: (cursor: number) => string[];
  options: { text: string; note?: string; more?: string; locked?: boolean }[];
  multi: boolean;
  hint: string;
}

type Answer = { cursor: number; picked: Set<number> } | "cancel" | "interrupt";

async function ask(io: Io, look: Look, draw: ReturnType<typeof screen>, step: Question, cursor: number, picked: Set<number>): Promise<Answer> {
  const wide = Math.max(...step.options.map((option) => option.text.length)) + (step.multi ? 6 : 2);
  for (;;) {
    const lines: Segment[][] = [
      [[look.accent, "figxit setup"], ["", "  "], [look.dim, `step ${step.step} of ${step.total}`]],
      [],
      [[look.accent, step.question]],
      [],
      ...(step.before ? [...step.before, []] : []),
      ...step.options.flatMap((option, at): Segment[][] => {
        const mark = step.multi ? (picked.has(at) ? "[x] " : "[ ] ") : "";
        const here = at === cursor;
        const row: Segment[] = [[here ? look.select : "", `${here ? ">" : " "} ${mark}${option.text}`.padEnd(wide)]];
        if (option.note) row.push([look.dim, `  ${option.note}`]);
        return option.more ? [row, [[look.dim, `  ${step.multi ? "    " : ""}${option.more}`]]] : [row];
      }),
      [],
      [[look.dim, step.hint]],
    ];
    const extra = step.after ? ["", ...step.after(cursor).map((line) => "  " + (look.color ? line : line.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")))] : [];
    draw.draw([...lines.map((line) => render(line, io.width() - 1, look)), ...extra]);
    const { value: key, done } = await io.keys.next();
    if (done || key === "cancel") return "cancel";
    if (key === "interrupt") return "interrupt";
    if (key === "up") cursor = (cursor + step.options.length - 1) % step.options.length;
    if (key === "down") cursor = (cursor + 1) % step.options.length;
    if (key === "space" && step.multi && !step.options[cursor]!.locked) {
      if (picked.has(cursor)) picked.delete(cursor);
      else picked.add(cursor);
    }
    if (key === "enter") return { cursor, picked };
  }
}

function shellNote(shell: Shell): string {
  if (shell.old) return "too old";
  if (shell.stale) return "points to a missing figxit, will be fixed";
  if (shell.found) return "already set up";
  return shell.login ? "login shell" : "";
}

export async function wizard(io: Io, look: Look, shells: Shell[], wanted: string[], ui: string, command: string[], layout: Layout = "panel"): Promise<Change[] | "cancel" | "interrupt"> {
  const draw = screen(io);
  const finish = (answer: "cancel" | "interrupt") => {
    draw.erase();
    return answer;
  };
  const versions = Math.max(...shells.map((shell) => shell.version.length));
  const first = await ask(io, look, draw, {
    step: 1,
    total: ui === "inline" ? 4 : 3,
    question: "Which shells should load figxit?",
    options: shells.map((shell) => ({ text: `${shell.name.padEnd(5)} ${shell.version.padEnd(versions)}  ${shown(shell.file)}`, note: shellNote(shell), locked: shell.old })),
    multi: true,
    hint: "↑↓ move · space toggle · enter next · esc cancel",
  }, 0, new Set(shells.flatMap((shell, at) => (wanted.includes(shell.name) && !shell.old ? [at] : []))));
  if (typeof first === "string") return finish(first);
  const chosen = shells.filter((_, at) => first.picked.has(at));
  const styles = ["inline", "popup"];
  const note = popupNote(process.platform);
  const second = await ask(io, look, draw, {
    step: 2,
    total: ui === "inline" ? 4 : 3,
    question: "How should the list appear?",
    options: [
      { text: "Inline: under the prompt, works everywhere (SSH, tmux)" },
      { text: "IDE-style: floating autocomplete at the cursor", ...(note ? { more: note } : {}) },
    ],
    multi: false,
    hint: "↑↓ move · enter choose · esc cancel",
  }, Math.max(0, styles.indexOf(ui)), new Set());
  if (typeof second === "string") return finish(second);
  const style = styles[second.cursor]!;
  const total = style === "inline" ? 4 : 3;
  const layouts: Layout[] = ["panel", "gutter"];
  let picked: Layout = layout;
  if (style === "inline") {
    const looks = await ask(io, look, draw, {
      step: 3,
      total,
      question: "How should the list look?",
      options: [{ text: "panel: a tinted panel under the prompt" }, { text: "gutter: a bar on the left of each row, like fzf" }],
      after: (cursor) => preview(layouts[cursor]!, io.width() - 3),
      multi: false,
      hint: "↑↓ move · enter choose · esc cancel",
    }, Math.max(0, layouts.indexOf(layout)), new Set());
    if (typeof looks === "string") return finish(looks);
    picked = layouts[looks.cursor]!;
  }
  const changes = plan(chosen, style, command, process.platform, picked);
  const third = await ask(io, look, draw, {
    step: total,
    total,
    question: "Apply these changes?",
    before: reviewLines(changes).map((line, at) => [[changes[at]!.action === "keep" ? look.dim : "", `  ${line}`]]),
    options: [{ text: "Apply" }, { text: "Cancel" }],
    multi: false,
    hint: "↑↓ move · enter choose · esc cancel",
  }, 0, new Set());
  if (typeof third === "string") return finish(third);
  draw.erase();
  return third.cursor === 0 ? changes : "cancel";
}

interface Flags {
  shells?: string[];
  ui?: string;
  layout?: Layout;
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
    } else if (name === "--layout") {
      const layout = value();
      if (!layout || !valid("layout", layout)) return "--layout takes panel or gutter";
      flags.layout = layout as Layout;
    } else return `unknown option ${args[at]}`;
  }
  return flags;
}

function terminal(): { io: Io; restore(): void } {
  process.stdin.setRawMode(true);
  process.stdout.write("\x1b[?25l");
  const restore = () => {
    process.stdout.write("\x1b[0m\x1b[?25h");
    try {
      process.stdin.setRawMode(false);
    } catch {}
    process.stdin.pause();
  };
  for (const signal of ["SIGTERM", "SIGHUP"] as const) process.once(signal, () => (restore(), process.exit(143)));
  async function* keys() {
    for await (const chunk of process.stdin) yield* parseKeys(chunk.toString());
  }
  return { io: { keys: keys(), write: (text) => process.stdout.write(text), width: () => process.stdout.columns || 80 }, restore };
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
  const reload = chosen.includes(deps.loginShell()) || chosen.length === 0 ? deps.loginShell() : chosen[0];
  console.log(`\n${paint(look.accent, "✓")} Done. Open a new terminal, or run exec ${reload}\n`);
  await deps.doctor();
  return 0;
}

export async function setup(args: string[], deps: Deps, io?: Io): Promise<number> {
  const flags = parseFlags(args);
  if (typeof flags === "string") {
    console.error(`figxit setup: ${flags}\n\n${USAGE}`);
    return 1;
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
    const problem = !deps.names.includes(name) ? `${name} is not supported, use ${deps.names.join(", ")}` : !shell ? `${name} was not found` : shell.old ? `${name} ${shell.version} is too old` : null;
    if (problem) {
      console.error(`figxit setup: ${problem}`);
      return 1;
    }
  }
  const login = deps.loginShell();
  const wanted = flags.shells ?? [login];
  const ui = flags.ui ?? "inline";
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
    return finish(plan(chosen, ui, command, process.platform, flags.layout ?? currentLayout()), wanted, deps, look, command);
  }
  if (shells.length === 0) {
    console.error("figxit setup: no zsh, bash or fish was found");
    return 1;
  }
  const own = io ? null : terminal();
  let result: Awaited<ReturnType<typeof wizard>>;
  try {
    result = await wizard(io ?? own!.io, look, shells, [...wanted, ...shells.filter((shell) => shell.found).map((shell) => shell.name)], ui, command, flags.layout ?? currentLayout());
  } finally {
    own?.restore();
  }
  if (typeof result === "string") {
    console.log("Cancelled. Nothing was written.");
    return result === "interrupt" ? 130 : 1;
  }
  return finish(result, result.flatMap((change) => (change.shell ? [change.shell] : [])), deps, look, command);
}
