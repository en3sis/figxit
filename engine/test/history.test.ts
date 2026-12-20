import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { History, parseBash, parseFish, parseZsh } from "../src/history/index";
import { storable } from "../src/history/secrets";
import { Store } from "../src/history/store";
import { pinnedEnv } from "./env";

const DAY = 86_400_000;
let work = "";
const saved = { atuin: process.env.FIGXIT_ATUIN_DB, files: process.env.FIGXIT_SHELL_HISTORY };
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "figxit-history-"));
  process.env.FIGXIT_ATUIN_DB = join(work, "none.db");
  process.env.FIGXIT_SHELL_HISTORY = join(work, "none_history");
});
afterEach(() => {
  rmSync(work, { recursive: true, force: true });
  for (const [name, value] of [["FIGXIT_ATUIN_DB", saved.atuin], ["FIGXIT_SHELL_HISTORY", saved.files]] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

function ranked(history: History, words: string[], cwd = "/p", root: string | null = null, now = Date.now()): string[] {
  return [...history.nextTokens(words, cwd, root, now)].sort((a, b) => b[1].score - a[1].score).map(([token]) => token);
}

function run(command: string, cwd = "/p", exit = 0, ts = Date.now()) {
  return { command, cwd, exit, ts, duration: 5, shell: "zsh", session: "42" };
}

test("zsh history keeps times, joins multi-line commands and reads non-ASCII text", () => {
  const bytes = Buffer.concat([
    Buffer.from(": 1700000000:0;git status\n: 1700000060:3;for f in *; do\\\n  echo $f\\\ndone\nls\n"),
    Buffer.from([0x65, 0x63, 0x68, 0x6f, 0x20, 0xc3, 0x83, 0xa9 ^ 0x20, 0x0a]),
  ]);
  expect(parseZsh(bytes)).toEqual([
    { command: "git status", ts: 1_700_000_000_000, duration: 0 },
    { command: "for f in *; do\n  echo $f\ndone", ts: 1_700_000_060_000, duration: 3000 },
    { command: "ls", ts: 0 },
    { command: "echo é", ts: 0 },
  ]);
});

test("bash history reads the time lines, and fish history reads its escapes", () => {
  expect(parseBash("#1700000000\nmake test\nls -la\n")).toEqual([{ command: "make test", ts: 1_700_000_000_000 }, { command: "ls -la", ts: 0 }]);
  expect(parseFish("- cmd: echo a\\nb\n  when: 1700000000\n- cmd: cd ~/src\n  when: 1700000100\n  paths:\n    - ~/src\n")).toEqual([
    { command: "echo a\nb", ts: 1_700_000_000_000 },
    { command: "cd ~/src", ts: 1_700_000_100_000 },
  ]);
});

test("lines with a leading space, a secret or an ignored pattern are never stored", () => {
  const ignored = [(line: string) => line.startsWith("vault ")];
  for (const line of [
    " git push",
    "export GITHUB_TOKEN=abc123",
    "AWS_SECRET_ACCESS_KEY=xyz aws s3 ls",
    "set -gx OPENAI_API_KEY abc",
    "curl -H 'Authorization: Bearer abc' https://api.example.com",
    "curl -u alice:hunter2 https://example.com",
    "mysql -u root -phunter2 shop",
    "sshpass -p hunter2 ssh box",
    "deploy --password=hunter2",
    "tool --token abc",
    "git clone https://alice:hunter2@example.com/repo.git",
    "echo ghp_abcdefghijklmnopqrstuvwxyz0123",
    "vault read secret/x",
  ]) {
    expect([line, storable(line, ignored)]).toEqual([line, false]);
  }
  for (const line of ["mkdir -p build", "ssh -p 2222 box", "docker run -p 8080:80 web", "git checkout 3f2a9c1d8e7b6a5f4e3d2c1b0a9f8e7d6c5b4a39", "mysql -p shop", "echo $TOKEN"]) {
    expect([line, storable(line, ignored)]).toEqual([line, true]);
  }
});

test("the host used most with ssh and the context used most with kubectl rank first", () => {
  const history = new History();
  const now = Date.now();
  for (let i = 0; i < 6; i++) history.add("ssh web-1", "/elsewhere", now - i * DAY, 0, null);
  for (let i = 0; i < 2; i++) history.add("ssh db-1", "/elsewhere", now - i * DAY, 0, null);
  history.add("kubectl config use-context staging", "/elsewhere", now, 0, null);
  for (let i = 0; i < 4; i++) history.add("kubectl config use-context prod", "/elsewhere", now - i * DAY, 0, null);
  expect(ranked(history, ["ssh"], "/home")).toEqual(["web-1", "db-1"]);
  expect(ranked(history, ["kubectl", "config", "use-context"], "/home")).toEqual(["prod", "staging"]);
});

test("a command used in this folder, then one used in this repository, ranks above one used more often elsewhere, and recent runs count more", () => {
  const history = new History();
  const now = Date.now();
  for (let i = 0; i < 2; i++) history.add("make lint", "/other", now - i * DAY, 0, "/other");
  history.add("make test", "/repo/web", now - DAY, 0, "/repo");
  history.add("make build", "/repo/api", now - DAY, 0, "/repo");
  expect(ranked(history, ["make"], "/repo/web", "/repo")).toEqual(["test", "build", "lint"]);
  expect(history.nextTokens(["make"], "/repo/web", "/repo").get("build")).toMatchObject({ count: 1, local: 0, near: 1 });
  const fresh = new History();
  for (let i = 0; i < 3; i++) fresh.add("git stash", "/p", now - 200 * DAY - i, 0, null);
  fresh.add("git switch", "/p", now - DAY, 0, null);
  expect(ranked(fresh, ["git"], "/q")[0]).toBe("switch");
});

test("a command that was not found never ranks, and one that failed ranks below one that worked", () => {
  const history = new History();
  const now = Date.now();
  history.add("gti status", "/p", now, 127, null);
  history.add("npm run tset", "/p", now, 1, null);
  history.add("npm run test", "/p", now, 0, null);
  expect(ranked(history, [])).toEqual(["npm"]);
  expect(ranked(history, ["npm", "run"])).toEqual(["test", "tset"]);
  expect(history.nextTokens(["npm", "run"], "/p", null).get("tset")?.failed).toBe(1);
});

test("commands are saved to a private file and are ranked again after a restart", () => {
  const path = join(work, "state/history.db");
  const first = new History(path);
  first.open();
  first.record(run("terraform plan"));
  first.record(run(" terraform destroy"));
  first.close();
  expect(statSync(path).mode & 0o777).toBe(0o600);
  const second = new History(path);
  second.open();
  expect(ranked(second, ["terraform"])).toEqual(["plan"]);
  second.close();
});

test("the first start imports atuin's history once, without changing atuin's file", () => {
  const atuin = join(work, "atuin.db");
  const db = new Database(atuin, { create: true });
  db.run("create table history (id text, timestamp integer, duration integer, exit integer, command text, cwd text, session text, hostname text, deleted_at integer)");
  const add = db.prepare("insert into history values (?, ?, ?, ?, ?, ?, 's', 'box:me', ?)");
  add.run("1", (Date.now() - DAY) * 1e6, 2e9, 0, "helm upgrade web", "/srv", null);
  add.run("2", (Date.now() - DAY) * 1e6 + 1, 1e9, 0, "helm rollback web", "/srv", Date.now());
  add.run("3", (Date.now() - DAY) * 1e6 + 2, 1e9, 0, "export API_TOKEN=abc", "/srv", null);
  db.close();
  const before = statSync(atuin).mtimeMs;
  process.env.FIGXIT_ATUIN_DB = atuin;
  const path = join(work, "history.db");
  const history = new History(path);
  expect(history.open().map((found) => found.added)).toEqual([1]);
  expect(ranked(history, ["helm"])).toEqual(["upgrade"]);
  history.close();
  const again = new History(path);
  expect(again.open()).toEqual([]);
  again.close();
  expect(statSync(atuin).mtimeMs).toBe(before);
});

test("without atuin, the first start imports the shell history files", () => {
  const file = join(work, ".zsh_history");
  writeFileSync(file, ": 1700000000:0;cargo build\n: 1700000010:0;cargo test\n: 1700000020:0;export NPM_TOKEN=abc\n");
  process.env.FIGXIT_SHELL_HISTORY = file;
  const history = new History(join(work, "history.db"));
  expect(history.open()).toEqual([{ source: file, read: 3, added: 2 }]);
  expect(ranked(history, ["cargo"]).sort()).toEqual(["build", "test"]);
  history.close();
});

test("a command forgotten from another process stops being suggested at the next prompt", () => {
  const path = join(work, "history.db");
  const engine = new History(path);
  engine.open();
  engine.record(run("psql postgres://db/shop"));
  engine.record(run("psql postgres://db/blog"));
  engine.flush();
  const cli = new Store(path);
  expect(cli.forget((line) => line.includes("shop"))).toBe(1);
  cli.close();
  engine.refresh();
  expect(ranked(engine, ["psql"])).toEqual(["postgres://db/blog"]);
  engine.close();
});

test("a query over 100,000 commands takes under 2 ms", () => {
  const history = new History();
  const now = Date.now();
  for (let i = 0; i < 100_000; i++) history.add(`tool${i % 3000} sub${i % 40} arg${i % 9000}`, `/d${i % 2000}`, now - i * 60_000, 0, `/r${i % 300}`);
  history.nextTokens([], "/d1", "/r1", now);
  const start = performance.now();
  for (let i = 0; i < 50; i++) history.nextTokens([], `/d${i}`, `/r${i}`, now);
  expect((performance.now() - start) / 50).toBeLessThan(2);
});

test("recording off keeps what is stored but adds nothing", () => {
  mkdirSync(join(work, "s"));
  const history = new History(join(work, "s/history.db"));
  history.open();
  history.record(run("pnpm dev"));
  history.recording = false;
  history.record(run("pnpm build"));
  expect(ranked(history, ["pnpm"])).toEqual(["dev"]);
  history.close();
});

test("figxit history lists, searches and forgets stored commands, and clear asks first", () => {
  const path = join(work, "state/history.db");
  const history = new History(path);
  history.open();
  history.record(run("docker compose up", "/p", 0, Date.now() - 2000));
  history.record(run("docker ps", "/p", 0, Date.now() - 1000));
  history.record(run("make deploy", "/p", 2));
  history.close();
  const cli = (...args: string[]) => {
    const result = Bun.spawnSync([process.execPath, join(import.meta.dir, "../src/main.ts"), "history", ...args], {
      env: { ...process.env, FIGXIT_HISTORY_DB: path, FIGXIT_CONFIG: join(work, "config") },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
  };
  expect(cli("list").out.split("\n").filter(Boolean).map((line) => line.slice(18))).toEqual(["  0  docker compose up", "  0  docker ps", "  2  make deploy"]);
  expect(cli("search", "docker").out).not.toContain("make deploy");
  expect(cli("forget", "docker *").out).toBe("✓ Forgot 2 commands\n");
  expect(cli("clear").code).toBe(2);
  expect(cli("list").out).toContain("make deploy");
  expect(cli("clear", "--yes").out).toBe("✓ Deleted 1 command\n");
  expect(cli("forget").code).toBe(2);
});

test("a command run in a shell is saved with its folder, exit status and duration, and one with a leading space is not", async () => {
  const dir = mkdtempSync("/tmp/fxh");
  try {
    const env = { ...pinnedEnv(dir), FIGXIT_SOCK: join(dir, "e.sock"), FIGXIT_HELPER_SOCK: join(dir, "h.sock"), FIGXIT_UI: "inline" };
    const daemon = Bun.spawn([process.execPath, join(import.meta.dir, "../src/main.ts"), "daemon"], { env, stdout: "ignore", stderr: "ignore" });
    let shell: Awaited<ReturnType<typeof Bun.connect>> | undefined;
    for (const stop = Date.now() + 15000; !shell && Date.now() < stop; await Bun.sleep(50)) {
      shell = await Bun.connect({ unix: join(dir, "e.sock"), socket: { data() {} } }).catch(() => undefined);
    }
    const say = async (...fields: string[]) => {
      shell!.write(fields.join("\x1f") + "\n");
      await Bun.sleep(60);
    };
    await say("H", "4242", "", "", process.env.PATH ?? "", "");
    await say("L");
    await say("G", "zsh", "/srv/app", "make\x1edeploy");
    await say("D", "2");
    await say("G", "zsh", "/srv/app", " make secret");
    await say("D", "0");
    await say("T");
    await daemon.exited;
    const store = new Store(join(dir, "history.db"));
    const rows = store.newest(10);
    store.close();
    expect(rows.map(({ command, cwd, exit, shell, session }) => ({ command, cwd, exit, shell, session }))).toEqual([
      { command: "make\ndeploy", cwd: "/srv/app", exit: 2, shell: "zsh", session: "4242" },
    ]);
    expect(rows[0]!.duration).toBeGreaterThanOrEqual(40);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("past the row limit the oldest commands are deleted", () => {
  const store = new Store(join(work, "history.db"));
  store.insert(["ls", "pwd", "whoami"].map((command, at) => ({ ...run(command, "/p", 0, 1000 + at), root: null, host: "" })));
  expect(store.trim(2)).toBe(1);
  expect(store.newest(5).map((row) => row.command)).toEqual(["pwd", "whoami"]);
  store.close();
});
