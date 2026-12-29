import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { body, grouped, longestName, type Look, preview, windowed } from "../src/inline";
import { brand } from "../src/palette";

if (!process.env.SHOTS_HOME) {
  const home = mkdtempSync(join(tmpdir(), "figxit-shots-home-"));
  mkdirSync(join(home, ".ssh"));
  writeFileSync(join(home, ".ssh/config"), ["PROD", "PROD-DB", "staging", "blog", "backup"].map((host) => `Host ${host}\n`).join(""));
  const root = process.env.FIGXIT_ROOT ?? join(import.meta.dir, "../../dist/figxit");
  const child = Bun.spawnSync([process.execPath, import.meta.path], { env: { ...process.env, HOME: home, SHOTS_HOME: home, FIGXIT_ROOT: root }, stdio: ["inherit", "inherit", "inherit"] });
  rmSync(home, { recursive: true, force: true });
  process.exit(child.exitCode ?? 1);
}

const { history, now, ops, project, root, work } = await import("./fixture");
const { suggest } = await import("../src/suggest");

const out = join(root, "internal/docs/img/inline");
const fonts = join(root, "internal/brand/fonts");
for (const folder of ["scene", "wide", "narrow"]) mkdirSync(join(out, folder), { recursive: true });

const fontConfig = join(work, "fonts.conf");
writeFileSync(
  fontConfig,
  `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><dir>${fonts}</dir><cachedir>${join(work, "fonts")}</cachedir></fontconfig>`,
);

const FONT = 15;
const CELL = 9;
const LINE = 23;
const INK = { light: "#0d0e14", dark: "#e9eaee" };
const DIM = { light: "#7b7f8f", dark: "#868995" };
const GROUND = { light: "#ffffff", dark: "#15161b" };
const CHROME = { light: "#f2f2f5", dark: "#24252c" };
const EDGE = { light: "#0c0e22", dark: "#ffffff" };
type Mode = "light" | "dark";

interface Cell {
  text: string;
  ink?: string;
  back?: string;
  bold: boolean;
  underline: boolean;
}

const hex = (parts: string[]) => `#${parts.map((part) => Number(part).toString(16).padStart(2, "0")).join("")}`;
const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");

