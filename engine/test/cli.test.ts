import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { figxit } from "../src/figxit/figxit";
import { pinnedEnv } from "./env";

const cli = join(import.meta.dir, "../src/main.ts");
const fish = Bun.which("fish");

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

test("init quotes the app path, so the shell runs nothing from the folder name", () => {
  const work = mkdtempSync(join(tmpdir(), "figxit-init-"));
  try {
    const app = join(work, "Jo's \"Apps\" $(touch ran) `touch ran` \\' $HOME", "Figxit.app");
    for (const shell of ["zsh", "bash", "fish"]) {
      mkdirSync(join(app, "Contents/Resources/shell", shell), { recursive: true });
      writeFileSync(join(app, "Contents/Resources/shell", shell, `figxit.${shell}`), 'echo "app=$FIGXIT_APP"\n');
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
        env: { HOME: work, PATH: "/usr/bin:/bin", FIGXIT_APP: app, FX_BUN: process.execPath, FX_CLI: cli },
        stdout: "pipe", stderr: "pipe",
      });
      expect(`${shell}: ${result.stdout}`).toBe(`${shell}: app=${app}\nafter\n`);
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
    writeFileSync(join(work, ".config/zsh/.zshrc"), `# eval "$('/Volumes/Figxit/Figxit.app/Contents/MacOS/figxit-engine' init zsh)"\neval "$(figxit init zsh)"\n`);
    writeFileSync(join(work, "xdg/fish/conf.d/figxit.fish"), "status is-interactive; and figxit init fish | source\n");
    const result = Bun.spawnSync([process.execPath, cli, "doctor", "--app", "--json"], {
      env: { HOME: work, PATH: process.env.PATH ?? "/usr/bin:/bin", XDG_CONFIG_HOME: join(work, "xdg"), FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_HELPER_SOCK: join(work, "h.sock") },
      stdout: "pipe", stderr: "pipe",
    });
    const rows: { level: string; name: string; detail: string }[] = JSON.parse(result.stdout.toString());
    expect(rows.find((row) => row.name === "zsh")).toMatchObject({ level: "ok", detail: expect.stringContaining("loaded from ~/.config/zsh/.zshrc") });
    if (fish) expect(rows.find((row) => row.name === "fish")).toMatchObject({ level: "ok", detail: expect.stringContaining("loaded from ~/xdg/fish/conf.d/figxit.fish") });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 30000);

test("doctor's bash hint names the file Set Up writes to", () => {
  const work = mkdtempSync(join(tmpdir(), "figxit-rc-"));
  try {
    mkdirSync(join(work, "bin"));
    writeFileSync(join(work, "bin/bash"), "#!/bin/sh\necho 'GNU bash, version 5.2.0'\n", { mode: 0o755 });
    const hint = () => {
      const result = Bun.spawnSync([process.execPath, cli, "doctor", "--app"], {
        env: { HOME: work, PATH: `${join(work, "bin")}:/usr/bin:/bin`, FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_HELPER_SOCK: join(work, "h.sock") },
        stdout: "pipe", stderr: "pipe",
      });
      return /not set up, add to (\S+): eval "\$\(figxit init bash\)"/.exec(result.stdout.toString())?.[1];
    };
    expect(hint()).toBe("~/.bash_profile");
    writeFileSync(join(work, ".profile"), "export EDITOR=vi\n");
    expect(hint()).toBe("~/.profile");
    writeFileSync(join(work, ".profile"), ". ~/.bashrc\n");
    expect(hint()).toBe("~/.bashrc");
    writeFileSync(join(work, ".bash_login"), "export PAGER=less\n");
    expect(hint()).toBe("~/.bash_login");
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
    expect(job.row).toMatchObject({ level: "ok", detail: expect.stringContaining("loaded from ~/.config/zsh/.zshrc") });
    expect(job.ms).toBeLessThan(plain.ms * 2 + 1000);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 30000);

test("doctor stops waiting for a slow ~/.zshenv after 2 seconds", () => {
  const work = mkdtempSync(join(tmpdir(), "figxit-rc-"));
  try {
    writeFileSync(join(work, ".zshrc"), 'eval "$(figxit init zsh)"\n');
    const plain = doctorZsh(work);
    writeFileSync(join(work, ".zshenv"), "trap '' TERM\nexport ZDOTDIR=\"$HOME/z\"\nrepeat 300 sleep 0.1\n");
    const slow = doctorZsh(work);
    expect(slow.row).toMatchObject({ level: "ok", detail: expect.stringContaining("loaded from ~/.zshrc") });
    expect(slow.ms).toBeLessThan(plain.ms * 2 + 3000);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 30000);

test("doctor says when zsh's line points to a missing Figxit", () => {
  const work = mkdtempSync(join(tmpdir(), "figxit-rc-"));
  try {
    const engine = join(work, "gone/Figxit.app/Contents/MacOS/figxit-engine");
    writeFileSync(join(work, ".zshrc"), `eval "$('${engine}' init zsh)"\n`);
    const result = Bun.spawnSync([process.execPath, cli, "doctor", "--app", "--json"], {
      env: { HOME: work, PATH: process.env.PATH ?? "/usr/bin:/bin", FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_HELPER_SOCK: join(work, "h.sock") },
      stdout: "pipe", stderr: "pipe",
    });
    const rows: { level: string; name: string; detail: string }[] = JSON.parse(result.stdout.toString());
    expect(rows.find((row) => row.name === "zsh")).toMatchObject({ level: "bad", detail: expect.stringContaining(`~/.zshrc points to a missing Figxit at ${engine}`) });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 30000);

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

test("help and completions expose the open command", () => {
  const result = Bun.spawnSync([process.execPath, cli, "--help"], { stdout: "pipe", stderr: "pipe" });
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).toContain("figxit open");
  expect(figxit.subcommands?.some((command) => command.name === "open")).toBe(true);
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
      detail: "allowed, the popup works in split panes (Cmd+D), and in VS Code and Cursor once their setting is on in Figxit Settings",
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
    expect(result.err).toContain("the popup helper did not answer");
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
    expect(result.err).toContain("the popup helper did not answer");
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
    expect([result.code, result.out, result.err]).toEqual([0, "figxit stopped\n", ""]);
  } finally {
    helper.stop(true);
    engine.stop(true);
    rmSync(work, { recursive: true, force: true });
  }
}, 20000);

test("stop with an engine but no helper: writes the stopped flag and stops the engine with a T line", async () => {
  const work = mkdtempSync("/tmp/fx");
  const { engine, received } = fakeEngine(work, true);
  try {
    const result = await stop(work);
    expect([result.code, result.out, result.err]).toEqual([0, "figxit stopped\n", ""]);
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
    const env = { ...pinnedEnv(work), FIGXIT_APP: work, FIGXIT_HELPER_SOCK: join(work, "h.sock"), FIGXIT_SOCK: join(work, "e.sock") };
    const plain = Bun.spawnSync([process.execPath, cli, "doctor"], { env, stdout: "pipe", stderr: "pipe" });
    expect(plain.stdout.toString()).toMatch(/^ok\s+app bundle/m);
    expect(plain.stdout.toString()).toMatch(/^--\s+popup helper/m);
    expect(plain.exitCode).toBe(1);
    expect(Bun.spawnSync([process.execPath, cli, "doctor", "--json"], { env, stdout: "pipe", stderr: "pipe" }).exitCode).toBe(0);
  } finally {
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
