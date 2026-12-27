import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pinnedEnv } from "./env";
import { temp } from "./temp";

const cli = join(import.meta.dir, "../src/main.ts");

function run(work: string, args: string[]) {
  const env = { ...pinnedEnv(work), FIGXIT_SOCK: join(work, "state/e.sock"), FIGXIT_HELPER_SOCK: join(work, "state/h.sock") };
  const result = Bun.spawnSync([process.execPath, cli, "uninstall", ...args], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
}

function installed() {
  const work = temp(mkdtempSync(join(tmpdir(), "figxit-uninstall-")));
  writeFileSync(join(work, ".zshrc"), 'alias g=git\neval "$(figxit init zsh)"\n# eval "$(figxit init zsh)"\nexport EDITOR=vim\n');
  mkdirSync(join(work, "config/fish/conf.d"), { recursive: true });
  writeFileSync(join(work, "config/fish/conf.d/figxit.fish"), "status is-interactive; and figxit init fish | source\n");
  mkdirSync(join(work, "state/aliases"), { recursive: true });
  writeFileSync(join(work, "state/updates.json"), "{}");
  mkdirSync(join(work, "config/figxit"), { recursive: true });
  writeFileSync(join(work, "config/figxit/config"), "ui = inline\n");
  return work;
}

test("uninstall --yes removes only the lines setup wrote, the fish file and the state folder, and keeps the settings", () => {
  const work = installed();
  const result = run(work, ["--yes"]);
  expect(result.err).toBe("");
  expect(result.code).toBe(0);
  expect(result.out).toContain("Remove figxit from ~/.zshrc");
  expect(result.out).toMatch(/^Kept ~\/config\/figxit$/m);
  expect(readFileSync(join(work, ".zshrc"), "utf8")).toBe('alias g=git\n# eval "$(figxit init zsh)"\nexport EDITOR=vim\n');
  expect(existsSync(join(work, "config/fish/conf.d/figxit.fish"))).toBe(false);
  expect(existsSync(join(work, "state"))).toBe(false);
  expect(readFileSync(join(work, "config/figxit/config"), "utf8")).toBe("ui = inline\n");
});

test("uninstall deletes the extra completions that were downloaded", () => {
  const work = installed();
  mkdirSync(join(work, "extras/aws"), { recursive: true });
  expect(run(work, ["--yes"]).out).toContain("Delete ~/extras");
  expect(existsSync(join(work, "extras"))).toBe(false);
});

test("uninstall --purge also deletes the settings and says so", () => {
  const work = installed();
  const result = run(work, ["--purge", "--yes"]);
  expect(result.code).toBe(0);
  expect(result.out).toContain("Delete your settings in ~/config/figxit");
  expect(result.out).not.toContain("Kept");
  expect(existsSync(join(work, "config/figxit"))).toBe(false);
});

test("uninstall without a terminal or --yes removes nothing, and an unknown option is a usage error", () => {
  const work = installed();
  const plain = run(work, []);
  expect(plain.code).toBe(2);
  expect(plain.err).toBe("figxit uninstall: input is not a terminal. Run figxit uninstall --yes\n");
  expect(run(work, ["--force"]).code).toBe(2);
  expect(readFileSync(join(work, ".zshrc"), "utf8")).toContain('eval "$(figxit init zsh)"\nexport');
  expect(existsSync(join(work, "state/updates.json"))).toBe(true);
});

test("uninstall keeps the command history, and --purge deletes it", () => {
  for (const purge of [false, true]) {
    const work = installed();
    writeFileSync(join(work, "state/history.db"), "");
    const result = run(work, purge ? ["--purge", "--yes"] : ["--yes"]);
    expect(result.code).toBe(0);
    expect(existsSync(join(work, "state/history.db"))).toBe(!purge);
    expect(existsSync(join(work, "state/updates.json"))).toBe(false);
    if (!purge) expect(result.out).toContain("Kept ~/config/figxit and ~/state/history.db");
  }
});

test("in a terminal, Enter on the first question keeps Figxit", async () => {
  const work = temp(mkdtempSync(join(tmpdir(), "figxit-uninstall-")));
  writeFileSync(join(work, ".zshrc"), 'eval "$(figxit init zsh)"\n');
  let screen = "";
  const child = Bun.spawn([process.execPath, cli, "uninstall"], { env: { ...pinnedEnv(work), FIGXIT_SOCK: join(work, "state/e.sock"), TERM: "xterm-256color" }, terminal: { cols: 100, rows: 40, data: (_terminal, chunk) => void (screen += new TextDecoder().decode(chunk)) } });
  for (let wait = 0; wait < 100 && !screen.includes("confirm"); wait++) await Bun.sleep(50);
  child.terminal!.write("\r");
  expect(await child.exited).toBe(1);
  expect(screen).toContain("Nothing removed");
  expect(readFileSync(join(work, ".zshrc"), "utf8")).toContain("figxit init zsh");
}, 15000);

test("uninstall removes a line with the path of figxit in every shell", () => {
  const work = temp(mkdtempSync(join(tmpdir(), "figxit-uninstall-")));
  mkdirSync(join(work, "config/fish/conf.d"), { recursive: true });
  writeFileSync(join(work, ".zshrc"), 'alias g=git\neval "$("$HOME/.local/bin/figxit" init zsh)"\n');
  writeFileSync(join(work, ".profile"), 'export A=1\neval "$(/opt/homebrew/bin/figxit init bash)"\n');
  writeFileSync(join(work, "config/fish/conf.d/figxit.fish"), 'status is-interactive; and "$HOME/.local/bin/figxit" init fish | source\n');
  expect(run(work, ["--yes"]).code).toBe(0);
  expect(readFileSync(join(work, ".zshrc"), "utf8")).toBe("alias g=git\n");
  expect(readFileSync(join(work, ".profile"), "utf8")).toBe("export A=1\n");
  expect(existsSync(join(work, "config/fish/conf.d/figxit.fish"))).toBe(false);
});
