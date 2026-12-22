import { hostname } from "node:os";
import { repoRoot } from "../sources";
import { historySegments } from "../tokenize";
import { importAll, type Imported } from "./import";
import { ignoreList, storable } from "./secrets";
import { Store, type Run } from "./store";

export { parseBash, parseFish, parseZsh } from "./import";

export interface TokenStat {
  score: number;
  count: number;
  local: number;
  near: number;
  failed: number;
}

interface Tally {
  a: number;
  b: number;
  count: number;
}

interface Child {
  all: Tally;
  failed: number;
  places: Map<string, Tally> | null;
  node: Map<string, Child> | null;
}

const DAY = 86_400_000;
const HALF_LIFE = 30 * DAY;
const FLOOR = 0.05;
const MAX_DEPTH = 8;
const MAX_WORD = 200;
const MAX_INDEXED = 400;
const FLUSH_MS = 200;
const ROOT = "\0";

function failure(exit: number): boolean {
  return exit !== 0 && exit !== -1 && exit !== 130;
}

function exitWeight(exit: number): number {
  if (!failure(exit)) return 1;
  if (exit === 127) return 0;
  return 0.6;
}

function tally(): Tally {
  return { a: 0, b: 0, count: 0 };
}

function value(t: Tally, fade: number): number {
  return FLOOR * t.a + (1 - FLOOR) * fade * t.b;
}

export class History {
  private tree = new Map<string, Child>();
  private origin = Date.now();
  private queue: Run[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private store: Store | null = null;
  private ignored: ((line: string) => boolean)[] = [];
  size = 0;
  version = 0;
  recording = true;
  source: string | null = null;

  constructor(private path?: string) {}

  open(): Imported[] {
    if (!this.path) return [];
    this.store = new Store(this.path);
    this.source = this.path;
    const imported = this.store.meta("imported") === null && this.store.count() === 0 ? importAll(this.store, this.ignored) : [];
    this.store.trim();
    this.store.changedElsewhere();
    this.rebuild();
    return imported;
  }

  ignore(value: string) {
    this.ignored = ignoreList(value);
  }

  rebuild() {
    this.tree = new Map();
    this.size = 0;
    this.version++;
    this.origin = Date.now();
    if (!this.store) return;
    for (const row of this.store.rows()) this.index(row.command, row.cwd, row.root, row.ts, row.exit);
  }

  refresh() {
    if (!this.store) return;
    try {
      if (this.store.changedElsewhere()) {
        this.flush();
        this.rebuild();
      }
    } catch {}
  }

  record(run: Omit<Run, "root" | "host">) {
    if (!this.recording || !storable(run.command, this.ignored)) return;
    const full: Run = { ...run, root: run.cwd ? repoRoot(run.cwd, run.ts) : null, host: hostname() };
    this.index(full.command, full.cwd, full.root, full.ts, full.exit);
    if (!this.store) return;
    this.queue.push(full);
    this.timer ??= setTimeout(() => this.flush(), FLUSH_MS);
  }

  flush() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.store || this.queue.length === 0) return;
    const runs = this.queue;
    this.queue = [];
    try {
      this.store.insert(runs);
      this.store.changedElsewhere();
    } catch {}
  }

  close() {
    this.flush();
    this.store?.close();
    this.store = null;
  }

  add(command: string, cwd: string, ts: number, exit: number, root: string | null = cwd ? repoRoot(cwd, ts) : null) {
    this.index(command, cwd, root, ts, exit);
  }

  private index(command: string, cwd: string, root: string | null, ts: number, exit: number) {
    const weight = exitWeight(exit);
    if (weight === 0 || command.length > MAX_INDEXED) return;
    const a = weight;
    const b = weight * Math.pow(2, (ts - this.origin) / HALF_LIFE);
    const failed = failure(exit) ? 1 : 0;
    this.size++;
    this.version++;
    for (const words of historySegments(command)) {
      let level = this.tree;
      for (let depth = 0; depth < words.length && depth < MAX_DEPTH; depth++) {
        const word = words[depth]!;
        if (word.length > MAX_WORD) break;
        let child = level.get(word);
        if (!child) {
          child = { all: tally(), failed: 0, places: null, node: null };
          level.set(word, child);
        }
        child.all.a += a;
        child.all.b += b;
        child.all.count++;
        child.failed += failed;
        if (cwd) {
          child.places ??= new Map();
          bump(child.places, cwd, a, b);
          if (root) bump(child.places, ROOT + root, a, b);
        }
        if (depth + 1 < words.length && depth + 1 < MAX_DEPTH) level = child.node ??= new Map();
      }
    }
  }

  nextTokens(words: string[], cwd: string, root: string | null, now = Date.now()): Map<string, TokenStat> {
    const stats = new Map<string, TokenStat>();
    if (words.length >= MAX_DEPTH) return stats;
    let level: Map<string, Child> | null = this.tree;
    for (const word of words) {
      level = level.get(word)?.node ?? null;
      if (!level) return stats;
    }
    const fade = Math.pow(2, -(now - this.origin) / HALF_LIFE);
    const repo = root === null ? null : ROOT + root;
    for (const [token, child] of level) {
      const here = cwd ? child.places?.get(cwd) : undefined;
      const near = repo ? child.places?.get(repo) : undefined;
      const local = here ? value(here, fade) : 0;
      const score = value(child.all, fade) + (repo ? 2 * (near ? value(near, fade) : 0) + 8 * local : 10 * local);
      stats.set(token, { score, count: child.all.count, local: here?.count ?? 0, near: near?.count ?? here?.count ?? 0, failed: child.failed });
    }
    return stats;
  }
}

function bump(places: Map<string, Tally>, key: string, a: number, b: number) {
  let t = places.get(key);
  if (!t) {
    t = tally();
    places.set(key, t);
  }
  t.a += a;
  t.b += b;
  t.count++;
}
