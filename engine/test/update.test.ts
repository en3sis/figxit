import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { version } from "../package.json";
import { autoInstalls, availableUpdate, startAutoUpdate, check, DAY, due, install, newer, readState, updateDetail, upgradeCommand, whatChanged } from "../src/update";
import { figxit } from "../src/figxit/figxit";

describe("update", () => {
  test("compares versions by number", () => {
    expect(newer("0.10.0", "0.9.9")).toBe(true);
    expect(newer("v0.8.2", "0.8.1")).toBe(true);
    expect(newer("0.8.1", "0.8.1")).toBe(false);
    expect(newer("0.8.0", "0.8.1")).toBe(false);
    expect(newer("not a version", "0.8.1")).toBe(false);
  });

  let published = "0.9.0\n";
  const server = Bun.serve({ port: 0, fetch: (request) => (new URL(request.url).pathname === "/version" ? new Response(published) : new Response("", { status: 404 })) });
  afterAll(() => server.stop(true));

  test("after an update Figxit points to figxit changelog, a command it has", () => {
    process.env.NO_COLOR = "1";
    const command = /Run (figxit \S+)$/.exec(whatChanged())?.[1];
    delete process.env.NO_COLOR;
    expect(command).toBe("figxit changelog");
    expect(figxit.subcommands?.some((sub: { name: unknown }) => sub.name === "changelog")).toBe(true);
  });

  test("reads the published version and offers it only when it is newer", async () => {
    const base = `http://localhost:${server.port}`;
    expect(await availableUpdate(base, "0.8.1")).toBe("0.9.0");
    expect(await availableUpdate(base, "0.9.0")).toBeNull();
    published = "<html>";
    await expect(availableUpdate(base, "0.8.1")).rejects.toThrow("does not hold a version");
    await expect(availableUpdate(`${base}/missing`, "0.8.1")).rejects.toThrow("404");
  });
});

describe("update checks", () => {
  let asked = 0;
  let published = "99.0.0\n";
  const server = Bun.serve({ port: 0, fetch: () => (asked++, new Response(published)) });
  const base = `http://localhost:${server.port}`;
  let work = "";
  let state = "";
  beforeEach(() => {
    work = mkdtempSync(join(tmpdir(), "figxit-updates-"));
    state = join(work, "updates.json");
    process.env.FIGXIT_CONFIG = join(work, "config");
    asked = 0;
    published = "99.0.0\n";
  });
  afterEach(() => {
    delete process.env.FIGXIT_CONFIG;
    rmSync(work, { recursive: true, force: true });
  });
  afterAll(() => server.stop(true));

  test("a check runs at most once in 24 hours and stores the latest version", async () => {
    const now = 1_000_000_000_000;
    expect((await check(now, base, state)).latest).toBe("99.0.0");
    expect(readState(state)).toEqual({ latest: "99.0.0", checked: now });
    await check(now + DAY - 1, base, state);
    expect(asked).toBe(1);
    await check(now + DAY, base, state);
    expect(asked).toBe(2);
    expect(due({ checked: now }, now - 1)).toBe(true);
  });

  test("with updates = off nothing is checked", async () => {
    writeFileSync(process.env.FIGXIT_CONFIG!, "updates = off\n");
    expect(await check(Date.now(), base, state)).toEqual({});
    expect(asked).toBe(0);
    expect(updateDetail("off", { latest: "99.0.0" }, Date.now())).toBe("off");
  });

  test("the helper's scheduled check reports nothing when updates = off, and a check by hand still does", async () => {
    writeFileSync(process.env.FIGXIT_CONFIG!, "updates = off\n");
    const run = (...args: string[]) =>
      new Response(Bun.spawn([process.execPath, join(import.meta.dir, "../src/main.ts"), "update", ...args], { env: { ...process.env, FIGXIT_BASE_URL: base, FIGXIT_SOCK: join(work, "e.sock") }, stdout: "pipe" }).stdout).text();
    expect(await run("--check", "--scheduled")).toBe("");
    expect(await run("--check")).toBe("99.0.0\n");
  });

  test("update from a source checkout says to pull, and installs nothing", async () => {
    const run = Bun.spawn([process.execPath, join(import.meta.dir, "../src/main.ts"), "update"], { env: { ...process.env, FIGXIT_BASE_URL: base, FIGXIT_SOCK: join(work, "e.sock") }, stdout: "pipe", stderr: "pipe" });
    expect(await new Response(run.stdout).text()).toBe("Figxit v99.0.0 is out. Run git pull\n");
    expect(await run.exited).toBe(0);
  });

  test("auto installs only an install of its own, and tries each version once", () => {
    writeFileSync(process.env.FIGXIT_CONFIG!, "updates = auto\n");
    expect([autoInstalls("own"), autoInstalls("brew"), autoInstalls("package"), autoInstalls("source")]).toEqual([true, false, false, false]);
    expect(startAutoUpdate({ latest: "99.0.0" }, "brew", state)).toBe(false);
    expect(startAutoUpdate({ latest: "99.0.0", attempted: "99.0.0" }, "own", state)).toBe(false);
    writeFileSync(process.env.FIGXIT_CONFIG!, "updates = notify\n");
    expect(startAutoUpdate({ latest: "99.0.0" }, "own", state)).toBe(false);
    expect(() => readFileSync(state)).toThrow();
  });

  test("a failed check is silent and is tried again next time", async () => {
    expect(await check(Date.now(), "http://127.0.0.1:9", state)).toEqual({});
    published = "<html>";
    expect(await check(Date.now(), base, state)).toEqual({});
    expect(() => readFileSync(state)).toThrow();
  });
});

describe("how Figxit was installed", () => {
  test("Homebrew and distro packages are told apart from an install of its own", () => {
    expect(install("/opt/homebrew/Cellar/figxit/1.4.0/bin/figxit-engine", true)).toBe("brew");
    expect(install("/usr/local/Cellar/figxit/1.4.0/bin/figxit-engine", true)).toBe("brew");
    expect(install("/home/linuxbrew/.linuxbrew/bin/figxit-engine", true)).toBe("brew");
    expect(install("/usr/lib/figxit/bin/figxit-engine", true)).toBe("package");
    expect(install("/usr/local/lib/figxit/bin/figxit-engine", true)).toBe("own");
    expect(install("/home/me/.local/lib/figxit/bin/figxit-engine", true)).toBe("own");
    expect(install("/Applications/Figxit.app/Contents/MacOS/figxit-engine", true)).toBe("own");
    expect(upgradeCommand("own")).toBe("figxit update");
    expect(install("/opt/homebrew/bin/bun", false)).toBe("source");
    expect(upgradeCommand("brew")).toBe("brew upgrade figxit");
  });
});
