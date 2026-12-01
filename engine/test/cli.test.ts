import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { figxit } from "../src/figxit/figxit";

const cli = join(import.meta.dir, "../src/main.ts");

test("open launches the app with the menu bar recovery flag and preserves launch failures", () => {
  const work = mkdtempSync(join(tmpdir(), "figxit-open-"));
  try {
    const app = join(work, "App With Spaces.app");
    const args = join(work, "args");
    mkdirSync(app);
    writeFileSync(join(work, "open"), '#!/bin/sh\nprintf "%s\\n" "$@" > "$OPEN_ARGS"\nexit "$OPEN_EXIT"\n', { mode: 0o755 });
    for (const code of [0, 1]) {
      const result = Bun.spawnSync([process.execPath, cli, "open"], {
        env: { ...process.env, FIGXIT_APP: app, FIGXIT_HELPER_SOCK: join(work, "none.sock"), PATH: work, OPEN_ARGS: args, OPEN_EXIT: String(code) },
        stdout: "pipe", stderr: "pipe",
      });
      expect(result.stderr.toString()).toBe("");
      expect(result.exitCode).toBe(code);
      expect(readFileSync(args, "utf8")).toBe(`${app}\n--args\n--show-menu-bar\n`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("open asks a running app to show its icon and Settings instead of relaunching it", async () => {
  const work = mkdtempSync("/tmp/fx");
  const received: string[] = [];
  const server = Bun.listen({
    unix: join(work, "h.sock"),
    socket: { data(_, chunk) { received.push(chunk.toString()); } },
  });
  try {
    writeFileSync(join(work, "open"), "#!/bin/sh\nexit 9\n", { mode: 0o755 });
    const run = Bun.spawn([process.execPath, cli, "open"], {
      env: { ...process.env, FIGXIT_HELPER_SOCK: join(work, "h.sock"), PATH: work },
      stdout: "pipe", stderr: "pipe",
    });
    expect(await run.exited).toBe(0);
    expect(received.join("")).toBe('{"cmd":"open"}\n');
  } finally {
    server.stop(true);
    rmSync(work, { recursive: true, force: true });
  }
});

test("doctor says when the state folder can't be created and when a socket path is over 103 bytes", () => {
  const work = mkdtempSync("/tmp/fx");
  const locked = join(work, "locked");
  mkdirSync(locked, { mode: 0o555 });
  const rows = (folder: string, sock: string) => {
    const result = Bun.spawnSync([process.execPath, cli, "doctor", "--app", "--json"], {
      env: { HOME: work, PATH: process.env.PATH ?? "/usr/bin:/bin", FIGXIT_SOCK: join(folder, "e.sock"), FIGXIT_HELPER_SOCK: join(folder, sock), FIGXIT_USER_SPECS: join(work, "none"), FIGXIT_USER_ALIASES: join(work, "none") },
      stdout: "pipe", stderr: "pipe",
    });
    return JSON.parse(result.stdout.toString()).filter((row: { name: string }) => row.name === "state folder" || row.name === "socket path");
  };
  try {
    const state = join(locked, "figxit");
    expect(rows(state, "h.sock")).toEqual([
      { level: "bad", name: "state folder", detail: "~/locked/figxit can't be created, ~/locked is not writable" },
      { level: "ok", name: "socket path", detail: `${state.length + 7} bytes, macOS allows 103` },
    ]);
    const long = "x".repeat(110 - work.length - 1);
    expect(rows(work, long)).toEqual([
      { level: "ok", name: "state folder", detail: "~" },
      { level: "bad", name: "socket path", detail: "110 bytes, macOS allows 103, so Figxit can't start" },
    ]);
  } finally {
    chmodSync(locked, 0o755);
    rmSync(work, { recursive: true, force: true });
  }
});

test.skipIf(!Bun.which("make"))("make stop matches only the helper and engine of this checkout's dist/Figxit.app", () => {
  const root = realpathSync(join(import.meta.dir, "../.."));
  const printed = Bun.spawnSync(["make", "-n", "-C", root, "stop"], { stdout: "pipe", stderr: "pipe" }).stdout.toString();
  expect(printed).not.toContain("pkill -x");
  const pattern = new RegExp(/pkill -f "([^"]+)"/.exec(printed)?.[1] ?? "^$");
  const app = `${root}/dist/Figxit.app/Contents/MacOS`;
  expect([`${app}/figxit-helper`, `${app}/figxit-engine daemon`, `${app}/figxit-engine bridge`].every((line) => pattern.test(line))).toBe(true);
  for (const line of ["/Applications/Figxit.app/Contents/MacOS/figxit-helper", "/Applications/Figxit.app/Contents/MacOS/figxit-engine bridge", `${app}/figxit-engine-old daemon`, `/x${app}/figxit-helper`]) {
    expect(pattern.test(line)).toBe(false);
  }
});

test("make dev exits 0 and removes the stopped flag it wrote when it ends, even with no helper left to stop, and keeps one that was there before", async () => {
  const work = mkdtempSync("/tmp/fx");
  let group = 0;
  try {
    const scripts = join(import.meta.dir, "../../scripts");
    mkdirSync(join(work, "repo/scripts"), { recursive: true });
    mkdirSync(join(work, "repo/engine"));
    mkdirSync(join(work, "bin"));
    writeFileSync(join(work, "repo/scripts/dev.sh"), readFileSync(join(scripts, "dev.sh")), { mode: 0o755 });
    writeFileSync(join(work, "repo/scripts/lib.sh"), readFileSync(join(scripts, "lib.sh")));
    writeFileSync(join(work, "repo/scripts/build.sh"), "#!/bin/sh\n", { mode: 0o755 });
    writeFileSync(join(work, "bin/pkill"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    writeFileSync(join(work, "bin/open"), "#!/bin/sh\n", { mode: 0o755 });
    writeFileSync(join(work, "bin/bun"), '#!/bin/sh\n: >"$HOME/bun-running"\nexec sleep 30\n', { mode: 0o755 });
    const state = join(work, ".local/state/figxit");
    const session = async () => {
      rmSync(join(work, "bun-running"), { force: true });
      const dev = spawn(join(work, "repo/scripts/dev.sh"), [], { detached: true, stdio: "ignore", env: { PATH: `${join(work, "bin")}:/usr/bin:/bin`, HOME: work } });
      const exited = new Promise<number | null>((resolve) => dev.on("exit", resolve));
      group = dev.pid!;
      for (let wait = 0; wait < 500 && !existsSync(join(work, "bun-running")); wait++) await Bun.sleep(10);
      expect(existsSync(join(state, "stopped"))).toBe(true);
      process.kill(-group, "SIGINT");
      const code = await exited;
      group = 0;
      return { code, stopped: existsSync(join(state, "stopped")) };
    };
    expect(await session()).toEqual({ code: 0, stopped: false });
    writeFileSync(join(state, "stopped"), "");
    expect(await session()).toEqual({ code: 0, stopped: true });
  } finally {
    try {
      if (group) process.kill(-group, "SIGKILL");
    } catch {}
    rmSync(work, { recursive: true, force: true });
  }
}, 20000);

test("help and completions expose the open command", () => {
  const result = Bun.spawnSync([process.execPath, cli, "--help"], { stdout: "pipe", stderr: "pipe" });
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).toContain("figxit open");
  expect(figxit.subcommands?.some((command) => command.name === "open")).toBe(true);
});

test("doctor says which user spec it skips and why", () => {
  const work = mkdtempSync(join(tmpdir(), "figxit-doctor-"));
  try {
    const specs = join(work, "specs");
    mkdirSync(join(specs, "open"), { recursive: true, mode: 0o755 });
    writeFileSync(join(specs, "good.js"), "export default {};\n", { mode: 0o644 });
    writeFileSync(join(specs, "open/tool.js"), "export default {};\n", { mode: 0o644 });
    chmodSync(join(specs, "open"), 0o777);
    writeFileSync(join(work, "aliases"), "k=kubectl\n", { mode: 0o644 });
    const result = Bun.spawnSync([process.execPath, cli, "doctor", "--app", "--json"], {
      env: { ...process.env, FIGXIT_USER_SPECS: specs, FIGXIT_USER_ALIASES: join(work, "aliases"), FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_HELPER_SOCK: join(work, "h.sock") },
      stdout: "pipe", stderr: "pipe",
    });
    const rows = JSON.parse(result.stdout.toString()).filter((row: { name: string }) => row.name.startsWith("user "));
    expect(rows).toEqual([
      { level: "bad", name: "user specs", detail: `open/tool.js skipped: ${realpathSync(join(specs, "open"))} is writable by everyone` },
      { level: "ok", name: "user aliases", detail: join(work, "aliases") },
    ]);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
