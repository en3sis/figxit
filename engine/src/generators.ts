import { AsyncLocalStorage } from "node:async_hooks";
import { lstatSync, readdirSync, statSync, type Dirent } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { ICONS } from "./brands";
import { resolveCommand } from "./paths";
import type { Candidate } from "./row";
import type { Spec } from "./specs";
import { scan } from "./tokenize";

export interface ShellEnv {
  vars: Record<string, string | undefined>;
  id: string;
}

export const shellEnv = new AsyncLocalStorage<ShellEnv>();

function envOf(): Record<string, string | undefined> {
  return shellEnv.getStore()?.vars ?? process.env;
}

export function shellPath(): string | undefined {
  return envOf().PATH;
}

export interface GenContext {
  tokens: string[];
  cwd: string;
  prefix: string;
  plain: boolean;
}

interface ExecResult {
  stdout: string;
  stderr: string;
  status: number;
}

export interface Lookup {
  value?: unknown[];
  refresh?: Promise<unknown[]>;
}

const DEFAULT_TTL = 3000;
const RETRY_TTL = 10_000;
const SCRIPT_TIMEOUT = 1500;
const CUSTOM_TIMEOUT = 2500;
const ALIAS_TIMEOUT = 1000;
const KILL_MS = 200;
const MAX_OUTPUT = 2_000_000;
const MAX_ENTRIES = 300;
const MAX_ITEMS = 20_000;
const MAX_CACHED = 50_000;
const MAX_FILES = 300;
const MAX_SCAN = 20000;
const MIN_SCAN = 5000;
const SCAN_MS = 30;
export const INTERPRETERS = new Set([
  "sh", "bash", "zsh", "fish", "dash", "ksh", "csh", "tcsh", "env", "xargs", "sudo",
  "python", "python3", "node", "bun", "deno", "ruby", "perl", "php", "osascript", "awk", "sed",
]);
const ESCAPE = /([ \\'"`$&|;()<>*?!#\[\]{}])/g;

const cache = new Map<string, { at: number; ttl: number; stale: boolean; value: unknown[] }>();
const running = new Map<string, Promise<unknown[]>>();
const aliasCache = new Map<string, { at: number; value: Promise<string[] | null> }>();
const ids = new WeakMap<object, number>();
let nextId = 1;
let cached = 0;

function stop(pid: number) {
  const signal = (name: NodeJS.Signals) => {
    try {
      process.kill(-pid, name);
    } catch {}
  };
  signal("SIGTERM");
  setTimeout(() => signal("SIGKILL"), KILL_MS);
}

async function read(stream: ReadableStream<Uint8Array>, pid: number): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of stream) {
    chunks.push(chunk);
    size += chunk.length;
    if (size >= MAX_OUTPUT) {
      stop(pid);
      const text = Buffer.concat(chunks).subarray(0, MAX_OUTPUT).toString();
      return text.slice(0, text.lastIndexOf("\n") + 1);
    }
  }
  return Buffer.concat(chunks).toString();
}

export async function execute(input: unknown, cwd: string, timeout = SCRIPT_TIMEOUT, plain = true): Promise<ExecResult> {
  const failed = { stdout: "", stderr: "", status: 1 };
  let cmd: string[];
  let env = envOf();
  if (typeof input === "string") {
    cmd = ["sh", "-c", input];
  } else if (Array.isArray(input)) {
    cmd = input.map(String);
  } else if (input && typeof input === "object" && typeof (input as Spec).command === "string") {
    const request = input as Spec;
    cmd = [request.command, ...(Array.isArray(request.args) ? request.args.map(String) : [])];
    if (typeof request.cwd === "string") cwd = request.cwd;
    if (request.env && typeof request.env === "object") env = { ...env, ...request.env };
    if (typeof request.timeout === "number") timeout = request.timeout;
  } else {
    return failed;
  }
  if (cmd.length === 0 || !cmd[0]) return failed;
  if (!plain && (typeof input === "string" || INTERPRETERS.has(basename(cmd[0])))) return failed;
  try {
    cmd[0] = resolveCommand(cmd[0], env.PATH);
    const proc = Bun.spawn(cmd, { cwd, env: { ...env }, stdin: "ignore", stdout: "pipe", stderr: "pipe", detached: true });
    const done = await limit(Promise.all([read(proc.stdout, proc.pid), read(proc.stderr, proc.pid), proc.exited]), timeout, null);
    if (!done) {
      stop(proc.pid);
      return failed;
    }
    const [stdout, stderr, status] = done;
    return { stdout: stdout.trimEnd(), stderr: stderr.trimEnd(), status };
  } catch {
    return failed;
  }
}

