import { settings } from "./config";
import { background, palette } from "./palette";
import { depth } from "./ui";

export type State = "ok" | "off" | "bad";

export interface Row {
  state: State;
  name: string;
  value: string;
  fix?: string;
}

interface Tones {
  accent: string;
  danger: string;
  faint: string;
  dim: string;
}

function colored(stream: NodeJS.WriteStream): boolean {
  if (process.env.NO_COLOR || !stream.isTTY) return false;
  return process.env.TERM !== "dumb";
}

function tones(stream: NodeJS.WriteStream): Tones | null {
  if (!colored(stream)) return null;
  const level = depth(process.env.TERM ?? "", process.env.COLORTERM ?? "");
  const colors = palette({ theme: settings().theme.value, depth: level, background: background(process.env.COLORFGBG ?? "") });
  return { accent: colors.accent || "34", danger: colors.danger || "31", faint: colors.faint || "2", dim: colors.dim || "2" };
}

function paint(code: string | undefined, text: string): string {
  return code ? `\x1b[${code}m${text}\x1b[0m` : text;
}

function width(text: string): number {
  return Bun.stringWidth(text);
}

export function command(text: string, stream: NodeJS.WriteStream = process.stdout): string {
  return paint(tones(stream)?.accent, text);
}

export function doneLine(text: string, stream: NodeJS.WriteStream = process.stdout): string {
  return `${paint(tones(stream)?.accent, "✓")} ${text}`;
}

export function done(text: string) {
  console.log(doneLine(text));
}

export function problem(text: string, fix?: string) {
  const tone = tones(process.stdout);
  console.log(`${paint(tone?.danger, "!")} ${text}${fix ? `. Run ${paint(tone?.accent, fix)}` : ""}`);
}

export function fail(where: string, text: string, fix?: string) {
  const tone = tones(process.stderr);
  console.error(`${paint(tone?.danger, `${where}:`)} ${text}${fix ? `. Run ${paint(tone?.accent, fix)}` : ""}`);
}

export function note(text: string) {
  console.log(paint(tones(process.stdout)?.dim, text));
}

export function rowLines(rows: Row[], stream: NodeJS.WriteStream = process.stdout): string[] {
  const tone = tones(stream);
  const nameWidth = Math.max(...rows.map((row) => width(row.name)), 0) + 2;
  const valueWidth = Math.max(...rows.filter((row) => row.fix).map((row) => width(row.value)), 0) + 3;
  return rows.map((row) => {
    const mark = row.state === "ok" ? paint(tone?.accent, "✓") : row.state === "bad" ? paint(tone?.danger, "!") : paint(tone?.faint, "·");
    const name = paint(tone ? "1" : "", row.name) + " ".repeat(nameWidth - width(row.name));
    const value = tone ? row.value.replaceAll(" · ", ` ${paint(tone.faint, "·")} `) : row.value;
    const fix = row.fix ? `${" ".repeat(Math.max(1, valueWidth - width(row.value)))}${paint(tone?.accent, row.fix)}` : "";
    return `${mark} ${name}${value}${fix}`;
  });
}

export function rows(list: Row[]) {
  for (const line of rowLines(list)) console.log(line);
}

export function table(lines: [string, string, string][]) {
  const tone = tones(process.stdout);
  const first = Math.max(...lines.map(([name]) => width(name)), 0) + 2;
  const second = Math.max(...lines.map(([, value]) => width(value)), 0) + 2;
  for (const [name, value, detail] of lines) console.log(`${paint(tone ? "1" : "", name)}${" ".repeat(first - width(name))}${value}${" ".repeat(second - width(value))}${paint(tone?.dim, detail)}`.trimEnd());
}
