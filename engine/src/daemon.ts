import { chmodSync, closeSync, mkdirSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { constants } from "node:os";
import { dirname, join } from "node:path";
import { TMUX_CLIENT } from "./logo";
import { helper, padReady, parseShell, place, show, termPad, tmuxQuery, type Grid, type Origin } from "./popup";
import { History } from "./history";
import { download, downloadRow } from "./downloads";
import { updateExtras } from "./extras";
import { refreshSpecs } from "./registry/store";
import { aliasesFor, installedIn, shellAliases, shellCommands, sweepAliases, type Commands } from "./aliases";
import { adoptEarlier, keys, settings, uiName } from "./config";
import { body, capacity, completed, desktopAction, draw, grouped, longestName, preview, previewStyle, windowed, type Update } from "./inline";
import { ignored, lockFile } from "./libc";
import { ENGINE_ERROR, ENGINE_SOCK, HISTORY_DB, LAST_ENGINE_ERROR, replaced, SHELL_ALIASES } from "./paths";
import { announce, noteCrash } from "./notices";
import { shellEnv, type ShellEnv } from "./generators";
import { parseEnv, parseHello, SEP, type HerdrTarget, type TmuxTarget } from "./protocol";
import { typedColor } from "./palette";
import { chooseUi, depth, hintsFrom, look, type Hints } from "./ui";
import { updateMark } from "./update-mark";
import { check, install, readState, startAutoUpdate, stateFile, type UpdateState } from "./update";
import { reachable, writer, type Writer } from "./socket";
import type { Candidate } from "./row";
import { suggest, type Suggestion } from "./suggest";
import { commandWords, scan } from "./tokenize";
import { CAUTION } from "./verbs";

const PER_TERMINAL = /SESSION|WINDOW|PANE|TTY|SOCK|PID|^TERM|^COLUMNS$|^LINES$/;

function envFrom(vars: Record<string, string | undefined>): ShellEnv {
  const shared = Object.entries(vars).filter(([name]) => !PER_TERMINAL.test(name)).sort(([a], [b]) => (a < b ? -1 : 1));
  return { vars, id: String(Bun.hash(JSON.stringify(shared))) };
}

const VISIBLE = 8;
const TALLEST = 50;
const FOCUS_MS = 250;
const FOCUS_MAX_MS = 4000;
const LOADING_MS = 300;
const LEAVE_MS = 180;
const FOCUS_FORMAT = "#{window_active} #{pane_active} #{pane_in_mode}";
const INPUT = new Set(["E", "K", "A", "R", "F", "N", "X"]);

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
  title: string;
  longest: string;
  word: string | null;
  hints: Hints | null;
  client: string;
  update: Update | null;
  noticeShown: string | null;
  inline: boolean;
  forcedInline: boolean;
  rows: number;
  edit: string;
  left: boolean;
  drawn: string;
  leaving: ReturnType<typeof setTimeout> | undefined;
  ran: { command: string; cwd: string; shell: string; ts: number } | null;
}

const history = new History(HISTORY_DB);
let active: Session | null = null;
let typist: Session | null = null;
let shells = 0;
let shows = 0;

export function utf16Index(text: string, chars: number): number {
  return [...text].slice(0, Math.max(0, chars)).join("").length;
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
  const finished = download(name);
  const line = s.line;
  refresh(s);
  finished.then(() => {
    if (active === s && s.line === line) refresh(s);
  });
}

function configureHistory() {
  const config = settings();
  history.recording = config.history.value === "on";
  history.ignore(config["history-ignore"].value);
}

function record(s: Session, exit: number) {
  const ran = s.ran;
  s.ran = null;
  if (!ran) return;
  configureHistory();
  history.record({ ...ran, exit, duration: exit === -1 ? -1 : Date.now() - ran.ts, session: s.pid });
}

async function quit() {
  history.close();
  await helper.sendIfConnected({ cmd: "hide" });
  process.exit(0);
}

async function quitIfReplaced() {
  if (!replaced()) return;
  await helper.sendIfConnected({ cmd: "quit" });
  await quit();
}

