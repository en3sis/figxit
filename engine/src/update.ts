import { appendFileSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { version } from "../package.json";
import * as say from "./say";
import { settings } from "./config";
import { restart } from "./lifecycle";
import { bundlePath, CHANGELOG_SEEN, ENGINE_SOCK, selfPath } from "./paths";

export const MAC_ARCHIVE = "figxit-macos.tar.gz";
const CASKROOMS = ["/opt/homebrew/Caskroom/figxit", "/usr/local/Caskroom/figxit"];
const RELEASES = "https://github.com/en3sis/figxit/releases/latest/download";
export const DAY = 24 * 60 * 60 * 1000;
const VERSION = /^\d+\.\d+\.\d+$/;

export type Install = "own" | "source" | "brew" | "cask" | "package";

export interface UpdateState {
  checked?: number;
  latest?: string;
  attempted?: string;
  updated?: string;
  updatedAt?: number;
}

export function newer(latest: string, current: string): boolean {
  const parts = (text: string) => text.trim().replace(/^v/, "").split(".").map(Number);
  const [a, b] = [parts(latest), parts(current)];
  for (let i = 0; i < 3; i++) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0);
    if (difference) return difference > 0;
  }
  return false;
}

async function download(url: string): Promise<string> {
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`could not download ${url} (${response.status})`);
  return response.text();
}

async function latestVersion(base: string): Promise<string> {
  const latest = (await download(`${base}/version`)).trim();
  if (!VERSION.test(latest)) throw new Error(`${base}/version does not hold a version`);
  return latest;
}

export async function availableUpdate(base: string, current = version): Promise<string | null> {
  const latest = await latestVersion(base);
  return newer(latest, current) ? latest : null;
}

function releaseBase(): string {
  return process.env.FIGXIT_BASE_URL ?? RELEASES;
}

export function install(path = selfPath(), compiled = Bun.main.startsWith("/$bunfs/"), caskrooms = CASKROOMS): Install {
  if (!compiled) return "source";
  if (/\/Cellar\/|^\/opt\/homebrew\/|^\/home\/linuxbrew\/\.linuxbrew\//.test(path)) return "brew";
  if (path.startsWith("/usr/") && !path.startsWith("/usr/local/")) return "package";
  if (path.includes(".app/Contents/MacOS/") && caskrooms.some((room) => existsSync(room))) return "cask";
  return "own";
}

export function upgradeCommand(kind: Install): string {
  if (kind === "brew") return "brew upgrade figxit";
  if (kind === "package") return "update Figxit with your system's package manager";
  return "figxit update";
}

export function stateFile(): string {
  return join(dirname(ENGINE_SOCK), "updates.json");
}

function logFile(): string {
  return join(dirname(ENGINE_SOCK), "update.log");
}

export function readState(file = stateFile()): UpdateState {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeState(state: UpdateState, file = stateFile()) {
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(state));
  } catch {}
}

export function due(state: UpdateState, now: number): boolean {
  return state.checked === undefined || now - state.checked >= DAY || now < state.checked;
}

export function autoInstalls(kind: Install, platform = process.platform): boolean {
  return kind === "own" || (kind === "cask" && platform === "darwin");
}

export type Notice = { key: string; text: string; command: string };

export async function check(now: number, base = releaseBase(), file = stateFile()): Promise<UpdateState> {
  const state = readState(file);
  const mode = settings().updates.value;
  if (mode === "off" || !due(state, now)) return state;
  try {
    state.latest = await latestVersion(base);
    state.checked = now;
    writeState(state, file);
  } catch {}
  return state;
}

export function startAutoUpdate(state: UpdateState, kind: Install, file = stateFile()): boolean {
  const latest = state.latest;
  if (settings().updates.value !== "auto" || !autoInstalls(kind) || !latest || !newer(latest, version) || state.attempted === latest) return false;
  state.attempted = latest;
  writeState(state, file);
  try {
    mkdirSync(dirname(logFile()), { recursive: true });
    appendFileSync(logFile(), `${new Date().toISOString()} updating ${version} to ${latest}\n`);
    const out = openSync(logFile(), "a");
    const run = [process.execPath, "update", "--background"];
    Bun.spawn(Bun.which("setsid") ? ["setsid", "-f", ...run] : run, { stdin: "ignore", stdout: out, stderr: out, cwd: "/" }).unref();
    closeSync(out);
    return true;
  } catch {
    return false;
  }
}

export function updateDetail(mode: string, state: UpdateState, now: number): string {
  if (mode === "off") return "off";
  const hours = state.checked === undefined ? null : Math.floor((now - state.checked) / (60 * 60 * 1000));
  const last = hours === null ? "not checked yet" : hours < 1 ? "checked < 1 h ago" : `checked ${hours} h ago`;
  const found = state.latest && newer(state.latest, version) ? ` · v${state.latest} is out` : "";
  return `${mode} · ${last}${found}`;
}

function sha256(data: string | Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(data).digest("hex");
}

function listed(sums: string, data: string | Uint8Array, name: string): boolean {
  return sums.split("\n").includes(`${sha256(data)}  ${name}`);
}

