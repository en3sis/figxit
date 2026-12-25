import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { execute, shellPath } from "../generators";
import { ENGINE_SOCK, installRoot, resolveCommand } from "../paths";
import type { Spec } from "../specs";
import { compile } from "./compile";
import { publicKey, unpack, type SpecsFile } from "./file";
import { versionIn, type Built, type System } from "./format";
import { macosVersion } from "./system";
import { downloadUrl, separateName, SIGNING_KEY, SPECS_FILE } from "./origin";

const DAY = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 60_000;
const EXTRA_TIMEOUT_MS = 120_000;
const VERSION_MS = 5000;
const MAX_BYTES = 64_000_000;
const RESOLVE_MS = 5000;
const LOOK_MS = 1000;

interface State {
  checked?: number;
  etag?: string;
}

const STATE = dirname(ENGINE_SOCK);
const FILE = join(STATE, "specs");
const STATE_FILE = join(STATE, "specs.json");

let current: SpecsFile | null = null;
let looked = { at: 0, stamp: "" };
const compiled = new Map<string, Spec>();
const versions = new Map<string, Promise<string>>();
const known = new Map<string, string>();
const programs = new Map<string, { at: number; stamp: string }>();

function key(): string {
  return process.env.FIGXIT_SPECS_KEY ?? SIGNING_KEY;
}

function open(path: string): SpecsFile | null {
  if (!key() || !existsSync(path)) return null;
  try {
    return unpack(readFileSync(path), publicKey(key()));
  } catch {
    return null;
  }
}

function newest(): SpecsFile | null {
  const root = installRoot();
  const found = [open(FILE), root ? open(join(root, "share/specs-registry")) : null].filter((file) => file !== null);
  return found.sort((a, b) => b.released - a.released)[0] ?? null;
}

export function specsFile(): SpecsFile | null {
  const now = Date.now();
  if (Math.abs(now - looked.at) < LOOK_MS) return current;
  const stat = statSync(FILE, { throwIfNoEntry: false });
  const stamp = stat ? `${stat.mtimeMs}:${stat.size}` : "none";
  if (stamp !== looked.stamp) {
    const found = newest();
    if (found && found.released !== current?.released) current = found;
  }
  looked = { at: now, stamp };
  return current;
}

export function extraFile(name: string): string {
  return separateName(FILE, name);
}

const extraFiles = new Map<string, { at: number; stamp: string; file: SpecsFile | null }>();

export function extraSpecs(name: string): SpecsFile | null {
  const now = Date.now();
  const known = extraFiles.get(name);
  if (known && Math.abs(now - known.at) < LOOK_MS) return known.file;
  const stat = statSync(extraFile(name), { throwIfNoEntry: false });
  const stamp = stat ? `${stat.mtimeMs}:${stat.size}` : "none";
  const file = known?.stamp === stamp ? known.file : open(extraFile(name));
  extraFiles.set(name, { at: now, stamp, file });
  return file;
}

export async function downloadExtra(name: string, url = downloadUrl(name)): Promise<string | null> {
  if (!key()) return "this Figxit has no key to check specs with";
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(EXTRA_TIMEOUT_MS) });
    if (!response.ok) return `HTTP ${response.status}`;
    if (Number(response.headers.get("content-length")) > MAX_BYTES) return "the file is too large";
    const data = await response.bytes();
    const next = unpack(data, publicKey(key()));
    if (!next.names.has(name)) return `the file has no spec for ${name}`;
    if (next.released < (extraSpecs(name)?.released ?? 0)) return "the file is older than the one in use";
    mkdirSync(STATE, { recursive: true });
    save(extraFile(name), data);
    extraFiles.delete(name);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

export function specsVersion(): string {
  const file = specsFile();
  return file ? `${SPECS_FILE} v${new Date(file.released * 1000).toISOString().slice(0, 10).replaceAll("-", ".")}` : "";
}

function readState(): State {
  try {
    return JSON.parse(readFileSync(STATE_FILE, "utf8")) as State;
  } catch {
    return {};
  }
}

function save(path: string, data: string | Uint8Array) {
  const temporary = `${path}.${process.pid}`;
  writeFileSync(temporary, data, { mode: 0o600 });
  renameSync(temporary, path);
}

