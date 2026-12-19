import { afterEach, beforeEach, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { History, parseBash, parseFish, parseZsh } from "../src/history";
import { suggest } from "../src/suggest";

let work = "";
const saved = { atuin: process.env.FIGXIT_ATUIN_DB, files: process.env.FIGXIT_SHELL_HISTORY };
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "figxit-history-"));
  process.env.FIGXIT_ATUIN_DB = join(work, "none.db");
});
afterEach(() => {
  rmSync(work, { recursive: true, force: true });
  for (const [name, value] of [["FIGXIT_ATUIN_DB", saved.atuin], ["FIGXIT_SHELL_HISTORY", saved.files]] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

test("zsh history keeps times, joins multi-line commands and reads non-ASCII text", () => {
  const bytes = Buffer.concat([
    Buffer.from(": 1700000000:0;git status\n: 1700000060:3;for f in *; do\\\n  echo $f\\\ndone\nls\n"),
    Buffer.from([0x65, 0x63, 0x68, 0x6f, 0x20, 0xc3, 0x83, 0xa9 ^ 0x20, 0x0a]),
  ]);
  expect(parseZsh(bytes)).toEqual([
    { command: "git status", ts: 1_700_000_000_000 },
    { command: "for f in *; do\n  echo $f\ndone", ts: 1_700_000_060_000 },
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

test("without atuin, command names come from the shell's history file, and new lines are read as they are added", async () => {
  const file = join(work, ".zsh_history");
  writeFileSync(file, ": 1700000000:0;git status\n: 1700000010:0;git push\n");
  process.env.FIGXIT_SHELL_HISTORY = file;
  const history = new History();
  history.refresh(0);
  expect(history.source).toBe(file);
  const first = await suggest("g", 1, work, history, Date.now());
  expect(first.now?.items.map((item) => item.label)).toContain("git");
  appendFileSync(file, ": 1700000020:0;terraform plan\n: 1700000030:0;terraform apply\n");
  history.refresh(0);
  expect(history.entries.length).toBe(4);
  const next = await suggest("terr", 4, work, history, Date.now());
  expect(next.now?.items.map((item) => item.label)).toContain("terraform");
});
