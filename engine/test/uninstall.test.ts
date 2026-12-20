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
  expect(result.out).toMatch(/^Kept ~\/config\/figxit.*\. Run figxit uninstall --purge to delete (it|them)$/m);
  expect(readFileSync(join(work, ".zshrc"), "utf8")).toBe('alias g=git\n# eval "$(figxit init zsh)"\nexport EDITOR=vim\n');
  expect(existsSync(join(work, "config/fish/conf.d/figxit.fish"))).toBe(false);
  expect(existsSync(join(work, "state"))).toBe(false);
  expect(readFileSync(join(work, "config/figxit/config"), "utf8")).toBe("ui = inline\n");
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

test.skipIf(process.platform === "darwin")("on Linux the app's install.sh --uninstall removes the app and says nothing about shell files", () => {
  const work = temp(mkdtempSync(join(tmpdir(), "figxit-install-sh-")));
  const app = join(work, "lib/Figxit.app");
  mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
  writeFileSync(join(app, "Contents/MacOS/figxit-engine"), "#!/bin/sh\n", { mode: 0o755 });
  mkdirSync(join(work, "bin"));
  for (const tool of ["pkill", "pgrep", "gsettings"]) writeFileSync(join(work, "bin", tool), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const installer = join(import.meta.dir, "../../helper-linux/install.sh");
  const env = { ...pinnedEnv(work), HOME: work, FIGXIT_PREFIX: join(work, "lib"), PATH: `${join(work, "bin")}:/usr/bin:/bin` };
  const result = Bun.spawnSync(["bash", installer, "--uninstall"], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  expect(result.exitCode).toBe(0);
  expect(existsSync(app)).toBe(false);
  expect(result.stdout.toString()).not.toContain("bashrc");
});
