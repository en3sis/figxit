import type { HerdrTarget, TmuxTarget } from "../protocol";
import { SEP } from "../protocol";
import type { Writer } from "../socket";
import type { Candidate } from "../row";
import { herdrGrid, padReady, placeInPane, tmuxOrigin, tmuxPlace, type Grid, type Origin } from "./geometry";
import { Helper } from "./helper";
import { typedAt } from "../row";

export { padReady, parseShell, termPad, tmuxQuery, type Grid, type Origin } from "./geometry";

const SETTLE_MS = 12;
const CURSOR_MS = 500;
const ORIGIN_MS = 1000;
const DETAIL = 64;

export const helper = new Helper();

interface Placed {
  socket: Writer;
  tmux: TmuxTarget | null;
  herdr: HerdrTarget | null;
  origin: Origin | null;
  originAt: number;
  cursor: ((grid: Grid | null) => void) | null;
  anchorKey: string | null;
  anchor: Grid | null;
  seq: number;
  width: number;
  lead: number;
  term: string;
}

interface Shown extends Placed {
  showId: number;
  pid: string;
  note: string | undefined;
  typed: string;
  longest: string;
  scroll: number;
  items: Candidate[];
}

function shellGrid(s: Placed, seq: number): Promise<Grid | null> {
  s.cursor?.(null);
  return new Promise((resolve) => {
    const done = (grid: Grid | null) => {
      clearTimeout(timer);
      if (s.cursor === done) s.cursor = null;
      resolve(grid);
    };
    const timer = setTimeout(() => done(null), CURSOR_MS);
    s.cursor = done;
    s.socket.write(`Q${SEP}${seq}\n`);
  });
}

function adopt(s: Placed, origin: Origin | null): Origin | null {
  if (origin && JSON.stringify(origin) !== JSON.stringify(s.origin)) {
    if (s.origin) s.anchorKey = null;
    s.origin = origin;
  }
  return origin;
}

async function tmuxSettled(s: Placed, seq: number): Promise<Grid | null> {
  await Bun.sleep(SETTLE_MS);
  if (seq !== s.seq || !s.tmux) return null;
  const place = await tmuxPlace(s.tmux);
  if (!place) return null;
  adopt(s, place.origin);
  return place.grid;
}

async function fetchOrigin(s: Placed): Promise<Origin | null> {
  if (!s.tmux) return null;
  s.originAt = Date.now();
  return adopt(s, await tmuxOrigin(s.tmux));
}

async function tmuxCursor(s: Placed, seq: number): Promise<Grid | null> {
  const cursor = await shellGrid(s, seq);
  if (seq !== s.seq || !s.tmux) return null;
  if (!cursor) return tmuxSettled(s, seq);
  const cached = s.origin && placeInPane(s.origin, cursor);
  if (cached) {
    if (Date.now() - s.originAt > ORIGIN_MS) fetchOrigin(s);
    return cached;
  }
  const origin = await fetchOrigin(s);
  if (seq !== s.seq) return null;
  return (origin && placeInPane(origin, cursor)) ?? tmuxSettled(s, seq);
}

export async function place(s: Placed, seq: number, key: string): Promise<boolean | null> {
  if (s.anchorKey === key && s.anchor && s.anchor.col + s.width - s.lead + 1 < s.anchor.cols) return true;
  await padReady(s.term);
  if (seq !== s.seq) return false;
  let grid = s.tmux ? await tmuxCursor(s, seq) : await shellGrid(s, seq);
  if (grid && !s.tmux && s.herdr && seq === s.seq) grid = await herdrGrid(s.herdr, grid);
  if (seq !== s.seq) return false;
  if (!grid) return null;
  grid.col = Math.max(0, grid.col - s.width + s.lead);
  s.anchorKey = key;
  s.anchor = grid;
  return true;
}

function pidOf(text: string): number | undefined {
  const pid = Number(text);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
}

const short = (text: string) => (text.length > DETAIL ? `${text.slice(0, DETAIL - 1)}…` : text);

export function show(s: Shown, rows: (Candidate & { action?: string })[], selected: number, fixed: boolean): Promise<boolean> {
  const items = rows.map(({ label, detail, icon, tint, group, action }) => ({ label, detail: detail ? short(detail) : detail, icon, tint, group, action, hits: [...typedAt(label, s.typed)] }));
  return helper.send({ cmd: "show", id: s.showId, pid: pidOf(s.pid), client: s.origin?.client, grid: s.anchor, caret: s.width - s.lead, items, longest: s.longest, note: s.note, selected, first: s.scroll, fixed, total: s.items.length });
}
