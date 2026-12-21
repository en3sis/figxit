import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import bundled from "../../CHANGELOG.md" with { type: "text" };
import { ENGINE_SOCK } from "./paths";
import { newer } from "./update";
import * as say from "./say";

export interface Entry {
  version: string;
  lines: string[];
}

export function parseChangelog(text: string): Entry[] {
  const entries: Entry[] = [];
  for (const line of text.split("\n")) {
    const heading = /^##\s+v?(\d+\.\d+\.\d+)\s*$/.exec(line);
    if (heading) entries.push({ version: heading[1]!, lines: [] });
    else if (line.startsWith("- ")) entries.at(-1)?.lines.push(line.slice(2).trim());
  }
  return entries;
}

export function unseen(entries: Entry[], seen: string | null, all: boolean): Entry[] {
  if (all) return entries;
  const fresh = seen ? entries.filter((entry) => newer(entry.version, seen)) : [];
  return fresh.length ? fresh : entries.slice(0, 1);
}

export function seenFile(): string {
  return join(dirname(ENGINE_SOCK), "changelog-seen");
}

function readSeen(): string | null {
  try {
    return readFileSync(seenFile(), "utf8").trim() || null;
  } catch {
    return null;
  }
}

export function changelog(args: string[]): number {
  const entries = parseChangelog(bundled);
  if (!entries.length) {
    say.fail("figxit changelog", "this build has no changelog");
    return 1;
  }
  const shown = unseen(entries, readSeen(), args.includes("--all"));
  const bold = (text: string) => (process.stdout.isTTY && !process.env.NO_COLOR ? `\x1b[1m${text}\x1b[0m` : text);
  console.log(shown.map((entry) => [bold(`v${entry.version}`), ...entry.lines.map((line) => `- ${line.replaceAll("`", "")}`)].join("\n")).join("\n\n"));
  try {
    mkdirSync(dirname(seenFile()), { recursive: true });
    writeFileSync(seenFile(), entries[0]!.version);
  } catch {}
  return 0;
}
