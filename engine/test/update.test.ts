import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { version } from "../package.json";
import { autoInstalls, availableUpdate, startAutoUpdate, check, DAY, due, install, MAC_ARCHIVE, newer, notice, readState, replaceApp, updateDetail, upgradeCommand } from "../src/update";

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

  test.skipIf(process.platform !== "darwin")("on macOS, update from a source checkout says to run the installed app", async () => {
    const run = Bun.spawn([process.execPath, join(import.meta.dir, "../src/main.ts"), "update"], { env: { ...process.env, FIGXIT_BASE_URL: base, FIGXIT_SOCK: join(work, "e.sock") }, stdout: "pipe", stderr: "pipe" });
    expect(await new Response(run.stderr).text()).toBe("figxit update: run it from the installed Figxit.app\n");
    expect(await run.exited).toBe(1);
  });

  test("auto installs only an install of its own or a Homebrew cask, and tries each version once", () => {
    writeFileSync(process.env.FIGXIT_CONFIG!, "updates = auto\n");
    expect([autoInstalls("own", "linux"), autoInstalls("own", "darwin"), autoInstalls("cask", "darwin"), autoInstalls("brew", "linux"), autoInstalls("package", "linux"), autoInstalls("source", "linux")]).toEqual([true, true, true, false, false, false]);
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

describe("the update notice", () => {
  const now = 1_000_000_000_000;

  test("names a newer version and the command that installs it", () => {
    expect(notice({ latest: "99.0.0" }, "own", now)).toEqual({ key: "99.0.0", version: "99.0.0", before: "Figxit ", after: " is out: figxit update" });
    expect(notice({ latest: "99.0.0" }, "brew", now)?.after).toBe(" is out: brew upgrade figxit");
    expect(notice({ latest: "99.0.0" }, "package", now)?.after).toBe(" is out: update Figxit with your system's package manager");
    expect(notice({ latest: version }, "own", now)).toBeNull();
    expect(notice({ latest: "99.0.0; rm -rf ~" }, "own", now)).toBeNull();
    expect(notice({}, "own", now)).toBeNull();
  });

  test("says the update finished for a day after it ran", () => {
    const updated = { updated: version, updatedAt: now, latest: version };
    expect(notice(updated, "own", now + 1000)?.after).toBe(". Open a new terminal to use it.");
    expect(notice(updated, "own", now + DAY)).toBeNull();
  });
});

describe("how Figxit was installed", () => {
  test("Homebrew and distro packages are told apart from an install of its own", () => {
    expect(install("/opt/homebrew/Cellar/figxit/1.4.0/bin/figxit-engine", true)).toBe("brew");
    expect(install("/usr/local/Cellar/figxit/1.4.0/bin/figxit-engine", true)).toBe("brew");
    expect(install("/home/linuxbrew/.linuxbrew/bin/figxit-engine", true)).toBe("brew");
    expect(install("/usr/lib/figxit/Figxit.app/Contents/MacOS/figxit-engine", true)).toBe("package");
    expect(install("/usr/local/lib/figxit/figxit-engine", true)).toBe("own");
    expect(install("/home/me/.local/lib/figxit/Figxit.app/Contents/MacOS/figxit-engine", true, [])).toBe("own");
    expect(install("/Applications/Figxit.app/Contents/MacOS/figxit-engine", true, [])).toBe("own");
    expect(install("/Applications/Figxit.app/Contents/MacOS/figxit-engine", true, [tmpdir()])).toBe("cask");
    expect(upgradeCommand("cask")).toBe("figxit update");
    expect(install("/opt/homebrew/bin/bun", false)).toBe("source");
    expect(upgradeCommand("brew")).toBe("brew upgrade figxit");
  });
});

describe.skipIf(process.platform !== "darwin")("updating the Mac app", () => {
  let work = "";
  let files: Record<string, string> = {};
  const server = Bun.serve({ port: 0, fetch: (request) => {
    const body = files[new URL(request.url).pathname.slice(1)];
    return body === undefined ? new Response("", { status: 404 }) : new Response(Bun.file(body));
  } });
  const base = `http://localhost:${server.port}`;
  afterAll(() => server.stop(true));
  beforeEach(() => {
    work = mkdtempSync(join(tmpdir(), "figxit-mac-update-"));
  });
  afterEach(() => rmSync(work, { recursive: true, force: true }));

  function bundle(dir: string, release: string, signed = true): string {
    const app = join(dir, "Figxit.app");
    mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
    mkdirSync(join(app, "Contents/Resources"), { recursive: true });
    copyFileSync("/usr/bin/true", join(app, "Contents/MacOS/figxit"));
    writeFileSync(join(app, "Contents/Resources/release"), release);
    writeFileSync(join(app, "Contents/Info.plist"), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>figxit</string><key>CFBundleIdentifier</key><string>dev.figxit.test</string></dict></plist>`);
    if (signed) Bun.spawnSync(["codesign", "--force", "--sign", "-", app]);
    else Bun.spawnSync(["codesign", "--remove-signature", join(app, "Contents/MacOS/figxit")]);
    return app;
  }

  function publish(release: string, signed = true, sums?: string) {
    const dir = join(work, `published-${release}`);
    mkdirSync(dir);
    bundle(dir, release, signed);
    Bun.spawnSync(["tar", "-czf", MAC_ARCHIVE, "Figxit.app"], { cwd: dir, env: { ...process.env, COPYFILE_DISABLE: "1" } });
    const archive = join(dir, MAC_ARCHIVE);
    const listed = join(dir, "SHA256SUMS");
    writeFileSync(listed, sums ?? `${new Bun.CryptoHasher("sha256").update(readFileSync(archive)).digest("hex")}  ${MAC_ARCHIVE}\n`);
    files = { [MAC_ARCHIVE]: archive, SHA256SUMS: listed };
  }

  test("replaces the installed app with the signed release and leaves nothing behind", async () => {
    const installed = join(work, "Applications");
    const app = bundle(installed, "old");
    publish("new");
    await replaceApp(app, base);
    expect(readFileSync(join(app, "Contents/Resources/release"), "utf8")).toBe("new");
    expect(readdirSync(installed)).toEqual(["Figxit.app"]);
  });

  test("keeps the installed app when the download does not match SHA256SUMS or is not signed", async () => {
    const installed = join(work, "Applications");
    const app = bundle(installed, "old");
    publish("tampered", true, `${"0".repeat(64)}  ${MAC_ARCHIVE}\n`);
    await expect(replaceApp(app, base)).rejects.toThrow("does not match SHA256SUMS");
    publish("unsigned", false);
    await expect(replaceApp(app, base)).rejects.toThrow("is not signed");
    expect(readFileSync(join(app, "Contents/Resources/release"), "utf8")).toBe("old");
    expect(readdirSync(installed)).toEqual(["Figxit.app"]);
  });

  test("a release with no Mac archive says where to download Figxit", async () => {
    const app = bundle(join(work, "Applications"), "old");
    files = {};
    await expect(replaceApp(app, base)).rejects.toThrow("Download Figxit from https://github.com/en3sis/figxit/releases/latest");
    expect(existsSync(app)).toBe(true);
  });
});
