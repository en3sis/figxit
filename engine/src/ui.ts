import { nerdAvailable } from "./fonts";
import { keys, settings, sourceText, uiName, type Setting } from "./config";
import { version } from "../package.json";
import type { Look, Update } from "./inline";
import { DAY, newer, type UpdateState } from "./update";
import { background, palette, type Depth } from "./palette";
import { graphicsFor } from "./logo";

type Ui = "inline" | "ide";

export interface Hints {
  inline: boolean;
  ui: string;
  ssh: boolean;
  display: boolean;
  term: string;
  colorterm: string;
  colorfgbg: string;
  shade: string;
  ls: string;
}

interface Choice {
  ui: Ui;
  reason: string;
}

export function hintsFrom(fields: string[]): Hints {
  return { inline: fields[0] === "1", ui: fields[1] ?? "", ssh: Boolean(fields[2]), display: Boolean(fields[3]), term: fields[4] ?? "", colorterm: fields[5] ?? "", colorfgbg: fields[6] ?? "", shade: fields[7] ?? "", ls: fields[8] ?? "" };
}

export function envHints(env: Record<string, string | undefined> = process.env, inline = true): Hints {
  return { inline, ui: env.FIGXIT_UI ?? "", ssh: Boolean(env.SSH_CONNECTION || env.SSH_TTY), display: Boolean(env.WAYLAND_DISPLAY || env.DISPLAY), term: env.TERM ?? "", colorterm: env.COLORTERM ?? "", colorfgbg: env.COLORFGBG ?? "", shade: "", ls: env.LS_COLORS ?? "" };
}

export function basicTerminal(term: string): boolean {
  return term === "linux" || term === "dumb" || term === "" || /^(vt\d|ansi|cons\d)/.test(term);
}

function popupBlocked(hints: Hints, platform: string, forced: boolean): string | null {
  if (platform === "darwin") return null;
  if (hints.ssh) return "this session is over SSH";
  if (hints.term === "linux" && !(forced && hints.display)) return "this is the Linux console";
  if (!hints.display) return "this session has no graphical desktop";
  return null;
}

export function chooseUi(hints: Hints, configured: Setting, platform = process.platform): Choice {
  if (!hints.inline) return { ui: "ide", reason: "this shell draws no inline list yet" };
  const asked = uiName(hints.ui);
  const fromEnv = asked === "inline" || asked === "ide";
  const wanted = (fromEnv ? asked : uiName(configured.value)) as Ui;
  const why = fromEnv ? "set by FIGXIT_UI" : configured.source === "default" ? "the default" : sourceText(configured);
  if (wanted === "inline") return { ui: wanted, reason: why };
  const blocked = popupBlocked(hints, platform, fromEnv);
  if (blocked) return { ui: "inline", reason: `IDE-style is ${why}, but ${blocked}` };
  return { ui: "ide", reason: why };
}

export function depth(term: string, colorterm: string): Depth {
  if (basicTerminal(term)) return "basic";
  return colorterm === "truecolor" || colorterm === "24bit" ? "true" : "256";
}

export function iconSet(value: string, basic: boolean, nerd: () => boolean): Look["icons"] {
  if (value !== "auto") return value as Look["icons"];
  return basic ? "ascii" : nerd() ? "nerd" : "unicode";
}

export function look(cols: number, lines: number, term: string, colorterm = "", colorfgbg = "", shade = "", outer: string[] = [], ssh = false, installed?: () => boolean, ls = ""): Look {
  const all = settings();
  const basic = basicTerminal(term);
  return {
    cols,
    lines,
    rows: all.rows.source === "default" ? Math.max(8, Math.floor(lines * 0.4)) : Number(all.rows.value),
    icons: iconSet(all.icons.value, basic, () => nerdAvailable([term, ...outer], ssh, installed)),
    hints: all.hints.value === "on",
    badge: all.badge.value as Look["badge"],
    graphics: graphicsFor(outer[0] ?? "", term, outer[1] ?? "", depth(term, colorterm) === "true"),
    palette: palette({ theme: all.theme.value, depth: depth(term, colorterm), background: background(colorfgbg, shade), tint: all.panel.value === "tint", ls, ink: shade }),
    enter: all.enter.value as Look["enter"],
    keys: keys(all),
  };
}

const UPDATED_OPENS = 3;

export function updateMark(state: UpdateState, mode: string, opens: number, now: number, current = version): Update | null {
  if (mode === "off") return null;
  if (state.updated === current && state.updatedAt !== undefined && now - state.updatedAt < DAY && opens < UPDATED_OPENS) return { state: "updated", version: current };
  if (state.latest && /^\d+\.\d+\.\d+$/.test(state.latest) && newer(state.latest, current)) return { state: "available", version: state.latest };
  return null;
}
