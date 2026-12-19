import { settings } from "./config";
import { accent, palette } from "./palette";
import { depth } from "./ui";

export interface Io {
  keys: AsyncIterator<string>;
  write(text: string): void;
  width(): number;
}

export interface Look {
  accent: string;
  select: string;
  dim: string;
  color: boolean;
}

type Segment = [string, string];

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

export function lookNow(color: boolean): Look {
  const theme = settings().theme.value;
  const level = depth(process.env.TERM ?? "", process.env.COLORTERM ?? "");
  const colors = palette({ theme, depth: level });
  return { accent: accent(theme, level), select: colors.select, dim: colors.dim, color };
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

export function screen(io: Io) {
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
  steps: number;
  question: string;
  before?: Segment[][];
  options: { text: string; note?: string; more?: string; locked?: boolean }[];
  multi: boolean;
  hint: string;
}

type Answer = { cursor: number; picked: Set<number> } | "cancel" | "interrupt";

export async function ask(io: Io, look: Look, draw: ReturnType<typeof screen>, step: Question, cursor: number, picked: Set<number>): Promise<Answer> {
  const wide = Math.max(...step.options.map((option) => option.text.length)) + (step.multi ? 6 : 2);
  for (;;) {
    const lines: Segment[][] = [
      [[look.accent, "figxit setup"], ["", "  "], [look.dim, `step ${step.step} of ${step.steps}`]],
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
    draw.draw(lines.map((line) => render(line, io.width() - 1, look)));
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

export function terminal(): { io: Io; restore(): void } {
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
