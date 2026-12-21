import { appendFileSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { version } from "../package.json";
import * as say from "./say";
import { settings } from "./config";
import { CHANGELOG_SEEN, ENGINE_SOCK, ownRoot, selfPath } from "./paths";

const RELEASES = "https://github.com/en3sis/figxit/releases/latest/download";
const PREVIEWS = "https://github.com/en3sis/figxit/releases/download/preview";
export const DAY = 24 * 60 * 60 * 1000;
const VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*))?$/;

export type Install = "own" | "source" | "brew" | "package";

export interface UpdateState {
  checked?: number;
  latest?: string;
  attempted?: string;
  updated?: string;
  updatedAt?: number;
}

export function prerelease(text: string): boolean {
  return Boolean(VERSION.exec(text.trim())?.[4]);
}

function comparePart(a: string, b: string): number {
  const [x, y] = [/^\d+$/.test(a), /^\d+$/.test(b)];
  if (x && y) return Number(a) - Number(b);
  if (x !== y) return x ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function newer(latest: string, current: string): boolean {
  const [a, b] = [VERSION.exec(latest.trim()), VERSION.exec(current.trim())];
  if (!a || !b) return false;
  for (let i = 1; i <= 3; i++) {
    const difference = Number(a[i]) - Number(b[i]);
    if (difference) return difference > 0;
  }
  if (!a[4] || !b[4]) return !a[4] && Boolean(b[4]);
  const [x, y] = [a[4].split("."), b[4].split(".")];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] === undefined || y[i] === undefined) return x[i] !== undefined;
    const order = comparePart(x[i]!, y[i]!);
    if (order) return order > 0;
  }
  return false;
}

export function offered(latest: string, current = version): boolean {
  return newer(latest, current) && (prerelease(current) || !prerelease(latest));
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

export interface Release {
  version: string;
  base: string;
}

async function latestRelease(bases: string[]): Promise<Release> {
  const results = await Promise.allSettled(bases.map(async (base) => ({ version: await latestVersion(base), base })));
  const found = results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
  if (!found.length) throw (results[0] as PromiseRejectedResult).reason;
  return found.reduce((best, next) => (newer(next.version, best.version) ? next : best));
}

export async function availableUpdate(bases: string[], current = version): Promise<Release | null> {
  const latest = await latestRelease(bases);
  return offered(latest.version, current) ? latest : null;
}

export async function missingHelper(bases: string[], root = ownRoot(), current = version): Promise<Release | null> {
  if (!root || !existsSync(join(root, "share/helper-missing"))) return null;
  const latest = await latestRelease(bases);
  return latest.version.replace(/^v/, "") === current ? latest : null;
}

export function releaseBases(current = version): string[] {
  if (process.env.FIGXIT_BASE_URL) return [process.env.FIGXIT_BASE_URL];
  return prerelease(current) ? [PREVIEWS, RELEASES] : [RELEASES];
}

export function install(path = selfPath(), compiled = Bun.main.startsWith("/$bunfs/")): Install {
  if (!compiled) return "source";
  if (/\/Cellar\/|^\/opt\/homebrew\/|^\/home\/linuxbrew\/\.linuxbrew\//.test(path)) return "brew";
  if (path.startsWith("/usr/") && !path.startsWith("/usr/local/")) return "package";
  return "own";
}

export function upgradeCommand(kind: Install): string {
  if (kind === "source") return "git pull";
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

export function autoInstalls(kind: Install): boolean {
  return kind === "own";
}

export type Notice = { key: string; text: string; command: string };

export async function check(now: number, bases = releaseBases(), file = stateFile()): Promise<UpdateState> {
  const state = readState(file);
  const mode = settings().updates.value;
  if (mode === "off" || !due(state, now)) return state;
  try {
    state.latest = (await latestRelease(bases)).version;
    state.checked = now;
    writeState(state, file);
  } catch {}
  return state;
}

export function startAutoUpdate(state: UpdateState, kind: Install, file = stateFile()): boolean {
  const latest = state.latest;
  if (settings().updates.value !== "auto" || !autoInstalls(kind) || !latest || !offered(latest) || state.attempted === latest) return false;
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
  const found = state.latest && offered(state.latest) ? ` · v${state.latest} is out` : "";
  return `${mode} · ${last}${found}`;
}

function sha256(data: string | Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(data).digest("hex");
}

function listed(sums: string, data: string | Uint8Array, name: string): boolean {
  return sums.split("\n").includes(`${sha256(data)}  ${name}`);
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

export async function update(args: string[]): Promise<number> {
  const kind = install();
  try {
    const found = await availableUpdate(releaseBases());
    if (args.includes("--check")) {
      if (found && !(args.includes("--scheduled") && settings().updates.value === "off")) console.log(found.version);
      return 0;
    }
    const repair = found || kind !== "own" ? null : await missingHelper(releaseBases());
    const release = found ?? repair;
    if (!release) {
      console.log(`Figxit v${version} is up to date`);
      return 0;
    }
    const { version: latest, base } = release;
    if (kind !== "own") {
      console.log(`Figxit v${latest} is out. Run ${say.command(upgradeCommand(kind))}`);
      return 0;
    }
    keepSeen();
    console.log(repair ? `Installing Figxit v${version} again, to add IDE-style` : `Updating Figxit v${version} to v${latest}`);
    const [script, sums] = await Promise.all([download(`${base}/get.sh`), download(`${base}/SHA256SUMS`)]);
    if (!listed(sums, script, "get.sh")) throw new Error("get.sh does not match SHA256SUMS");
    const dir = mkdtempSync(join(tmpdir(), "figxit-update-"));
    try {
      writeFileSync(join(dir, "get.sh"), script);
      const quiet = args.includes("--background");
      const run = Bun.spawn(["sh", join(dir, "get.sh")], { stdio: [quiet ? "ignore" : "inherit", "inherit", "inherit"], env: { ...process.env, FIGXIT_BASE_URL: base, FIGXIT_UPDATING: "1" } });
      const code = await run.exited;
      if (code === 0 && quiet) writeState({ ...readState(), updated: latest, updatedAt: Date.now() });
      if (code === 0 && !quiet && !repair) console.log(whatChanged());
      return code;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (error) {
    say.fail("figxit update", error instanceof Error ? error.message : String(error));
    return 1;
  }
}
