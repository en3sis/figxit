import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pinnedEnv } from "./env";
import { temp } from "./temp";

const cli = join(import.meta.dir, "../src/main.ts");

function oldApp(path: string, id: string) {
  mkdirSync(join(path, "Contents/MacOS"), { recursive: true });
  writeFileSync(join(path, "Contents/Info.plist"), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string></dict></plist>`);
  writeFileSync(join(path, "Contents/MacOS/figxit-engine"), "#!/bin/sh\n", { mode: 0o755 });
}

function migrate(work: string, apps: string[]) {
  const env = { ...pinnedEnv(work), FIGXIT_OLD_APPS: apps.join(":") || join(work, "no-old-app"), PATH: "/usr/bin:/bin" };
  return Bun.spawnSync([process.execPath, cli, "migrate"], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
}

test("migrate points a shell line from the old app at this engine", () => {
  const work = temp(mkdtempSync(join(tmpdir(), "figxit-migrate-")));
  const app = join(work, "Applications/Figxit.app");
  oldApp(app, "dev.figxit.helper");
  writeFileSync(join(work, ".zshrc"), `alias ll='ls -l'\neval "$(${app}/Contents/MacOS/figxit-engine init zsh)"\n`);
  const result = migrate(work, []);
  expect(result.exitCode).toBe(0);
  const rc = readFileSync(join(work, ".zshrc"), "utf8");
  expect(rc).not.toContain("Figxit.app");
  expect(rc).toContain("alias ll='ls -l'");
  expect(rc).toContain(`${cli} init zsh`);
});

test.skipIf(process.platform !== "darwin")("migrate moves the old Figxit app to the Trash and leaves other apps alone", () => {
  const work = temp(mkdtempSync(join(tmpdir(), "figxit-migrate-")));
  const figxit = join(work, "Applications/Figxit.app");
  const other = join(work, "Other/Figxit.app");
  oldApp(figxit, "dev.figxit.helper");
  oldApp(other, "com.example.other");
  const result = migrate(work, [figxit, other]);
  expect(result.exitCode).toBe(0);
  expect(existsSync(figxit)).toBe(false);
  expect(existsSync(other)).toBe(true);
  expect(readdirSync(join(work, ".Trash"))).toEqual(["Figxit.app"]);
});

test("an engine inside the old app hands off to the installed one only once", () => {
  const work = temp(mkdtempSync(join(tmpdir(), "figxit-handoff-")));
  const script = `import { handOff } from ${JSON.stringify(join(import.meta.dir, "../src/migrate"))}; handOff(["init", "zsh"], ${JSON.stringify(work)}, ${JSON.stringify(join(work, "none/bin/figxit-engine"))}); console.log("kept");`;
  const run = (env: Record<string, string>) => Bun.spawnSync([process.execPath, "-e", script], { env: { PATH: "/usr/bin:/bin", HOME: work, ...env }, stdout: "pipe", stderr: "pipe" });
  expect(run({ FIGXIT_HANDED_OFF: "1" }).stdout.toString()).toBe("kept\n");
  expect(run({}).stdout.toString()).toBe("");
});
