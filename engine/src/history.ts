import { Database } from "bun:sqlite";
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { atuinDb, shellHistoryPaths } from "./paths";
import { historySegments } from "./tokenize";

export interface Entry {
  words: string[];
  cwd: string;
  ts: number;
  weight: number;
}

export interface TokenStat {
  score: number;
  count: number;
  local: number;
}

interface Row {
  row: number;
  id: string;
  command: string;
  cwd: string;
  ms: number;
  exit: number;
  duration: number;
}

const DAY = 86_400_000;
const MAX_COMMAND = 400;
const KEEP_ENTRIES = 50_000;
const KEEP_PER_COMMAND = 5_000;
const MAX_ENTRIES = 60_000;
const PENDING_MS = 3_600_000;
const TAIL_BYTES = 4 << 20;
const COLUMNS = "rowid as row, id, command, cwd, timestamp / 1000000 as ms, exit, duration";

export function exitWeight(exit: number): number {
  if (exit === 0 || exit === -1) return 1;
  if (exit === 127) return 0;
  return 0.6;
}

function segments(command: string, cwd: string, ts: number, exit: number): Entry[] {
  const weight = exitWeight(exit);
  if (weight === 0 || command.length > MAX_COMMAND) return [];
  return historySegments(command).map((words) => ({ words, cwd, ts, weight }));
}

export interface Typed {
  command: string;
  ts: number;
}

function unmetafy(bytes: Uint8Array): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < bytes.length; i++) out.push(bytes[i] === 0x83 && i + 1 < bytes.length ? bytes[++i]! ^ 0x20 : bytes[i]!);
  return Uint8Array.from(out);
}

export function parseZsh(bytes: Uint8Array): Typed[] {
  const found: Typed[] = [];
  let pending: string[] = [];
  let ts = 0;
  for (const line of new TextDecoder().decode(unmetafy(bytes)).split("\n")) {
    if (pending.length === 0) {
      const extended = /^: (\d+):\d+;(.*)$/.exec(line);
      ts = extended ? Number(extended[1]) * 1000 : 0;
      pending = [extended ? extended[2]! : line];
    } else pending.push(line);
    if (pending.at(-1)!.endsWith("\\")) {
      pending[pending.length - 1] = pending.at(-1)!.slice(0, -1);
      continue;
    }
    const command = pending.join("\n").trim();
    if (command) found.push({ command, ts });
    pending = [];
  }
  return found;
}

export function parseBash(text: string): Typed[] {
  const found: Typed[] = [];
  let ts = 0;
  for (const line of text.split("\n")) {
    const stamp = /^#(\d{9,})$/.exec(line);
    if (stamp) ts = Number(stamp[1]) * 1000;
    else if (line.trim()) {
      found.push({ command: line.trim(), ts });
      ts = 0;
    }
  }
  return found;
}

export function parseFish(text: string): Typed[] {
  const found: Typed[] = [];
  for (const line of text.split("\n")) {
    const command = /^- cmd: (.*)$/.exec(line);
    if (command) found.push({ command: command[1]!.replace(/\\(n|\\)/g, (_, c) => (c === "n" ? "\n" : "\\")), ts: 0 });
    const when = /^ {2}when: (\d+)$/.exec(line);
    if (when && found.length > 0) found.at(-1)!.ts = Number(when[1]) * 1000;
  }
  return found;
}

function slice(path: string, from: number, size: number): Uint8Array {
  const start = Math.max(from, size - TAIL_BYTES);
  const bytes = new Uint8Array(size - start);
  const fd = openSync(path, "r");
  try {
    readSync(fd, bytes, 0, bytes.length, start);
  } finally {
    closeSync(fd);
  }
  return start === from ? bytes : bytes.subarray(bytes.indexOf(0x0a) + 1);
}

export function readShellHistory(path: string, size: number, mtime: number, from = 0): Typed[] {
  const bytes = slice(path, from, size);
  const typed = path.endsWith("fish_history") ? parseFish(new TextDecoder().decode(bytes)) : /zsh|histfile/.test(path) ? parseZsh(bytes) : parseBash(new TextDecoder().decode(bytes));
  return typed.map((entry, at) => ({ command: entry.command, ts: entry.ts || mtime - (typed.length - at) * 1000 }));
}

function running(row: Row, now: number): boolean {
  return row.exit === -1 && row.duration === -1 && row.cwd !== "unknown" && now - row.ms < PENDING_MS;
}

export class History {
  entries: Entry[] = [];
  private byCommand = new Map<string, Entry[]>();
  private pending: number[] = [];
  private last = 0;
  private top: string | null = null;
  private live = 0;
  private lastRefresh = 0;
  private db: Database | null = null;
  private inode = 0;
  private files = new Map<string, { ino: number; size: number }>();
  source: string | null = null;

  constructor(private path?: string) {}

  add(command: string, cwd: string, ts: number, exit: number) {
    for (const entry of segments(command, cwd, ts, exit)) this.push(entry);
  }

  private push(entry: Entry) {
    this.entries.push(entry);
    const list = this.byCommand.get(entry.words[0]!);
    if (list) list.push(entry);
    else this.byCommand.set(entry.words[0]!, [entry]);
  }

