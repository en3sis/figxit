import { settings, sourceText, type Setting } from "./config";
import type { Look } from "./inline";
import { background, palette, type Depth } from "./palette";

export type Ui = "inline" | "popup";

export interface Hints {
  inline: boolean;
  ui: string;
  ssh: boolean;
  display: boolean;
  term: string;
  colorterm: string;
  colorfgbg: string;
}

export interface Choice {
  ui: Ui;
  reason: string;
}

export function hintsFrom(fields: string[]): Hints {
  return { inline: fields[0] === "1", ui: fields[1] ?? "", ssh: Boolean(fields[2]), display: Boolean(fields[3]), term: fields[4] ?? "", colorterm: fields[5] ?? "", colorfgbg: fields[6] ?? "" };
}

export function envHints(env: Record<string, string | undefined> = process.env, inline = true): Hints {
  return { inline, ui: env.FIGXIT_UI ?? "", ssh: Boolean(env.SSH_CONNECTION || env.SSH_TTY), display: Boolean(env.WAYLAND_DISPLAY || env.DISPLAY), term: env.TERM ?? "", colorterm: env.COLORTERM ?? "", colorfgbg: env.COLORFGBG ?? "" };
}

export function basicTerminal(term: string): boolean {
  return term === "linux" || term === "dumb" || term === "" || /^(vt\d|ansi|cons\d)/.test(term);
}

export function popupBlocked(hints: Hints, platform: string): string | null {
  if (platform === "darwin") return null;
  if (hints.ssh) return "this session is over SSH";
  if (hints.term === "linux") return "this is the Linux console";
  if (!hints.display) return "this session has no graphical desktop";
  return null;
}

export function chooseUi(hints: Hints, configured: Setting, platform = process.platform): Choice {
  if (!hints.inline) return { ui: "popup", reason: "this shell draws no inline list yet" };
  const fromEnv = hints.ui === "inline" || hints.ui === "popup";
  const wanted = (fromEnv ? hints.ui : configured.value) as Ui;
  const why = fromEnv ? "set by FIGXIT_UI" : configured.source === "default" ? "the default" : sourceText(configured);
  if (wanted === "inline") return { ui: wanted, reason: why };
  const blocked = fromEnv ? (platform !== "darwin" && (hints.ssh || !hints.display) ? popupBlocked(hints, platform) : null) : popupBlocked(hints, platform);
  if (blocked) return { ui: "inline", reason: `IDE-style is ${why}, but ${blocked}` };
  return { ui: "popup", reason: why };
}

export function depth(term: string, colorterm: string): Depth {
  if (basicTerminal(term)) return "basic";
  return colorterm === "truecolor" || colorterm === "24bit" ? "true" : "256";
}

export function look(cols: number, lines: number, term: string, colorterm = "", colorfgbg = "", layout?: Look["layout"]): Look {
  const all = settings();
  const shape = layout ?? (all.layout.value as Look["layout"]);
  const basic = basicTerminal(term);
  return {
    cols,
    lines,
    rows: Number(all.rows.value),
    icons: basic && all.icons.source === "default" ? "ascii" : (all.icons.value as Look["icons"]),
    hints: all.hints.value === "on",
    palette: palette(all.theme.value, depth(term, colorterm), undefined, background(colorfgbg), all.panel.value === "tint" && shape !== "gutter"),
    enter: all.enter.value as Look["enter"],
    layout: shape,
  };
}
