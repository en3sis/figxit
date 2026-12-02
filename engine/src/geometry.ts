import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { resolveCommand } from "./paths";

export interface Grid {
  cols: number;
  rows: number;
  col: number;
  row: number;
  cellPxW?: number;
  cellPxH?: number;
  padX: number;
  padY: number;
  pane?: boolean;
  right?: boolean;
}

export interface Origin {
  grid: Grid;
  cols: number;
  rows: number;
  client?: number;
}

export interface TmuxTarget {
  socket: string;
  pane: string;
}

export interface HerdrTarget {
  bin: string;
  socket: string;
  pane: string;
}

export interface HerdrUi {
  borders: string;
  outer: boolean;
  bottom: boolean;
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface HerdrLayout {
  area: Box;
  zoomed?: boolean;
  panes: { pane_id: string; rect: Box }[];
}

const HERDR_CONFIG = join(homedir(), ".config/herdr/config.toml");

const FORMAT =
  "#{pane_left} #{pane_top} #{cursor_x} #{cursor_y} #{client_width} #{client_height} #{client_cell_width} #{client_cell_height} #{status} #{status-position} #{client_termname} #{pane_width} #{pane_height} #{client_pid}";
const GHOSTTY = process.env.FIGXIT_GHOSTTY ?? "/Applications/Ghostty.app/Contents/MacOS/ghostty";

let ghosttyPadding: { x: number; y: number } | null = null;

async function readGhosttyPad() {
  if (!existsSync(GHOSTTY)) return;
  try {
    const proc = Bun.spawn([GHOSTTY, "+show-config"], { stdout: "pipe", stderr: "ignore" });
    const timer = setTimeout(() => proc.kill(9), 1000);
    const out = await new Response(proc.stdout).text();
    clearTimeout(timer);
    const pad = { x: 2, y: 2 };
    for (const line of out.split("\n")) {
      const match = /^window-padding-([xy]) = (\d+)/.exec(line);
      if (match) pad[match[1] as "x" | "y"] = Number(match[2]);
    }
    ghosttyPadding = pad;
  } catch {}
}

function ghosttyPad(): { x: number; y: number } {
  if (ghosttyPadding) return ghosttyPadding;
  ghosttyPadding = { x: 2, y: 2 };
  readGhosttyPad();
  return ghosttyPadding;
}

export function parseTmux(line: string, padFor: (term: string) => { x: number; y: number }): Grid | null {
  const f = line.replace(/\n$/, "").split(" ");
  if (f.length < 11) return null;
  const n = f.slice(0, 8).map(Number);
  if (n.some(Number.isNaN)) return null;
  let row = n[1]! + n[3]!;
  if (f[9] === "top") row += f[8] === "on" ? 1 : f[8] === "off" ? 0 : Number(f[8]) || 0;
  const pad = padFor(f[10]!);
  const grid: Grid = { cols: n[4]!, rows: n[5]!, col: n[0]! + n[2]!, row, padX: pad.x, padY: pad.y };
  if (n[6]! > 0 && n[7]! > 0) {
    grid.cellPxW = n[6]!;
    grid.cellPxH = n[7]!;
  }
  return grid;
}

export function parseOrigin(line: string, padFor: (term: string) => { x: number; y: number }): Origin | null {
  const grid = parseTmux(line, padFor);
  const f = line.replace(/\n$/, "").split(" ");
  const [x, y, cols, rows, client] = [f[2], f[3], f[11], f[12], f[13]].map(Number);
  if (!grid || ![x, y, cols, rows].every(Number.isInteger)) return null;
  return { grid: { ...grid, col: grid.col - x!, row: grid.row - y! }, cols: cols!, rows: rows!, client: Number.isSafeInteger(client) && client! > 0 ? client : undefined };
}

export function placeInPane(origin: Origin, cursor: Grid): Grid | null {
  if (cursor.cols !== origin.cols || cursor.rows !== origin.rows) return null;
  return { ...origin.grid, col: origin.grid.col + cursor.col, row: origin.grid.row + cursor.row };
}

export function parseShell(f: string[], pad: { x: number; y: number }): Grid | null {
  const n = f.slice(0, 4).map(Number);
  if (n.length < 4 || n.some((value) => !Number.isInteger(value) || value < 1)) return null;
  const grid: Grid = { cols: n[2]!, rows: n[3]!, col: n[1]! - 1, row: n[0]! - 1, padX: pad.x, padY: pad.y, pane: true };
  const [cellH, cellW, areaH, areaW] = f.slice(4, 8).map(Number);
  if (cellH! > 0 && cellW! > 0) {
    grid.cellPxW = cellW;
    grid.cellPxH = cellH;
  } else if (areaH! > 0 && areaW! > 0) {
    grid.cellPxW = areaW! / grid.cols;
    grid.cellPxH = areaH! / grid.rows;
  }
  return grid;
}

export function termPad(term: string): { x: number; y: number } {
  return /ghostty/i.test(term) ? ghosttyPad() : { x: 0, y: 0 };
}

export async function tmuxQuery(target: TmuxTarget, format: string): Promise<string | null> {
  try {
    const proc = Bun.spawn([resolveCommand("tmux"), "-S", target.socket, "display-message", "-p", "-t", target.pane, format], {
      env: process.env,
      stdout: "pipe",
      stderr: "ignore",
    });
    const timer = setTimeout(() => proc.kill(9), 1000);
    const out = await new Response(proc.stdout).text();
    const status = await proc.exited;
    clearTimeout(timer);
    return status === 0 ? out : null;
  } catch {
    return null;
  }
}

export async function tmuxPlace(target: TmuxTarget): Promise<{ grid: Grid; origin: Origin | null } | null> {
  const out = await tmuxQuery(target, FORMAT);
  const grid = out === null ? null : parseTmux(out, termPad);
  return grid && { grid, origin: parseOrigin(out!, termPad) };
}

export async function tmuxOrigin(target: TmuxTarget): Promise<Origin | null> {
  const out = await tmuxQuery(target, FORMAT);
  return out === null ? null : parseOrigin(out, termPad);
}

export function herdrUi(path = HERDR_CONFIG): HerdrUi {
  const ui: HerdrUi = { borders: "auto", outer: true, bottom: false };
  try {
    const config = (Bun.TOML.parse(readFileSync(path, "utf8")) as { ui?: Record<string, unknown> }).ui ?? {};
    if (typeof config.pane_borders === "string") ui.borders = config.pane_borders.toLowerCase();
    if (typeof config.pane_outer_borders === "boolean") ui.outer = config.pane_outer_borders;
    ui.bottom = config.tab_bar_position === "bottom";
  } catch {}
  return ui;
}

export function placeHerdr(grid: Grid, reply: string, pane: string, ui: HerdrUi): Grid | null {
  let layout: HerdrLayout | undefined;
  try {
    layout = JSON.parse(reply)?.result?.layout;
  } catch {
    return null;
  }
  const own = layout?.panes?.find((entry) => entry.pane_id === pane);
  if (!layout?.area || !own) return null;
  const bordered = ui.borders !== "off" && (layout.panes.length > 1 || ui.borders === "always");
  let rect = own.rect;
  let left = 0;
  let top = 0;
  if (layout.zoomed) {
    rect = layout.area;
    left = top = bordered && ui.outer ? 1 : 0;
  } else if (bordered) {
    left = ui.outer || rect.x > Math.min(...layout.panes.map((entry) => entry.rect.x)) ? 1 : 0;
    top = ui.outer || rect.y > Math.min(...layout.panes.map((entry) => entry.rect.y)) ? 1 : 0;
  }
  return {
    ...grid,
    col: rect.x - layout.area.x + left + grid.col,
    row: rect.y - layout.area.y + top + grid.row,
    cols: layout.area.width,
    rows: layout.area.height + (ui.bottom ? 1 : 0),
    right: true,
  };
}

export async function herdrGrid(target: HerdrTarget, grid: Grid): Promise<Grid | null> {
  try {
    const env: Record<string, string | undefined> = { ...process.env, HERDR_SOCKET_PATH: target.socket };
    delete env.HERDR_SESSION;
    const proc = Bun.spawn([target.bin, "pane", "layout", "--pane", target.pane], { env, stdout: "pipe", stderr: "ignore" });
    const timer = setTimeout(() => proc.kill(9), 1000);
    const out = await new Response(proc.stdout).text();
    const status = await proc.exited;
    clearTimeout(timer);
    return status === 0 ? placeHerdr(grid, out, target.pane, herdrUi()) : null;
  } catch {
    return null;
  }
}