export async function refreshSpecs(force = false, now = Date.now(), url = downloadUrl(), downloading = () => {}): Promise<{ released?: number; error?: string }> {
  if (!key()) return {};
  const state = readState();
  if (!force && state.checked !== undefined && now >= state.checked && now - state.checked < DAY) return {};
  const saved = open(FILE) !== null;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: saved && state.etag ? { "If-None-Match": state.etag } : {} });
    let released: number | undefined;
    if (response.status !== 304) {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      if (Number(response.headers.get("content-length")) > MAX_BYTES) throw new Error("the file is too large");
      downloading();
      const data = await response.bytes();
      const next = unpack(data, publicKey(key()));
      const before = specsFile()?.released ?? 0;
      if (next.released < before) throw new Error("the file is older than the one in use");
      mkdirSync(STATE, { recursive: true });
      save(FILE, data);
      current = next;
      if (next.released > before) released = next.released;
      state.etag = response.headers.get("etag") ?? undefined;
    }
    save(STATE_FILE, JSON.stringify({ ...state, checked: now }));
    return { released };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

function hasVersions(spec: Built): boolean {
  return spec.match !== undefined || /"(?:since|until)":/.test(JSON.stringify(spec));
}

function stampOf(name: string): string {
  const from = shellPath();
  const key = `${name}\0${from}`;
  const hit = programs.get(key);
  if (hit && Date.now() - hit.at < RESOLVE_MS) return hit.stamp;
  const path = resolveCommand(name, from);
  const stat = statSync(path, { throwIfNoEntry: false });
  const stamp = stat ? `${path}:${stat.mtimeMs}:${stat.size}` : "";
  programs.set(key, { at: Date.now(), stamp });
  return stamp;
}

function versionText(spec: Built, stamp: string): Promise<string> {
  let asked = versions.get(stamp);
  if (!asked) {
    asked = execute([spec.name, ...(spec.ask ?? ["--version"])], homedir(), VERSION_MS, false).then(({ stdout }) => stdout);
    void asked.then((text) => known.set(stamp, text));
    versions.set(stamp, asked);
  }
  return asked;
}

const SYSTEM: System = process.platform === "darwin" ? "macos" : "linux";

export function forThisSystem(specs: Built[], system = SYSTEM): Built[] {
  return specs.filter((spec) => spec.os === undefined || spec.os === system);
}

const versioned = new Map<string, boolean>();

export async function pickSpec(specs: Built[], id: string): Promise<Spec | null> {
  for (const spec of forThisSystem(specs)) {
    const cacheKey = `${id}\0${spec.match ?? ""}`;
    let depends = versioned.get(cacheKey);
    if (depends === undefined) versioned.set(cacheKey, (depends = hasVersions(spec)));
    const stamp = depends && spec.os !== "macos" ? stampOf(spec.name) : "";
    const asked = stamp ? versionText(spec, stamp) : "";
    const text = spec.os === "macos" ? (depends ? macosVersion() : "") : spec.match ? await asked : (known.get(stamp) ?? "");
    if (spec.match && !text.includes(spec.match)) continue;
    const version = versionIn(text);
    const compiledKey = `${cacheKey}\0${version ?? ""}`;
    let ready = compiled.get(compiledKey);
    if (!ready) compiled.set(compiledKey, (ready = compile(spec, version)));
    return ready;
  }
  return null;
}

const built = new Map<string, Built[]>();
const builtFrom = new Map<string, SpecsFile>();

export async function registrySpec(name: string): Promise<Spec | null> {
  const shared = specsFile();
  const root = name.split("/")[0]!;
  const file = shared?.names.has(name) ? shared : shared && Object.hasOwn(shared.separate, root) ? extraSpecs(root) : null;
  if (!file?.names.has(name)) return null;
  const source = file === shared ? "" : root;
  if (builtFrom.get(source) !== file) {
    built.clear();
    versioned.clear();
    compiled.clear();
    builtFrom.set(source, file);
  }
  let specs = built.get(name);
  if (!specs) built.set(name, (specs = file.read(name)));
  return pickSpec(specs, name);
}
