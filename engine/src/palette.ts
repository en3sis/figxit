import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface Palette {
  select: string;
  text: string;
  dim: string;
  danger: string;
  panel: string;
  accent: string;
  heading: string;
  band: string;
}

export type Background = "light" | "dark" | "";

export type Depth = "true" | "256" | "basic";

const BLUE = "#1764ff";
const WHITE = "#ffffff";
const PANEL = { light: "#f3f4f8", dark: "#16181d" };

function rgb(hex: string): [number, number, number] | null {
  const found = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!found) return null;
  const value = parseInt(found[1]!, 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

export function nearest256(hex: string): number {
  const color = rgb(hex) ?? [0, 0, 0];
  const steps = [0, 95, 135, 175, 215, 255];
  const cube = color.map((part) => steps.reduce((best, step, at) => (Math.abs(step - part) < Math.abs(steps[best]! - part) ? at : best), 0));
  const cubeColor = cube.map((at) => steps[at]!);
  const level = Math.max(0, Math.min(23, Math.round(((color[0] + color[1] + color[2]) / 3 - 8) / 10)));
  const gray = 8 + level * 10;
  const distance = (other: number[]) => other.reduce((sum, part, at) => sum + (part - color[at]!) ** 2, 0);
  return distance([gray, gray, gray]) < distance(cubeColor) ? 232 + level : 16 + 36 * cube[0]! + 6 * cube[1]! + cube[2]!;
}

function luminance(hex: string): number {
  const linear = (rgb(hex) ?? [0, 0, 0]).map((part) => {
    const value = part / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!;
}

export function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
}

function mix(from: string, to: string, amount: number): string {
  const [a, b] = [rgb(from) ?? [0, 0, 0], rgb(to) ?? [0, 0, 0]];
  return `#${a.map((part, at) => Math.round(part + (b[at]! - part) * amount).toString(16).padStart(2, "0")).join("")}`;
}

export function tinted(background: string, accent: string): string {
  return mix(background, accent, luminance(background) > 0.5 ? 0.1 : 0.2);
}

export function readable(muted: string, text: string, back: string): string {
  for (let amount = 0; amount <= 1; amount += 0.1) {
    const candidate = mix(muted, text, amount);
    if (contrast(candidate, back) >= 4.5) return candidate;
  }
  return text;
}

function paint(hex: string | undefined, layer: 38 | 48, depth: Depth): string {
  if (!hex || !rgb(hex)) return "";
  if (depth === "true") return `${layer};2;${rgb(hex)!.join(";")}`;
  return `${layer};5;${nearest256(hex)}`;
}

export function parseColors(text: string): Record<string, string> {
  const colors: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const found = /^\s*([a-z_0-9]+)\s*=\s*"(#[0-9a-fA-F]{6})"/.exec(line);
    if (found) colors[found[1]!] = found[2]!;
  }
  return colors;
}

export function themed(colors: Record<string, string>, depth: Depth, tint = false): Palette {
  const join = (...parts: string[]) => parts.filter(Boolean).join(";");
  const panel = tint ? (colors.lighter_background ?? colors.selection) : undefined;
  const muted = colors.dark_foreground ?? colors.muted;
  const dim = panel && muted && colors.foreground ? readable(muted, colors.foreground, panel) : muted;
  return {
    select: paint(colors.selection, 48, depth) ? join(paint(colors.selection, 48, depth), paint(colors.bright_foreground ?? colors.foreground, 38, depth)) : brand(depth).select,
    text: paint(colors.foreground, 38, depth),
    dim: paint(dim, 38, depth) || "2",
    danger: paint(colors.red, 38, depth) || "31",
    panel: paint(panel, 48, depth),
    accent: paint(colors.accent ?? colors.blue, 38, depth) || brand(depth).accent,
    heading: paint(colors.bright_foreground ?? colors.foreground, 38, depth) || "1",
    band: colors.background ? paint(tinted(colors.background, colors.accent ?? colors.blue ?? BLUE), 48, depth) : "",
  };
}

export function brand(depth: Depth, background: Background = "", tint = true): Palette {
  if (depth === "basic") return { select: "44;37", text: "", dim: "2", danger: "31", panel: "", accent: "34", heading: "1", band: "" };
  const panel = tint && background ? paint(PANEL[background], 48, depth) : "";
  const band = background ? paint(tinted(background === "light" ? WHITE : PANEL.dark, BLUE), 48, depth) : "";
  return { select: `${paint(BLUE, 48, depth)};${paint(WHITE, 38, depth)}`, text: "", dim: "2", danger: "31", panel, accent: paint(BLUE, 38, depth), heading: "1", band };
}

export function plainPalette(): Palette {
  return { select: "7", text: "", dim: "2", danger: "31", panel: "", accent: "", heading: "1", band: "" };
}

const OMARCHY = join(homedir(), ".local/state/omarchy/current");
let cached: { stamp: number; colors: Record<string, string> | null } | null = null;

export function omarchyColors(dir = OMARCHY): Record<string, string> | null {
  let stamp = -1;
  try {
    stamp = statSync(join(dir, "theme.generation")).mtimeMs;
  } catch {}
  if (cached && cached.stamp === stamp && stamp >= 0) return cached.colors;
  let colors: Record<string, string> | null = null;
  try {
    colors = parseColors(readFileSync(join(dir, "theme/colors.toml"), "utf8"));
    if (Object.keys(colors).length === 0) colors = null;
  } catch {}
  cached = { stamp, colors };
  return colors;
}

export function accent(theme: string, depth: Depth, omarchy: () => Record<string, string> | null = omarchyColors): string {
  if (theme === "terminal" || theme === "en3sis" || depth === "basic") return "1";
  const color = paint(omarchy()?.accent, 38, depth);
  return color ? `1;${color}` : "1";
}

export function palette(theme: string, depth: Depth, omarchy: () => Record<string, string> | null = omarchyColors, background: Background = "", tint = false): Palette {
  if (theme === "terminal") return plainPalette();
  if (theme !== "en3sis" && depth !== "basic") {
    const colors = omarchy();
    if (colors) return themed(colors, depth, tint);
  }
  return brand(depth, background, tint);
}

export function background(colorfgbg: string): Background {
  const last = colorfgbg.split(";").at(-1) ?? "";
  if (!/^\d+$/.test(last)) return "";
  const color = Number(last);
  return color <= 6 || color === 8 ? "dark" : "light";
}
