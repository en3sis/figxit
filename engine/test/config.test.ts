import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pinnedEnv } from "./env";
import { temp } from "./temp";

describe("figxit config keys", () => {
  const work = temp(mkdtempSync("/tmp/fx"));
  const env = { ...pinnedEnv(work), FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_CONFIG: join(work, "config"), FIGXIT_SYSTEM_CONFIG: join(work, "system") };
  const run = (...args: string[]) => {
    const out = Bun.spawnSync([process.execPath, join(import.meta.dir, "../src/main.ts"), "config", ...args], { env });
    return { code: out.exitCode, out: out.stdout.toString().trim(), err: out.stderr.toString().trim() };
  };

  test("keys no helper reads are hidden from list, refused by set, and ignored in the file", () => {
    writeFileSync(join(work, "config"), "compact = on\npopup-theme = dark\nrows = 4\n");
    const list = run("list");
    expect(list.code).toBe(0);
    expect(list.out).toContain("rows = 4");
    expect(list.out).not.toMatch(/compact|popup-theme|editor-terminals/);
    expect(run("set", "compact", "on")).toMatchObject({ code: 2, err: expect.stringContaining("figxit config: unknown key 'compact'. Keys: ui, rows") });
  });

  test("list names a line whose value is not valid, and keeps the default", () => {
    writeFileSync(join(work, "config"), "# mine\nui = popop\n");
    const list = run("list");
    expect(list.out).toMatch(/^ui = inline +default$/m);
    expect(list.err).toBe("figxit config: ~/config, line 2: ui = popop is not valid, so it is ignored");
  });

  test("a missing key or value is a usage error", () => {
    expect(run("get").code).toBe(2);
    expect(run("set", "ui").code).toBe(2);
    expect(run("frob").code).toBe(2);
  });

  test("enter set in Figxit Settings is named as such", () => {
    writeFileSync(join(work, "config"), "");
    writeFileSync(join(work, "enter-inserts"), "");
    expect(run("list").out).toMatch(/^enter = insert +set in Figxit Settings$/m);
  });
});
