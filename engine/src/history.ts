import { Database } from "bun:sqlite";
import { statSync } from "node:fs";
import { atuinDb } from "./paths";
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
      // Atuin stores the exit code just after the command's prompt, so a row still running then is checked again at the next prompt, however soon it comes.
      if (throttled) return this.db!.transaction(() => this.settle(now))();
      this.lastRefresh = now;
      const path = this.path ?? atuinDb();
      const inode = path ? statSync(path, { throwIfNoEntry: false })?.ino : undefined;
      if (!path || inode === undefined) {
        this.close();
        this.clear();
        return;
      }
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
    for (const row of db.query(`select ${COLUMNS} from history where deleted_at is null order by timestamp desc`).iterate() as IterableIterator<Row>) {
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
    this.clear();
    for (const entry of kept.slice(0, KEEP_ENTRIES).reverse()) this.push(entry);
    this.last = newest?.row ?? 0;
    this.top = newest?.id ?? null;
    this.live = live;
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
