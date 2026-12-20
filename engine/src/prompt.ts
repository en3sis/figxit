import { settings } from "./config";
import { accent, background, palette, type Background } from "./palette";
import { depth } from "./ui";

export interface Io {
  keys: AsyncIterator<string>;
  write(text: string): void;
  width(): number;
  height(): number;
  background?: Background;
}

export interface Look {
  accent: string;
  select: string;
  dim: string;
  color: boolean;
}

const NAMED: Record<string, string> = { A: "up", B: "down", C: "right", D: "left", H: "home", F: "end" };

export function parseKeys(text: string): string[] {
  const keys: string[] = [];
  let at = 0;
  while (at < text.length) {
    const sequence = /^\x1b(?:\[[0-9;]*([A-Za-z~])|O([A-Za-z]))/.exec(text.slice(at));
    if (sequence) {
      keys.push(sequence[0] === "\x1b[3~" ? "delete" : (NAMED[sequence[1] ?? sequence[2] ?? ""] ?? "other"));
      at += sequence[0].length;
      continue;
    }
    const char = [...text.slice(at)][0]!;
    at += char.length;
    if (char === "\r" || char === "\n") keys.push("enter");
    else if (char === " ") keys.push("space");
    else if (char === "\x03") keys.push("interrupt");
    else if (char === "\x1b" || char === "\x04") keys.push("cancel");
    else if (char === "\x7f" || char === "\b") keys.push("backspace");
    else if (char === "\t") keys.push("tab");
    else if (char >= " ") keys.push(char);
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

export function backgroundReply(text: string): string {
  return /\x1b\]11;([^\x07\x1b]*)/.exec(text)?.[1] ?? "";
}

export async function terminal(): Promise<{ io: Io; restore(): void }> {
  process.stdin.setRawMode(true);
  const queue: string[] = [];
  let wake: (() => void) | null = null;
  let asking = "";
  let answered: (() => void) | null = null;
  const take = (chunk: Buffer) => {
    if (answered) {
      asking += chunk.toString("latin1");
      if (asking.includes("\x1b[0n")) answered();
      return;
    }
    queue.push(...parseKeys(chunk.toString()));
    wake?.();
  };
  process.stdin.on("data", take);
  process.stdin.resume();
  let shade: Background = background(process.env.COLORFGBG ?? "");
  if (!shade) {
    process.stdout.write("\x1b]11;?\x07\x1b[5n");
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => answered?.(), 400);
      answered = () => {
        clearTimeout(timer);
        answered = null;
        resolve();
      };
    });
    const rest = asking.replace(/\x1b\]11;[^\x07\x1b]*(\x07|\x1b\\)?/, "").replace("\x1b[0n", "");
    if (rest) queue.push(...parseKeys(rest));
    shade = background("", backgroundReply(asking));
  }
  process.stdout.write("\x1b[?1049h\x1b[?25l");
  const restore = () => {
    process.stdout.write("\x1b[0m\x1b[?25h\x1b[?1049l");
    process.stdin.off("data", take);
    try {
      process.stdin.setRawMode(false);
    } catch {}
    process.stdin.pause();
  };
  for (const signal of ["SIGTERM", "SIGHUP"] as const) process.once(signal, () => (restore(), process.exit(143)));
  async function* keys() {
    for (;;) {
      while (queue.length === 0) await new Promise<void>((resolve) => (wake = resolve));
      wake = null;
      yield queue.shift()!;
    }
  }
  return {
    io: { keys: keys(), write: (text) => process.stdout.write(text), width: () => process.stdout.columns || 80, height: () => process.stdout.rows || 24, background: shade },
    restore,
  };
}
