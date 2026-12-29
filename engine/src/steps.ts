import { version } from "../package.json";
import { settings } from "./config";
import { nerdAvailable, overSsh, shellTerminals } from "./fonts";
import { badge } from "./inline";
import type { Palette } from "./palette";
import { terminal, type Io } from "./prompt";
import { screenGraphics } from "./screen";
import { shades } from "./say";
import { depth, iconSet } from "./ui";

export interface Choice {
  label: string;
  danger?: boolean;
}

const NERD: Record<string, string> = {
  Download: "\u{f0120}",
  Check: "\u{f0cc8}",
  Install: "\u{f03d7}",
  Replace: "\u{f04e1}",
  Shells: "\u{f07b7}",
  List: "\u{f0279}",
  Icons: "\u{f0832}",
  Theme: "\u{f0e0c}",
  History: "\u{f02da}",
  Font: "\u{f06d6}",
  Packages: "\u{f03d4}",
  Helper: "\u{f0614}",
  Access: "\u{f0340}",
  Start: "\u{f0f1b}",
  Settings: "\u{f08bb}",
  Status: "\u{f140c}",
  Specs: "\u{f0b64}",
  Figxit: "\u{f03d7}",
  State: "\u{f1632}",
  Engine: "\u{f140c}",
  "Set up": "\u{f0f1b}",
  "IDE-style": "\u{f0614}",
};

const BRAILLE = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧"];
const PLAIN = ["|", "/", "-", "\\"];
const CLEAR = "\r\x1b[J";

const paint = (code: string, text: string) => (code ? `\x1b[${code}m${text}\x1b[0m` : text);

export function drawn(): boolean {
  return shades(process.stdout) !== null;
}

export function stepTones(): string {
  const colors = shades(process.stdout);
  return colors ? [colors.accent, colors.dim, colors.faint, colors.danger].join(":") : "";
}

export function header(text: string) {
  const colors = shades(process.stdout)!;
  const icons = iconSet(settings().icons.value, depth(process.env.TERM ?? "", process.env.COLORTERM ?? "") === "basic", () => false);
  console.log(`\n${badge({ icons, palette: colors, graphics: screenGraphics() })[0]}\x1b[0m  ${text}\n`);
}

export function versionChange(latest: string): string {
  return `${paint(shades(process.stdout)?.dim ?? "", `v${version} →`)} v${latest}`;
}

let terminalNerd: boolean | null = null;

export function nerdSteps(): boolean {
  if (!drawn()) return false;
  terminalNerd ??= nerdAvailable(shellTerminals(), overSsh());
  return iconSet(settings().icons.value, depth(process.env.TERM ?? "", process.env.COLORTERM ?? "") === "basic", () => terminalNerd!) === "nerd";
}

export function stepIcon(name: string, nerd: boolean): string {
  return (nerd && NERD[name]) || "•";
}

export function stepLine(mark: "done" | "problem", name: string, value: string, nerd = nerdSteps()): string {
  const colors = shades(process.stdout);
  const sign = mark === "done" ? paint(colors?.accent ?? "", stepIcon(name, nerd)) : paint(colors?.danger ?? "", "!");
  return `  ${sign}${nerd ? "  " : " "}${paint("1", name.padEnd(11))}${paint(colors?.dim ?? "", value)}`;
}

export async function spin<T>(name: string, work: Promise<T>, onStop?: () => void): Promise<T> {
  const colors = shades(process.stdout);
  const frames = /UTF-?8/i.test(process.env.LC_ALL || process.env.LC_CTYPE || process.env.LANG || "") && process.env.TERM !== "linux" ? BRAILLE : PLAIN;
  let at = 0;
  const draw = () => process.stdout.write(`${CLEAR}  ${paint(colors?.accent ?? "", frames[at++ % frames.length]!)} ${paint("1", name)}`);
  const stop = () => {
    if (onStop) return onStop();
    process.stdout.write(`${CLEAR}\x1b[?25h`);
    process.exit(130);
  };
  process.on("SIGINT", stop);
  process.stdout.write("\x1b[?25l");
  draw();
  const timer = setInterval(draw, 100);
  try {
    return await work;
  } finally {
    clearInterval(timer);
    process.off("SIGINT", stop);
    process.stdout.write(`${CLEAR}\x1b[?25h`);
  }
}

export function buttonLine(choices: Choice[], cursor: number, colors: Palette | null): string {
  const shown = choices.map(({ label, danger }, at) => {
    if (at !== cursor) return `  ${label}  `;
    if (!colors) return `[ ${label} ]`;
    return paint(danger ? `1;7;${colors.danger}` : colors.badge, `  ${label}  `);
  });
  return `  ${shown.join(" ")}`;
}

export function buttons(choices: Choice[], cursor: number, escape: string, colors: Palette | null, hints?: (list: [string, string][]) => string): string[] {
  const keys: [string, string][] = [["left/right", "choose"], ["enter", "confirm"], ["esc", escape]];
  const plain = () => `  ${keys.map(([key, does]) => `${key} ${paint(colors?.dim ?? "", does)}`).join("   ")}`;
  return [buttonLine(choices, cursor, colors), "", hints ? hints(keys) : plain()];
}

export async function choose(io: Io, choices: Choice[], start: number, escape: string, colors: Palette | null): Promise<number | "cancel" | "interrupt"> {
  let cursor = start;
  for (;;) {
    io.write(`${CLEAR}${buttons(choices, cursor, escape, colors).join("\r\n")}\x1b[2A`);
    const { value: key, done } = await io.keys.next();
    const chosen = done || key === "cancel" || key === "q" ? "cancel" : key === "interrupt" ? "interrupt" : key === "enter" ? cursor : null;
    if (chosen !== null) {
      io.write(CLEAR);
      return chosen;
    }
    if (["left", "up", "h", "k"].includes(key)) cursor = (cursor + choices.length - 1) % choices.length;
    if (["right", "down", "l", "j", "tab"].includes(key)) cursor = (cursor + 1) % choices.length;
  }
}

export async function confirm(question: string, yes: Choice, no: string, escape = no.toLowerCase(), start = 1): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  if (!drawn()) return /^y(es)?$/i.test((prompt(`${question} [y/N]`) ?? "").trim());
  if (question) console.log(`${question}\n`);
  const { io, restore } = await terminal(false);
  try {
    return (await choose(io, [yes, { label: no }], start, escape, shades(process.stdout))) === 0;
  } finally {
    restore();
  }
}

export async function pressed(key: string, does: string): Promise<boolean> {
  const colors = shades(process.stdout);
  const { io, restore } = await terminal(false);
  try {
    io.write(`  ${paint(colors?.accent ?? "", key)} ${paint(colors?.dim ?? "", does)}   ${paint(colors?.accent ?? "", "enter")} ${paint(colors?.dim ?? "", "done")}`);
    const { value } = await io.keys.next();
    io.write(CLEAR);
    return value === key;
  } finally {
    restore();
  }
}
