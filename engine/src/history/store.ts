import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync, statSync } from "node:fs";
import { dirname } from "node:path";

export interface Run {
  command: string;
  cwd: string;
  root: string | null;
  exit: number;
  ts: number;
  duration: number;
  shell: string;
  session: string;
  host: string;
}

export interface Row extends Run {
  id: number;
}

export interface Group {
  command: string;
  runs: number;
  failed: number;
  last: number;
  cwd: string;
  duration: number | null;
}

export interface Detail {
  folders: { cwd: string; runs: number }[];
  recent: { ts: number; exit: number; duration: number }[];
}

const KEEP_ROWS = 200_000;

const SCHEMA = `
create table if not exists commands (
  id integer primary key,
  command text not null,
  cwd text not null default '',
  root text,
  exit integer not null default -1,
  ts integer not null,
  duration integer not null default -1,
  shell text not null default '',
  session text not null default '',
  host text not null default ''
);
create unique index if not exists commands_at on commands(ts, command);
create table if not exists meta (key text primary key, value text not null);
`;

const COLUMNS = "id, command, cwd, root, exit, ts, duration, shell, session, host";

export class Store {
  readonly db: Database;
  private version = 0;

  constructor(readonly path: string) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new Database(path, { create: true });
    chmodSync(path, 0o600);
    this.db.run("pragma journal_mode = wal");
    this.db.run("pragma synchronous = normal");
    this.db.run("pragma busy_timeout = 2000");
    this.db.exec(SCHEMA);
    for (const suffix of ["-wal", "-shm"]) {
      try {
        chmodSync(path + suffix, 0o600);
      } catch {}
    }
    this.version = this.dataVersion();
  }

  private dataVersion(): number {
    return (this.db.query("pragma data_version").get() as { data_version: number }).data_version;
  }

  changedElsewhere(): boolean {
    const now = this.dataVersion();
    const changed = now !== this.version;
    this.version = now;
    return changed;
  }

  insert(runs: Run[]): number {
    const query = this.db.prepare(
      "insert or ignore into commands (command, cwd, root, exit, ts, duration, shell, session, host) values (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    let added = 0;
    this.db.transaction(() => {
      for (const run of runs) {
        added += query.run(run.command, run.cwd, run.root, run.exit, run.ts, run.duration, run.shell, run.session, run.host).changes;
      }
    })();
    query.finalize();
    return added;
  }

  trim(keep = KEEP_ROWS): number {
    const count = this.count();
    if (count <= keep) return 0;
    return this.db.run("delete from commands where id in (select id from commands order by ts asc, id asc limit ?)", [count - keep]).changes;
  }

  count(): number {
    return (this.db.query("select count(*) as count from commands").get() as { count: number }).count;
  }

  rows(): IterableIterator<Row> {
    return this.db.query(`select ${COLUMNS} from commands order by ts asc, id asc`).iterate() as IterableIterator<Row>;
  }

  groups(cwd?: string): Group[] {
    return this.db
      .query(
        `select command, count(*) as runs, sum(exit not in (-1, 0, 130)) as failed, max(ts) as last, cwd, avg(case when duration >= 0 then duration end) as duration
         from commands where ?1 is null or cwd = ?1 group by command order by last desc`,
      )
      .all(cwd ?? null) as Group[];
  }

  detail(command: string): Detail {
    return {
      folders: this.db.query("select cwd, count(*) as runs from commands where command = ? and cwd != '' group by cwd order by runs desc limit 3").all(command) as Detail["folders"],
      recent: this.db.query("select ts, exit, duration from commands where command = ? order by ts desc limit 5").all(command) as Detail["recent"],
    };
  }

  forget(test: (line: string) => boolean): number {
    const ids = (this.db.query("select id, command from commands").all() as { id: number; command: string }[])
      .filter((row) => test(row.command))
      .map((row) => row.id);
    const query = this.db.prepare("delete from commands where id = ?");
    this.db.transaction(() => {
      for (const id of ids) query.run(id);
    })();
    query.finalize();
    return ids.length;
  }

  clear(): number {
    return this.db.run("delete from commands").changes;
  }

  top(column: "command" | "cwd", limit: number): { name: string; count: number }[] {
    const name = column === "command" ? "substr(command, 1, instr(command || ' ', ' ') - 1)" : "cwd";
    return this.db
      .query(`select ${name} as name, count(*) as count from commands where ${name} != '' group by name order by count desc limit ?`)
      .all(limit) as { name: string; count: number }[];
  }

  meta(key: string): string | null {
    return (this.db.query("select value from meta where key = ?").get(key) as { value: string } | null)?.value ?? null;
  }

  setMeta(key: string, value: string) {
    this.db.run("insert into meta (key, value) values (?, ?) on conflict(key) do update set value = excluded.value", [key, value]);
  }

  bytes(): number {
    return ["", "-wal"].reduce((sum, suffix) => sum + (statSync(this.path + suffix, { throwIfNoEntry: false })?.size ?? 0), 0);
  }

  close() {
    this.db.close();
  }
}
