import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { selfPath } from "./paths";

export const EXTRAS: Record<string, string> = {
  aws: "AWS CLI",
  az: "Azure CLI",
  gcloud: "Google Cloud CLI",
};

const SOURCE = "https://figxit.com/download/specs/";
const TIMEOUT_MS = 120_000;
const LOCK_MS = 60_000;
const HASH = /^[0-9a-f]{64}$/;
const FILE = /^[\w.-]+\.tar\.gz$/;

export interface Extra {
  file: string;
  sha256: string;
  bytes: number;
  size: number;
}

export interface ExtraState extends Extra {
  name: string;
  title: string;
  state: "installed" | "outdated" | "missing";
}

export function extrasDir(): string {
  return process.env.FIGXIT_EXTRAS_DIR ?? join(homedir(), "Library/Application Support/Figxit/specs");
}

export function extraRoot(name: string): string | null {
  const root = name.split("/")[0]!;
  return Object.hasOwn(EXTRAS, root) ? root : null;
}

function valid(entry: any): entry is Extra {
  return (
    entry !== null &&
    typeof entry === "object" &&
    typeof entry.file === "string" &&
    FILE.test(entry.file) &&
    typeof entry.sha256 === "string" &&
    HASH.test(entry.sha256) &&
    Number.isFinite(entry.bytes) &&
    Number.isFinite(entry.size)
  );
}

export function manifest(): Record<string, Extra> {
  const path = process.env.FIGXIT_EXTRAS_MANIFEST ?? join(dirname(selfPath()), "../Resources/extras.json");
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    return Object.fromEntries(Object.entries(parsed).filter(([name, entry]) => Object.hasOwn(EXTRAS, name) && valid(entry))) as Record<string, Extra>;
  } catch {
    return {};
  }
}

function installedHash(name: string): string | null {
  try {
    return readFileSync(join(extrasDir(), name, "sha256"), "utf8").trim();
  } catch {
    return null;
  }
}

export function extraInstalled(name: string): boolean {
  return Object.hasOwn(EXTRAS, name) && installedHash(name) !== null;
}

export function extraSource(name: string): { file?: string; versioned?: string } | null {
  const root = extraRoot(name);
  if (!root || !extraInstalled(root)) return null;
  const base = join(extrasDir(), root);
  const file = join(base, `${name}.js`);
  if (existsSync(file)) return { file };
  return name === root && existsSync(join(base, name, "index.js")) ? { versioned: base } : null;
}

export function extras(): ExtraState[] {
  return Object.entries(manifest()).map(([name, entry]) => {
    const hash = installedHash(name);
    return { name, title: EXTRAS[name]!, ...entry, state: hash === null ? "missing" : hash === entry.sha256 ? "installed" : "outdated" };
  });
}

export function downloadable(buffer: string, cursor: number): ExtraState | null {
  const name = /^\s*(\S+) $/.exec(buffer)?.[1];
  if (!name || cursor !== buffer.length || !Object.hasOwn(EXTRAS, name)) return null;
  const extra = extras().find((entry) => entry.name === name);
  return extra && extra.state === "missing" ? extra : null;
}

export async function addExtra(name: string): Promise<string | null> {
  if (!Object.hasOwn(EXTRAS, name)) return `${name} is not an extra. Run figxit extras to see the list`;
  const entry = manifest()[name];
  if (!entry) return `${name} is not an extra in this version of Figxit`;
  let data: Uint8Array;
  try {
    const response = await fetch((process.env.FIGXIT_EXTRAS_URL ?? SOURCE) + entry.file, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) return `download failed: HTTP ${response.status}`;
    data = new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    return `download failed: ${error instanceof Error ? error.message : String(error)}`;
  }
  const hash = new Bun.CryptoHasher("sha256").update(data).digest("hex");
  if (hash !== entry.sha256) return "download failed: the file does not match the expected checksum";

  const dir = extrasDir();
  const lock = join(dir, ".lock");
  try {
    mkdirSync(dir, { recursive: true });
    await claim(lock);
  } catch (error) {
    return `could not write to ${dir}: ${error instanceof Error ? error.message : String(error)}`;
  }
  try {
    return await install(name, dir, data, hash);
  } finally {
    rmSync(lock, { force: true });
  }
}

function abandoned(lock: string): boolean {
  try {
    const pid = Number(readFileSync(lock, "utf8"));
    if (Date.now() - statSync(lock).mtimeMs > LOCK_MS) return true;
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as { code?: string }).code !== "ENOENT";
  }
}

async function claim(lock: string): Promise<void> {
  for (;;) {
    try {
      writeFileSync(lock, `${process.pid}\n`, { flag: "wx" });
      return;
    } catch (error) {
      if ((error as { code?: string }).code !== "EEXIST") throw error;
    }
    if (abandoned(lock)) rmSync(lock, { force: true });
    else await Bun.sleep(100);
  }
}

async function install(name: string, dir: string, data: Uint8Array, hash: string): Promise<string | null> {
  let work: string;
  try {
    for (const entry of readdirSync(dir)) {
      if (entry.startsWith(`.${name}-`)) await rm(join(dir, entry), { recursive: true, force: true }).catch(() => undefined);
    }
    work = mkdtempSync(join(dir, `.${name}-`));
  } catch (error) {
    return `could not write to ${dir}: ${error instanceof Error ? error.message : String(error)}`;
  }
  try {
    const unpacked = join(work, name);
    mkdirSync(unpacked);
    writeFileSync(join(work, "archive.tar.gz"), data);
    const tar = Bun.spawn(["/usr/bin/tar", "-xzf", join(work, "archive.tar.gz"), "-C", unpacked], { stdout: "ignore", stderr: "ignore" });
    const status = await tar.exited;
    const entry = existsSync(join(unpacked, `${name}.js`)) || existsSync(join(unpacked, name, "index.js"));
    if (status !== 0 || !entry) return "the archive could not be unpacked";
    writeFileSync(join(unpacked, "sha256"), `${hash}\n`);
    const target = join(dir, name);
    try {
      if (existsSync(target)) renameSync(target, join(work, "previous"));
      renameSync(unpacked, target);
    } catch (error) {
      if (installedHash(name) !== hash) throw error;
    }
    return null;
  } catch (error) {
    return `could not install ${name}: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function removeExtra(name: string): string | null {
  if (!Object.hasOwn(EXTRAS, name)) return `${name} is not an extra. Run figxit extras to see the list`;
  rmSync(join(extrasDir(), name), { recursive: true, force: true });
  return null;
}

export async function updateExtras(): Promise<void> {
  for (const extra of extras()) {
    if (extra.state === "outdated") await addExtra(extra.name).catch(() => null);
  }
}