function count(change: number) {
  shells += change;
  try {
    writeFileSync(join(dirname(ENGINE_SOCK), "shells"), `${shells}\n`);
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
  clearTimeout(s.leaving);
  if (s.left) s.socket.write(`S${SEP}0\n`);
  s.left = false;
  setVisible(s, false);
}

function leave(s: Session) {
  if (s.left) return;
  if (!s.inline || !s.visible || !s.line.trim()) return hide(s);
  s.seq++;
  s.items = [];
  s.visible = false;
  s.left = true;
  if (active === s) active = null;
  s.socket.write(`S${SEP}0${SEP}1\n`);
  clearTimeout(s.leaving);
  s.leaving = setTimeout(() => s.left && close(s), LEAVE_MS);
}

function hide(s: Session) {
  s.seq++;
  close(s);
}

function chosen(s: Session, item: Candidate | undefined): boolean {
  return item !== undefined && Boolean(item.run || item.likely || (item.pick && s.remove > 0) || s.navigated);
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
  s.inline = chooseUi(s.hints, settings().ui).ui === "inline" || awaitsHelper(s);
  s.rows = VISIBLE;
}

function awaitsHelper(s: Session): boolean {
  if (process.platform !== "darwin" || !helper.missing || !s.hints?.inline || uiName(s.hints.ui) === "ide") return false;
  void helper.ready();
  return true;
}

function fallBack(s: Session): boolean {
  if (s.inline || process.platform === "darwin" || !s.hints?.inline || uiName(s.hints.ui) === "ide") return false;
  s.inline = s.forcedInline = true;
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
const REPLACED_MS = 10_000;

async function checkUpdates() {
  updates = await check(Date.now());
  startAutoUpdate(updates, installed);
  if (settings().updates.value !== "off") void refreshSpecs().then(updateExtras);
}

function askClient(s: Session) {
  if (s.tmux && !s.client) void tmuxQuery(s.tmux, TMUX_CLIENT).then((found) => (s.client = found?.trim() ?? ""));
}

function lookOf(s: Session) {
  const [cols, lines] = sizeOf(s);
  const shape = look(cols, lines, s.hints?.term ?? "", s.hints?.colorterm ?? "", s.hints?.colorfgbg ?? "", s.hints?.shade ?? "", [s.term, s.client], s.hints?.ssh ?? false, undefined, s.hints?.ls ?? "");
  return { ...shape, depth: depth(s.hints?.term ?? "", s.hints?.colorterm ?? "") };
}

function lineMarks(s: Session, { palette, depth }: ReturnType<typeof lookOf>): string {
  const item = chosen(s, s.items[s.selected]) ? s.items[s.selected] : undefined;
  const after = settings().preview.value === "off" ? "" : preview(item, s.typed);
  const color = typedColor(s.hints?.shade ?? "", depth, palette.text);
  const word = color ? completed(item, s.typed) : 0;
  return after || word ? `${SEP}${after}${SEP}${previewStyle(palette.dim)}${SEP}${word}${SEP}${previewStyle(color)}` : "";
}

function markLine(s: Session) {
  if (!s.inline && s.hints?.inline && s.visible && s.fresh) s.socket.write(`W${SEP}${s.edit}${lineMarks(s, lookOf(s))}\n`);
}

function drawInline(s: Session) {
  const shape = lookOf(s);
  s.rows = Math.max(1, capacity(shape));
  const view = windowed(s.items, s.selected, s.scroll, s.rows);
  s.scroll = view.top;
  const selected = chosen(s, s.items[s.selected]) ? view.selected : -1;
  if (!s.visible && !s.left) s.update = markForOpen();
  const place = { index: selected < 0 ? -1 : s.selected, total: s.items.length, title: s.title, longest: s.longest, note: s.note, typed: s.typed, update: s.update };
  const rows = body(view.lines, selected, place, shape);
  if (rows.length === 0) return hide(s);
  const text = draw(rows);
  const line = `P${SEP}${s.edit}${SEP}${text}${lineMarks(s, shape)}\n`;
  const sent = `${s.seq}${SEP}${line}`;
  if (!s.visible || sent !== s.drawn) s.socket.write(line);
  s.drawn = sent;
  s.left = false;
  setVisible(s, true);
  clearTimeout(s.leaving);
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
  active = s;
  s.showId = ++shows;
  s.showSeq = s.seq;
  if (!scrolled) s.fresh = false;
  const height = settings().rows.value;
  const fixed = height !== "auto";
  const enter = settings().enter.value === "insert" ? "insert" : "run";
  const table = keys();
  const rows = s.items.slice(s.scroll, s.scroll + (fixed ? Number(height) : TALLEST)).map((item) => ({ ...item, action: desktopAction(item, enter, table) }));
  void show(s, rows, chosen(s, s.items[s.selected]) ? s.selected - s.scroll : -1, fixed).then((sent) => {
    if (sent || active !== s || s.showId !== shows) return;
    if (awaitsHelper(s)) s.inline = true;
    else if (!fallBack(s)) return;
    render(s);
  });
}

function present(s: Session, result: Suggestion, keep: boolean, buffer: string, cursor: number) {
  const previous = keep && chosen(s, s.items[s.selected]) ? s.items[s.selected]?.label : undefined;
  const word = buffer.slice(cursor - result.remove, cursor);
  s.items = grouped(result.items);
  s.title = commandWords(scan(buffer.slice(0, cursor - result.remove)).segments.at(-1)!)[0]?.split("/").pop() ?? (s.items[0]?.run ? word : "");
  const before = buffer.slice(0, cursor - result.remove);
  s.longest = longestName(s.items, s.visible && s.word === before ? s.longest : "");
  s.word = before;
  s.typed = word;
  s.remove = [...word].length;
  s.width = Bun.stringWidth(word);
  s.lead = result.lead ?? 0;
  s.note = result.note;
  const index = previous === undefined ? -1 : s.items.findIndex((item) => item.label === previous);
  s.selected = Math.max(index, 0);
  s.scroll = 0;
}

async function anchor(s: Session, seq: number, result: Suggestion, cwd: string, buffer: string): Promise<boolean> {
  if (s.inline) return true;
  const placed = await place(s, seq, `${cwd}\n${s.size}\n${buffer.slice(0, result.tokenStart)}`);
  if (placed !== null) return placed;
  if (fallBack(s)) return true;
  hide(s);
  return false;
}

async function edit(s: Session, cursor: number, cwd: string, buffer: string) {
  const seq = ++s.seq;
  s.fresh = false;
  s.navigated = false;
  if (s.inline && (cursor !== buffer.length || buffer.includes("\n"))) return hide(s);
  const result = await shellEnv.run(s.env, () => suggest(buffer, cursor, cwd, history, Date.now(), aliasesFor(s.aliases), () => seq !== s.seq, s.commands ? installedIn(s.commands) : undefined));
  result.more?.catch(() => undefined);
  if (seq !== s.seq) return;
  const row = downloadRow(s, buffer, cursor);
  if (row) result.now = withRow(result.now, row, cursor);
  if (!result.now && !result.more) return leave(s);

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
    if (!result.now) leave(s);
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

helper.onShown = (id, dropped, rows) => {
  const s = active;
  if (!s || s.showId !== id) return;
  setVisible(s, true);
  s.fresh = s.showSeq === s.seq;
  s.scroll += dropped;
  s.rows = rows ?? s.rows;
  if (chosen(s, s.items[s.selected]) && (s.selected < s.scroll || s.selected >= s.scroll + s.rows)) render(s, true);
  else if (dropped > 0) helper.send({ cmd: "select", selected: s.selected - s.scroll });
  markLine(s);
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
  markLine(s);
}

function accept(s: Session, id: string | undefined, typedOnly: boolean, runs = false) {
  const head = id === undefined ? "A" : `A${SEP}${id}`;
  const item = s.visible && s.fresh ? s.items[s.selected] : undefined;
  if (!item || (typedOnly && ((item.run && item.tint !== CAUTION) || !chosen(s, item)))) {
    s.socket.write(`${head}${SEP}-1${SEP}\n`);
    return;
  }
  if (item.download) {
    s.socket.write(`${head}${SEP}0${SEP}\n`);
    startDownload(s, item.download);
    return;
  }
  if (item.run) {
    s.socket.write(`${head}${SEP}0${SEP} \n`);
    hide(s);
    return;
  }
  const run = typedOnly && runs && item.tint !== CAUTION && settings().enter.value !== "insert";
  s.socket.write(`${head}${SEP}${s.remove}${SEP}${item.insert ?? item.label + " "}${run ? `${SEP}1` : ""}\n`);
  hide(s);
}

function runOffer(s: Session, id: string | undefined) {
  const command = s.visible && s.update ? (s.update.state === "available" ? "figxit update" : "figxit changelog") : null;
  s.socket.write(command ? `A${SEP}${id}${SEP}0${SEP}${command}${SEP}1\n` : `A${SEP}${id}${SEP}-1${SEP}\n`);
  if (command) hide(s);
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
      void padReady(s.term);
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
    case "F":
      runOffer(s, f[1]);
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
  mkdirSync(dirname(ENGINE_SOCK), { recursive: true, mode: 0o700 });
  chmodSync(dirname(ENGINE_SOCK), 0o700);
  const starting = lockFile(`${ENGINE_SOCK}.lock`);
  if (await reachable(ENGINE_SOCK)) process.exit(3);
  adoptEarlier();
  try {
    unlinkSync(ENGINE_SOCK);
  } catch {}
  try {
    renameSync(ENGINE_ERROR, LAST_ENGINE_ERROR);
    noteCrash();
  } catch {}

  mkdirSync(SHELL_ALIASES, { recursive: true, mode: 0o700 });
  chmodSync(SHELL_ALIASES, 0o700);
  sweepAliases();
  process.on("SIGTERM", quit);
  if (!ignored(constants.signals.SIGINT)) process.on("SIGINT", quit);
  count(0);
  helper.sendIfConnected({ cmd: "hide" });
  try {
    serve();
    chmodSync(ENGINE_SOCK, 0o600);
    if (starting !== null) closeSync(starting);
  } catch (error) {
    if (await reachable(ENGINE_SOCK)) process.exit(3);
    throw error;
  }
  openHistory();
  setInterval(checkFocus, FOCUS_MS);
  updates = readState();
  void checkUpdates();
  setInterval(checkUpdates, HOUR);
  setInterval(quitIfReplaced, REPLACED_MS);
  updateExtras();
}

function openHistory() {
  configureHistory();
  try {
    history.open();
  } catch (error) {
    try {
      writeSync(2, `figxit: can't open ${HISTORY_DB}, history is not saved: ${(error as Error).message}\n`);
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
    title: "",
    longest: "",
    word: null,
    hints: null,
    client: "",
    update: null,
    inline: false,
    forcedInline: false,
    rows: VISIBLE,
    edit: "",
    left: false,
    drawn: "",
    leaving: undefined,
    ran: null,
    noticeShown: null,
  };
}

function serve() {
  Bun.listen<Session>({
    unix: ENGINE_SOCK,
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
        clearTimeout(s.leaving);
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