function limit<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

async function run(generator: Spec, ctx: GenContext, onFailure: () => void): Promise<unknown[]> {
  try {
    if (typeof generator.custom === "function") {
      let cancelled = false;
      const exec = async (input: unknown) => {
        const result = cancelled ? { stdout: "", stderr: "", status: 1 } : await execute(input, ctx.cwd, SCRIPT_TIMEOUT, ctx.plain);
        if (result.status !== 0) onFailure();
        return result;
      };
      const result = await limit(
        Promise.resolve(
          generator.custom(ctx.tokens, exec, {
            currentWorkingDirectory: ctx.cwd,
            currentProcess: "zsh",
            sshPrefix: "",
            environmentVariables: envOf(),
            searchTerm: ctx.prefix,
            isDangerous: false,
          }),
        ),
        CUSTOM_TIMEOUT,
        [],
      );
      cancelled = true;
      return Array.isArray(result) ? result : [];
    }
    const script = typeof generator.script === "function" ? generator.script(ctx.tokens) : generator.script;
    if (!script) return [];
    const timeout = typeof generator.scriptTimeout === "number" ? generator.scriptTimeout : SCRIPT_TIMEOUT;
    const { stdout } = await limit(execute(script, ctx.cwd, timeout, ctx.plain), timeout + 500, { stdout: "", stderr: "", status: 1 });
    if (typeof generator.postProcess === "function") {
      const result = generator.postProcess(stdout, ctx.tokens);
      return Array.isArray(result) ? result : [];
    }
    if (typeof generator.splitOn === "string") {
      return stdout
        .split(generator.splitOn)
        .filter(Boolean)
        .map((name) => ({ name }));
    }
    return [];
  } catch {
    return [];
  }
}

function idOf(item: object): number {
  let id = ids.get(item);
  if (!id) {
    id = nextId++;
    ids.set(item, id);
  }
  return id;
}

function keyOf(generator: Spec, ctx: GenContext): string {
  const id = idOf(generator);
  const scope =
    generator.trigger?.on === "change"
      ? ctx.prefix
      : generator.trigger
        ? ctx.prefix.slice(0, ctx.prefix.lastIndexOf(typeof generator.trigger === "string" ? generator.trigger : "/") + 1)
        : "";
  return [id, ctx.cwd, ctx.plain, scope, shellEnv.getStore()?.id ?? "", ...(typeof generator.scope === "function" ? [generator.scope(ctx.tokens)] : ctx.tokens.slice(0, -1))].join("\0");
}

export function queryHead(generator: Spec, prefix: string): string {
  const term = generator.getQueryTerm;
  if (typeof term === "string" && term) {
    const at = prefix.lastIndexOf(term);
    return at < 0 ? "" : prefix.slice(0, at + term.length);
  }
  if (typeof term !== "function") return "";
  try {
    const query = term(prefix);
    return typeof query === "string" && prefix.endsWith(query) ? prefix.slice(0, prefix.length - query.length) : "";
  } catch {
    return "";
  }
}

function forget(key: string) {
  const entry = cache.get(key);
  if (!entry) return;
  cached -= entry.value.length;
  cache.delete(key);
}

export function lookup(generator: Spec, ctx: GenContext, now = Date.now()): Lookup {
  const key = keyOf(generator, ctx);
  const hit = cache.get(key);
  const ttl = typeof generator.cache?.ttl === "number" ? generator.cache.ttl : DEFAULT_TTL;
  const stale = generator.cache?.strategy !== "max-age";
  if (hit && now - hit.at < hit.ttl) return { value: hit.value };
  if (hit && !stale) forget(key);

  let refresh = running.get(key);
  if (!refresh) {
    const started = Date.now();
    let failed = false;
    refresh = run(generator, ctx, () => (failed = true)).then((items) => {
      const at = now + Date.now() - started;
      const value = items.slice(0, MAX_ITEMS);
      running.delete(key);
      forget(key);
      for (const [old, entry] of cache) if (!entry.stale && at - entry.at >= entry.ttl) forget(old);
      cache.set(key, { at, ttl: failed && value.length === 0 ? Math.min(ttl, RETRY_TTL) : ttl, stale, value });
      cached += value.length;
      for (const old of cache.keys()) {
        if (cache.size <= MAX_ENTRIES && cached <= MAX_CACHED) break;
        forget(old);
      }
      return value;
    });
    running.set(key, refresh);
  }
  return { value: stale ? hit?.value : undefined, refresh };
}

