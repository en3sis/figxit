import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { figxit } from "../src/figxit/figxit";
import { pinnedEnv } from "./env";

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
      { level: "bad", name: "engine", detail: join(work, "e.sock") },
      { level: "bad", name: "engine error", detail: "TypeError: runner.includes is not a function, details in ~/engine-error" },
    ]);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

async function runCli(env: Record<string, string | undefined>, ...args: string[]) {
  const child = Bun.spawn([process.execPath, cli, ...args], { env, stdout: "pipe", stderr: "pipe" });
  return { args, code: await child.exited, stderr: (await new Response(child.stderr).text()).replace(/\x1b\[[0-9;]*m/g, "") };
}

test("extras add refuses a name that only Object.prototype has, and downloads nothing", async () => {
  const work = mkdtempSync(join(tmpdir(), "figxit-extra-names-"));
  const requests: string[] = [];
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      requests.push(new URL(request.url).pathname);
      return new Response("", { status: 404 });
    },
  });
  try {
    writeFileSync(join(work, "extras.json"), JSON.stringify({ aws: { file: "aws.tar.gz", sha256: "0".repeat(64), bytes: 1, size: 1 } }));
    const env = { ...pinnedEnv(work), FIGXIT_EXTRAS_MANIFEST: join(work, "extras.json"), FIGXIT_EXTRAS_URL: server.url.href };
    for (const name of Object.getOwnPropertyNames(Object.prototype)) {
      expect(await runCli(env, "extras", "add", name)).toEqual({ args: ["extras", "add", name], code: 1, stderr: `figxit: ${name} is not an extra\n` });
    }
    expect(requests).toEqual([]);
  } finally {
    server.stop(true);
    rmSync(work, { recursive: true, force: true });
  }
}, 30000);

test("init refuses a shell name that only Object.prototype has", async () => {
  const work = mkdtempSync(join(tmpdir(), "figxit-shell-names-"));
  try {
    const env = { ...pinnedEnv(work), FIGXIT_APP: work };
    for (const name of Object.getOwnPropertyNames(Object.prototype)) {
      expect(await runCli(env, "init", name)).toEqual({ args: ["init", name], code: 1, stderr: "figxit init: give one of zsh, bash, fish. For example: figxit init zsh\n" });
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 30000);

test("doctor reads a login shell named like an Object.prototype member as zsh", async () => {
  const work = mkdtempSync("/tmp/fx");
  try {
    // The login shell comes from the password database, which a test cannot change.
    const preload = join(work, "login-shell.js");
    writeFileSync(
      preload,
      'import { mock } from "bun:test";\nimport * as os from "node:os";\nconst real = { ...os };\nmock.module("node:os", () => ({ ...real, userInfo: (options) => ({ ...real.userInfo(options), shell: process.env.LOGIN_SHELL }) }));\n',
    );
    for (const name of Object.getOwnPropertyNames(Object.prototype)) {
      const env = { ...pinnedEnv(work), LOGIN_SHELL: `/bin/${name}`, FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_HELPER_SOCK: join(work, "h.sock") };
      const child = Bun.spawn([process.execPath, "--preload", preload, cli, "doctor", "--json"], { env, stdout: "pipe", stderr: "pipe" });
      const rows: { name: string; detail: string }[] = JSON.parse(await new Response(child.stdout).text());
      const detail = (row: string) => rows.find((found) => found.name === row)?.detail;
      expect({ name, shells: detail("shells connected"), integration: detail("shell integration") }).toEqual({
        name,
        shells: "none, run exec zsh in each open terminal",
        integration: 'not loaded, add to ~/.zshrc: eval "$(figxit init zsh)"',
      });
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}, 30000);
