import { settings } from "./config";
import { badge, keyBar, type Look } from "./inline";
import { graphicsFor, TMUX_CLIENT } from "./logo";
import { palette, type Background } from "./palette";
import { depth, iconSet } from "./ui";

export type Paint = (code: string, text: string) => string;

export interface Line {
  text: string;
  band: boolean;
}

interface Size {
  width: number;
  height: number;
  background: Background;
  color: boolean;
  ink?: string;
}

let tmuxClient: string | null = null;

export function screenGraphics() {
  if (tmuxClient === null) tmuxClient = process.env.TMUX ? (Bun.spawnSync(["tmux", "display", "-p", TMUX_CLIENT], { stderr: "ignore" }).stdout?.toString().trim() ?? "") : "";
  return graphicsFor(process.env.TERM_PROGRAM ?? "", process.env.TERM ?? "", tmuxClient, depth(process.env.TERM ?? "", process.env.COLORTERM ?? "") === "true");
}

const CONTROL = /(\x1b\[[0-9;?]*[A-Za-z]|\x1bPtmux;(?:\x1b\x1b|[^\x1b])*\x1b\\|\x1b_[^\x1b]*\x1b\\|\x1b\][^\x07]*\x07)/;

export function cut(text: string, width: number): string {
  const parts = text.split(CONTROL);
  const shown = parts.filter((part) => !CONTROL.test(part)).join("");
  if (Bun.stringWidth(shown) <= width) return text;
  let out = "";
  let used = 0;
  for (const part of parts) {
    if (CONTROL.test(part)) {
      out += part;
      continue;
    }
    for (const char of part) {
      const size = Bun.stringWidth(char);
      if (used + size > width - 1) return `${out}…\x1b[0m`;
      out += char;
      used += size;
    }
  }
  return out;
}

function fitted(text: string, room: number): string {
  const parts = text.split(" · ");
  while (parts.length > 1 && Bun.stringWidth(parts.join(" · ")) > room) parts.pop();
  const kept = parts.join(" · ");
  return Bun.stringWidth(kept) <= room ? kept : "";
}

function paint(color: boolean) {
  return (code: string, text: string) => (color && code ? `\x1b[${code}m${text}\x1b[0m` : text);
}

export function pad(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - Bun.stringWidth(text)));
}

export function frame({ width, height, background, color, ink = "" }: Size, nerdFont: () => boolean) {
  const all = settings();
  const level = depth(process.env.TERM ?? "", process.env.COLORTERM ?? "");
  const colors = palette({ theme: all.theme.value, depth: level, background, tint: all.panel.value === "tint", ink });
  const tint = color && all.panel.value === "tint" ? `\x1b[${colors.panel}m` : "";
  const p = paint(color);
  const icons = iconSet(all.icons.value, level === "basic", nerdFont);
  const title = (path: string[], status: string, problem = false): string => {
    const [brand, brandWidth] = color ? badge({ icons, palette: colors, graphics: screenGraphics() }) : ["FIGXIT", 6];
    const trail = path.map((part, at) => (at === path.length - 1 ? p(`1;${colors.accent}`, part) : p(colors.dim, part))).join(` ${p(colors.dim, "›")} `);
    const used = brandWidth + 2 + Bun.stringWidth(path.join(" › "));
    const shown = fitted(status, width - used - 2);
    return `${brand}\x1b[0m  ${trail}${" ".repeat(Math.max(2, width - used - Bun.stringWidth(shown)))}${p(problem ? colors.danger : colors.dim, shown)}`;
  };
  const finish = (out: Line[], fixed: number, under: Line[], groups: [string, string][]): string[] => {
    const look: Look = { cols: width, lines: height, rows: 4, style: "plain", icons, hints: true, palette: colors, enter: "run" };
    const bar = color ? keyBar(look, groups, width) : `  ${groups.map(([name, action]) => `${name} ${action}`).join(" · ")}`;
    const tail = [...under, { text: "", band: false }, { text: bar, band: false }];
    const room = Math.max(fixed + 1, height - tail.length);
    const top = out.length <= room ? 0 : Math.min(Math.max(0, out.findIndex((line) => line.band) - Math.floor(room / 2)), out.length - room);
    const shown = [...out.slice(0, fixed), ...out.slice(top + fixed, top + room)];
    return [...shown, ...tail].map(({ text, band }) => {
      const back = band && color ? `\x1b[${colors.band}m` : tint;
      return `${back}${cut(text, width).replaceAll("\x1b[0m", `\x1b[0m${back}`)}\x1b[K\x1b[0m`;
    });
  };
  return { colors, icons, p, title, finish };
}
