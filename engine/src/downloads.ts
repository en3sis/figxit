import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { addExtra, downloadable } from "./extras";
import { ENGINE_SOCK } from "./paths";
import type { Candidate } from "./sources";

const PROMPTS = join(dirname(ENGINE_SOCK), "extra-prompts");
const PROMPT_LIMIT = 5;
const DOWNLOAD = { icon: "sf:arrow.down.circle.fill", tint: "0A84FF" };
const downloads = new Map<string, Promise<string | null>>();
const failures = new Map<string, string>();

function prompts(): Record<string, number> {
  try {
    const counts = JSON.parse(readFileSync(PROMPTS, "utf8"));
    return counts && typeof counts === "object" && !Array.isArray(counts) ? counts : {};
  } catch {
    return {};
  }
}

export function downloadRow(s: { prompted: string | null }, buffer: string, cursor: number): Candidate | null {
  const extra = downloadable(buffer, cursor);
  if (!extra) return null;
  const row = { score: 0, ...DOWNLOAD, download: extra.name };
  if (downloads.has(extra.name)) return { ...row, label: `Downloading ${extra.name} completions…`, detail: "" };
  const failure = failures.get(extra.name);
  if (!failure) {
    const counts = prompts();
    if ((counts[extra.name] ?? 0) >= PROMPT_LIMIT) return null;
    if (s.prompted !== extra.name) {
      s.prompted = extra.name;
      counts[extra.name] = (counts[extra.name] ?? 0) + 1;
      try {
        writeFileSync(PROMPTS, JSON.stringify(counts) + "\n");
      } catch {}
    }
  }
  const detail = failure ? failure.charAt(0).toUpperCase() + failure.slice(1) : `${(extra.bytes / 1e6).toFixed(1)} MB`;
  return { ...row, label: `Download ${extra.name} completions`, detail };
}

export function download(name: string): Promise<unknown> {
  const running = downloads.get(name);
  if (running) return running;
  failures.delete(name);
  const started = addExtra(name)
    .catch((error) => String(error))
    .then((error) => {
      downloads.delete(name);
      if (error) failures.set(name, error);
      return error;
    });
  downloads.set(name, started);
  return started;
}
