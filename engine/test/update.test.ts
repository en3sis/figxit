import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { autoInstalls, availableUpdate, startAutoUpdate, check, CHECK_EVERY, due, install, missingHelper, newer, readState, releaseBases, updateDetail, upgradeCommand } from "../src/update";
import { whatChanged } from "../src/update-command";
import { linkedRoot, replaced } from "../src/paths";
import { updateMark } from "../src/update-mark";
import { figxit } from "../src/figxit/figxit";

describe("update", () => {
  test("compares versions by number", () => {
    expect(newer("0.10.0", "0.9.9")).toBe(true);
    expect(newer("v0.8.2", "0.8.1")).toBe(true);
    expect(newer("0.8.1", "0.8.1")).toBe(false);
    expect(newer("0.8.0", "0.8.1")).toBe(false);
    expect(newer("not a version", "0.8.1")).toBe(false);
  });

  test("orders previews before their release and by number", () => {
    expect(newer("2.0.0-preview.1", "0.8.1")).toBe(true);
    expect(newer("2.0.0-preview.10", "2.0.0-preview.9")).toBe(true);
    expect(newer("2.0.0", "2.0.0-preview.10")).toBe(true);
    expect(newer("2.0.0-preview.2", "2.0.0")).toBe(false);
    expect(newer("2.0.0-preview.1", "2.0.0-preview.1")).toBe(false);
    expect(newer("2.0.0-preview", "2.0.0-preview.1")).toBe(false);
  });

  let published = "0.9.0\n";
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request) => (new URL(request.url).pathname === "/version" ? new Response(published) : new Response("", { status: 404 })) });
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
    expect(await availableUpdate([base], "0.8.1")).toEqual({ version: "0.9.0", base });
    expect(await availableUpdate([base], "0.9.0")).toBeNull();
    published = "<html>";
    await expect(availableUpdate([base], "0.8.1")).rejects.toThrow("does not hold a version");
    await expect(availableUpdate([`${base}/missing`], "0.8.1")).rejects.toThrow("404");
  });
});

describe("previews", () => {
  const releases: Record<string, string> = {};
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request) => (request.url in releases ? new Response(releases[request.url]) : new Response("", { status: 404 })) });
  afterAll(() => server.stop(true));
  const stable = `http://localhost:${server.port}/latest`;
  const preview = `http://localhost:${server.port}/preview`;
  const publish = (base: string, version: string) => (releases[`${base}/version`] = version);

  test("a stable install is never offered a preview", async () => {
    const pinned = process.env.FIGXIT_BASE_URL;
    delete process.env.FIGXIT_BASE_URL;
    const bases = [releaseBases("0.8.1"), releaseBases("2.0.0-preview.1")];
    if (pinned !== undefined) process.env.FIGXIT_BASE_URL = pinned;
    expect(bases[1]).toEqual(["https://github.com/en3sis/figxit/releases/download/preview", "https://github.com/en3sis/figxit/releases/latest/download"]);
    expect(bases[0]).toEqual(["https://github.com/en3sis/figxit/releases/latest/download"]);
    publish(stable, "2.0.0-preview.1");
    expect(await availableUpdate([stable], "0.8.1")).toBeNull();
    expect(updateMark({ latest: "2.0.0-preview.1" }, "notify", 0, Date.now(), "0.8.1")).toBeNull();
  });

  test("a preview install gets later previews, then the stable release", async () => {
    publish(preview, "2.0.0-preview.2");
    publish(stable, "0.8.1");
    expect(await availableUpdate([preview, stable], "2.0.0-preview.1")).toEqual({ version: "2.0.0-preview.2", base: preview });
    expect(updateMark({ latest: "2.0.0-preview.2" }, "notify", 0, Date.now(), "2.0.0-preview.1")).toEqual({ state: "available", version: "2.0.0-preview.2" });
    publish(stable, "2.0.0");
    expect(await availableUpdate([preview, stable], "2.0.0-preview.2")).toEqual({ version: "2.0.0", base: stable });
  });

  test("a preview install still finds an update when one channel can't be reached", async () => {
    publish(preview, "2.0.0-preview.2");
    expect(await availableUpdate([preview, `${stable}/missing`], "2.0.0-preview.1")).toEqual({ version: "2.0.0-preview.2", base: preview });
    await expect(availableUpdate([`${preview}/missing`, `${stable}/missing`], "2.0.0-preview.1")).rejects.toThrow("404");
  });
});