function cells(line: string): Cell[] {
  const found: Cell[] = [];
  let style: Omit<Cell, "text"> = { bold: false, underline: false };
  for (const [, codes, kind, char] of line.matchAll(/\x1b\[([\d;?]*)([A-Za-z])|([^\x1b])/gu)) {
    if (char) {
      found.push({ ...style, text: char });
      continue;
    }
    if (kind !== "m") continue;
    const parts = codes!.split(";");
    for (let at = 0; at < parts.length; at++) {
      const code = Number(parts[at]);
      if (code === 0) style = { bold: false, underline: false };
      else if (code === 1) style.bold = true;
      else if (code === 4) style.underline = true;
      else if (code === 38 || code === 48) {
        style[code === 38 ? "ink" : "back"] = hex(parts.slice(at + 2, at + 5));
        at += 4;
      }
    }
  }
  return found;
}

function glyphs(line: Cell[], x: number, y: number, ink: string): string {
  const backs: string[] = [];
  const parts: string[] = [];
  line.forEach(({ text, back, ink: color = ink, bold, underline }, at) => {
    const left = x + at * CELL;
    if (back) backs.push(`<rect x="${left}" y="${y}" width="${CELL + 0.4}" height="${LINE}" fill="${back}"/>`);
    if (text === "\ue0b6") parts.push(`<path d="M${left + CELL + 0.4} ${y}a${CELL} ${LINE / 2} 0 0 0 0 ${LINE}z" fill="${color}"/>`);
    else if (text === "\ue0b4") parts.push(`<path d="M${left} ${y}a${CELL} ${LINE / 2} 0 0 1 0 ${LINE}z" fill="${color}"/>`);
    else if (text === "─") parts.push(`<rect x="${left}" y="${y + 11}" width="${CELL + 0.4}" height="1" fill="${color}"/>`);
    else if (text !== " ") {
      const symbol = /[\ue000-\uf8ff\u{f0000}-\u{fffff}]/u.test(text);
      const family = symbol ? "Symbols Nerd Font Mono" : bold ? "IBM Plex Mono SemiBold" : "IBM Plex Mono";
      parts.push(`<text x="${left + CELL / 2}" y="${y + 16}" text-anchor="middle" font-family="${family}" font-size="${symbol ? FONT + 2 : FONT}" fill="${color}">${escape(text)}</text>`);
      if (underline) parts.push(`<rect x="${left}" y="${y + 19}" width="${CELL}" height="1.2" fill="${color}"/>`);
    }
  });
  return [...backs, ...parts].join("");
}

function png(svg: string, file: string, width: number, height: number) {
  const source = join(work, "shot.svg");
  writeFileSync(source, `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${svg}</svg>`);
  const run = Bun.spawnSync(["rsvg-convert", "-z", "2", source, "-o", file], { env: { ...process.env, FONTCONFIG_FILE: fontConfig, PANGOCAIRO_BACKEND: "fc" } });
  console.log(`${run.exitCode === 0 ? "ok  " : "FAIL"} ${file.slice(root.length + 1)}`);
}

function scene(lines: string[], buffer: string, after: string, folder: string, cols: number, mode: Mode, accent: string, muted: string, file: string) {
  const margin = 30;
  const bar = 38;
  const inner = cols * CELL + 24;
  const tall = bar + 18 + LINE + lines.length * LINE + 16;
  const [width, height] = [inner + 2 * margin, tall + 2 * margin];
  const top = margin - 8;
  const prompt = `${folder} ❯ `;
  const x = margin + 12;
  const y = top + bar + 18;
  const typed = [
    ...[...folder, " "].map((text): Cell => ({ text, ink: DIM[mode], bold: false, underline: false })),
    { text: "❯", ink: accent, bold: false, underline: false },
    ...[" ", ...buffer].map((text): Cell => ({ text, bold: false, underline: false })),
    ...[...after].map((text): Cell => ({ text, ink: muted, bold: false, underline: false })),
  ];
  const lights = ["#ff5f57", "#febc2e", "#28c840"].map((color, at) => `<circle cx="${margin + 22 + at * 20}" cy="${top + bar / 2}" r="6" fill="${color}"/>`).join("");
  png(
    `<defs><filter id="shade" x="-10%" y="-10%" width="120%" height="130%"><feGaussianBlur stdDeviation="11"/></filter><clipPath id="window"><rect x="${margin}" y="${top}" width="${inner}" height="${tall}" rx="12"/></clipPath></defs>
<rect x="${margin}" y="${top + 8}" width="${inner}" height="${tall}" rx="12" fill="#000" opacity="${mode === "dark" ? 0.5 : 0.18}" filter="url(#shade)"/>
<g clip-path="url(#window)"><rect x="${margin}" y="${top}" width="${inner}" height="${tall}" fill="${GROUND[mode]}"/><rect x="${margin}" y="${top}" width="${inner}" height="${bar}" fill="${CHROME[mode]}"/></g>
<rect x="${margin}" y="${top + bar}" width="${inner}" height="1" fill="${EDGE[mode]}" opacity="0.12"/>
<rect x="${margin}" y="${top}" width="${inner}" height="${tall}" rx="12" fill="none" stroke="${EDGE[mode]}" stroke-opacity="0.16"/>
${lights}
<text x="${width / 2}" y="${top + 24}" text-anchor="middle" font-family="IBM Plex Mono" font-size="13" fill="${DIM[mode]}">zsh</text>
<rect x="${x + (prompt.length + buffer.length) * CELL}" y="${y + 1}" width="${CELL}" height="20" fill="${accent}" opacity="0.35"/>
${glyphs(typed, x, y, INK[mode])}${lines.map((line, at) => glyphs(cells(line), x, y + (at + 1) * LINE, INK[mode])).join("")}`,
    file,
    width,
    height,
  );
}

const shots: [name: string, buffer: string, cwd: string, rows: number, cols: number][] = [
  ["caution-make", "make ", ops, 8, 70],
  ["caution-hosts", "ssh ", ops, 5, 58],
  ["make", "make ", project, 12, 70],
  ["scripts", "npm run ", project, 8, 58],
  ["commands", "p", project, 8, 58],
  ["git", "git ch", project, 6, 78],
  ["options", "docker run --", project, 8, 78],
];

for (const [name, buffer, cwd, rows, cols] of shots) {
  const result = await suggest(buffer, buffer.length, cwd, history, now);
  const full = (result.more ? await result.more : null) ?? result.now;
  const items = grouped(full?.items ?? []);
  const word = buffer.slice(buffer.length - (full?.remove ?? 0));
  for (const [folder, cols] of [["wide", 58], ["narrow", 36]] as const) {
    const look: Look = { cols, lines: 40, rows, style: "plain", icons: "nerd", hints: true, palette: brand("true", "light", false), enter: "run" };
    const view = windowed(items, 0, 0, rows);
    const list = body(view.lines, view.selected, { index: 0, total: items.length, typed: word, longest: longestName(items) }, look).slice(1);
    png(list.map((line, at) => glyphs(cells(line), 0, at * LINE, INK.light)).join(""), join(out, folder, `${name}.png`), cols * CELL, list.length * LINE);
  }
  for (const mode of ["light", "dark"] as const) {
    const colors = brand("true", mode, false);
    const look: Look = { cols, lines: 40, rows, style: "plain", icons: "nerd", hints: true, palette: colors, enter: "run" };
    const view = windowed(items, 0, 0, rows);
    const lines = body(view.lines, view.selected, { index: 0, total: items.length, typed: word, longest: longestName(items) }, look);
    const suffix = mode === "dark" ? `${name}-dark.png` : `${name}.png`;
    const list = lines.slice(1);
    png(list.map((line, at) => glyphs(cells(line), 0, at * LINE, INK[mode])).join(""), join(out, suffix), cols * CELL, list.length * LINE);
    const accent = hex(colors.accent.split(";").slice(2, 5));
    const muted = hex(colors.dim.split(";").slice(2, 5));
    scene(lines, buffer, preview(items[0], word), cwd === ops ? "~/ops" : "~/shop", cols, mode, accent, muted, join(out, "scene", suffix));
  }
}
rmSync(work, { recursive: true, force: true });
process.exit(0);
