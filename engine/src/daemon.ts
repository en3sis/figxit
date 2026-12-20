import { chmodSync, closeSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { constants } from "node:os";
import { dirname, join } from "node:path";
import { herdrGrid, parseShell, placeInPane, termPad, tmuxOrigin, tmuxPlace, tmuxQuery, type Grid, type HerdrTarget, type Origin, type TmuxTarget } from "./geometry";
import { Helper } from "./helper";
import { History } from "./history";
import { addExtra, downloadable, updateExtras } from "./extras";
import { aliasesFor, folderIn, installedIn, shellAliases, shellCommands, sweepAliases, type Commands } from "./aliases";
import { adoptEarlier, settings } from "./config";
import { capacity, frame, grouped, preview, previewStyle, windowed, type Update } from "./inline";
import { ignored, lockFile } from "./libc";
import { ENGINE_ERROR, ENGINE_SOCK, HELPER_SOCK, HISTORY_DB, LAST_ENGINE_ERROR, SHELL_ALIASES } from "./paths";
import { accent, palette } from "./palette";
import { shellEnv, type ShellEnv } from "./generators";
import { parseEnv, parseHello, SEP } from "./protocol";
import { chooseUi, depth, hintsFrom, look, updateMark, type Hints } from "./ui";
import { check, DAY, install, readState, startAutoUpdate, stateFile, type Notice, type UpdateState } from "./update";
import { reachable, request, writer, type Writer } from "./socket";
import type { Candidate } from "./sources";
import { suggest, type Suggestion } from "./suggest";
import { CAUTION } from "./verbs";

const PER_TERMINAL = /SESSION|WINDOW|PANE|TTY|SOCK|PID|^TERM|^COLUMNS$|^LINES$/;

function envFrom(vars: Record<string, string | undefined>): ShellEnv {
  const shared = Object.entries(vars).filter(([name]) => !PER_TERMINAL.test(name)).sort(([a], [b]) => (a < b ? -1 : 1));
  return { vars, id: String(Bun.hash(JSON.stringify(shared))) };
}

const SOCK = ENGINE_SOCK;
const VISIBLE = 8;
const SETTLE_MS = 12;
const FOCUS_MS = 250;
const FOCUS_MAX_MS = 4000;
const CURSOR_MS = 500;
const LOADING_MS = 300;
const ORIGIN_MS = 1000;
const WATCH_MS = 2000;
const FOCUS_FORMAT = "#{window_active} #{pane_active} #{pane_in_mode}";
const PROMPTS = join(dirname(SOCK), "extra-prompts");
const PROMPT_LIMIT = 5;
const DOWNLOAD = { icon: "sf:arrow.down.circle.fill", tint: "0A84FF" };
const INPUT = new Set(["E", "K", "A", "R", "N", "X"]);

interface Session {
  socket: Writer;
  decoder: TextDecoder;
  pending: string;
  tmux: TmuxTarget | null;
  herdr: HerdrTarget | null;
  term: string;
  size: string;
  origin: Origin | null;
  originAt: number;
  cursor: ((grid: Grid | null) => void) | null;
  items: Candidate[];
  selected: number;
  scroll: number;
  remove: number;
  width: number;
  lead: number;
  whole: boolean;
  visible: boolean;
  anchorKey: string | null;
  anchor: Grid | null;
  seq: number;
  showId: number;
  showSeq: number;
  counted: boolean;
  fresh: boolean;
  navigated: boolean;
  line: string;
  cwd: string;
  point: number;
  prompted: string | null;
  pid: string;
  aliases: ReadonlyMap<string, string>;
  commands: Commands | null;
  env: ShellEnv;
  note: string | undefined;
  typed: string;
  hints: Hints | null;
  client: string;
  update: Update | null;
  noticeShown: string | null;
  inline: boolean;
  forcedInline: boolean;
  rows: number;
  edit: string;
  ran: { command: string; cwd: string; shell: string; ts: number } | null;
}

const history = new History(HISTORY_DB);
const helper = new Helper();
let active: Session | null = null;
let typist: Session | null = null;
let shells = 0;
let shows = 0;

const downloads = new Map<string, Promise<string | null>>();
const failures = new Map<string, string>();

export function utf16Index(text: string, chars: number): number {
  return [...text].slice(0, Math.max(0, chars)).join("").length;
}

function pidOf(text: string): number | undefined {
  const pid = Number(text);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
}

function prompts(): Record<string, number> {
  try {
    const counts = JSON.parse(readFileSync(PROMPTS, "utf8"));
    return counts && typeof counts === "object" && !Array.isArray(counts) ? counts : {};
  } catch {
    return {};
  }
}

function downloadRow(s: Session, buffer: string, cursor: number): Candidate | null {
  const extra = downloadable(buffer, cursor);
  if (!extra) return null;
  const row = { score: 0, ...DOWNLOAD, download: extra.name };
  if (downloads.has(extra.name)) return { ...row, label: `Downloading ${extra.name} completions…`, detail: "" };
  const failure = failures.get(extra.name);
  if (!failure) {
    const counts = prompts();
    if ((counts[extra.name] ?? 0) >= PROMPT_LIMIT) return null;
    if (s.prompted !== extra.name) {
      s.prompted = extra.name;
      counts[extra.name] = (counts[extra.name] ?? 0) + 1;
      try {
        writeFileSync(PROMPTS, JSON.stringify(counts) + "\n");
      } catch {}
    }
  }
  const detail = failure ? failure.charAt(0).toUpperCase() + failure.slice(1) : `${(extra.bytes / 1e6).toFixed(1)} MB`;
  return { ...row, label: `Download ${extra.name} completions`, detail };
}

function withRow(result: Suggestion | null, row: Candidate | null, cursor: number): Suggestion | null {
  if (!row) return result;
  return { remove: 0, tokenStart: cursor, ...result, items: [row, ...(result?.items ?? [])] };
}

function run(s: Session) {
  const editing = edit(s, s.point, s.cwd, s.line);
  const seq = s.seq;
  editing.catch(() => {
    if (seq === s.seq) hide(s);
  });
}

function refresh(s: Session) {
  if (s.line) run(s);
}

function startDownload(s: Session, name: string) {
  let running = downloads.get(name);
  if (!running) {
    failures.delete(name);
    running = addExtra(name)
      .catch((error) => String(error))
      .then((error) => {
        downloads.delete(name);
        if (error) failures.set(name, error);
        return error;
      });
    downloads.set(name, running);
  }
  const line = s.line;
  refresh(s);
  running.then(() => {
    if (active === s && s.line === line) refresh(s);
  });
}

function record(s: Session, exit: number) {
  const ran = s.ran;
  s.ran = null;
  if (!ran) return;
  const config = settings();
  history.recording = config.history.value === "on";
  history.ignore(config["history-ignore"].value);
  history.record({ ...ran, exit, duration: exit === -1 ? -1 : Date.now() - ran.ts, session: s.pid });
}

async function quit() {
  history.close();
  await helper.sendIfConnected({ cmd: "hide" });
  process.exit(0);
}

function count(change: number) {
  shells += change;
  try {
    writeFileSync(join(dirname(SOCK), "shells"), `${shells}\n`);
  } catch {}
}

function setVisible(s: Session, visible: boolean) {
  if (visible) active = s;
  else if (active === s) active = null;
  if (s.visible === visible) return;
  s.visible = visible;
  s.socket.write(`S${SEP}${visible ? 1 : 0}\n`);
}

function close(s: Session) {
  s.items = [];
  s.anchorKey = null;
  if (!s.inline && (s.visible || active === s)) helper.send({ cmd: "hide" });
  setVisible(s, false);
}

function hide(s: Session) {
  s.seq++;
  close(s);
}

function chosen(s: Session, item: Candidate | undefined): boolean {
  return item !== undefined && (s.navigated || (!s.whole && s.remove > 0 && Boolean(item.run || item.likely || item.pick)));
}

function follow(s: Session) {
  if (s.inline) return;
  if (s.selected < s.scroll) s.scroll = s.selected;
  if (s.selected >= s.scroll + s.rows) s.scroll = s.selected - s.rows + 1;
}

function sizeOf(s: Session): [number, number] {
  const [cols, lines] = s.size.split(" ").map(Number);
  return [cols || 80, lines || 24];
}

function choose(s: Session) {
  if (!s.hints || s.forcedInline) return;
  s.inline = chooseUi(s.hints, settings().ui).ui === "inline";
  s.rows = s.inline ? Number(settings().rows.value) : VISIBLE;
}

function fallBack(s: Session): boolean {
  if (s.inline || process.platform === "darwin" || !s.hints?.inline || s.hints.ui === "popup") return false;
  s.inline = s.forcedInline = true;
  s.rows = Number(settings().rows.value);
  if (active === s && s.visible) helper.send({ cmd: "hide" });
  return true;
}

let updates: UpdateState = {};
let updatesStamp = -1;
let updatedOpens = 0;

function currentUpdates(): UpdateState {
  const stamp = statSync(stateFile(), { throwIfNoEntry: false })?.mtimeMs ?? -1;
  if (stamp !== updatesStamp) {
    updatesStamp = stamp;
    updates = readState();
  }
  return updates;
}

function markForOpen(): Update | null {
  const found = updateMark(currentUpdates(), settings().updates.value, updatedOpens, Date.now());
  if (found?.state === "updated") updatedOpens++;
  return found;
}
const installed = install();
const HOUR = 60 * 60 * 1000;
const STYLE_ASKED = join(dirname(ENGINE_SOCK), "style-asked");
const ACCESS_ASKED = join(dirname(ENGINE_SOCK), "access-asked");
const SPLIT_SEEN = join(dirname(HELPER_SOCK), "split-pane");
const EDITOR_SEEN = join(dirname(HELPER_SOCK), "editor-tree");
const EDITORS_ASKED = join(dirname(ENGINE_SOCK), "editors-asked");

async function checkUpdates() {
  updates = await check(Date.now());
  startAutoUpdate(updates, installed);
}

function daily(marker: string, now: number): boolean {
  const shown = statSync(marker, { throwIfNoEntry: false })?.mtimeMs;
  if (shown !== undefined && now - shown < DAY && now >= shown) return false;
  try {
    writeFileSync(marker, "");
  } catch {}
  return true;
}

function chooseStyle(now: number): Notice | null {
  if (settings().ui.source !== "earlier" || !daily(STYLE_ASKED, now)) return null;
  return { key: "choose style", version: "figxit setup", before: "Figxit can now show the list under the prompt. Run ", after: " to choose it or keep IDE-style." };
}

function askEditors(s: Session, now: number): Notice | null {
  if (process.platform !== "darwin" || s.inline || !existsSync(EDITOR_SEEN) || settings()["editor-terminals"].value === "on" || !daily(EDITORS_ASKED, now)) return null;
  return { key: "editors", version: "figxit config set editor-terminals on", before: "IDE-style can't find the terminal in VS Code and Cursor yet. Run ", after: "." };
}

let access = { at: -Infinity, trusted: true };

async function askAccess(s: Session, now: number): Promise<Notice | null> {
  if (process.platform !== "darwin" || s.inline || !existsSync(SPLIT_SEEN)) return null;
  if (now - access.at > HOUR) {
    const probe = (await request(HELPER_SOCK, { cmd: "probe" }, 300)).reply;
    access = { at: now, trusted: probe ? Boolean(probe.axTrusted) : true };
  }
  if (access.trusted || !daily(ACCESS_ASKED, now)) return null;
  return { key: "access", version: "figxit access", before: "IDE-style needs Accessibility to show in split panes and editors. Run ", after: "." };
}

function say(s: Session, found: Notice) {
  if (!s.hints || s.noticeShown === found.key) return;
  s.noticeShown = found.key;
  const all = settings();
  const level = depth(s.hints.term, s.hints.colorterm);
  const dim = palette({ theme: all.theme.value, depth: level, tint: all.panel.value === "tint" }).dim;
  const bright = accent(all.theme.value, level);
  const sgr = (codes: string, text: string) => (codes ? `\x1b[${codes}m${text}\x1b[0m` : text);
  s.socket.write(`M${SEP}${sgr(dim, found.before)}${sgr(bright, found.version)}${sgr(dim, found.after)}\n`);
}

let crashed = false;

function crash(): Notice | null {
  if (!crashed) return null;
  crashed = false;
  return { key: "crash", version: "figxit doctor", before: "Figxit stopped with an error and started again. Run ", after: " for details." };
}

function announce(s: Session) {
  if (!s.hints?.inline) return;
  const now = Date.now();
  const found = crash() ?? chooseStyle(now) ?? askEditors(s, now);
  if (found) return say(s, found);
  void askAccess(s, now).then((asked) => asked && say(s, asked));
}

const POPUP_DETAIL = 64;
const short = (text: string) => (text.length > POPUP_DETAIL ? `${text.slice(0, POPUP_DETAIL - 1)}…` : text);

function askClient(s: Session) {
  if (s.tmux && !s.client) void tmuxQuery(s.tmux, "#{client_termname} #{client_termtype}").then((found) => (s.client = found?.trim() ?? ""));
}

function drawInline(s: Session) {
  const [cols, lines] = sizeOf(s);
  const shape = look(cols, lines, s.hints?.term ?? "", s.hints?.colorterm ?? "", s.hints?.colorfgbg ?? "", s.hints?.shade ?? "", [s.term, s.client], s.hints?.ssh ?? false, undefined, s.hints?.ls ?? "");
  s.rows = Math.max(1, capacity(shape));
  const view = windowed(s.items, s.selected, s.scroll, s.rows);
  s.scroll = view.top;
  const selected = chosen(s, s.items[s.selected]) ? view.selected : -1;
  if (!s.visible) s.update = markForOpen();
  const text = frame(view.lines, selected, { index: selected < 0 ? -1 : s.selected, total: s.items.length, note: s.note, typed: s.typed, update: s.update }, shape);
  if (!text) return hide(s);
  const after = selected >= 0 && settings().preview.value !== "off" ? preview(s.items[s.selected], s.typed) : "";
  s.socket.write(`P${SEP}${s.edit}${SEP}${text}${after ? `${SEP}${after}${SEP}${previewStyle(shape.palette.dim)}` : ""}\n`);
  setVisible(s, true);
  s.fresh = s.showSeq === s.seq;
}

function render(s: Session, scrolled = false) {
  if (typist !== s || s.items.length === 0) return;
  if (s.inline) {
    active = s;
    s.showId = ++shows;
    s.showSeq = s.seq;
    return drawInline(s);
  }
  if (!s.anchor) return;
  follow(s);
  const items = s.items.slice(s.scroll, s.scroll + VISIBLE).map(({ label, detail, icon, tint, group }) => ({ label, detail: short([group, detail].filter(Boolean).join(" · ")), icon, tint }));
  active = s;
  s.showId = ++shows;
  s.showSeq = s.seq;
  if (!scrolled) s.fresh = false;
  void helper.send({ cmd: "show", id: s.showId, pid: pidOf(s.pid), client: s.origin?.client, grid: s.anchor, caret: s.width - s.lead, items, note: s.note, selected: chosen(s, s.items[s.selected]) ? s.selected - s.scroll : -1 }).then((sent) => {
    if (!sent && active === s && s.showId === shows && fallBack(s)) render(s);
  });
}

function present(s: Session, result: Suggestion, keep: boolean, buffer: string, cursor: number) {
  const previous = keep && chosen(s, s.items[s.selected]) ? s.items[s.selected]?.label : undefined;
  const word = buffer.slice(cursor - result.remove, cursor);
  s.items = s.inline ? grouped(result.items) : result.items;
  s.typed = word;
  s.remove = [...word].length;
  s.width = Bun.stringWidth(word);
  s.lead = result.lead ?? 0;
  s.whole = result.whole === true;
  s.note = result.note;
  const index = previous === undefined ? -1 : s.items.findIndex((item) => item.label === previous);
  s.selected = Math.max(index, 0);
  s.scroll = 0;
}

function shellGrid(s: Session, seq: number): Promise<Grid | null> {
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

function adopt(s: Session, origin: Origin | null): Origin | null {
  if (origin && JSON.stringify(origin) !== JSON.stringify(s.origin)) {
    if (s.origin) s.anchorKey = null;
    s.origin = origin;
  }
  return origin;
}

async function tmuxSettled(s: Session, seq: number): Promise<Grid | null> {
  await Bun.sleep(SETTLE_MS);
  if (seq !== s.seq || !s.tmux) return null;
  const place = await tmuxPlace(s.tmux);
  if (!place) return null;
  adopt(s, place.origin);
  return place.grid;
}

async function fetchOrigin(s: Session): Promise<Origin | null> {
  if (!s.tmux) return null;
  s.originAt = Date.now();
  return adopt(s, await tmuxOrigin(s.tmux));
}

async function tmuxCursor(s: Session, seq: number): Promise<Grid | null> {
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

async function anchor(s: Session, seq: number, result: Suggestion, cwd: string, buffer: string): Promise<boolean> {
  if (s.inline) return true;
  const key = `${cwd}\n${s.size}\n${buffer.slice(0, result.tokenStart)}`;
  if (s.anchorKey === key && s.anchor && s.anchor.col + s.width - s.lead + 1 < s.anchor.cols) return true;
  let grid = s.tmux ? await tmuxCursor(s, seq) : await shellGrid(s, seq);
  if (grid && !s.tmux && s.herdr && seq === s.seq) grid = await herdrGrid(s.herdr, grid);
  if (seq !== s.seq) return false;
  if (!grid) {
    if (fallBack(s)) return true;
    hide(s);
    return false;
  }
  grid.col = Math.max(0, grid.col - s.width + s.lead);
  s.anchorKey = key;
  s.anchor = grid;
  return true;
}

async function edit(s: Session, cursor: number, cwd: string, buffer: string) {
  const seq = ++s.seq;
  s.fresh = false;
  s.navigated = false;
  if (s.inline && (cursor !== buffer.length || buffer.includes("\n"))) return hide(s);
  const result = await shellEnv.run(s.env, () => suggest(buffer, cursor, cwd, history, Date.now(), aliasesFor(s.aliases), () => seq !== s.seq, s.commands ? installedIn(s.commands) : undefined, s.commands ? folderIn(s.commands) : undefined));
  result.more?.catch(() => undefined);
  if (seq !== s.seq) return;
  const row = downloadRow(s, buffer, cursor);
  if (row) result.now = withRow(result.now, row, cursor);
  if (!result.now && !result.more) return hide(s);

  let loaded = false;
  if (result.now) {
    present(s, result.now, false, buffer, cursor);
    if (!(await anchor(s, seq, result.now, cwd, buffer))) return;
    render(s);
  } else if (active === s) {
    setTimeout(() => seq === s.seq && !loaded && close(s), LOADING_MS);
  }

  if (!result.more) return;
  const full = withRow(await result.more, row, cursor);
  loaded = true;
  if (seq !== s.seq) return;
  if (!full) {
    if (!result.now) hide(s);
    return;
  }
  const held = s.navigated ? s.items[s.selected]?.label : undefined;
  if (held !== undefined && !full.items.some((item) => item.label === held)) s.navigated = false;
  present(s, full, result.now !== null, buffer, cursor);
  if (!(await anchor(s, seq, full, cwd, buffer))) return;
  render(s);
}

function dismiss(id: number) {
  const s = active;
  if (!s || s.showId !== id) return;
  s.seq++;
  s.items = [];
  setVisible(s, false);
}

helper.onShown = (id) => {
  const s = active;
  if (!s || s.showId !== id) return;
  setVisible(s, true);
  s.fresh = s.showSeq === s.seq;
};
helper.onHidden = dismiss;
helper.onClose = () => {
  if (active) dismiss(active.showId);
};

let focusBusy = false;
let focusSame = 0;
let focusAt = 0;
async function checkFocus() {
  const s = active;
  if (!s || !s.visible || s.inline || !s.tmux || focusBusy || Date.now() < focusAt) return;
  focusBusy = true;
  const state = await tmuxQuery(s.tmux, FOCUS_FORMAT);
  focusBusy = false;
  if (active !== s || !s.visible) return;
  if (state === null || state.trim() !== "1 1 0") hide(s);
  else if (++focusSame >= 4) focusAt = Date.now() + Math.min(FOCUS_MAX_MS, FOCUS_MS * 2 ** (focusSame - 3));
}

function navigate(s: Session, direction: string) {
  if (direction === "esc") {
    if (s.visible) hide(s);
    return;
  }
  if (!s.visible || !s.fresh || s.items.length === 0) return;
  const step = direction === "up" ? -1 : chosen(s, s.items[s.selected]) ? 1 : 0;
  s.selected = (s.selected + step + s.items.length) % s.items.length;
  s.navigated = true;
  const scroll = s.scroll;
  follow(s);
  if (s.inline) render(s, true);
  else if (s.anchor && s.scroll === scroll) helper.send({ cmd: "select", selected: s.selected - s.scroll });
  else render(s, true);
}

function accept(s: Session, id: string | undefined, typedOnly: boolean, runs = false) {
  const head = id === undefined ? "A" : `A${SEP}${id}`;
  const item = s.visible && s.fresh ? s.items[s.selected] : undefined;
  if (!item || (typedOnly && (item.run || !chosen(s, item)))) {
    s.socket.write(`${head}${SEP}-1${SEP}\n`);
    return;
  }
  if (item.download) {
    s.socket.write(`${head}${SEP}0${SEP}\n`);
    startDownload(s, item.download);
    return;
  }
  if (item.run || (s.whole && !s.navigated)) {
    s.socket.write(`${head}${SEP}0${SEP} \n`);
    hide(s);
    return;
  }
  const run = typedOnly && runs && item.tint !== CAUTION && settings().enter.value !== "insert";
  s.socket.write(`${head}${SEP}${s.remove}${SEP}${item.insert ?? item.label + " "}${run ? `${SEP}1` : ""}\n`);
  hide(s);
}

function onLine(s: Session, line: string, latest: boolean) {
  const f = line.split(SEP);
  if (INPUT.has(f[0]!) && line !== `N${SEP}blur`) {
    typist = s;
    focusSame = 0;
    focusAt = 0;
    if (active && active !== s) hide(active);
  }
  switch (f[0]) {
    case "H": {
      const hello = parseHello(f);
      s.tmux = hello.tmux;
      if (!s.counted) {
        s.counted = true;
        count(1);
      }
      if (hello.path) process.env.PATH = hello.path;
      s.env = envFrom({ ...process.env });
      s.term = hello.term;
      termPad(s.term);
      s.herdr = hello.herdr;
      s.pid = hello.pid;
      s.aliases = shellAliases(s.pid);
      s.commands = shellCommands(s.pid);
      s.hints = hello.hints ? hintsFrom(hello.hints) : null;
      s.client = "";
      askClient(s);
      choose(s);
      break;
    }
    case "V":
      s.env = envFrom(parseEnv(f.slice(1)));
      break;
    case "U":
      s.aliases = shellAliases(s.pid);
      s.commands = shellCommands(s.pid);
      break;
    case "C":
      if (Number(f[1]) === s.seq) s.cursor?.(parseShell(f.slice(2), termPad(s.term)));
      break;
    case "L":
      askClient(s);
      history.refresh();
      s.anchorKey = null;
      s.line = "";
      s.prompted = null;
      hide(s);
      choose(s);
      announce(s);
      break;
    case "E":
      s.size = f[4] ?? "";
      s.line = (f[3] ?? "").replaceAll("\x1e", "\n");
      s.cwd = f[2] ?? "";
      s.point = utf16Index(s.line, Number(f[1]) || 0);
      s.edit = `${f[1] ?? ""}${SEP}${f[3] ?? ""}`;
      if (latest) run(s);
      else s.fresh = false;
      break;
    case "K":
      navigate(s, f[1] ?? "down");
      break;
    case "A":
      accept(s, f[1], false);
      break;
    case "R":
      accept(s, f[2], true, f[1] === "1");
      break;
    case "X":
      s.anchorKey = null;
      s.line = "";
      s.prompted = null;
      hide(s);
      break;
    case "G":
      record(s, -1);
      if (f.length >= 4) s.ran = { shell: f[1]!, cwd: f[2]!, command: f.slice(3).join(SEP).replaceAll("\x1e", "\n"), ts: Date.now() };
      break;
    case "D":
      if (s.ran) record(s, /^-?\d+$/.test(f[1] ?? "") ? Number(f[1]) : -1);
      break;
    case "N":
      hide(s);
      break;
    case "T":
      quit();
      break;
  }
}

function fail(error: unknown) {
  const report = `${error instanceof Error ? error.stack || error.message : String(error)}\n`;
  try {
    writeFileSync(ENGINE_ERROR, report);
  } catch {}
  try {
    writeSync(2, report);
  } catch {}
  process.exit(1);
}

export async function daemon() {
  process.on("unhandledRejection", fail);
  process.on("uncaughtException", fail);
  mkdirSync(dirname(SOCK), { recursive: true, mode: 0o700 });
  chmodSync(dirname(SOCK), 0o700);
  const starting = lockFile(`${SOCK}.lock`);
  if (await reachable(SOCK)) process.exit(3);
  adoptEarlier();
  try {
    unlinkSync(SOCK);
  } catch {}
  try {
    renameSync(ENGINE_ERROR, LAST_ENGINE_ERROR);
    crashed = true;
  } catch {}

  mkdirSync(SHELL_ALIASES, { recursive: true, mode: 0o700 });
  chmodSync(SHELL_ALIASES, 0o700);
  sweepAliases();
  process.on("SIGTERM", quit);
  if (!ignored(constants.signals.SIGINT)) process.on("SIGINT", quit);
  const parent = Number(process.env.FIGXIT_PARENT);
  if (parent) {
    setInterval(() => {
      if (process.ppid !== parent) quit();
    }, WATCH_MS);
  }
  count(0);
  helper.sendIfConnected({ cmd: "hide" });
  try {
    serve();
    chmodSync(SOCK, 0o600);
    if (starting !== null) closeSync(starting);
  } catch (error) {
    if (await reachable(SOCK)) process.exit(3);
    throw error;
  }
  openHistory();
  setInterval(checkFocus, FOCUS_MS);
  updates = readState();
  void checkUpdates();
  setInterval(checkUpdates, HOUR);
  updateExtras();
}

function openHistory() {
  const config = settings();
  history.recording = config.history.value === "on";
  history.ignore(config["history-ignore"].value);
  try {
    history.open();
  } catch (error) {
    try {
      writeSync(2, `figxit: can't open ${HISTORY_DB}, so commands you run are not saved: ${(error as Error).message}\n`);
    } catch {}
  }
}

function newSession(socket: Writer): Session {
  return {
    socket,
    decoder: new TextDecoder(),
    pending: "",
    tmux: null,
    herdr: null,
    term: "",
    size: "",
    origin: null,
    originAt: 0,
    cursor: null,
    items: [],
    selected: 0,
    scroll: 0,
    remove: 0,
    width: 0,
    lead: 0,
    whole: false,
    visible: false,
    anchorKey: null,
    anchor: null,
    seq: 0,
    showId: 0,
    showSeq: 0,
    counted: false,
    fresh: false,
    navigated: false,
    line: "",
    cwd: "",
    point: 0,
    prompted: null,
    pid: "",
    aliases: new Map(),
    commands: null,
    env: envFrom(process.env),
    note: undefined,
    typed: "",
    hints: null,
    client: "",
    update: null,
    inline: false,
    forcedInline: false,
    rows: VISIBLE,
    edit: "",
    ran: null,
    noticeShown: null,
  };
}

function serve() {
  Bun.listen<Session>({
    unix: SOCK,
    socket: {
      open(socket) {
        socket.data = newSession(writer(socket));
      },
      data(socket, chunk) {
        const s = socket.data;
        s.pending += s.decoder.decode(chunk, { stream: true });
        const lines = s.pending.split("\n");
        s.pending = lines.pop() ?? "";
        const latest = lines.findLastIndex((line) => line.startsWith(`E${SEP}`));
        let edits = 0;
        lines.forEach((line, index) => {
          if (line.startsWith(`E${SEP}`) && ++edits === 2) s.anchorKey = null;
          if (line) onLine(s, line, index === latest);
        });
      },
      drain(socket) {
        socket.data.socket.flush();
      },
      close(socket) {
        const s = socket.data;
        s.seq++;
        s.cursor?.(null);
        if (s.counted) count(-1);
        record(s, -1);
        sweepAliases();
        if (active === s) {
          active = null;
          if (!s.inline) helper.send({ cmd: "hide" });
        }
      },
      error() {},
    },
  });
}
