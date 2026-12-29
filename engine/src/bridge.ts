import { accessSync, appendFileSync, constants, existsSync, fstatSync, ftruncateSync, mkdirSync, openSync, readdirSync, readSync, renameSync, rmSync, watch, writeFileSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { dlopen, FFIType, ptr } from "bun:ffi";
import { canonical, FIONREAD, LIBC, openIoctl, TIOCSTI, type Ioctl } from "./libc";
import { ENGINE_SOCK, SOCKET_PATH_MAX } from "./paths";
import { parseHello, SEP } from "./protocol";
import { writer, type Writer } from "./socket";

const RETRY_MS = 3000;
const LAUNCH_MS = 300000;
const SETTLE_MS = 2;
const REPORT_MS = 1000;
const WATCH_MS = 2000;
const LOCATE_MS = 60;
const REPLY_MS = 500;
const HOLD_MS = 250;
const TYPING_MS = 20;
const QUIET_MS = 10;
const QUIET_TURNS = 3;
const COLOR_MS = 2000;
const PASTE_MS = 2000;
const PASTE_LIMIT = 1 << 22;
const ROTATE = 65536;
const FOLLOW_TURNS = 50;
const SIGTTIN = 21;
const SIGTTOU = 22;
const SIG_IGN = 1n;
const MAX_INPUT = 1024;
const ITERM = process.env.TERM_PROGRAM === "iTerm.app";
const CELL = `\x1b[14t\x1b[16t${ITERM ? "\x1b]1337;ReportCellSize\x07" : ""}`;
export const QUERY = `\x1b[c${CELL}\x1b[6n\x1b[5n`;
export const SHADE = "\x1b]11;?\x07\x1b]10;?\x07\x1b[5n";
const END = "\x1b[5n";
export const ERASE = "\x1b[?2026h\x1b7\x1b[1B\r\x1b[J\x1b8\x1b[?2026l";
const KEYS: Record<string, string> = {
  "\r": "enter",
  "\n": "enter",
  "\t": "tab",
  "\x7f": "backspace",
  "\x17": "ctrl-w",
  "\x15": "ctrl-u",
  "\x1b[A": "up",
  "\x1b[B": "down",
  "\x1b[C": "right",
  "\x1b[D": "left",
  "\x1bOA": "up",
  "\x1bOB": "down",
  "\x1bOC": "right",
  "\x1bOD": "left",
  "\x1b[I": "focus-in",
  "\x1b[O": "focus-out",
};
const EDITS = ["backspace", "ctrl-w", "ctrl-u", "left", "right", "paste"];
const PASTE = String.raw`\x1b\[200~(.*?)(?:\x1b\[201~|$)`;
const ALT = String.raw`\x1b(?=O|\[(?!200~|[IO]))`;
const CSI = String.raw`\[[0-?]*[ -\/]*[@-~]?`;
const CONTROL_STRING = String.raw`\][^\x07\x1b]*(?:\x07|\x1b\\)?|[PX^_][^\x1b]*(?:\x1b\\)?`;
const TYPED = new RegExp(String.raw`${PASTE}|\x1b(?:${ALT})?(?:${CSI}|${CONTROL_STRING}|O.|[^\x1b])?|[\x00-\x1f\x7f]|[^\x00-\x1f\x7f]+`, "gs");

export interface Located {
  fields: string[] | null;
  typed: string;
  busy: boolean;
}

interface Wires {
  engine: (line: string) => boolean;
  shell: (line: string) => void;
  tty: (text: string) => boolean;
  delay: (run: () => void, ms: number) => () => void;
  locate?: (cols: string, lines: string, hold: () => void) => Located;
  resume?: () => void;
  retype?: (keys: Buffer, until: number) => boolean;
  quiet?: () => boolean;
  draw?: (text: string) => boolean;
  typing?: () => boolean;
}

export function parseReports(raw: string, cols: string, lines: string, cell: string, marked = false): { fields: string[] | null; cell: string; typed: string } {
  let rest = raw;
  let fields: string[] | null = null;
  const size: Record<string, string> = {};
  rest = rest.replace(/\x1b\[\?[0-9;]*c/g, "");
  rest = rest.replace(/\x1b\[([46]);(\d+);(\d+)t/g, (_all, kind: string, height: string, width: string) => {
    size[kind] = `${height}${SEP}${width}`;
    return "";
  });
  rest = rest.replace(/\x1b\]1337;ReportCellSize=([\d.]+);([\d.]+)(?:;[\d.]+)?(?:\x1b\\|\x07)/, (_all, height: string, width: string) => {
    size["6"] = `${height}${SEP}${width}`;
    return "";
  });
  if (size["4"] || size["6"]) cell = `${size["6"] ?? SEP}${SEP}${size["4"] ?? ""}`;
  const status = rest.indexOf("\x1b[0n");
  if (status >= 0) rest = rest.slice(0, status) + rest.slice(status + 4);
  const from = status >= 0 ? status : marked ? -1 : 0;
  const found = from < 0 ? null : /\x1b\[(\d+);(\d+)R/.exec(rest.slice(from));
  if (found) {
    fields = [found[1]!, found[2]!, cols, lines, cell];
    rest = rest.slice(0, from + found.index) + rest.slice(from + found.index + found[0].length);
  }
  return { fields, cell, typed: rest };
}

export function advance(fields: string[], width: number): string[] {
  const cols = Number(fields[2]) || 0;
  const lines = Number(fields[3]) || 0;
  let row = Number(fields[0]);
  let col = Number(fields[1]) + width;
  if (cols > 0) {
    row += Math.floor((col - 1) / cols);
    col = ((((col - 1) % cols) + cols) % cols) + 1;
  }
  if (lines > 0) row = Math.max(1, Math.min(row, lines));
  return [String(row), String(col), ...fields.slice(2)];
}

export function splitTyped(typed: string): string[] {
  const split = [""];
  for (const [part, paste] of typed.matchAll(TYPED)) {
    const key = Object.hasOwn(KEYS, part) ? KEYS[part] : undefined;
    if (paste !== undefined) split.push("paste", paste.replace(/\n/g, "\r").replace(/(?![\t\r])[\x00-\x1f\x7f]/g, ""), "", "");
    else if (key) split.push(key, "");
    else if (!/[\x00-\x1f\x7f]/.test(part)) split[split.length - 1] += part;
  }
  if (split.length > 1 && split.at(-1) === "") split.pop();
  else split.push("");
  return split;
}

function pasting(text: string, open: boolean): boolean {
  const start = text.lastIndexOf("\x1b[200~");
  const end = text.lastIndexOf("\x1b[201~");
  return start === end ? open : start > end;
}

export function current(lines: string[]): string[] {
  return lines.filter((line, at) => {
    const kind = line.split(SEP, 1)[0];
    return kind !== "d" && ((kind !== "p" && kind !== "a") || at === lines.length - 1);
  });
}

function handBack(ioctl: Ioctl, fd: number, keys: Uint8Array): boolean {
  const count = new Int32Array(1);
  if (ioctl(fd, FIONREAD, ptr(count)) !== 0 || count[0]) return false;
  const byte = new Uint8Array(1);
  for (const key of keys) {
    byte[0] = key;
    if (ioctl(fd, TIOCSTI, ptr(byte)) !== 0) return false;
  }
  return true;
}

export function retype(keys: Uint8Array): boolean {
  try {
    const fd = openSync("/dev/tty", "r");
    return !canonical(fd) && handBack(openIoctl(), fd, keys);
  } catch {
    return false;
  }
}

export class Bridge {
  hello = "";
  env = "";
  private plain = false;
  private typing = false;
  private reports = true;
  private paused = false;
  private retried = false;
  private askedSeq: string | null = null;
  private askedLine = "";
  private known: { text: string; fields: string[] } | null = null;
  private queuedSeq: string | null = null;
  private settle: (() => void) | null = null;
  private repaint: (() => void) | null = null;
  private expire: (() => void) | null = null;
  private accepting: string | null = null;
  private located: string[] | null = null;
  private expected: string | null = null;
  private position: string[] | null = null;
  private edit: string | null = null;
  private drawn = false;
  private inline = false;
  private shownSent = false;
  private left = false;
  private line = "";
  private wanted = "";
  private askedColor: (() => void) | null = null;
  private lookout: (() => void) | null = null;
  private turns = 0;

  constructor(private wires: Wires) {}

  fromShell(line: string) {
    const f = line.split(SEP);
    this.turns = 0;
    switch (f[0]) {
      case "V":
        this.env = line;
        break;
      case "H": {
        const again = this.hello !== "";
        this.hello = line;
        this.plain = parseHello(f).plain;
        if (!again) break;
        this.wires.engine(line);
        if (this.env) this.wires.engine(this.env);
        if (this.drawn && this.edit !== null) this.wires.engine(this.line);
        return;
      }
      case "q":
        if (this.wanted !== SHADE) this.wanted = f[1] ? END : SHADE;
        this.watchQuiet();
        return;
      case "w":
        this.unwatch();
        return;
      case "k":
        this.askedColor?.();
        this.askedColor = null;
        return;
      case "E":
        this.line = line;
        if (!this.lookout) this.watchQuiet();
        this.edit = `${f[1] ?? ""}${SEP}${f[3] ?? ""}`;
        this.typing = true;
        this.position = this.expected === null || f[1] === this.expected ? this.located : null;
        this.located = null;
        break;
      case "a": {
        const id = f[1] ?? "";
        this.accepting = id;
        if (!this.wires.engine(f[2] === "R" ? `R${SEP}${f[3] === "1" ? 1 : ""}${SEP}${id}` : `A${SEP}${id}`)) this.answer(`${id}${SEP}-1${SEP}`);
        return;
      }
      case "p": {
        let notes = 0;
        const hold = () => this.wires.shell(`r${SEP}+${f[1] ?? ""}${SEP}${++notes}`);
        const found = this.plain && this.wires.locate ? this.wires.locate(f[2] ?? "", f[3] ?? "", hold) : { fields: null, typed: "", busy: false };
        const typed = splitTyped(found.typed);
        const unpainted = found.busy ? Number(f[4]) || 0 : 0;
        this.located = found.fields && !EDITS.includes(typed[1]!) ? advance(found.fields, unpainted + Bun.stringWidth(typed[0]!)) : null;
        this.expected = f[5] === undefined ? null : String(Number(f[5]) + [...typed[0]!].length);
        this.wires.shell(`r${SEP}${f[1] ?? ""}${SEP}${typed.join(SEP)}`);
        return;
      }
      case "L":
        this.inline = false;
        this.erase("\x1b[J");
        this.idle();
        this.paused = false;
        this.wires.resume?.();
        if (f[1]) this.wires.shell(`s${SEP}${f[1]}`);
        this.watchQuiet();
        break;
      case "N":
        this.edit = null;
        if (this.left) this.drawn = false;
        this.left = false;
        this.idle();
        this.unwatch();
        break;
      case "X":
        this.erase();
        this.idle();
        this.unwatch();
        this.wires.engine(line);
        if (this.plain && !this.wires.locate) this.wires.shell(`Z${SEP}${(this.askedSeq === null ? 0 : 1) + (this.askedColor ? 2 : 0)}`);
        return;
      case "c":
        this.report(f.slice(1));
        return;
      case "t":
        this.wires.shell(`t${SEP}${this.wires.retype?.(Buffer.from(f[2] ?? "", "hex"), Number(f[1]) || 0) ? 1 : 0}`);
        return;
    }
    this.wires.engine(line);
  }

  fromEngine(line: string) {
    if (line.startsWith(`P${SEP}`)) return this.paint(line);
    if (line.startsWith(`W${SEP}`) || (line === `S${SEP}1` && this.inline)) return;
    if (line === `S${SEP}0`) this.erase();
    if (line === `S${SEP}0${SEP}1`) {
      this.shownSent = false;
      this.left = this.drawn;
    }
    if (line.startsWith(`Q${SEP}`)) this.ask(line.slice(2));
    else if (line.startsWith(`A${SEP}`) && this.accepting !== null) this.answer(line.slice(2));
    else this.wires.shell(line);
  }

  lost() {
    this.erase();
    this.idle();
    if (this.accepting !== null) this.answer(`${this.accepting}${SEP}-1${SEP}`);
    this.wires.shell(`S${SEP}0`);
  }

  private unwatch() {
    this.lookout?.();
    this.lookout = null;
    this.turns = 0;
  }

  private watchQuiet() {
    this.unwatch();
    if (!this.wanted || !this.wires.quiet) return;
    this.lookout = this.wires.delay(() => this.look(), QUIET_MS);
  }

  private look() {
    this.turns = this.wires.quiet?.() ? this.turns + 1 : 0;
    if (this.turns < QUIET_TURNS) {
      this.lookout = this.wires.delay(() => this.look(), QUIET_MS);
      return;
    }
    this.lookout = null;
    if (!this.wires.tty(this.wanted)) return;
    this.wanted = "";
    this.askedColor = this.wires.delay(() => void (this.askedColor = null), COLOR_MS);
  }

  private paint(line: string) {
    const [, point, text, frame] = line.split(SEP);
    this.inline = true;
    this.repaint?.();
    this.repaint = null;
    if (this.edit === null || `${point}${SEP}${text}` !== this.edit || !this.typing) return;
    if (this.wires.typing?.()) {
      this.repaint = this.wires.delay(() => this.paint(line), TYPING_MS);
      return;
    }
    if (!this.wires.draw?.(frame ?? "")) return;
    this.drawn = true;
    this.left = false;
    if (!this.shownSent) this.wires.shell(`S${SEP}1`);
    this.shownSent = true;
  }

  private erase(text = ERASE) {
    this.edit = null;
    this.shownSent = false;
    if (this.drawn) this.wires.draw?.(text);
    this.drawn = false;
    this.left = false;
  }

  private answer(rest: string) {
    this.wires.shell(`r${SEP}${rest}`);
    if (rest.startsWith(`${this.accepting}${SEP}`)) this.accepting = null;
  }

  private idle() {
    this.typing = false;
    this.known = null;
    this.queuedSeq = null;
    this.settle?.();
    this.settle = null;
  }

  private empty(seq: string) {
    this.wires.engine(`C${SEP}${seq}`);
  }

  private ask(seq: string) {
    if (this.wires.locate) {
      if (this.plain && this.typing && this.position) this.wires.engine(`C${SEP}${seq}${SEP}${this.position.join(SEP)}`);
      else this.empty(seq);
      return;
    }
    if (!this.plain || !this.reports || this.paused || !this.typing) return this.empty(seq);
    const place = this.askedSeq === null ? this.reckon() : null;
    if (place) {
      this.wires.engine(`C${SEP}${seq}${SEP}${place.join(SEP)}`);
      return;
    }
    this.queuedSeq = seq;
    if (this.askedSeq !== null) return;
    this.settle ??= this.wires.delay(() => {
      this.settle = null;
      const wanted = this.queuedSeq;
      this.queuedSeq = null;
      if (wanted === null) return;
      if (!this.wires.tty(QUERY)) return this.empty(wanted);
      this.askedSeq = wanted;
      this.askedLine = this.line;
      this.expire = this.wires.delay(() => this.report([]), REPORT_MS);
    }, SETTLE_MS);
  }

  private reckon(): string[] | null {
    if (!this.known) return null;
    const [, point, , text = "", size] = this.line.split(SEP);
    const { text: before, fields } = this.known;
    const [row, col, cols, lines, ...cell] = fields;
    const longer = text.length > before.length;
    const [short, long] = longer ? [before, text] : [text, before];
    const change = long.slice(short.length);
    if (size !== `${cols} ${lines}` || Number(point) !== [...text].length || !long.startsWith(short) || !/^[ -~]*$/.test(change)) return null;
    const next = Number(col) + (longer ? change.length : -change.length);
    return next >= 1 && next < Number(cols) ? [row!, String(next), cols!, lines!, ...cell] : null;
  }

  private report(fields: string[]) {
    const seq = this.askedSeq;
    if (seq === null) return;
    this.askedSeq = null;
    this.expire?.();
    this.expire = null;
    const retry = fields[0] === "again" && !this.retried;
    this.retried = retry;
    if (retry) this.queuedSeq ??= seq;
    else if (fields.length < 2) {
      if (fields.length === 0) this.paused = true;
      if (fields[0] === "end") this.reports = false;
      this.empty(seq);
    } else {
      const [, point, , text = ""] = this.line.split(SEP);
      if (this.line === this.askedLine && Number(point) === [...text].length) this.known = { text, fields };
      this.wires.engine(`C${SEP}${seq}${SEP}${fields.join(SEP)}`);
    }
    if (this.queuedSeq !== null) this.ask(this.queuedSeq);
  }
}

function stopped(dir: string): boolean {
  try {
    accessSync(join(dir, "stopped"));
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EACCES";
  }
}

export function launcher(sock: string, env: Record<string, string | undefined>, spawn: (command: string[]) => void, open = (root: string) => spawn([join(root, "bin/figxit-engine"), "start"])) {
  let at = 0;
  let wait = RETRY_MS;
  return {
    launch(now = Date.now()) {
      if (now < at || Buffer.byteLength(sock) > SOCKET_PATH_MAX || stopped(dirname(sock))) return;
      at = now + wait;
      wait = Math.min(wait * 2, LAUNCH_MS);
      const home = env.FIGXIT_HOME;
      if (env.FIGXIT_ROOT) open(env.FIGXIT_ROOT);
      else if (!env.FIGXIT_AUTOSTART) return;
      else if (env.FIGXIT_ENGINE) spawn(["sh", "-c", `${env.FIGXIT_ENGINE} >/dev/null 2>&1 &`]);
      else if (home && existsSync(join(home, "dist/figxit"))) open(join(home, "dist/figxit"));
    },
    connected() {
      at = 0;
      wait = RETRY_MS;
    },
  };
}

function system() {
  try {
    const { symbols } = dlopen(LIBC, {
      select: { args: [FFIType.i32, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
      signal: { args: [FFIType.i32, FFIType.u64], returns: FFIType.u64 },
      tcgetpgrp: { args: [FFIType.i32], returns: FFIType.i32 },
      getpgid: { args: [FFIType.i32], returns: FFIType.i32 },
    });
    return { ...symbols, ioctl: openIoctl() };
  } catch {
    return null;
  }
}

function terminal(owner: number, calls: ReturnType<typeof system>) {
  let out: number | null = null;
  let input: number | null = null;
  let reports = true;
  let marked: boolean | null = null;
  let size = "";
  let cell = SEP;
  const select = process.env.FIGXIT_NO_POLL ? null : calls?.select;
  const chunk = Buffer.alloc(4096);

  function owned(fd: number): boolean {
    if (!calls) return true;
    const group = calls.tcgetpgrp(fd);
    return group > 0 && group === calls.getpgid(owner);
  }

  function write(text: string): boolean {
    try {
      out ??= openSync("/dev/tty", "w");
      if (!owned(out)) return false;
      writeSync(out, text);
      return true;
    } catch {
      return false;
    }
  }

  function source(): number | null {
    try {
      input ??= openSync("/dev/tty", constants.O_RDONLY | constants.O_NONBLOCK);
    } catch {}
    return input;
  }

  function read(): string | null {
    try {
      const fd = source();
      if (fd === null) return "";
      const count = readSync(fd, chunk, 0, chunk.length, null);
      return count > 0 ? chunk.toString("latin1", 0, count) : null;
    } catch {
      return "";
    }
  }

  function waiting(ms = 0): boolean {
    const fd = source();
    if (!select || fd === null || fd >= 1024) return false;
    const set = new Uint8Array(128);
    set[fd >> 3] = 1 << (fd & 7);
    return select(fd + 1, ptr(set), null, null, ptr(Int32Array.of(Math.floor(ms / 1000), 0, Math.ceil((ms % 1000) * 1000), 0))) > 0;
  }

  function retype(keys: Buffer, until: number): boolean {
    if (!calls || keys.length > MAX_INPUT || Date.now() >= until) return false;
    const fd = source();
    return fd !== null && handBack(calls.ioctl, fd, keys);
  }

  function quiet(): boolean {
    const fd = source();
    return fd !== null && owned(fd) && !canonical(fd) && !waiting();
  }

  function locate(cols: string, lines: string, hold: () => void): Located {
    if (waiting()) return { fields: null, typed: "", busy: true };
    let raw = "";
    for (let more = read(); more; more = read()) raw += more;
    const busy = raw !== "";
    const typed = (text: string) => Buffer.from(text, "latin1").toString();
    const fresh = `${cols} ${lines}` !== size;
    if (!reports || !write(`\x1b[?2004h\x1b[5n${fresh ? CELL : ""}\x1b[6n`)) {
      reports = false;
      return { fields: null, typed: typed(raw), busy };
    }
    let reply = "";
    let tail = raw.slice(-5);
    let open = pasting(raw, false);
    let answered = false;
    let pasted = 0;
    const parse = (strict: boolean) => parseReports(reply, cols, lines, fresh ? SEP : cell, strict);
    let parsed = parse(marked !== false);
    let since = performance.now();
    let held = since;
    for (let now = since; !parsed.fields || open; now = performance.now()) {
      const late = answered || /\x1b(\[[\d;]*)?$/.test(reply.slice(-12));
      const stop = open ? held + HOLD_MS : since + (late ? REPLY_MS : LOCATE_MS);
      if (now >= stop) {
        if (!open || now - since >= PASTE_MS) break;
        hold();
        held = now;
      } else if (waiting(stop - now) || !select) {
        const more = read();
        if (more === null) break;
        const was = open;
        open = pasting(tail + more, open);
        answered ||= (tail + more).includes("\x1b[0n");
        tail = (tail + more).slice(-5);
        if (more && (was || open)) {
          pasted += more.length;
          since = performance.now();
        }
        if (!open || pasted <= PASTE_LIMIT) reply += more;
        if (!parsed.fields && !open) parsed = parse(marked !== false);
      }
    }
    parsed = parse(marked !== false);
    if (!parsed.fields && marked === null) {
      parsed = parse(false);
      if (parsed.fields) marked = false;
    }
    if (parsed.fields) {
      size = `${cols} ${lines}`;
      cell = parsed.cell;
    } else reports = false;
    if (answered) marked = true;
    return { fields: parsed.fields, typed: pasted > PASTE_LIMIT ? "" : typed(raw + parsed.typed), busy };
  }

  return { write, locate, retype, quiet, waiting, resume: () => void (reports = true) };
}

function files(dir: string, receive: (line: string) => void) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, "in");
  appendFileSync(path, "");
  const fd = openSync(path, "r+");
  const chunk = Buffer.alloc(65536);
  const decoder = new TextDecoder();
  let offset = 0;
  let pending = "";

  function put(name: string, text: string) {
    writeFileSync(join(dir, `${name}.new`), text + "\n");
    renameSync(join(dir, `${name}.new`), join(dir, name));
  }

  function pump() {
    const lines: string[] = [];
    for (;;) {
      if (fstatSync(fd).size < offset) offset = 0;
      const count = readSync(fd, chunk, 0, chunk.length, offset);
      if (count <= 0) break;
      offset += count;
      pending += decoder.decode(chunk.subarray(0, count), { stream: true });
      const end = pending.lastIndexOf("\n");
      lines.push(...pending.slice(0, end + 1).split("\n").filter(Boolean));
      pending = pending.slice(end + 1);
    }
    const last = lines.at(-1)?.split(SEP, 1)[0];
    if ((last === "p" || last === "a") && !pending && offset > ROTATE && fstatSync(fd).size === offset) {
      ftruncateSync(fd, 0);
      offset = 0;
    }
    for (const line of current(lines)) receive(line);
  }

  let timer: ReturnType<typeof setInterval> | null = null;
  let quiet = 0;
  function follow() {
    const before = offset;
    pump();
    quiet = offset === before ? quiet + 1 : 0;
    if (quiet < FOLLOW_TURNS || !timer) return;
    clearInterval(timer);
    timer = null;
  }
  function wake() {
    quiet = 0;
    pump();
    timer ??= setInterval(follow, 1);
  }

  put("state", "0");
  watch(path, wake);
  return {
    pump: wake,
    shell(line: string) {
      if (line === `S${SEP}1`) put("shown", "1");
      if (line.startsWith(`S${SEP}`)) put("state", line.slice(2));
      else if (line.startsWith(`r${SEP}`)) put("reply", line.slice(2));
      else if (line.startsWith(`s${SEP}`)) put("seen", line.slice(2));
    },
  };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function sweep(dir: string) {
  try {
    for (const name of readdirSync(dirname(dir))) {
      const pid = /^shell-(\d+)$/.exec(name)?.[1];
      if (pid && !alive(Number(pid))) rmSync(join(dirname(dir), name), { recursive: true, force: true });
    }
  } catch {}
}

export async function bridge(args: string[]) {
  const flag = args.indexOf("--dir");
  const dir = flag >= 0 ? args[flag + 1] : undefined;
  const parent = dir ? Number(args[flag + 2]) || process.ppid : process.ppid;
  let socket: Writer | null = null;
  let connecting = false;
  let retryAt = 0;
  let held: string | null = null;
  let fromEngine = "";
  const calls = system();
  for (const signal of [SIGTTIN, SIGTTOU]) calls?.signal(signal, SIG_IGN);
  const tty = terminal(dir ? 0 : parent, calls);
  const app = launcher(ENGINE_SOCK, process.env, (command) => Bun.spawn(command, { stdin: "ignore", stdout: "ignore", stderr: "ignore" }));

  function leave(clean: boolean) {
    if (dir && clean) rmSync(dir, { recursive: true, force: true });
    process.exit(0);
  }

  if (dir) sweep(dir);
  const shell = dir ? files(dir, (line) => (line === "q" ? leave(true) : core.fromShell(line))) : null;
  const core = new Bridge({
    engine(line) {
      if (socket) {
        socket.write(line + "\n");
        return true;
      }
      if (line[0] === "E" || line[0] === "L") held = line;
      connect();
      return false;
    },
    shell: shell?.shell ?? ((line) => void process.stdout.write(line + "\n")),
    tty: tty.write,
    delay(run, ms) {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
    draw: (text) => calls !== null && tty.write(text),
    typing: () => tty.waiting(),
    ...(dir ? { locate: tty.locate, resume: tty.resume } : { retype: tty.retype, quiet: tty.quiet }),
  });

  async function connect() {
    if (socket || connecting || Date.now() < retryAt) return;
    connecting = true;
    const decoder = new TextDecoder();
    try {
      const opened = await Bun.connect({
        unix: ENGINE_SOCK,
        socket: {
          data(_socket, chunk) {
            fromEngine += decoder.decode(chunk, { stream: true });
            let newline: number;
            while ((newline = fromEngine.indexOf("\n")) >= 0) {
              const line = fromEngine.slice(0, newline);
              fromEngine = fromEngine.slice(newline + 1);
              if (line) core.fromEngine(line);
            }
          },
          drain() {
            socket?.flush();
          },
          close() {
            socket = null;
            fromEngine = "";
            core.lost();
          },
          error() {},
        },
      });
      socket = writer(opened);
      app.connected();
      if (core.hello) socket.write(core.hello + "\n");
      if (core.env) socket.write(core.env + "\n");
      if (held) socket.write(held + "\n");
    } catch {
      retryAt = Date.now() + RETRY_MS;
      app.launch();
    }
    held = null;
    connecting = false;
  }

  for (const signal of ["SIGINT", "SIGQUIT", "SIGTSTP"] as const) process.on(signal, () => {});
  for (const signal of ["SIGHUP", "SIGTERM"] as const) process.on(signal, () => leave(true));
  process.stdout.on("error", () => leave(false));
  setInterval(() => {
    if (dir ? !alive(parent) : process.ppid !== parent) leave(true);
  }, WATCH_MS);

  if (shell) return shell.pump();
  const decoder = new TextDecoder();
  let fromShell = "";
  for await (const chunk of Bun.stdin.stream()) {
    fromShell += decoder.decode(chunk, { stream: true });
    let newline: number;
    while ((newline = fromShell.indexOf("\n")) >= 0) {
      const line = fromShell.slice(0, newline);
      fromShell = fromShell.slice(newline + 1);
      if (line) core.fromShell(line);
    }
  }
  leave(false);
}