function codesign(args: string[]): { ok: boolean; text: string } {
  const run = Bun.spawnSync(["codesign", ...args], { stdout: "pipe", stderr: "pipe" });
  return { ok: run.exitCode === 0, text: `${run.stdout.toString()}${run.stderr.toString()}` };
}

function team(app: string): string | null {
  const shown = codesign(["-dv", "--verbose=2", app]);
  return shown.ok ? (/^TeamIdentifier=(.+)$/m.exec(shown.text)?.[1] ?? null) : null;
}

export async function replaceApp(app: string, base: string): Promise<void> {
  const response = await fetch(`${base}/${MAC_ARCHIVE}`, { signal: AbortSignal.timeout(300_000) });
  if (response.status === 404) throw new Error(`this release has no ${MAC_ARCHIVE}. Download Figxit from https://github.com/en3sis/figxit/releases/latest`);
  if (!response.ok) throw new Error(`could not download ${base}/${MAC_ARCHIVE} (${response.status})`);
  const [archive, sums] = await Promise.all([response.bytes(), download(`${base}/SHA256SUMS`)]);
  if (!listed(sums, archive, MAC_ARCHIVE)) throw new Error(`${MAC_ARCHIVE} does not match SHA256SUMS`);
  const staging = mkdtempSync(join(dirname(app), ".figxit-update-"));
  try {
    writeFileSync(join(staging, MAC_ARCHIVE), archive);
    const unpacked = Bun.spawnSync(["tar", "-xzf", MAC_ARCHIVE], { cwd: staging, stderr: "pipe" });
    const fresh = join(staging, "Figxit.app");
    if (unpacked.exitCode !== 0 || !existsSync(fresh)) throw new Error(`${MAC_ARCHIVE} holds no Figxit.app`);
    if (!codesign(["--verify", "--deep", "--strict", fresh]).ok) throw new Error("the downloaded Figxit.app is not signed");
    const expected = team(app);
    if (team(fresh) !== expected) throw new Error("the downloaded Figxit.app is signed by someone else than the installed one");
    const old = join(staging, "old.app");
    renameSync(app, old);
    try {
      renameSync(fresh, app);
    } catch (error) {
      renameSync(old, app);
      throw error;
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

export function keepSeen(current = version, file = CHANGELOG_SEEN) {
  if (existsSync(file)) return;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, current);
  } catch {}
}

export function whatChanged(): string {
  return `See what changed. Run ${say.command("figxit changelog")}`;
}

async function updateMac(latest: string, base: string): Promise<number> {
  const app = bundlePath();
  if (!app) throw new Error("run it from the installed Figxit.app");
  console.log(`Updating Figxit v${version} to v${latest}`);
  await replaceApp(app, base);
  writeState({ ...readState(), updated: latest, updatedAt: Date.now() });
  const problem = await restart();
  if (problem) {
    say.fail("figxit update", `updated to v${latest}, but ${problem}`);
    return 1;
  }
  say.done(`Updated to v${latest}`);
  console.log("Open a new terminal");
  console.log(whatChanged());
  return 0;
}

export async function update(args: string[]): Promise<number> {
  const base = releaseBase();
  const kind = install();
  try {
    const latest = await availableUpdate(base);
    if (args.includes("--check")) {
      if (latest && !(args.includes("--scheduled") && settings().updates.value === "off")) console.log(latest);
      return 0;
    }
    if (!latest) {
      console.log(`Figxit v${version} is up to date`);
      return 0;
    }
    if (kind === "brew" || kind === "package") {
      console.log(`Figxit v${latest} is out. Run ${say.command(upgradeCommand(kind))}`);
      return 0;
    }
    keepSeen();
    if (kind === "cask") {
      const code = await Bun.spawn(["brew", "upgrade", "--cask", "figxit"], { stdio: ["ignore", "inherit", "inherit"] }).exited;
      if (code === 0) {
        writeState({ ...readState(), updated: latest, updatedAt: Date.now() });
        console.log(whatChanged());
      }
      return code;
    }
    if (process.platform === "darwin") return await updateMac(latest, base);
    console.log(`Updating Figxit v${version} to v${latest}`);
    const [script, sums] = await Promise.all([download(`${base}/get.sh`), download(`${base}/SHA256SUMS`)]);
    if (!listed(sums, script, "get.sh")) throw new Error("get.sh does not match SHA256SUMS");
    const dir = mkdtempSync(join(tmpdir(), "figxit-update-"));
    try {
      writeFileSync(join(dir, "get.sh"), script);
      const quiet = args.includes("--background");
      const run = Bun.spawn(["sh", join(dir, "get.sh")], { stdio: [quiet ? "ignore" : "inherit", "inherit", "inherit"], env: { ...process.env, FIGXIT_BASE_URL: base } });
      const code = await run.exited;
      if (code === 0 && quiet) writeState({ ...readState(), updated: latest, updatedAt: Date.now() });
      if (code === 0 && !quiet) console.log(whatChanged());
      return code;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (error) {
    say.fail("figxit update", error instanceof Error ? error.message : String(error));
    return 1;
  }
}
