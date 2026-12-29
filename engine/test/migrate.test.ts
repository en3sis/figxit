import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

test.skipIf(process.platform !== "darwin")("without a terminal to ask in, migrate --ask leaves the old app and says no", () => {
  const work = temp(mkdtempSync(join(tmpdir(), "figxit-migrate-")));
  const app = join(work, "Applications/Figxit.app");
  oldApp(app, "dev.figxit.helper");
  const env = { ...pinnedEnv(work), FIGXIT_OLD_APPS: app, PATH: "/usr/bin:/bin" };
  const result = Bun.spawnSync([process.execPath, cli, "migrate", "--ask"], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  expect(result.exitCode).toBe(1);
  expect(result.stderr.toString()).toContain("Run the install in a terminal");
  expect(existsSync(app)).toBe(true);
});

test("an engine inside the old app hands off to the installed one only once", () => {
  const work = temp(mkdtempSync(join(tmpdir(), "figxit-handoff-")));
  const script = `import { handOff } from ${JSON.stringify(join(import.meta.dir, "../src/migrate"))}; handOff(["init", "zsh"], ${JSON.stringify(work)}, ${JSON.stringify(join(work, "none/bin/figxit-engine"))}); console.log("kept");`;
  const run = (env: Record<string, string>) => Bun.spawnSync([process.execPath, "-e", script], { env: { PATH: "/usr/bin:/bin", HOME: work, ...env }, stdout: "pipe", stderr: "pipe" });
  expect(run({ FIGXIT_HANDED_OFF: "1" }).stdout.toString()).toBe("kept\n");
  expect(run({}).stdout.toString()).toBe("");
});

const START: Record<string, string[]> = { bash: ["-l", "-i", "-c", ":"], fish: ["-i", "-c", ":"] };

function installedAt(work: string) {
  const bin = join(work, ".local/bin");
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(work, "config/fish/conf.d"), { recursive: true });
  symlinkSync(realpathSync(process.execPath), join(bin, "figxit"));
  const env = { ...pinnedEnv(work), PATH: `${bin}:/usr/bin:/bin` };
  const files: Record<string, string> = { bash: join(work, ".bash_profile"), fish: join(work, "config/fish/conf.d/figxit.fish") };
  return {
    files,
    migrate: () => Bun.spawnSync([process.execPath, cli, "migrate"], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" }),
    start: (shell: string) => {
      rmSync(join(bin, "figxit"));
      writeFileSync(join(bin, "figxit"), `#!/bin/sh\necho "echo loaded-$2"\n`, { mode: 0o755 });
      const alone = { HOME: work, XDG_CONFIG_HOME: join(work, "config"), PATH: "/usr/bin:/bin", TERM: "dumb" };
      return Bun.spawnSync([Bun.which(shell)!, ...START[shell]!], { env: alone, stdin: "ignore", stdout: "pipe", stderr: "ignore" }).stdout.toString();
    },
  };
}

for (const shell of ["bash", "fish"]) {
  const loads = shell === "fish" ? "status is-interactive; and FIGXIT init fish | source" : `eval "$(FIGXIT init bash)"`;

  test.skipIf(!Bun.which(shell))(`${shell} started without ~/.local/bin on its PATH loads Figxit after a move from the old app`, () => {
    const work = temp(mkdtempSync(join(tmpdir(), "figxit-migrate-")));
    const { files, migrate, start } = installedAt(work);
    writeFileSync(files[shell]!, `${loads.replace("FIGXIT", "'/Applications/Figxit.app/Contents/MacOS/figxit-engine'")}\n`);
    expect(migrate().exitCode).toBe(0);
    expect(start(shell)).toContain(`loaded-${shell}`);
  });

  test.skipIf(!Bun.which(shell))(`an update repairs a ${shell} line that only names figxit, once`, () => {
    const work = temp(mkdtempSync(join(tmpdir(), "figxit-migrate-")));
    const { files, migrate, start } = installedAt(work);
    writeFileSync(files[shell]!, `${loads.replace("FIGXIT", "figxit")}\n`);
    expect(migrate().stdout.toString()).toContain("Updated the figxit line");
    expect(migrate().stdout.toString()).toBe("");
    expect(start(shell)).toContain(`loaded-${shell}`);
  });
}

test("an update leaves a figxit line you changed yourself alone", () => {
  const work = temp(mkdtempSync(join(tmpdir(), "figxit-migrate-")));
  const { files, migrate } = installedAt(work);
  const own = `command -v figxit >/dev/null && eval "$(figxit init bash)"\n`;
  writeFileSync(files.bash!, own);
  expect(migrate().exitCode).toBe(0);
  expect(readFileSync(files.bash!, "utf8")).toBe(own);
});
