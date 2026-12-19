import { Database } from "bun:sqlite";
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { atuinDb, shellHistoryPaths } from "../paths";
import { storable } from "./secrets";
import type { Run, Store } from "./store";

export interface Typed {
  command: string;
  ts: number;
  duration?: number;
}

const TAIL_BYTES = 16 << 20;

function unmetafy(bytes: Uint8Array): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < bytes.length; i++) out.push(bytes[i] === 0x83 && i + 1 < bytes.length ? bytes[++i]! ^ 0x20 : bytes[i]!);
  return Uint8Array.from(out);
}

export function parseZsh(bytes: Uint8Array): Typed[] {
  const found: Typed[] = [];
  let pending: string[] = [];
  let ts = 0;
  let duration = -1;
  for (const line of new TextDecoder().decode(unmetafy(bytes)).split("\n")) {
    if (pending.length === 0) {
      const extended = /^: (\d+):(\d+);(.*)$/.exec(line);
      ts = extended ? Number(extended[1]) * 1000 : 0;
      duration = extended ? Number(extended[2]) * 1000 : -1;
      pending = [extended ? extended[3]! : line];
    } else pending.push(line);
    if (pending.at(-1)!.endsWith("\\")) {
      pending[pending.length - 1] = pending.at(-1)!.slice(0, -1);
      continue;
    }
    const command = pending.join("\n").trim();
    if (command) found.push(duration >= 0 ? { command, ts, duration } : { command, ts });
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

function tail(path: string, size: number): Uint8Array {
  const start = Math.max(0, size - TAIL_BYTES);
  const bytes = new Uint8Array(size - start);
  const fd = openSync(path, "r");
  try {
    readSync(fd, bytes, 0, bytes.length, start);
  } finally {
    closeSync(fd);
  }
  return start === 0 ? bytes : bytes.subarray(bytes.indexOf(0x0a) + 1);
}

export function shellOf(path: string): string {
  if (path.endsWith("fish_history")) return "fish";
  return /zsh|histfile/.test(path) ? "zsh" : "bash";
}

export function readShellHistory(path: string): Typed[] {
  const stat = statSync(path);
  const bytes = tail(path, stat.size);
  const shell = shellOf(path);
  const typed = shell === "fish" ? parseFish(new TextDecoder().decode(bytes)) : shell === "zsh" ? parseZsh(bytes) : parseBash(new TextDecoder().decode(bytes));
  return typed.map((entry, at) => ({ ...entry, ts: entry.ts || Math.floor(stat.mtimeMs) - (typed.length - at) * 1000 }));
}

export function rootFinder(): (cwd: string) => string | null {
  const known = new Map<string, string | null>();
  const top = dirname(homedir());
  const find = (dir: string): string | null => {
    if (dir === "" || !dir.startsWith("/")) return null;
    const hit = known.get(dir);
    if (hit !== undefined) return hit;
    let root: string | null = null;
    if (existsSync(join(dir, ".git"))) root = dir;
    else if (dir !== top && dirname(dir) !== dir) root = find(dirname(dir));
    known.set(dir, root);
    return root;
  };
  return find;
}

interface AtuinRow {
  command: string;
  cwd: string;
  ms: number;
  exit: number;
  duration: number;
  session: string;
  hostname: string;
}

export interface Imported {
  source: string;
  read: number;
  added: number;
}

export function importAtuin(store: Store, path: string, ignored: ((line: string) => boolean)[]): Imported {
  const db = new Database(path, { readonly: true });
  const root = rootFinder();
  let read = 0;
  const runs: Run[] = [];
  try {
    const rows = db
      .query(
        "select command, cwd, timestamp / 1000000 as ms, exit, duration, session, hostname from history where deleted_at is null order by timestamp",
      )
      .all() as AtuinRow[];
    for (const row of rows) {
      read++;
      const command = row.command.trimEnd();
      if (!storable(command, ignored)) continue;
      const cwd = row.cwd === "unknown" ? "" : row.cwd;
      runs.push({
        command,
        cwd,
        root: root(cwd),
        exit: row.exit,
        ts: Math.floor(row.ms),
        duration: row.duration >= 0 ? Math.round(row.duration / 1e6) : -1,
        shell: "",
        session: row.session ?? "",
        host: (row.hostname ?? "").split(":")[0] ?? "",
      });
    }
  } finally {
    db.close();
  }
  return { source: path, read, added: store.insert(runs) };
}

export function importFiles(store: Store, paths: string[], ignored: ((line: string) => boolean)[]): Imported[] {
  return paths.flatMap((path) => {
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) return [];
    let typed: Typed[];
    try {
      typed = readShellHistory(path);
    } catch {
      return [];
    }
    const shell = shellOf(path);
    const runs: Run[] = typed
      .filter((entry) => storable(entry.command, ignored))
      .map((entry) => ({ command: entry.command, cwd: "", root: null, exit: -1, ts: entry.ts, duration: entry.duration ?? -1, shell, session: "", host: "" }));
    return [{ source: path, read: typed.length, added: store.insert(runs) }];
  });
}

export function importAll(store: Store, ignored: ((line: string) => boolean)[]): Imported[] {
  const atuin = atuinDb();
  let found: Imported[] = [];
  if (atuin) {
    try {
      found = [importAtuin(store, atuin, ignored)];
    } catch {}
  }
  if (found.length === 0) found = importFiles(store, shellHistoryPaths(), ignored);
  store.trim();
  store.setMeta("imported", String(Date.now()));
  return found;
}