  refresh(minInterval = 2000, now = Date.now()) {
    const throttled = now - this.lastRefresh < minInterval;
    if (throttled && (!this.db || this.pending.length === 0)) return;
    try {
      if (throttled) return this.db!.transaction(() => this.settle(now))();
      this.lastRefresh = now;
      const path = this.path ?? atuinDb();
      const inode = path ? statSync(path, { throwIfNoEntry: false })?.ino : undefined;
      if (!path || inode === undefined) {
        this.close();
        return this.path === undefined ? this.fromFiles() : this.clear();
      }
      this.files.clear();
      if (!this.db || path !== this.source || inode !== this.inode) {
        this.close();
        this.db = new Database(path, { readonly: true });
        this.source = path;
        this.inode = inode;
        this.db.transaction(() => this.rebuild(now))();
        return;
      }
      this.db.transaction(() => this.read(now))();
    } catch {
      this.close();
    }
  }

  private read(now: number) {
    const db = this.db!;
    const top = db.query("select id from history where rowid = ?").get(this.last) as { id: string } | null;
    const rows = db.query(`select ${COLUMNS} from history where deleted_at is null and rowid > ? order by rowid`).all(this.last) as Row[];
    const { live } = db.query("select count(*) as live from history where deleted_at is null").get() as { live: number };
    if ((top?.id ?? null) !== this.top || live !== this.live + rows.length) return this.rebuild(now);
    this.settle(now);
    for (const row of rows) {
      this.take(row, now);
      if (this.entries.length > MAX_ENTRIES) return this.rebuild(now);
    }
    const newest = rows.at(-1);
    if (newest) {
      this.last = newest.row;
      this.top = newest.id;
    }
    this.live = live;
  }

  private settle(now: number) {
    const query = this.db!.query(`select ${COLUMNS} from history where rowid = ? and deleted_at is null`);
    const settling = this.pending.map((row) => query.get(row) as Row | null);
    this.pending = [];
    for (const row of settling) if (row) this.take(row, now);
  }

  private take(row: Row, now: number) {
    if (running(row, now)) this.pending.push(row.row);
    else this.add(row.command, row.cwd, row.ms, row.exit);
  }

  private rebuild(now: number) {
    const db = this.db!;
    const newest = db.query("select rowid as row, id from history order by rowid desc limit 1").get() as { row: number; id: string } | null;
    const { live } = db.query("select count(*) as live from history where deleted_at is null").get() as { live: number };
    const kept: Entry[] = [];
    const counts = new Map<string, number>();
    this.pending = [];
    const scan = db.prepare(`select ${COLUMNS} from history where deleted_at is null order by timestamp desc`);
    try {
      for (const row of scan.iterate() as IterableIterator<Row>) {
        if (running(row, now)) {
          this.pending.push(row.row);
          continue;
        }
        for (const entry of segments(row.command, row.cwd, row.ms, row.exit)) {
          const count = counts.get(entry.words[0]!) ?? 0;
          if (count === KEEP_PER_COMMAND) continue;
          counts.set(entry.words[0]!, count + 1);
          kept.push(entry);
        }
        if (kept.length >= KEEP_ENTRIES) break;
      }
    } finally {
      scan.finalize();
    }
    this.clear();
    for (const entry of kept.slice(0, KEEP_ENTRIES).reverse()) this.push(entry);
    this.last = newest?.row ?? 0;
    this.top = newest?.id ?? null;
    this.live = live;
  }

  private fromFiles() {
    const found = shellHistoryPaths()
      .map((path) => ({ path, stat: statSync(path, { throwIfNoEntry: false }) }))
      .filter((file) => file.stat?.isFile());
    this.source = found.map(({ path }) => path).join(", ") || null;
    const appended = found.length === this.files.size && found.every(({ path, stat }) => {
      const known = this.files.get(path);
      return known !== undefined && known.ino === stat!.ino && known.size <= stat!.size;
    });
    const typed: Typed[] = [];
    for (const { path, stat } of found) {
      const from = appended ? this.files.get(path)!.size : 0;
      if (from === stat!.size) continue;
      try {
        typed.push(...readShellHistory(path, stat!.size, stat!.mtimeMs, from));
      } catch {}
    }
    if (!appended) this.clear();
    this.files = new Map(found.map(({ path, stat }) => [path, { ino: stat!.ino, size: stat!.size }]));
    typed.sort((a, b) => a.ts - b.ts);
    for (const entry of typed.slice(-KEEP_ENTRIES)) this.add(entry.command, "", entry.ts, 0);
    if (this.entries.length > MAX_ENTRIES) {
      const kept = this.entries.slice(-KEEP_ENTRIES);
      this.clear();
      for (const entry of kept) this.push(entry);
    }
  }

  private clear() {
    this.entries = [];
    this.byCommand = new Map();
  }

  private close() {
    this.db?.close();
    this.db = null;
    this.source = null;
  }

  nextTokens(words: string[], cwd: string, root: string | null, now = Date.now()): Map<string, TokenStat> {
    const stats = new Map<string, TokenStat>();
    const depth = words.length;
    const pool = depth === 0 ? this.entries : (this.byCommand.get(words[0]!) ?? []);
    outer: for (const entry of pool) {
      if (entry.words.length <= depth) continue;
      for (let i = 1; i < depth; i++) {
        if (entry.words[i] !== words[i]) continue outer;
      }
      const token = entry.words[depth]!;
      const local = entry.cwd === cwd;
      const place = local ? 6 : root && entry.cwd.startsWith(root) ? 3 : 1;
      const recency = 0.2 + 0.8 * Math.pow(2, -(now - entry.ts) / (45 * DAY));
      const stat = stats.get(token);
      const score = place * recency * entry.weight;
      if (stat) {
        stat.score += score;
        stat.count++;
        if (local) stat.local++;
      } else {
        stats.set(token, { score, count: 1, local: local ? 1 : 0 });
      }
    }
    return stats;
  }
}