function aliasWords(text: unknown): string[] | null {
  if (typeof text !== "string") return null;
  const body = text.trim();
  if (!body || body.startsWith("!")) return null;
  const parsed = scan(body);
  if (parsed.quoted || parsed.segments.length !== 1) return null;
  const words = [...parsed.segments[0]!, parsed.prefix].filter((part) => part !== "");
  return words.length ? words : null;
}

export function expandAlias(directive: unknown, word: string, cwd: string, now = Date.now()): Promise<string[] | null> {
  if (typeof directive === "string") return Promise.resolve(aliasWords(directive));
  if (typeof directive !== "function") return Promise.resolve(null);
  const key = [idOf(directive), cwd, word].join("\0");
  const hit = aliasCache.get(key);
  if (hit && now - hit.at < DEFAULT_TTL) return hit.value;

  const run = (input: unknown) => execute(input, cwd, ALIAS_TIMEOUT, false);
  const value = limit(
    Promise.resolve()
      .then(() => directive(word, run))
      .then(aliasWords, () => null),
    ALIAS_TIMEOUT,
    null,
  );
  aliasCache.delete(key);
  aliasCache.set(key, { at: now, value });
  if (aliasCache.size > MAX_ENTRIES) aliasCache.delete(aliasCache.keys().next().value!);
  return value;
}

export function escapePath(path: string): string {
  const home = path.startsWith("~/") ? "~/" : "";
  return home + path.slice(home.length).replace(ESCAPE, "\\$1");
}

function absolute(path: string, cwd: string): string {
  return path.startsWith("~/") ? join(homedir(), path.slice(2)) : path.startsWith("/") ? path : join(cwd, path);
}

export function pathExists(path: string, cwd: string): boolean {
  try {
    lstatSync(absolute(path, cwd));
    return true;
  } catch {
    return false;
  }
}

const listings = new Map<string, { mtime: number; entries: Dirent[] }>();
const LISTINGS = 32;

function listing(dir: string): Dirent[] {
  const mtime = statSync(dir).mtimeMs;
  const hit = listings.get(dir);
  if (hit?.mtime === mtime) return hit.entries;
  const entries = readdirSync(dir, { withFileTypes: true }).slice(0, MAX_SCAN);
  listings.delete(dir);
  if (listings.size >= LISTINGS) listings.delete(listings.keys().next().value!);
  listings.set(dir, { mtime, entries });
  return entries;
}

export function fileCandidates(prefix: string, cwd: string, foldersOnly: boolean, score: (label: string, prefix: string) => number): Candidate[] {
  const slash = prefix.lastIndexOf("/");
  const dirPart = prefix.slice(0, slash + 1);
  const base = prefix.slice(slash + 1);
  const dir = absolute(dirPart, cwd);
  const matches: [number, Dirent][] = [];
  try {
    const entries = listing(dir);
    const stop = Date.now() + SCAN_MS;
    for (let i = 0; i < entries.length; i++) {
      if (i >= MIN_SCAN && Date.now() > stop) break;
      const entry = entries[i]!;
      if (entry.name.startsWith(".") && (!base.startsWith(".") || base.length < 2)) continue;
      const match = score(entry.name, base);
      if (match > 0) matches.push([match, entry]);
    }
  } catch {}
  const out: Candidate[] = [];
  for (const [, entry] of matches.sort((a, b) => b[0] - a[0])) {
    if (out.length >= MAX_FILES) break;
    let folder = entry.isDirectory();
    if (entry.isSymbolicLink()) {
      try {
        folder = statSync(join(dir, entry.name)).isDirectory();
      } catch {}
    }
    if (foldersOnly && !folder) continue;
    const label = dirPart + entry.name + (folder ? "/" : "");
    out.push({
      label,
      detail: "",
      score: folder ? 0.65 : 0.6,
      insert: escapePath(label) + (folder ? "" : " "),
      ...(folder ? ICONS.folder : ICONS.file),
    });
  }
  return out;
}
