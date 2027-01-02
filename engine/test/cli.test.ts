import { generateKeyPairSync } from "node:crypto";
import { SIGNING_KEY } from "../src/registry/origin";
import { pack } from "../src/registry/file";
import { poll } from "./wait";
import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { figxit } from "../src/figxit/figxit";
import { pinnedEnv } from "./env";

const cli = join(import.meta.dir, "../src/main.ts");
const launcher = [process.execPath, "-e", `import { launchHelper } from ${JSON.stringify(join(import.meta.dir, "../src/popup/launch.ts"))}; process.exit(await launchHelper(process.env.FIGXIT_ROOT));`];
const fish = Bun.which("fish");

test("the IDE-style helper is launched in the background and its exit code comes back", () => {
  const work = mkdtempSync(join(tmpdir(), "figxit-open-"));
  try {
    const root = join(work, "Folder With Spaces");
    const args = join(work, "args");
    mkdirSync(root);
    const darwin = process.platform === "darwin";
    const helper = join(root, "bin/figxit-helper");
    if (!darwin) {
      mkdirSync(dirname(helper), { recursive: true });
      writeFileSync(helper, "", { mode: 0o755 });
    }
    const expected = darwin ? `-g\n${root}/FigxitHelper.app\n` : `-f\n${helper}\n`;
    writeFileSync(join(work, darwin ? "open" : "setsid"), '#!/bin/sh\nprintf "%s\\n" "$@" > "$OPEN_ARGS"\nexit "$OPEN_EXIT"\n', { mode: 0o755 });
    for (const code of [0, 1]) {
      const result = Bun.spawnSync(launcher, {
        env: { ...process.env, FIGXIT_ROOT: root, FIGXIT_HELPER_SOCK: join(work, "none.sock"), PATH: work, OPEN_ARGS: args, OPEN_EXIT: String(code) },
        stdout: "pipe", stderr: "pipe",
      });
      expect(result.stderr.toString()).toBe("");
      expect(result.exitCode).toBe(code);
      expect(readFileSync(args, "utf8")).toBe(expected);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === "darwin")("on Linux the helper starts as a user service, or else in a session of its own from /", () => {
  const work = mkdtempSync(join(tmpdir(), "figxit-launch-"));
  try {
    const root = join(work, "figxit");
    const helper = join(root, "bin/figxit-helper");
    const bin = join(work, "bin");
    mkdirSync(dirname(helper), { recursive: true });
    mkdirSync(bin);
    writeFileSync(helper, "", { mode: 0o755 });
    writeFileSync(join(bin, "systemd-run"), '#!/bin/sh\nprintf "%s\\n" "$@" > "$WORK/unit"\nexit "$UNIT_EXIT"\n', { mode: 0o755 });
    writeFileSync(join(bin, "setsid"), '#!/bin/sh\n{ pwd; printf "%s\\n" "$@"; } > "$WORK/setsid"\n', { mode: 0o755 });
    const open = (unitExit: number) => {
      rmSync(join(work, "unit"), { force: true });
      rmSync(join(work, "setsid"), { force: true });
      const env: Record<string, string | undefined> = { ...process.env, FIGXIT_ROOT: root, FIGXIT_HELPER_SOCK: join(work, "none.sock"), PATH: bin, WORK: work, UNIT_EXIT: String(unitExit) };
      env.WAYLAND_DISPLAY = "wayland-test";
      delete env.DISPLAY;
      return Bun.spawnSync(launcher, { env, cwd: work, stdout: "pipe", stderr: "pipe" }).exitCode;
    };

    expect(open(0)).toBe(0);
    const unit = readFileSync(join(work, "unit"), "utf8").trim().split("\n");
    expect(unit.slice(0, 2)).toEqual(["--user", "--unit=figxit-helper"]);
    expect(unit).toContain("--setenv=WAYLAND_DISPLAY");
    expect(unit).not.toContain("--setenv=DISPLAY");
    expect(unit.slice(unit.indexOf("--"))).toEqual(["--", helper]);
    expect(existsSync(join(work, "setsid"))).toBe(false);

    expect(open(1)).toBe(0);
    expect(readFileSync(join(work, "setsid"), "utf8")).toBe(`/\n-f\n${helper}\n`);

    rmSync(helper);
    expect(open(0)).toBe(1);
    expect(existsSync(join(work, "unit"))).toBe(false);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === "darwin")("on Linux a helper service that is still quitting is waited for, not started beside it", () => {
  const work = mkdtempSync(join(tmpdir(), "figxit-launch-"));
  try {
    const root = join(work, "figxit");
    const helper = join(root, "bin/figxit-helper");
    const bin = join(work, "bin");
    mkdirSync(dirname(helper), { recursive: true });
    mkdirSync(bin);
    writeFileSync(helper, "", { mode: 0o755 });
    writeFileSync(join(bin, "systemd-run"), '#!/bin/sh\necho run >> "$WORK/runs"\n[ -e "$WORK/b" ] && exit 0\n[ -e "$WORK/a" ] && : > "$WORK/b"\n: > "$WORK/a"\nexit 1\n', { mode: 0o755 });
    writeFileSync(join(bin, "systemctl"), "#!/bin/sh\necho loaded\n", { mode: 0o755 });
    writeFileSync(join(bin, "setsid"), '#!/bin/sh\necho started > "$WORK/setsid"\n', { mode: 0o755 });
    const env = { ...process.env, FIGXIT_ROOT: root, FIGXIT_HELPER_SOCK: join(work, "none.sock"), PATH: bin, WORK: work };
    const result = Bun.spawnSync(launcher, { env, cwd: work, stdout: "pipe", stderr: "pipe" });

    expect(result.exitCode).toBe(0);
    expect(readFileSync(join(work, "runs"), "utf8")).toBe("run\nrun\nrun\n");
    expect(existsSync(join(work, "setsid"))).toBe(false);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
test("init quotes the install path, so the shell runs nothing from the folder name", () => {
  const work = mkdtempSync(join(tmpdir(), "figxit-init-"));
  try {
    const root = join(work, "Jo's \"Apps\" $(touch ran) `touch ran` \\' $HOME", "figxit");
    for (const shell of ["zsh", "bash", "fish"]) {
      mkdirSync(join(root, "share/shell", shell), { recursive: true });
      writeFileSync(join(root, "share/shell", shell, `figxit.${shell}`), 'echo "root=$FIGXIT_ROOT"\n');
    }
    const runs: [string, string[]][] = [
      ["zsh", ["/bin/zsh", "-f", "-c"]],
      ["bash", ["/bin/bash", "--norc", "--noprofile", "-c"]],
      ...(fish ? [["fish", [fish, "--no-config", "-c"]] as [string, string[]]] : []),
    ];
    for (const [shell, run] of runs) {
      const script = shell === "fish" ? '"$FX_BUN" "$FX_CLI" init fish | source; echo after' : `eval "$("$FX_BUN" "$FX_CLI" init ${shell})"; echo after`;
      const result = Bun.spawnSync([...run, script], {
        cwd: work,
        env: { HOME: work, PATH: "/usr/bin:/bin", FIGXIT_ROOT: root, FX_BUN: process.execPath, FX_CLI: cli },
        stdout: "pipe", stderr: "pipe",
      });
      expect(`${shell}: ${result.stdout}`).toBe(`${shell}: root=${root}\nafter\n`);
    }
    expect(existsSync(join(work, "ran"))).toBe(false);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 30000);

test("doctor reads zsh's line from $ZDOTDIR and fish's from XDG_CONFIG_HOME", () => {
  const work = mkdtempSync(join(tmpdir(), "figxit-rc-"));
  try {
    mkdirSync(join(work, ".config/zsh"), { recursive: true });
    mkdirSync(join(work, "xdg/fish/conf.d"), { recursive: true });
    writeFileSync(join(work, ".zshenv"), 'export ZDOTDIR="$HOME/.config/zsh"\n');
    writeFileSync(join(work, ".zshrc"), 'eval "$(figxit init zsh)"\n');
    writeFileSync(join(work, ".bashrc"), 'eval "$(figxit init bash)"\n');
    writeFileSync(join(work, ".config/zsh/.zshrc"), `# eval "$('/Volumes/Figxit/Figxit.app/Contents/MacOS/figxit-engine' init zsh)"\neval "$(figxit init zsh)"\n`);
    writeFileSync(join(work, "xdg/fish/conf.d/figxit.fish"), "status is-interactive; and figxit init fish | source\n");
    const result = Bun.spawnSync([process.execPath, cli, "doctor", "--app", "--json"], {
      env: { HOME: work, PATH: process.env.PATH ?? "/usr/bin:/bin", XDG_CONFIG_HOME: join(work, "xdg"), FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_HELPER_SOCK: join(work, "h.sock") },
      stdout: "pipe", stderr: "pipe",
    });
    const rows: { level: string; name: string; detail: string }[] = JSON.parse(result.stdout.toString());
    expect(rows.find((row) => row.name === "zsh")).toMatchObject({ level: "ok", detail: expect.stringMatching(/ · ~\/\.config\/zsh\/\.zshrc$/) });
    if (fish) expect(rows.find((row) => row.name === "fish")).toMatchObject({ level: "ok", detail: expect.stringMatching(/ · ~\/xdg\/fish\/conf\.d\/figxit\.fish$/) });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 30000);

test.skipIf(process.platform !== "darwin")("setup puts bash's line in the login file bash reads on macOS", () => {
  const work = mkdtempSync(join(tmpdir(), "figxit-rc-"));
  const target = () => {
    const script = `import { setupFile } from ${JSON.stringify(join(import.meta.dir, "../src/shells.ts"))}; console.log(setupFile("bash"))`;
    return Bun.spawnSync([process.execPath, "-e", script], { env: { HOME: work, PATH: "/usr/bin:/bin" }, stdout: "pipe" }).stdout.toString().trim();
  };
  try {
    expect(target()).toBe(join(work, ".bash_profile"));
    writeFileSync(join(work, ".profile"), "export EDITOR=vi\n");
    expect(target()).toBe(join(work, ".profile"));
    writeFileSync(join(work, ".profile"), ". ~/.bashrc\n");
    expect(target()).toBe(join(work, ".bashrc"));
    writeFileSync(join(work, ".bash_login"), "export PAGER=less\n");
    expect(target()).toBe(join(work, ".bash_login"));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 30000);

function doctorZsh(home: string) {
  const start = performance.now();
  const result = Bun.spawnSync([process.execPath, cli, "doctor", "--app", "--json"], {
    env: { HOME: home, PATH: process.env.PATH ?? "/usr/bin:/bin", FIGXIT_SOCK: join(home, "e.sock"), FIGXIT_HELPER_SOCK: join(home, "h.sock") },
    stdout: "pipe", stderr: "pipe",
  });
  const rows: { level: string; name: string; detail: string }[] = JSON.parse(result.stdout.toString());
  return { ms: performance.now() - start, row: rows.find((row) => row.name === "zsh") };
}

test("doctor does not wait for a job that ~/.zshenv starts in the background", () => {
  const work = mkdtempSync(join(tmpdir(), "figxit-rc-"));
  try {
    mkdirSync(join(work, ".config/zsh"), { recursive: true });
    writeFileSync(join(work, ".config/zsh/.zshrc"), 'eval "$(figxit init zsh)"\n');
    writeFileSync(join(work, ".zshenv"), 'export ZDOTDIR="$HOME/.config/zsh"\n');
    const plain = doctorZsh(work);
    writeFileSync(join(work, ".zshenv"), 'export ZDOTDIR="$HOME/.config/zsh"\nsleep 5 &\n');
    const job = doctorZsh(work);
    expect(job.row).toMatchObject({ level: "ok", detail: expect.stringMatching(/ · ~\/\.config\/zsh\/\.zshrc$/) });
    expect(job.ms).toBeLessThan(plain.ms * 2 + 1000);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 30000);

test("doctor stops waiting for a slow ~/.zshenv after 2 seconds", () => {
  const work = mkdtempSync(join(tmpdir(), "figxit-rc-"));
  try {
    writeFileSync(join(work, ".zshrc"), 'eval "$(figxit init zsh)"\n');
    writeFileSync(join(work, ".bashrc"), 'eval "$(figxit init bash)"\n');
    const plain = doctorZsh(work);
    writeFileSync(join(work, ".zshenv"), "trap '' TERM\nexport ZDOTDIR=\"$HOME/z\"\nrepeat 300 sleep 0.1\n");
    const slow = doctorZsh(work);
    expect(slow.row).toMatchObject({ level: "ok", detail: expect.stringMatching(/ · ~\/\.zshrc$/) });
    expect(slow.ms).toBeLessThan(plain.ms * 2 + 3000);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 30000);

test("doctor says when zsh's line points to a missing Figxit", () => {
  const work = mkdtempSync(join(tmpdir(), "figxit-rc-"));
  try {
    const engine = join(work, "gone/figxit/bin/figxit-engine");
    writeFileSync(join(work, ".zshrc"), `eval "$("$HOME/gone/figxit/bin/figxit-engine" init zsh)"\n`);
    const result = Bun.spawnSync([process.execPath, cli, "doctor", "--app", "--json"], {
      env: { HOME: work, PATH: process.env.PATH ?? "/usr/bin:/bin", FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_HELPER_SOCK: join(work, "h.sock") },
      stdout: "pipe", stderr: "pipe",
    });
    const rows: { level: string; name: string; detail: string }[] = JSON.parse(result.stdout.toString());
    expect(rows.find((row) => row.name === "zsh")).toMatchObject({ level: "bad", detail: expect.stringContaining(`~/.zshrc points to a missing ${engine}`) });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 30000);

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
      { level: "bad", name: "state folder", detail: "~/locked not writable" },
      { level: "ok", name: "socket path", detail: `${state.length + 7} of 103 bytes` },
    ]);
    const long = "x".repeat(110 - work.length - 1);
    expect(rows(work, long)).toEqual([
      { level: "ok", name: "state folder", detail: "~" },
      { level: "bad", name: "socket path", detail: "110 of 103 bytes · set a shorter FIGXIT_SOCK" },
    ]);
  } finally {
    chmodSync(locked, 0o755);
    rmSync(work, { recursive: true, force: true });
  }
});

test.skipIf(!Bun.which("make"))("make stop matches only the helper and engine of this checkout's dist/figxit", () => {
  const root = realpathSync(join(import.meta.dir, "../.."));
  const printed = Bun.spawnSync(["make", "-n", "-C", root, "stop"], { stdout: "pipe", stderr: "pipe" }).stdout.toString();
  expect(printed).not.toContain("pkill -x");
  const pattern = new RegExp(/pkill -f "([^"]+)"/.exec(printed)?.[1] ?? "^$");
  const dist = `${root}/dist/figxit`;
  const helper = `${dist}/FigxitHelper.app/Contents/MacOS/figxit-helper`;
  expect([helper, `${dist}/bin/figxit-engine daemon`, `${dist}/bin/figxit-engine bridge`].every((line) => pattern.test(line))).toBe(true);
  for (const line of ["/Users/me/.local/lib/figxit/FigxitHelper.app/Contents/MacOS/figxit-helper", "/Users/me/.local/lib/figxit/bin/figxit-engine bridge", `${dist}/bin/figxit-engine-old daemon`, `/x${helper}`]) {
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
    writeFileSync(join(work, "bin/bun"), '#!/bin/sh\n[ "$2" = config ] && { echo inline; exit 0; }\n: >"$HOME/bun-running"\nexec sleep 30\n', { mode: 0o755 });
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

test("help and completions expose the access command", () => {
  const result = Bun.spawnSync([process.execPath, cli, "--help"], { stdout: "pipe", stderr: "pipe" });
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).toMatch(/^  access +Allow Accessibility/m);
  expect(figxit.subcommands?.some((command: { name: unknown }) => command.name === "access")).toBe(true);
});

test.skipIf(process.platform !== "darwin")("access with a helper that lacks the permission opens it, and says how to check again without a terminal", async () => {
  const work = mkdtempSync("/tmp/fx");
  const received: string[] = [];
  const server = Bun.listen({
    unix: join(work, "h.sock"),
    socket: { data(socket, chunk) { received.push(chunk.toString()); socket.write('{"axTrusted":false}\n'); } },
  });
  try {
    const run = Bun.spawn([process.execPath, cli, "access"], {
      env: { ...pinnedEnv(work), FIGXIT_UI: "popup", FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_HELPER_SOCK: join(work, "h.sock") },
      stdin: "ignore", stdout: "pipe", stderr: "pipe",
    });
    const out = await new Response(run.stdout).text();
    expect(await run.exited).toBe(1);
    expect(received.join("")).toContain('{"cmd":"access"}');
    expect(out).toBe("Turn on Figxit in System Settings > Privacy & Security > Accessibility\nThen run figxit access\n");
  } finally {
    server.stop(true);
    rmSync(work, { recursive: true, force: true });
  }
});

test("access says when IDE-style is off that only IDE-style needs it", () => {
  const work = mkdtempSync("/tmp/fx");
  try {
    const result = Bun.spawnSync([process.execPath, cli, "access"], { env: { ...pinnedEnv(work), FIGXIT_UI: "inline", FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_HELPER_SOCK: join(work, "h.sock") }, stdout: "pipe" });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toBe(process.platform === "darwin" ? "Only IDE-style needs Accessibility. Run figxit config set ui ide\n" : "Not needed on Linux\n");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("doctor reads Accessibility from the probe reply, not from a popup event that comes first", async () => {
  const work = mkdtempSync("/tmp/fx");
  const server = Bun.listen({
    unix: join(work, "h.sock"),
    socket: {
      data(socket, chunk) {
        if (!chunk.toString().includes('"probe"')) return;
        socket.write('{"event":"shown","id":3}\n');
        socket.write('{"event":"hidden","id":3}\n{"axTrusted":true,"scale":2}\n');
      },
    },
  });
  try {
    const run = Bun.spawn([process.execPath, cli, "doctor", "--json"], {
      env: { ...pinnedEnv(work), FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_HELPER_SOCK: join(work, "h.sock") },
      stdout: "pipe", stderr: "pipe",
    });
    const rows = JSON.parse(await new Response(run.stdout).text());
    expect(rows.find((row: { name: string }) => row.name === "accessibility")).toEqual({
      level: "ok",
      name: "accessibility",
      detail: expect.stringContaining(process.platform === "darwin" ? "allowed" : "AT-SPI on"),
    });
  } finally {
    server.stop(true);
    rmSync(work, { recursive: true, force: true });
  }
});

async function stop(work: string) {
  const run = Bun.spawn([process.execPath, cli, "stop"], {
    env: { ...pinnedEnv(work), FIGXIT_HELPER_SOCK: join(work, "h.sock"), FIGXIT_SOCK: join(work, "e.sock") },
    stdout: "pipe", stderr: "pipe",
  });
  const code = await run.exited;
  return { code, out: await new Response(run.stdout).text(), err: await new Response(run.stderr).text() };
}

test("stop with a helper that does not answer quit: exits 1 and says so", async () => {
  const work = mkdtempSync("/tmp/fx");
  const helper = Bun.listen({ unix: join(work, "h.sock"), socket: { data() {} } });
  try {
    const result = await stop(work);
    expect([result.code, result.out]).toEqual([1, ""]);
    expect(result.err).toContain("the IDE-style helper did not answer");
  } finally {
    helper.stop(true);
    rmSync(work, { recursive: true, force: true });
  }
}, 20000);

const python = Bun.which("python3");

test.skipIf(!python)("stop with a helper that never accepts the connection: exits 1 and says so", async () => {
  const work = mkdtempSync("/tmp/fx");
  const listener = Bun.spawn([python!, "-I", "-c", "import socket, sys\ns = socket.socket(socket.AF_UNIX)\ns.bind(sys.argv[1])\ns.listen(8)\nprint('ready', flush=True)\nsys.stdin.read()", join(work, "h.sock")], {
    stdin: "pipe", stdout: "pipe", stderr: "ignore",
  });
  try {
    await (listener.stdout as ReadableStream<Uint8Array>).getReader().read();
    const result = await stop(work);
    expect([result.code, result.out]).toEqual([1, ""]);
    expect(result.err).toContain("the IDE-style helper did not answer");
  } finally {
    listener.kill();
    rmSync(work, { recursive: true, force: true });
  }
}, 20000);

function fakeHelper(work: string, quit: () => void) {
  const helper = Bun.listen({
    unix: join(work, "h.sock"),
    socket: {
      data(socket, chunk) {
        if (!chunk.toString().includes('"quit"')) return;
        socket.write('{"ok":true}\n');
        helper.stop(true);
        quit();
      },
    },
  });
  return helper;
}

function fakeEngine(work: string, honorsStop: boolean) {
  const received: string[] = [];
  const engine = Bun.listen({
    unix: join(work, "e.sock"),
    socket: {
      data(_socket, chunk) {
        received.push(chunk.toString());
        if (honorsStop && chunk.toString() === "T\n") engine.stop(true);
      },
    },
  });
  return { engine, received };
}

test("stop with a helper that quits and takes the engine with it: says figxit stopped", async () => {
  const work = mkdtempSync("/tmp/fx");
  const { engine } = fakeEngine(work, true);
  const helper = fakeHelper(work, () => engine.stop(true));
  try {
    const result = await stop(work);
    expect([result.code, result.out, result.err]).toEqual([0, "• Stopped Figxit\n", ""]);
  } finally {
    helper.stop(true);
    engine.stop(true);
    rmSync(work, { recursive: true, force: true });
  }
}, 20000);

test("stop with an engine but no helper: writes the stopped flag and and tells the engine to quit", async () => {
  const work = mkdtempSync("/tmp/fx");
  const { engine, received } = fakeEngine(work, true);
  try {
    const result = await stop(work);
    expect([result.code, result.out, result.err]).toEqual([0, "• Stopped Figxit\n", ""]);
    expect(received.join("")).toBe("T\n");
    expect(existsSync(join(work, "stopped"))).toBe(true);
  } finally {
    engine.stop(true);
    rmSync(work, { recursive: true, force: true });
  }
}, 20000);

test("stop with a helper that quits and an engine that keeps running: exits 1 and names the engine", async () => {
  const work = mkdtempSync("/tmp/fx");
  const { engine, received } = fakeEngine(work, false);
  const helper = fakeHelper(work, () => {});
  try {
    const result = await stop(work);
    expect([result.code, result.out]).toEqual([1, ""]);
    expect(result.err).toContain("the engine is still running");
    expect(received.join("")).toBe("T\n");
    expect(existsSync(join(work, "stopped"))).toBe(true);
  } finally {
    helper.stop(true);
    engine.stop(true);
    rmSync(work, { recursive: true, force: true });
  }
}, 20000);

test("doctor exits 1 when the helper and the engine are down, and --json still exits 0", () => {
  const work = mkdtempSync("/tmp/fx");
  try {
    mkdirSync(join(work, "share"));
    const env = { ...pinnedEnv(work), FIGXIT_ROOT: work, FIGXIT_HELPER_SOCK: join(work, "h.sock"), FIGXIT_SOCK: join(work, "e.sock") };
    const plain = Bun.spawnSync([process.execPath, cli, "doctor"], { env, stdout: "pipe", stderr: "pipe" });
    expect(plain.stdout.toString()).toMatch(/^• install +~$/m);
    expect(plain.stdout.toString()).toMatch(/^! popup helper +not running +figxit start$/m);
    expect(plain.exitCode).toBe(1);
    expect(Bun.spawnSync([process.execPath, cli, "doctor", "--json"], { env, stdout: "pipe", stderr: "pipe" }).exitCode).toBe(0);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("right after setup, no connected shell is a note to open a new terminal, not a problem", async () => {
  const work = mkdtempSync("/tmp/fx");
  const engine = Bun.listen({ unix: join(work, "e.sock"), socket: { data() {} } });
  try {
    writeFileSync(join(work, "shells"), "0");
    const env = { ...pinnedEnv(work), FIGXIT_HELPER_SOCK: join(work, "h.sock"), FIGXIT_SOCK: join(work, "e.sock") };
    const run = async (afterSetup: boolean) => {
      const code = `import { doctor } from ${JSON.stringify(join(import.meta.dir, "../src/doctor.ts"))}; await doctor(false, false, ${afterSetup});`;
      const child = Bun.spawn([process.execPath, "-e", code], { env, stdout: "pipe", stderr: "pipe" });
      return await new Response(child.stdout).text();
    };
    expect(await run(true)).toMatch(/^· shells +none yet · open a new terminal$/m);
    expect(await run(false)).toMatch(/^! shells +none connected /m);
  } finally {
    engine.stop(true);
    rmSync(work, { recursive: true, force: true });
  }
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
      env: { HOME: join(work, "home"), PATH: process.env.PATH ?? "/usr/bin:/bin", FIGXIT_USER_SPECS: specs, FIGXIT_USER_ALIASES: join(work, "aliases"), FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_HELPER_SOCK: join(work, "h.sock") },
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

test("status shows how many tools have specs, and the version of the downloaded ones", () => {
  const work = mkdtempSync(join(tmpdir(), "figxit-doctor-"));
  try {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const env = { ...pinnedEnv(work), FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_HELPER_SOCK: join(work, "h.sock"), FIGXIT_SPECS_KEY: publicKey.export({ format: "der", type: "spki" }).toString("base64") };
    const specs = () => {
      const result = Bun.spawnSync([process.execPath, cli, "doctor", "--app", "--json"], { env, stdout: "pipe", stderr: "pipe" });
      return JSON.parse(result.stdout.toString()).find((row: { name: string }) => row.name === "specs").detail;
    };
    expect(specs()).toBe("not found");
    writeFileSync(join(work, "specs"), pack(Date.UTC(2026, 0, 5) / 1000, { fxtool: { name: "fxtool", checked: "1.0.0" } }, privateKey));
    expect(specs()).toMatch(/^\d+ tools · figxit-specs v2026\.01\.05$/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("doctor says why the engine last stopped", () => {
  const work = mkdtempSync("/tmp/fx");
  try {
    writeFileSync(join(work, "engine-error"), "TypeError: runner.includes is not a function\n    at projectCandidates (sources.ts:215:14)\n");
    const result = Bun.spawnSync([process.execPath, cli, "doctor", "--app", "--json"], {
      env: { ...pinnedEnv(work), FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_HELPER_SOCK: join(work, "h.sock") },
      stdout: "pipe", stderr: "pipe",
    });
    const rows = JSON.parse(result.stdout.toString()).filter((row: { name: string }) => row.name.startsWith("engine"));
    expect(rows).toEqual([
      { level: "off", name: "engine", detail: "not running", fix: "figxit start" },
      { level: "bad", name: "engine error", detail: "TypeError: runner.includes is not a function · ~/engine-error" },
    ]);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("doctor shows when the engine last crashed, and does not fail for it", () => {
  const work = mkdtempSync("/tmp/fx");
  try {
    writeFileSync(join(work, "engine-error.last"), "TypeError: from the run that crashed\n    at suggest (suggest.ts:1:1)\n");
    const at = new Date(Date.UTC(2026, 11, 19, 9, 5));
    utimesSync(join(work, "engine-error.last"), at, at);
    const result = Bun.spawnSync([process.execPath, cli, "doctor", "--app", "--json"], {
      env: { ...pinnedEnv(work), TZ: "UTC", FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_HELPER_SOCK: join(work, "h.sock") },
      stdout: "pipe", stderr: "pipe",
    });
    const row = JSON.parse(result.stdout.toString()).find((row: { name: string }) => row.name === "last error");
    expect(row).toEqual({ level: "off", name: "last error", detail: "2026-12-19 09:05 · TypeError: from the run that crashed · ~/engine-error.last" });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

async function runCli(env: Record<string, string | undefined>, ...args: string[]) {
  const child = Bun.spawn([process.execPath, cli, ...args], { env, stdout: "pipe", stderr: "pipe" });
  return { args, code: await child.exited, stderr: (await new Response(child.stderr).text()).replace(/\x1b\[[0-9;]*m/g, "") };
}

test("init with no shell name opens setup in a terminal, and prints nothing for a shell file to run", async () => {
  const work = mkdtempSync(join(tmpdir(), "figxit-shell-names-"));
  try {
    expect(await runCli(pinnedEnv(work), "init")).toEqual({ args: ["init"], code: 2, stderr: "figxit init: missing shell, use zsh, bash or fish. Run figxit init zsh\n" });
    let screen = "";
    const main = join(import.meta.dir, "../src/main.ts");
    const opened = Bun.spawn([process.execPath, main, "init"], { env: { ...pinnedEnv(work), TERM: "xterm-256color", NO_COLOR: "1" }, terminal: { cols: 100, rows: 40, data: (_terminal, chunk) => void (screen += new TextDecoder().decode(chunk)) } });
    await poll(() => (screen.length > 200 ? true : undefined));
    opened.kill();
    await opened.exited;
    expect(screen).not.toContain("missing shell");
    expect(screen).toContain("Quick Config");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 30000);

test("init refuses a shell name that only Object.prototype has", async () => {
  const work = mkdtempSync(join(tmpdir(), "figxit-shell-names-"));
  try {
    const env = { ...pinnedEnv(work), FIGXIT_ROOT: work };
    for (const name of Object.getOwnPropertyNames(Object.prototype)) {
      expect(await runCli(env, "init", name)).toEqual({ args: ["init", name], code: 2, stderr: "figxit init: unknown shell, use zsh, bash or fish. Run figxit init zsh\n" });
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 30000);

test("doctor reads a login shell named like an Object.prototype member as zsh", async () => {
  const work = mkdtempSync("/tmp/fx");
  let engine: ReturnType<typeof Bun.listen> | undefined;
  try {
    const preload = join(work, "login-shell.js");
    writeFileSync(
      preload,
      'import { mock } from "bun:test";\nimport * as os from "node:os";\nconst real = { ...os };\nmock.module("node:os", () => ({ ...real, userInfo: (options) => ({ ...real.userInfo(options), shell: process.env.LOGIN_SHELL }) }));\n',
    );
    engine = fakeEngine(work, false).engine;
    for (const name of Object.getOwnPropertyNames(Object.prototype)) {
      const env = { ...pinnedEnv(work), LOGIN_SHELL: `/bin/${name}`, FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_HELPER_SOCK: join(work, "h.sock") };
      const child = Bun.spawn([process.execPath, "--preload", preload, cli, "doctor", "--json"], { env, stdout: "pipe", stderr: "pipe" });
      const rows: { name: string; fix?: string }[] = JSON.parse(await new Response(child.stdout).text());
      expect({ name, fix: rows.find((found) => found.name === "shells")?.fix }).toEqual({ name, fix: "exec zsh" });
    }
  } finally {
    engine?.stop(true);
    rmSync(work, { recursive: true, force: true });
  }
}, 30000);

test("doctor counts no connected shell as a problem only after a shell has connected once", async () => {
  const work = mkdtempSync("/tmp/fx");
  const { engine } = fakeEngine(work, false);
  try {
    const env = { ...pinnedEnv(work), FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_HELPER_SOCK: join(work, "h.sock") };
    const level = async () => {
      const child = Bun.spawn([process.execPath, cli, "doctor", "--json"], { env, stdout: "pipe", stderr: "pipe" });
      const rows: { name: string; level: string }[] = JSON.parse(await new Response(child.stdout).text());
      return rows.find((row) => row.name === "shells")?.level;
    };
    expect(await level()).toBe("off");
    writeFileSync(join(work, "shells"), "0\n");
    expect(await level()).toBe("bad");
  } finally {
    engine.stop(true);
    rmSync(work, { recursive: true, force: true });
  }
}, 30000);

test("start with ui = inline starts only the engine and leaves the helper closed", () => {
  const work = mkdtempSync(join(tmpdir(), "figxit-start-"));
  try {
    const opened = join(work, "opened");
    writeFileSync(join(work, "open"), `#!/bin/sh\ntouch "${opened}"\n`, { mode: 0o755 });
    const env = { ...pinnedEnv(work), FIGXIT_UI: "inline", FIGXIT_ROOT: join(work, "figxit"), FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_HELPER_SOCK: join(work, "h.sock"), PATH: `${work}:${process.env.PATH}` };
    const start = Bun.spawnSync([process.execPath, cli, "start"], { env, stdout: "pipe", stderr: "pipe" });
    expect(start.stdout.toString()).toBe("• Started Figxit\n");
    expect(existsSync(opened)).toBe(false);
    expect(Bun.spawnSync([process.execPath, cli, "stop"], { env }).exitCode).toBe(0);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("an unknown command prints one line and exits 2, and help exits 0", () => {
  const unknown = Bun.spawnSync([process.execPath, cli, "frobnicate"], { stdout: "pipe", stderr: "pipe" });
  expect({ code: unknown.exitCode, out: unknown.stdout.toString(), err: unknown.stderr.toString() }).toEqual({ code: 2, out: "", err: "figxit: unknown command frobnicate. Run figxit help\n" });
  expect(Bun.spawnSync([process.execPath, cli, "help"], { stdout: "pipe" }).exitCode).toBe(0);
});

test("an unknown option or a stray word exits 2 and does nothing", () => {
  const work = mkdtempSync("/tmp/fx");
  try {
    const env = { ...pinnedEnv(work), FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_HELPER_SOCK: join(work, "h.sock") };
    const run = (...args: string[]) => {
      const result = Bun.spawnSync([process.execPath, cli, ...args], { env, stdout: "pipe", stderr: "pipe" });
      return { code: result.exitCode, err: result.stderr.toString() };
    };
    expect(run("update", "--chek")).toEqual({ code: 2, err: "figxit update: unknown option --chek. Run figxit help\n" });
    expect(run("stop", "--help").code).toBe(2);
    expect(existsSync(join(work, "stopped"))).toBe(false);
    expect(run("extras").code).toBe(2);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("doctor says when figxit stop keeps the engine from starting", () => {
  const work = mkdtempSync("/tmp/fx");
  try {
    writeFileSync(join(work, "stopped"), "");
    const env = { ...pinnedEnv(work), FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_HELPER_SOCK: join(work, "h.sock") };
    const rows: { level: string; name: string; detail: string; fix?: string }[] = JSON.parse(Bun.spawnSync([process.execPath, cli, "doctor", "--app", "--json"], { env, stdout: "pipe" }).stdout.toString());
    expect(rows.find((row) => row.name === "engine")).toEqual({ level: "bad", name: "engine", detail: "stopped", fix: "figxit start" });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("doctor right after setup says the shell is set up and a new terminal loads it", () => {
  const work = mkdtempSync("/tmp/fx");
  try {
    writeFileSync(join(work, ".zshrc"), 'eval "$(figxit init zsh)"\n');
    writeFileSync(join(work, ".bashrc"), 'eval "$(figxit init bash)"\n');
    const env = { ...pinnedEnv(work), SHELL: "/bin/zsh", ZDOTDIR: work, FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_HELPER_SOCK: join(work, "h.sock") };
    delete (env as Record<string, string | undefined>).FIGXIT_ROOT;
    const rows: { level: string; name: string; detail: string }[] = JSON.parse(Bun.spawnSync([process.execPath, cli, "doctor", "--json"], { env, stdout: "pipe" }).stdout.toString());
    expect(rows.find((row) => row.name === "this terminal")).toEqual({ level: "ok", name: "this terminal", detail: "loads in a new terminal" });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 30000);

test("doctor names the desktop the helper reports", async () => {
  const work = mkdtempSync("/tmp/fx");
  const server = Bun.listen({
    unix: join(work, "h.sock"),
    socket: { data(socket) { socket.write('{"placeable":true,"desktop":"hyprland"}\n'); } },
  });
  try {
    const env = { ...pinnedEnv(work), FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_HELPER_SOCK: join(work, "h.sock") };
    const child = Bun.spawn([process.execPath, cli, "doctor", "--json"], { env, stdout: "pipe" });
    const rows: { name: string; detail: string }[] = JSON.parse(await new Response(child.stdout).text());
    expect(rows.find((row) => row.name === "desktop")?.detail).toBe("Hyprland");
  } finally {
    server.stop(true);
    rmSync(work, { recursive: true, force: true });
  }
}, 30000);

test("init from a source checkout loads that checkout's shell scripts, not a build", () => {
  const env = { ...process.env, FIGXIT_ROOT: join(import.meta.dir, "../../dist/figxit"), FIGXIT_CONFIG: "/dev/null", FIGXIT_SYSTEM_CONFIG: "/dev/null" };
  const child = Bun.spawnSync([process.execPath, cli, "init", "zsh"], { env, stdout: "pipe" });
  expect(child.stdout.toString()).toBe(`unset FIGXIT_ROOT\ntypeset -gA _figxit_keys=($'\\e[B' figxit-down $'\\eOB' figxit-down $'\\e[A' figxit-up $'\\eOA' figxit-up $'\\t' figxit-tab $'\\r' figxit-enter $'\\e' figxit-esc $'\\e\\e' figxit-esc-esc $'\\x0f' figxit-update)\nsource '${join(import.meta.dir, "../../shell/zsh/figxit.zsh")}'\n`);
});

test("a folder that holds only the IDE-style helper counts as the install, as make dev builds it", () => {
  const work = mkdtempSync(join(tmpdir(), "figxit-root-"));
  try {
    const helper = process.platform === "darwin" ? join(work, "FigxitHelper.app") : join(work, "bin/figxit-helper");
    const script = `import { installRoot } from ${JSON.stringify(join(import.meta.dir, "../src/paths.ts"))}; console.log(installRoot());`;
    const root = () => Bun.spawnSync([process.execPath, "-e", script], { env: { ...process.env, FIGXIT_ROOT: work }, stdout: "pipe" }).stdout.toString().trim();
    expect(root()).not.toBe(work);
    mkdirSync(helper, { recursive: true });
    expect(root()).toBe(work);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("status --geometry reports only the last popup measurements", async () => {
  const work = mkdtempSync("/tmp/fx");
  const path = join(work, "h.sock");
  let reply = {};
  const server = Bun.listen({ unix: path, socket: { data(socket) { socket.write(JSON.stringify(reply) + "\n"); } } });
  const run = async (...flags: string[]) => {
    const proc = Bun.spawn([process.execPath, cli, "status", "--geometry", ...flags], {
      env: { ...pinnedEnv(work), FIGXIT_HELPER_SOCK: path }, stdout: "pipe", stderr: "pipe",
    });
    return { text: await new Response(proc.stdout).text(), code: await proc.exited };
  };
  try {
    expect(JSON.parse((await run("--json")).text).error).toContain("No popup");
    const geometry = { terminal: "Ghostty", desktop: "gnome", scale: 1.25, source: "ax", balance: "off", cols: 80, rows: 24,
      cellWidth: 8, cellHeight: 20, insetX: 2, insetY: 2, popupX: 60, popupY: 90, gap: 6 };
    reply = { ...geometry, items: ["private"], line: "private" };
    expect(JSON.parse((await run("--json")).text)).toEqual(geometry);
    const result = await run();
    expect(result.code).toBe(0);
    expect(result.text).toContain("focused pane");
    expect(result.text).toMatch(/Cursor gap\s+6/);
    expect(result.text).not.toContain("private");
  } finally {
    server.stop(true);
    rmSync(work, { recursive: true, force: true });
  }
  expect((await run("--json")).code).toBe(1);
});
