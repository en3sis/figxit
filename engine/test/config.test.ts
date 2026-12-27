import { describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configCommand } from "../src/config-command";
import { pinnedEnv } from "./env";
import { temp } from "./temp";

describe("figxit config keys", () => {
  const work = temp(mkdtempSync("/tmp/fx"));
  const env = { ...pinnedEnv(work), FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_CONFIG: join(work, "config"), FIGXIT_SYSTEM_CONFIG: join(work, "system") };
  const run = (...args: string[]) => {
    const out = Bun.spawnSync([process.execPath, join(import.meta.dir, "../src/main.ts"), "config", ...args], { env });
    return { code: out.exitCode, out: out.stdout.toString().trim(), err: out.stderr.toString().trim() };
  };

  test("IDE-style keys are read from the file and set like any other, and an unknown key is refused", () => {
    writeFileSync(join(work, "config"), "compact = on\npopup-theme = dark\nrows = 4\n");
    const list = run("list");
    expect(list.code).toBe(0);
    expect(list.out).toMatch(/^compact +on +~\/config$/m);
    expect(list.out).toMatch(/^popup-theme +dark +~\/config$/m);
    expect(list.out).toMatch(/^editor-terminals +off +default$/m);
    expect(run("set", "editor-terminals", "on").code).toBe(0);
    expect(readFileSync(join(work, "config"), "utf8")).toContain("editor-terminals = on\n");
    expect(run("set", "popup-theme", "blue")).toMatchObject({ code: 2, err: "figxit config: popup-theme must be system, light or dark" });
    expect(run("set", "glass", "on")).toMatchObject({ code: 2, err: expect.stringContaining("figxit config: unknown key glass. Keys: ui, rows") });
  });

  test("a key written twice in the file takes the value you set", () => {
    writeFileSync(join(work, "config"), "rows = 4\nrows = 8\n");
    expect(run("get", "rows").out).toBe("8");
    expect(run("set", "rows", "12").code).toBe(0);
    expect(run("get", "rows").out).toBe("12");
  });

  test("list names a line whose value is not valid, and keeps the default", () => {
    writeFileSync(join(work, "config"), "# mine\nui = popop\n");
    const list = run("list");
    expect(list.out).toMatch(/^ui +inline +default$/m);
    expect(list.err).toBe("figxit config: ~/config: line 2: ui = popop is not valid and is ignored");
  });

  test("list keys are set by name, a key can move to another action, and two set actions can't share a key", () => {
    writeFileSync(join(work, "config"), "");
    expect(run("set", "keys-next", "tab,down")).toMatchObject({ code: 0, out: "• New shells use these keys" });
    expect(run("set", "keys-previous", "shift-tab,up").code).toBe(0);
    expect(run("set", "keys-insert", "down")).toMatchObject({ code: 2, err: "figxit config: down is already in keys-next" });
    expect(run("set", "keys-run", "ctrl-c").code).toBe(2);
    expect(run("set", "keys-next", "escape")).toMatchObject({ code: 2, err: "figxit config: keys-next must be keys separated by commas: tab, shift-tab, enter, up, down, left, right, or ctrl- and a letter other than c, i, m, q, s, x, z" });
    expect(run("list").out).toMatch(/^keys-insert +tab +default$/m);
    const init = Bun.spawnSync([process.execPath, join(import.meta.dir, "../src/main.ts"), "init", "zsh"], { env }).stdout.toString();
    expect(init).toContain("typeset -gA _figxit_keys=($'\\t' figxit-down $'\\e[B' figxit-down $'\\eOB' figxit-down $'\\e[Z' figxit-up $'\\e[A' figxit-up $'\\eOA' figxit-up $'\\r' figxit-enter $'\\e' figxit-esc $'\\e\\e' figxit-esc-esc $'\\x0f' figxit-update)\n");
  });

  test("files-first takes command names separated by commas", () => {
    writeFileSync(join(work, "config"), "");
    expect(run("set", "files-first", "exa, black").code).toBe(0);
    expect(readFileSync(join(work, "config"), "utf8")).toBe("files-first = exa, black\n");
    expect(run("set", "folders-first", "rm; ls")).toMatchObject({ code: 2, err: "figxit config: folders-first must be command names separated by commas" });
  });

  test("a missing key or value is a usage error", () => {
    expect(run("get").code).toBe(2);
    expect(run("set", "ui").code).toBe(2);
    expect(run("frob").code).toBe(2);
  });

  test("enter set in Figxit Settings is named as such", () => {
    writeFileSync(join(work, "config"), "");
    writeFileSync(join(work, "enter-inserts"), "");
    expect(run("list").out).toMatch(/^enter +insert +Figxit Settings$/m);
  });

  test("setting enter writes it to the config and drops the flag the old Settings window wrote", () => {
    writeFileSync(join(work, "config"), "");
    writeFileSync(join(work, "enter-inserts"), "");
    expect(run("set", "enter", "run").code).toBe(0);
    expect(existsSync(join(work, "enter-inserts"))).toBe(false);
    expect(run("list").out).toMatch(/^enter +run +~\/config$/m);
  });
});

test("setting Nerd icons with no Nerd Font saves it and says how to get the font", () => {
  const work = temp(mkdtempSync("/tmp/fx"));
  const before = process.env.FIGXIT_CONFIG;
  process.env.FIGXIT_CONFIG = join(work, "config");
  const logs: string[] = [];
  const spy = spyOn(console, "log").mockImplementation((line: string) => void logs.push(line));
  try {
    expect(configCommand(["set", "icons", "nerd"], () => false)).toBe(0);
    expect(configCommand(["set", "icons", "unicode"], () => false)).toBe(0);
    expect(configCommand(["set", "icons", "nerd"], () => true)).toBe(0);
  } finally {
    spy.mockRestore();
    if (before === undefined) delete process.env.FIGXIT_CONFIG;
    else process.env.FIGXIT_CONFIG = before;
  }
  expect(logs).toHaveLength(1);
  expect(logs[0]).toStartWith("! No Nerd Font found");
  expect(readFileSync(join(work, "config"), "utf8")).toBe("icons = nerd\n");
});
