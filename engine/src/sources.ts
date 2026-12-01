import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { ICONS } from "./brands";
import { CAUTION, cautious, verbIcon } from "./verbs";

export interface Candidate {
  label: string;
  detail: string;
  score: number;
  icon?: string;
  tint?: string;
  insert?: string;
  aliases?: string[];
  pick?: boolean;
  hold?: boolean;
  run?: boolean;
  likely?: boolean;
  matched?: boolean;
  download?: string;
}

export interface SourceResult {
  candidates: Candidate[];
  authoritative: boolean;
}

const MAKEFILES = ["GNUmakefile", "makefile", "Makefile"];
const TARGET = /^([A-Za-z0-9][A-Za-z0-9_.\/-]*)\s*::?(?!:*=)(.*)$/;
const SECTION = /^##@\s*(.+)$/;
const INCLUDE = /^ *(?:-include|sinclude|include)\s+(.*)$/;
const INCLUDE_DEPTH = 4;
const MAX_FILE = 512 * 1024;
const MAX_DETAIL = 64;
const MAKE_ELSEWHERE = /^(-C|-f|--directory|--file|--makefile)/;
const MAKE_VALUE = /^-[jlokIW]$/;
const CAUTION_TAG = /^\[(prod|production|danger|caution)\]\s*/i;
const BRANCH_COMMANDS = new Set(["checkout", "switch", "merge", "rebase", "cherry-pick"]);
const SCRIPT_RUNNERS: Record<string, number[]> = { npm: [2], pnpm: [1, 2], yarn: [1, 2], bun: [1, 2] };

const fileCache = new Map<string, { mtime: number; value: Candidate[] }>();
const makeCache = new Map<string, { files: Map<string, number>; value: Candidate[] }>();
const rootCache = new Map<string, string | null>();
const branchCache = new Map<string, { at: number; value: Candidate[] }>();

function cached(path: string, build: (text: string) => Candidate[]): Candidate[] {
  try {
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > MAX_FILE) return [];
    const hit = fileCache.get(path);
    if (hit && hit.mtime === stat.mtimeMs) return hit.value;
    const value = build(readFileSync(path, "utf8"));
    fileCache.set(path, { mtime: stat.mtimeMs, value });
    return value;
  } catch {
    return [];
  }
}

function describe(section: string, help: string): string {
  const text = section && help ? `${section} · ${help}` : section || help || "make target";
  return text.length > MAX_DETAIL ? text.slice(0, MAX_DETAIL - 1) + "…" : text;
}

