import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import EN3SIS_DARK from "./themes/en3sis-dark.toml" with { type: "text" };
import EN3SIS_LIGHT from "./themes/en3sis-light.toml" with { type: "text" };

export interface Palette {
  select: string;
  text: string;
  dim: string;
  faint: string;
  danger: string;
  panel: string;
  band: string;
  act: string;
  warn: string;
  accent: string;
  badge: string;
  logo: string;
  folder: string;
  files?: Record<string, string>;
}

export type Background = "light" | "dark" | "";

export type Depth = "true" | "256" | "basic";

const BLUE = "#1764ff";
const WHITE = "#ffffff";
const EN3SIS = { light: parseColors(EN3SIS_LIGHT), dark: parseColors(EN3SIS_DARK) };
const GRAYS = { light: { panel: 255, band: 253, act: 250 }, dark: { panel: 235, band: 237, act: 240 } };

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

function readable(muted: string, text: string, back: string): string {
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
  const surface = colors.lighter_background ?? colors.selection;
  const accent = colors.accent ?? colors.blue;
  const muted = colors.color8 ?? colors.dark_foreground ?? colors.muted;
  const dim = tint && surface && muted && colors.foreground ? readable(muted, colors.foreground, surface) : muted;
  const band = surface && accent ? mix(surface, accent, luminance(surface) > 0.5 ? 0.12 : 0.2) : undefined;
  const red = colors.color1 ?? colors.red;
  return {
    select: paint(colors.selection, 48, depth) ? join(paint(colors.selection, 48, depth), paint(colors.bright_foreground ?? colors.foreground, 38, depth)) : brand(depth).select,
    text: paint(colors.foreground, 38, depth),
    dim: paint(dim, 38, depth) || "2",
    faint: surface && dim ? paint(mix(surface, dim, 0.5), 38, depth) : paint(dim, 38, depth) || "2",
    danger: paint(red, 38, depth) || "31",
    panel: tint ? paint(surface, 48, depth) : "",
    band: paint(band, 48, depth),
    act: band && accent ? paint(mix(band, accent, 0.3), 48, depth) : "",
    warn: band && red ? paint(mix(band, red, 0.25), 48, depth) : "",
    accent: paint(accent, 38, depth) || brand(depth).accent,
    folder: paint(colors.color4 ?? colors.blue ?? accent, 38, depth) || "34",
    badge: paint(accent, 48, depth) ? join("1", paint(accent, 48, depth), paint(colors.background ?? "#000000", 38, depth)) : brand(depth).badge,
    logo: accent ? paint(mix(accent, colors.background ?? "#000000", 0.45), 38, depth) : "",
  };
}

function fallback(select: string): Palette {
  return { select, text: "", dim: "2", faint: "2", danger: "31", panel: "", band: "", act: "", warn: "", accent: "34", badge: "1;7", logo: "", folder: "34" };
}

export function brand(depth: Depth, background: Background = "", tint = true): Palette {
  if (depth === "basic") return fallback("44;37");
  if (!background) return fallback(`${paint(BLUE, 48, depth)};${paint(WHITE, 38, depth)}`);
  return themed(EN3SIS[background], depth, tint);
}

export function asForeground(back: string): string {
  return back.replace(/^48/, "38");
}

export function foreground(code: string): string {
  const parts = code.split(";").filter(Boolean).map(Number);
  const kept: number[] = [];
  for (let at = 0; at < parts.length; at++) {
    const part = parts[at]!;
    if ((part === 38 || part === 48) && parts[at + 1] === 5) {
      if (part === 38) kept.push(38, 5, parts[at + 2]!);
      at += 2;
    } else if ((part === 38 || part === 48) && parts[at + 1] === 2) {
      if (part === 38) kept.push(38, 2, ...parts.slice(at + 2, at + 5));
      at += 4;
    } else if (part === 1 || (part >= 30 && part <= 37) || (part >= 90 && part <= 97)) kept.push(part);
  }
  return kept.some((part) => part !== 1) ? kept.join(";") : "";
}

function lsColors(text: string): { folder: string; files: Record<string, string> } {
  const files: Record<string, string> = {};
  let folder = "";
  for (const entry of text.split(":")) {
    const [key, code] = entry.split("=");
    if (!key || !code) continue;
    const color = foreground(code);
    if (!color) continue;
    if (key === "di") folder = color;
    else if (key.startsWith("*")) files[key.slice(1).toLowerCase()] = color;
  }
  return { folder, files };
}

export function fileColor(files: Record<string, string> | undefined, name: string): string {
  if (!files) return "";
  const lower = name.replace(/\/$/, "").toLowerCase();
  let best = "";
  for (const suffix of Object.keys(files)) if (suffix.length > best.length && lower.endsWith(suffix)) best = suffix;
  return best ? files[best]! : "";
}

export function plainPalette(depth: Depth = "true", background: Background = "", tint = true, ls = "", ink = ""): Palette {
  const colors = lsColors(ls);
  const [back, fore] = inkColors(ink);
  const badge = depth === "true" && back && fore ? { badge: `1;${paint(fore, 48, depth)};${paint(back, 38, depth)}`, logo: paint(mix(fore, back, 0.45), 38, depth) } : {};
  const base = { ...fallback("7"), ...badge, folder: colors.folder || "34", ...(Object.keys(colors.files).length ? { files: colors.files } : {}) };
  if (depth === "basic" || !background) return base;
  const grays = GRAYS[background];
  return { ...base, faint: "90", panel: tint ? `48;5;${grays.panel}` : "", band: `48;5;${grays.band}`, act: `48;5;${grays.act}`, warn: `48;5;${grays.act}` };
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

interface PaletteOptions {
  theme: string;
  depth: Depth;
  background?: Background;
  tint?: boolean;
  ls?: string;
  ink?: string;
}

export function palette({ theme, depth, background = "", tint = false, ls = "", ink = "" }: PaletteOptions, omarchy: () => Record<string, string> | null = omarchyColors): Palette {
  if (theme === "terminal") return plainPalette(depth, background, tint, ls, ink);
  if (theme !== "en3sis" && depth !== "basic") {
    const colors = omarchy();
    if (colors) return themed(colors, depth, tint);
  }
  return brand(depth, background, tint);
}

export function background(colorfgbg: string, reply = ""): Background {
  const last = colorfgbg.split(";").at(-1) ?? "";
  if (!/^\d+$/.test(last)) return shade(reply);
  const color = Number(last);
  return color <= 6 || color === 8 ? "dark" : "light";
}

function shade(reply: string): Background {
  const hex = replyHex(reply.split(" ")[0] ?? "");
  if (!hex) return "";
  const [r, g, b] = rgb(hex)!.map((part) => part / 255);
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! > 0.5 ? "light" : "dark";
}

function replyHex(reply: string): string {
  const found = /^rgba?:([0-9a-f]{1,4})\/([0-9a-f]{1,4})\/([0-9a-f]{1,4})(\/|$)/i.exec(reply);
  if (!found) return "";
  return `#${found.slice(1, 4).map((part) => Math.round((parseInt(part, 16) / (16 ** part.length - 1)) * 255).toString(16).padStart(2, "0")).join("")}`;
}

export function typedColor(ink: string, depth: Depth, text: string): string {
  return depth === "basic" ? "" : paint(inkColors(ink)[1], 38, depth) || text;
}

function inkColors(ink: string): [string, string] {
  const [back = "", fore = ""] = ink.split(" ").map(replyHex);
  return [back, fore];
}
