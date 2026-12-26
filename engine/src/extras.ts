import { existsSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { downloadExtra, extraFile, extraSpecs, specsFile } from "./registry/store";

export const EXTRAS: Record<string, string> = {
  aws: "AWS CLI",
  az: "Azure CLI",
  gcloud: "Google Cloud CLI",
};

interface ExtraState {
  name: string;
  title: string;
  bytes: number;
  state: "installed" | "outdated" | "missing";
}

export function earlierExtrasDir(): string {
  return process.env.FIGXIT_EXTRAS_DIR ?? join(homedir(), "Library/Application Support/Figxit/specs");
}

function stateOf(name: string, id: string): ExtraState["state"] {
  const have = extraSpecs(name);
  if (!have) return "missing";
  return have.id === id || have.released >= specsFile()!.released ? "installed" : "outdated";
}

export function extras(): ExtraState[] {
  return Object.entries(specsFile()?.separate ?? {})
    .filter(([name]) => Object.hasOwn(EXTRAS, name))
    .map(([name, { bytes, id }]) => ({ name, title: EXTRAS[name]!, bytes, state: stateOf(name, id) }));
}

export function downloadable(buffer: string, cursor: number): ExtraState | null {
  const name = /^\s*(\S+) $/.exec(buffer)?.[1];
  if (!name || cursor !== buffer.length || !Object.hasOwn(EXTRAS, name)) return null;
  return extras().find((extra) => extra.name === name && extra.state === "missing") ?? null;
}

export async function addExtra(name: string): Promise<string | null> {
  if (!Object.hasOwn(EXTRAS, name)) return `${name} is not an extra. Run figxit extras to see the list`;
  const error = await downloadExtra(name);
  if (error) return `download failed: ${error}`;
  rmSync(join(earlierExtrasDir(), name), { recursive: true, force: true });
  return null;
}

export function removeExtra(name: string): string | null {
  if (!Object.hasOwn(EXTRAS, name)) return `${name} is not an extra. Run figxit extras to see the list`;
  rmSync(extraFile(name), { force: true });
  rmSync(join(earlierExtrasDir(), name), { recursive: true, force: true });
  return null;
}

let updating: Promise<void> | null = null;

export function updateExtras(): Promise<void> {
  return (updating ??= bringUpToDate().finally(() => (updating = null)));
}

function waiting(name: string): boolean {
  return existsSync(join(earlierExtrasDir(), name, "sha256")) || (existsSync(extraFile(name)) && !extraSpecs(name));
}

async function bringUpToDate(): Promise<void> {
  const outdated = new Set(extras().filter(({ state }) => state === "outdated").map(({ name }) => name));
  for (const name of Object.keys(EXTRAS)) {
    if (outdated.has(name) || waiting(name)) await addExtra(name).catch(() => null);
  }
}
