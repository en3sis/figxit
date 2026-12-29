import { expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pinnedEnv } from "./env";
import { temp } from "./temp";

const installer = join(import.meta.dir, "../../install/install.sh");
const getter = join(import.meta.dir, "../../install/get.sh");

function setup() {
  const work = temp(mkdtempSync(join(tmpdir(), "figxit-install-")));
  const from = join(work, "download/figxit");
  mkdirSync(join(from, "bin"), { recursive: true });
  mkdirSync(join(from, "share"));
  writeFileSync(join(from, "bin/figxit-engine"), `#!/bin/sh\necho "$@" >>"${work}/engine.log"\n`, { mode: 0o755 });
  writeFileSync(join(from, "share/release"), "new");
  mkdirSync(join(work, "tools"));
  for (const tool of ["pkill", "pgrep", "gsettings"]) writeFileSync(join(work, "tools", tool), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const env = {
    ...pinnedEnv(work),
    HOME: work,
    FIGXIT_PREFIX: join(work, "lib/figxit"),
    FIGXIT_BIN: join(work, "bin"),
    FIGXIT_OLD_APPS: join(work, "old/Figxit.app"),
    FIGXIT_SOCK: join(work, "state/engine.sock"),
    PATH: `${join(work, "tools")}:/usr/bin:/bin`,
  };
  const run = (...args: string[]) => {
    const result = Bun.spawnSync(["bash", installer, ...args], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    return { code: result.exitCode, out: result.stdout.toString() + result.stderr.toString() };
  };
  return { work, from, env, run };
}

test("install puts Figxit in its folder, links the figxit command and moves earlier installs", () => {
  const { work, from, run } = setup();
  mkdirSync(join(work, "lib/figxit/Figxit.app"), { recursive: true });
  const result = run("--from", from);
  expect(result.code).toBe(0);
  expect(readFileSync(join(work, "lib/figxit/share/release"), "utf8")).toBe("new");
  expect(existsSync(join(work, "lib/figxit/Figxit.app"))).toBe(false);
  expect(readlinkSync(join(work, "bin/figxit"))).toBe(join(work, "lib/figxit/bin/figxit-engine"));
  expect(readFileSync(join(work, "engine.log"), "utf8").split("\n")).toContain("migrate");
  expect(result.out).toContain("setup to turn on Figxit in your shells");
});

test("installing over a version that included aws, az and gcloud notes the ones you have, and leaves a downloaded one alone", () => {
  const { work, from, run } = setup();
  for (const name of ["aws", "az", "gcloud"]) mkdirSync(join(work, "lib/figxit/share/specs", name), { recursive: true });
  for (const name of ["aws", "gcloud"]) writeFileSync(join(work, "tools", name), "#!/bin/sh\n", { mode: 0o755 });
  mkdirSync(join(work, "state"));
  writeFileSync(join(work, "state/specs-gcloud"), "downloaded");
  expect(run("--from", from).code).toBe(0);
  expect(readFileSync(join(work, "state/specs-aws"), "utf8")).toBe("");
  expect(existsSync(join(work, "state/specs-az"))).toBe(false);
  expect(readFileSync(join(work, "state/specs-gcloud"), "utf8")).toBe("downloaded");
});

test("installing over the old app layout says to open a new terminal, and installing over this layout does not", () => {
  const { work, from, run } = setup();
  mkdirSync(join(work, "lib/figxit/Figxit.app"), { recursive: true });
  expect(run("--from", from).out).toContain("Open a new terminal to use the new version. Terminals that were already open still run the earlier one.");
  expect(run("--from", from).out).not.toContain("Open a new terminal");
});

test("install marks the shell scripts new, so open shells load them at the next prompt", () => {
  const { work, from, run } = setup();
  mkdirSync(join(from, "share/shell/zsh"), { recursive: true });
  writeFileSync(join(from, "share/shell/zsh/hooks.zsh"), "");
  const old = new Date(Date.now() - 86_400_000);
  utimesSync(join(from, "share/shell/zsh/hooks.zsh"), old, old);
  const before = Date.now() - 2000;
  run("--from", from);
  expect(statSync(join(work, "lib/figxit/share/shell/zsh/hooks.zsh")).mtimeMs).toBeGreaterThan(before);
});

test("install leaves another program named figxit alone", () => {
  const { work, from, run } = setup();
  mkdirSync(join(work, "bin"));
  writeFileSync(join(work, "bin/figxit"), "#!/bin/sh\n", { mode: 0o755 });
  const result = run("--from", from);
  expect(result.code).toBe(0);
  expect(lstatSync(join(work, "bin/figxit")).isSymbolicLink()).toBe(false);
  expect(result.out).toContain("figxit is another program");
});

test("uninstall removes the folder and the link, and leaves shell files to figxit uninstall", () => {
  const { work, from, run } = setup();
  run("--from", from);
  const result = run("--uninstall");
  expect(result.code).toBe(0);
  expect(existsSync(join(work, "lib/figxit"))).toBe(false);
  expect(existsSync(join(work, "bin/figxit"))).toBe(false);
  expect(result.out).not.toContain("rc");
});

test("installing again after an uninstall starts the engine", () => {
  const { work, from, run } = setup();
  const engine = `#!/bin/sh\necho "$@" >>"${work}/engine.log"\nif [ "$1" = stop ]; then mkdir -p "${work}/state"; touch "${work}/state/stopped"; fi\n`;
  writeFileSync(join(from, "bin/figxit-engine"), engine, { mode: 0o755 });
  run("--from", from);
  run("--uninstall");
  writeFileSync(join(work, "engine.log"), "");
  run("--from", from);
  expect(readFileSync(join(work, "engine.log"), "utf8").split("\n")).toContain("start");
});

function running() {
  const made = setup();
  const { work, from, run } = made;
  const state = join(work, "state");
  const engine = `#!/bin/sh
echo "$@" >>"${work}/engine.log"
case $1 in
  stop) mkdir -p "${state}"; : >"${state}/stopped"; rm -f "${state}/running" ;;
  start) mkdir -p "${state}"; rm -f "${state}/stopped"; : >"${state}/running" ;;
esac
`;
  writeFileSync(join(from, "bin/figxit-engine"), engine, { mode: 0o755 });
  expect(run("--from", from).code).toBe(0);
  writeFileSync(join(from, "share/release"), "newer");
  const copy = (script: string) => {
    for (const tool of ["cp", "ditto"]) writeFileSync(join(work, "tools", tool), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  };
  return {
    ...made,
    copy,
    copyWorks: () => ["cp", "ditto"].forEach((tool) => rmSync(join(work, "tools", tool))),
    stop: () => Bun.spawnSync([join(work, "lib/figxit/bin/figxit-engine"), "stop"]),
    on: () => existsSync(join(state, "running")) && !existsSync(join(state, "stopped")),
    release: () => readFileSync(join(work, "lib/figxit/share/release"), "utf8"),
  };
}

test("a failed update leaves the earlier version running, and the next one installs", () => {
  const { from, run, copy, copyWorks, on, release } = running();
  copy("exit 1");
  expect(run("--from", from).code).toBe(1);
  expect(on()).toBe(true);
  expect(release()).toBe("new");
  copyWorks();
  expect(run("--from", from).code).toBe(0);
  expect(on()).toBe(true);
  expect(release()).toBe("newer");
});

test("an update that fails while it swaps the folders puts the earlier version back", () => {
  const { work, from, run, on, release } = running();
  writeFileSync(join(work, "tools/mv"), `#!/bin/sh\ncase $1 in *.new) exit 1 ;; esac\nexec /bin/mv "$@"\n`, { mode: 0o755 });
  expect(run("--from", from).code).toBe(1);
  expect(on()).toBe(true);
  expect(release()).toBe("new");
});

test("a first install that fails does not keep a later one from starting", () => {
  const { work, from, run, copy, copyWorks, on } = running();
  mkdirSync(join(work, "old/Figxit.app/Contents/MacOS"), { recursive: true });
  renameSync(join(work, "lib/figxit/bin/figxit-engine"), join(work, "old/Figxit.app/Contents/MacOS/figxit-engine"));
  rmSync(join(work, "lib"), { recursive: true });
  copy("exit 1");
  expect(run("--from", from).code).toBe(1);
  expect(existsSync(join(work, "state/stopped"))).toBe(false);
  copyWorks();
  expect(run("--from", from).code).toBe(0);
  expect(on()).toBe(true);
});

test("an update that is ended halfway leaves Figxit running", () => {
  const { from, run, copy, on } = running();
  copy("kill -TERM $PPID");
  expect(run("--from", from).code).not.toBe(0);
  expect(on()).toBe(true);
});

test("the install after one that was killed starts Figxit again", () => {
  const { from, run, copy, copyWorks, on } = running();
  copy("kill -KILL $PPID");
  expect(run("--from", from).code).not.toBe(0);
  copyWorks();
  expect(run("--from", from).code).toBe(0);
  expect(on()).toBe(true);
});

test("Figxit stopped with figxit stop stays stopped through failed and finished updates", () => {
  const { from, run, copy, copyWorks, stop, on, release } = running();
  stop();
  copy("exit 1");
  expect(run("--from", from).code).toBe(1);
  expect(on()).toBe(false);
  copyWorks();
  expect(run("--from", from).code).toBe(0);
  expect(on()).toBe(false);
  expect(release()).toBe("newer");
});

test("get.sh installs nothing from an archive that does not match SHA256SUMS", () => {
  const { work, env } = setup();
  const release = join(work, "release");
  mkdirSync(release);
  const name = process.platform === "darwin" ? "figxit-macos.tar.gz" : `figxit-linux-${process.arch === "arm64" ? "aarch64" : "x86_64"}.tar.gz`;
  Bun.spawnSync(["tar", "-czf", join(release, name), "figxit"], { cwd: join(work, "download"), env: { ...process.env, COPYFILE_DISABLE: "1" } });
  writeFileSync(join(release, "SHA256SUMS"), `${"0".repeat(64)}  ${name}\n`);
  const result = Bun.spawnSync(["sh", getter], { env: { ...env, FIGXIT_BASE_URL: `file://${release}` }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  expect(result.exitCode).toBe(1);
  expect(result.stderr.toString()).toContain("the download does not match SHA256SUMS");
  expect(existsSync(join(work, "lib/figxit"))).toBe(false);
});

test("without colors, get.sh asks about Figxit.app before it installs, and a no changes nothing", () => {
  const { work, env } = setup();
  const folder = join(work, "download/figxit");
  writeFileSync(join(folder, "bin/figxit-engine"), `#!/bin/sh\necho "$@" >>"${work}/engine.log"\n[ "$2" != --ask ]\n`, { mode: 0o755 });
  Bun.spawnSync(["cp", installer, join(folder, "share/install.sh")]);
  writeFileSync(join(work, "tools/uname"), "#!/bin/sh\necho Darwin\n", { mode: 0o755 });
  writeFileSync(join(work, "tools/codesign"), "#!/bin/sh\n", { mode: 0o755 });
  const release = join(work, "release");
  mkdirSync(release);
  const name = "figxit-macos.tar.gz";
  Bun.spawnSync(["tar", "-czf", join(release, name), "figxit"], { cwd: join(work, "download"), env: { ...process.env, COPYFILE_DISABLE: "1" } });
  writeFileSync(join(release, "SHA256SUMS"), `${new Bun.CryptoHasher("sha256").update(readFileSync(join(release, name))).digest("hex")}  ${name}\n`);
  const result = Bun.spawnSync(["sh", getter], { env: { ...env, FIGXIT_BASE_URL: `file://${release}` }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  expect(result.exitCode).toBe(1);
  expect(result.stdout.toString()).toContain("Nothing changed");
  expect(readFileSync(join(work, "engine.log"), "utf8")).toBe("migrate --ask\n");
  expect(existsSync(join(work, "lib/figxit"))).toBe(false);
});

test.skipIf(process.platform === "darwin")("get.sh keeps an IDE-style helper whose libraries are missing, and names only the packages that are not installed", () => {
  const { work, env } = setup();
  const folder = join(work, "download/figxit");
  writeFileSync(join(folder, "bin/figxit-helper"), "helper", { mode: 0o755 });
  Bun.spawnSync(["cp", installer, join(folder, "share/install.sh")]);
  writeFileSync(join(work, "tools/ldd"), "#!/bin/sh\necho 'libEGL.so.1 => not found'\n", { mode: 0o755 });
  writeFileSync(join(work, "tools/dpkg-query"), "#!/bin/sh\necho 'ii |libglib2.0-0t64, libglib2.0-0 (= 2.80)'\necho 'ii |libx11-6, '\necho 'rc |libegl1, '\n", { mode: 0o755 });
  const release = join(work, "release");
  mkdirSync(release);
  const name = `figxit-linux-${process.arch === "arm64" ? "aarch64" : "x86_64"}.tar.gz`;
  Bun.spawnSync(["tar", "-czf", join(release, name), "figxit"], { cwd: join(work, "download") });
  writeFileSync(join(release, "SHA256SUMS"), `${new Bun.CryptoHasher("sha256").update(readFileSync(join(release, name))).digest("hex")}  ${name}\n`);
  const script = readFileSync(getter, "utf8").replace("[ -r /etc/os-release ] && ids=$(. /etc/os-release && echo \" ${ID:-} ${ID_LIKE:-} \")", 'ids=" debian "');
  writeFileSync(join(work, "get.sh"), script);
  const result = Bun.spawnSync(["sh", join(work, "get.sh")], { env: { ...env, FIGXIT_BASE_URL: `file://${release}` }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  expect(result.exitCode).toBe(0);
  const root = join(work, "lib/figxit");
  expect(existsSync(join(root, "bin/figxit-helper"))).toBe(false);
  expect(readFileSync(join(root, "share/figxit-helper"), "utf8")).toBe("helper");
  const packages = readFileSync(join(root, "share/helper-packages"), "utf8").trim().split(" ");
  expect(packages[0]).toBe("apt");
  expect(packages).toContain("libegl1");
  expect(packages).not.toContain("libglib2.0-0");
  expect(packages).not.toContain("libx11-6");
});

test("a preview's get.sh installs from the preview release, and a stable get.sh from the latest", () => {
  const out = temp(mkdtempSync(join(tmpdir(), "figxit-release-")));
  const files = (release: string) => {
    const script = `source scripts/lib.sh; version() { echo ${release}; }; release_files "$1"`;
    Bun.spawnSync(["bash", "-c", script, "bash", out], { cwd: join(import.meta.dir, "../.."), env: pinnedEnv(out) });
    return { getter: readFileSync(join(out, "get.sh"), "utf8"), version: readFileSync(join(out, "version"), "utf8").trim() };
  };
  const preview = files("2.0.0-preview.1");
  expect(preview.version).toBe("2.0.0-preview.1");
  expect(preview.getter).toContain("https://github.com/en3sis/figxit/releases/download/preview");
  expect(preview.getter).not.toContain("releases/latest");
  expect(files("2.0.0").getter).toBe(readFileSync(getter, "utf8"));
});