describe("update checks", () => {
  let asked = 0;
  let published = "99.0.0\n";
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => (asked++, new Response(published)) });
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

  test("a check runs at most once in 4 hours and stores the latest version", async () => {
    const now = 1_000_000_000_000;
    expect((await check(now, [base], state)).latest).toBe("99.0.0");
    expect(readState(state)).toEqual({ latest: "99.0.0", checked: now });
    await check(now + CHECK_EVERY - 1, [base], state);
    expect(asked).toBe(1);
    await check(now + CHECK_EVERY, [base], state);
    expect(asked).toBe(2);
    expect(due({ checked: now }, now - 1)).toBe(true);
  });

  test("with updates = off nothing is checked", async () => {
    writeFileSync(process.env.FIGXIT_CONFIG!, "updates = off\n");
    expect(await check(Date.now(), [base], state)).toEqual({});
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
    const run = Bun.spawn([process.execPath, join(import.meta.dir, "../src/main.ts"), "update"], { env: { ...process.env, FIGXIT_BASE_URL: base, FIGXIT_SPECS_KEY: "", FIGXIT_SOCK: join(work, "e.sock") }, stdout: "pipe", stderr: "pipe" });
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
    expect(await check(Date.now(), ["http://127.0.0.1:9"], state)).toEqual({});
    published = "<html>";
    expect(await check(Date.now(), [base], state)).toEqual({});
    expect(() => readFileSync(state)).toThrow();
  });
});

describe("how Figxit was installed", () => {
  test("figxit update installs the same version again only when IDE-style was left out", async () => {
    const root = mkdtempSync(join(tmpdir(), "figxit-root-"));
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("2.0.0\n") });
    const bases = [`http://127.0.0.1:${server.port}`];
    mkdirSync(join(root, "share"));
    expect(await missingHelper(bases, root, "2.0.0")).toBeNull();
    writeFileSync(join(root, "share/helper-missing"), "");
    expect((await missingHelper(bases, root, "2.0.0"))?.version).toBe("2.0.0");
    expect(await missingHelper(bases, root, "2.0.1")).toBeNull();
    server.stop(true);
    rmSync(root, { recursive: true });
  });

  test("figxit update waits for the packages of IDE-style before it installs the same version again", async () => {
    const root = mkdtempSync(join(tmpdir(), "figxit-root-"));
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("2.0.0\n") });
    const bases = [`http://127.0.0.1:${server.port}`];
    const path = process.env.PATH;
    const ldd = (line: string) => writeFileSync(join(root, "tools/ldd"), `#!/bin/sh\n[ -f "$2" ] && echo "${line}"\n`, { mode: 0o755 });
    for (const folder of ["share", "lib", "tools"]) mkdirSync(join(root, folder));
    writeFileSync(join(root, "share/helper-missing"), "");
    writeFileSync(join(root, "lib/libQt6Gui.so.6"), "");
    process.env.PATH = `${join(root, "tools")}:${path}`;
    try {
      ldd("libEGL.so.1 => not found");
      expect(await missingHelper(bases, root, "2.0.0")).toBeNull();
      ldd("libEGL.so.1 => /lib/libEGL.so.1");
      expect((await missingHelper(bases, root, "2.0.0"))?.version).toBe("2.0.0");
    } finally {
      process.env.PATH = path;
      server.stop(true);
      rmSync(root, { recursive: true });
    }
  });

  test("after brew upgrade the old engine sees it was replaced", () => {
    const brew = realpathSync(mkdtempSync(join(tmpdir(), "figxit-brew-")));
    const keg = (version: string) => join(brew, "Cellar/figxit", version, "libexec");
    mkdirSync(keg("2.0.0"), { recursive: true });
    mkdirSync(join(brew, "opt"));
    symlinkSync(join(brew, "Cellar/figxit/2.0.0"), join(brew, "opt/figxit"));
    expect(linkedRoot(keg("2.0.0"))).toBe(join(brew, "opt/figxit/libexec"));
    expect(replaced(keg("2.0.0"))).toBe(false);
    mkdirSync(keg("2.0.1"), { recursive: true });
    rmSync(join(brew, "opt/figxit"));
    expect(replaced(keg("2.0.0"))).toBe(false);
    symlinkSync(join(brew, "Cellar/figxit/2.0.1"), join(brew, "opt/figxit"));
    expect(replaced(keg("2.0.0"))).toBe(true);
    expect(replaced("/home/me/.local/lib/figxit")).toBe(false);
    rmSync(brew, { recursive: true });
  });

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