export function parseMakefile(text: string, read: (name: string) => string | null = () => null): Candidate[] {
  const seen = new Map<string, Candidate>();
  const walk = (body: string, depth: number) => {
    let section = "";
    for (const line of body.split("\n")) {
      const include = INCLUDE.exec(line);
      if (include) {
        if (depth >= INCLUDE_DEPTH) continue;
        for (const name of include[1]!.replace(/#.*$/, "").trim().split(/\s+/)) {
          if (!name || /[$*?[]/.test(name)) continue;
          const included = read(name);
          if (included !== null) walk(included, depth + 1);
        }
        continue;
      }
      const header = SECTION.exec(line);
      if (header) {
        section = header[1]!.trim();
        continue;
      }
      const match = TARGET.exec(line);
      if (!match || match[1]!.includes("%")) continue;
      const noted = /##\s*(.+)$/.exec(match[2]!)?.[1]!.trim() ?? "";
      const help = noted.replace(CAUTION_TAG, "");
      const flagged = help !== noted || cautious(match[1]!);
      const existing = seen.get(match[1]!);
      if (existing) {
        if (help) existing.detail = describe(section, help);
        if (flagged) existing.tint = CAUTION;
        continue;
      }
      const candidate: Candidate = { label: match[1]!, detail: describe(section, help), score: 1, ...verbIcon(match[1]!) };
      if (flagged) candidate.tint = CAUTION;
      seen.set(match[1]!, candidate);
    }
  };
  walk(text, 0);
  return [...seen.values()];
}

function stamp(path: string): number {
  try {
    const stat = statSync(path);
    return !stat.isFile() || stat.size > MAX_FILE ? -2 : stat.mtimeMs;
  } catch {
    return -1;
  }
}

export function makeTargets(path: string): Candidate[] {
  const hit = makeCache.get(path);
  if (hit && [...hit.files].every(([file, time]) => stamp(file) === time)) return hit.value;
  const dir = dirname(path);
  const files = new Map<string, number>();
  const load = (file: string): string | null => {
    if (files.has(file)) return null;
    const time = stamp(file);
    files.set(file, time);
    if (time < 0) return null;
    try {
      return readFileSync(file, "utf8");
    } catch {
      return null;
    }
  };
  const text = load(path);
  const value = text === null ? [] : parseMakefile(text, (name) => load(isAbsolute(name) ? name : join(dir, name)));
  makeCache.set(path, { files, value });
  return value;
}

export function parseScripts(text: string): Candidate[] {
  try {
    const scripts = JSON.parse(text).scripts;
    if (!scripts || typeof scripts !== "object") return [];
    return Object.entries(scripts)
      .filter(([, body]) => typeof body === "string")
      .map(([name, body]) => {
        const command = body as string;
        return {
          label: name,
          detail: command.length > 48 ? command.slice(0, 47) + "…" : command,
          score: 1,
          ...verbIcon(name),
          ...(cautious(name) ? { tint: CAUTION } : {}),
        };
      });
  } catch {
    return [];
  }
}

export function repoRoot(cwd: string): string | null {
  const hit = rootCache.get(cwd);
  if (hit !== undefined) return hit;
  let dir = cwd;
  let root: string | null = null;
  for (;;) {
    if (existsSync(join(dir, ".git"))) {
      root = dir;
      break;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  if (root) rootCache.set(cwd, root);
  return root;
}

function branches(cwd: string): Candidate[] {
  const root = repoRoot(cwd);
  if (!root) return [];
  const hit = branchCache.get(root);
  if (hit && Date.now() - hit.at < 3000) return hit.value;
  let value: Candidate[] = [];
  try {
    const result = Bun.spawnSync(
      ["git", "for-each-ref", "--sort=-committerdate", "--count=60", "--format=%(refname:short)", "refs/heads"],
      { cwd: root, stdout: "pipe", stderr: "ignore" },
    );
    const names = result.stdout.toString().split("\n").filter(Boolean);
    value = names.map((label, index) => ({
      label,
      detail: "branch",
      score: 1 + (names.length - index) / names.length,
      ...ICONS.branch,
    }));
  } catch {}
  branchCache.set(root, { at: Date.now(), value });
  return value;
}

export function projectCandidates(words: string[], prefix: string, cwd: string, hasSpec = false): SourceResult {
  const command = words[0];
  const depth = words.length;
  const none = { candidates: [], authoritative: false };
  if (!command || prefix.startsWith("-")) return none;

  if (command === "make" && depth >= 1) {
    const rest = words.slice(1);
    if (rest.some((word) => MAKE_ELSEWHERE.test(word))) return none;
    const given = rest.some((word, index) => !word.startsWith("-") && !word.includes("=") && !MAKE_VALUE.test(rest[index - 1] ?? ""));
    for (const name of MAKEFILES) {
      const path = join(cwd, name);
      if (existsSync(path)) return { candidates: given ? [] : makeTargets(path), authoritative: true };
    }
    return none;
  }

  const runner = Object.hasOwn(SCRIPT_RUNNERS, command) ? SCRIPT_RUNNERS[command] : undefined;
  if (runner && runner.includes(depth) && (depth === 1 || words[1] === "run" || words[1] === "run-script")) {
    const path = join(cwd, "package.json");
    if (!existsSync(path)) return none;
    return { candidates: cached(path, parseScripts), authoritative: depth === 2 };
  }

  if (!hasSpec && command === "git" && depth === 2 && BRANCH_COMMANDS.has(words[1]!)) {
    return { candidates: branches(cwd), authoritative: true };
  }

  return none;
}
