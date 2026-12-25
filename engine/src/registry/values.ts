import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { namesOf, type Value } from "./format";
import { KUBECTL_VALUES } from "./kubectl-values";
import { SYSTEM_VALUES } from "./system-values";

type Run = (input: { command: string; args: string[] }) => Promise<{ stdout: string; status: number }>;
type Item = Record<string, unknown>;

export interface Place {
  run: Run;
  cwd: string;
  env?: Record<string, string | undefined>;
}

export interface Row {
  name: string;
  displayName?: string;
  description?: string;
  type?: "file" | "folder";
  priority?: number;
  expands?: string;
}

const PLACEHOLDER = /^\{(typed|before|previous|given|after ([\w-]+))(?::([^}]+))?\}$/;
const MAX_LINE = 2000;
const MAX_READ = 1_000_000;
const MAX_ENTRIES = 5000;
const MAX_DEPTH = 6;

function given(words: string[], names: string[]): string[] {
  const out: string[] = [];
  for (let i = 1; i < words.length; i++) {
    const word = words[i]!;
    for (const name of names) {
      const option = name.replace(/=$/, "");
      const takesValue = option !== name;
      if (word === option) out.push(...words.slice(i, i + (takesValue ? 2 : 1)));
      else if (takesValue && option.startsWith("--") && word.startsWith(name)) out.push(word);
    }
  }
  return out;
}

function directlyAfter(words: string[], command: string, names: string[]): string[] {
  const start = words.indexOf(command) + 1;
  if (start === 0) return [];
  let end = start;
  while (end < words.length && words[end]!.startsWith("-")) end += names.includes(`${words[end]}=`) ? 2 : 1;
  return given(["", ...words.slice(start, end)], names);
}

export function isGiven(tokens: string[], names: string | undefined): boolean {
  return names !== undefined && given(tokens.slice(0, -1), namesOf(names)).length > 0;
}

export function fillCommand(template: string[], tokens: string[]): string[] | null {
  const typed = tokens.at(-1) ?? "";
  const out: string[] = [];
  for (const word of template) {
    const [, kind, command = "", detail = ""] = PLACEHOLDER.exec(word) ?? [];
    if (!kind) {
      out.push(word);
      continue;
    }
    if (kind === "given") {
      out.push(...given(tokens.slice(0, -1), namesOf(detail)));
      continue;
    }
    if (command) {
      out.push(...directlyAfter(tokens.slice(0, -1), command, namesOf(detail)));
      continue;
    }
    if (kind === "previous") {
      const word = tokens.at(-2) ?? "";
      if (word === "" || word.startsWith("-")) return null;
      out.push(word);
      continue;
    }
    const at = kind === "before" ? typed.indexOf(detail) : typed.length;
    const text = typed.slice(0, Math.max(at, 0));
    if (text === "" || text.startsWith("-")) return null;
    out.push(text);
  }
  return out;
}

export function changesWithTyping(value: Value): boolean | string {
  for (const word of value.run ?? []) {
    const match = PLACEHOLDER.exec(word);
    if (match?.[1] === "typed") return true;
    if (match?.[1] === "before") return match[3]!;
  }
  return false;
}

export function scopeOf(value: Value, tokens: string[]): string {
  return JSON.stringify([fillCommand(value.run ?? [], tokens), isGiven(tokens, value.when), isGiven(tokens, value.unless)]);
}

function nearest(name: string, cwd: string, found: (path: string) => string): string {
  if (name.startsWith("~/")) cwd = homedir();
  for (let dir = cwd; ; dir = dirname(dir)) {
    try {
      return found(join(dir, name.replace(/^~\//, "")));
    } catch {}
    if (name.startsWith("~/") || dirname(dir) === dir) return "";
  }
}

function readText(path: string): string {
  if (!path.endsWith("*")) return readFileSync(path, "utf8").replace(/^\uFEFF/, "").slice(0, MAX_READ);
  const start = basename(path).slice(0, -1);
  return readdirSync(dirname(path))
    .filter((name) => name.startsWith(start))
    .sort()
    .map((name) => readText(join(dirname(path), name)))
    .join("\n");
}

function entriesIn(root: string, deep: boolean): string {
  const out: string[] = [];
  const waiting = [""];
  for (let folder = waiting.shift(); folder !== undefined && out.length < MAX_ENTRIES; folder = waiting.shift()) {
    let entries;
    try {
      entries = readdirSync(join(root, folder), { withFileTypes: true });
    } catch (error) {
      if (folder === "") throw error;
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".") || (deep && entry.name === "node_modules")) continue;
      const path = folder + entry.name;
      const inside = entry.isDirectory() || (entry.isSymbolicLink() && Boolean(statSync(join(root, path), { throwIfNoEntry: false })?.isDirectory()));
      out.push(inside ? `${path}/` : path);
      if (deep && entry.isDirectory() && path.split("/").length < MAX_DEPTH) waiting.push(`${path}/`);
    }
  }
  return out.sort().join("\n");
}

function field(item: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((value, key) => (value !== null && typeof value === "object" && Object.hasOwn(value, key) ? (value as Item)[key] : undefined), item);
}

function words(value: unknown): string {
  if (Array.isArray(value)) return value.map(words).filter(Boolean).join(", ");
  return typeof value === "string" || typeof value === "number" ? String(value).replace(/\s*[\r\n]+\s*/g, " ") : "";
}

function fill(template: string | undefined, item: unknown): string {
  if (!template) return "";
  return template.includes("{") ? template.replace(/\{([^}]+)\}/g, (_, path) => words(field(item, path))).trim() : words(field(item, template));
}

function select(data: unknown, path: string | undefined): unknown[] {
  let found: unknown[] = [data];
  for (const part of path === "." ? [] : (path?.split(".") ?? [])) {
    const key = part.replace(/\[\]$/, "");
    found = found.map((item) => field(item, key));
    if (key !== part) found = found.flatMap((item) => (Array.isArray(item) ? item : []));
  }
  if (path?.endsWith("[]")) return found;
  return found.flatMap((item) => {
    if (Array.isArray(item)) return item;
    if (item === undefined || item === null) return [];
    return path && typeof item === "object" ? Object.entries(item).map(([key, value]) => ({ key, value })) : [item];
  });
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text.split("\n").flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
  }
}

function has(item: unknown, where: Record<string, string>): boolean {
  return Object.entries(where).every(([path, wanted]) => [field(item, path)].flat().includes(wanted));
}

function lineMatcher(template: string): (line: string) => Item | null {
  const parts = template.split(/\{(\w*)\}/);
  const literals = parts.filter((_, index) => index % 2 === 0).map((text) => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ +/g, "\\s+"), "g"));
  const fields = parts.filter((_, index) => index % 2 === 1);
  return (line) => {
    const start = parts[0] === "" ? 0 : line.search(literals[0]!) === 0 ? line.match(literals[0]!)![0]!.length : -1;
    if (start < 0) return null;
    let at = start;
    const item: Item = {};
    for (const [index, name] of fields.entries()) {
      let end = line.length;
      let next = end;
      if (parts[index * 2 + 2] !== "") {
        const literal = literals[index + 1]!;
        literal.lastIndex = at;
        const found = literal.exec(line);
        if (!found) return null;
        end = found.index;
        next = literal.lastIndex;
      }
      if (name) item[name] = line.slice(at, end);
      at = next;
    }
    return item;
  };
}

export function readRows(value: Value, text: string): Row[] {
  return [...new Map(rowsIn(value, text).map((row) => [row.name, row] as const).reverse()).values()].reverse();
}

function rowsIn(value: Value, text: string): Row[] {
  const base = { ...(value.kind ? { type: value.kind } : {}), ...(value.priority ? { priority: value.priority } : {}) };
  const row = (name: string, show: string, about: string, expands?: string): Row[] =>
    name === "" ? [] : [{ name, ...base, ...(show ? { displayName: show } : {}), description: about || value.about || "", ...(expands ? { expands } : {}) }];
  const { name = "", show, about } = value.each ?? {};
  if (value.choices) return value.choices.map((item) => (typeof item === "string" ? { name: item } : { name: item.name, displayName: item.show, description: item.about, priority: item.priority }));
  if (value.each && !value.line) {
    const data = parse(text);
    return [value.from ?? undefined]
      .flat()
      .flatMap((path) => select(data, path))
      .map((item) => (item !== null && typeof item === "object" ? item : { value: item }))
      .filter((item) => !value.where || has(item, value.where))
      .flatMap((item) => row(fill(name, item), fill(show, item), fill(about, item)));
  }
  const matchers = value.line ? [value.line].flat().map(lineMatcher) : [(line: string): Item | null => ({ name: line })];
  const match = (line: string) => matchers.reduce<Item | null>((found, matcher) => found ?? matcher(line), null);
  return text.split("\n").slice(value.skip ?? 0).flatMap((line) => (value.between ? line.split(value.between) : [line])).flatMap((raw) => {
    const line = raw.trim();
    const item = line && line.length <= MAX_LINE && !value.omit?.some((start) => line.startsWith(start)) ? match(line) : null;
    if (item && value.each) return [...name.matchAll(/\{(\w+)\}/g)].some(([, part]) => !item[part!]) ? [] : row(fill(name, item), fill(show, item), fill(about, item));
    return item ? row(words(item.name).trim(), words(item.show).trim(), words(item.about).trim(), words(item.expands).trim()) : [];
  });
}

export async function outputOf(value: Value, tokens: string[], place: Place): Promise<string> {
  if (value.read) return nearest(value.read, place.cwd, readText);
  if (value.list) return nearest(value.list, place.cwd, (path) => entriesIn(path, value.deep ?? false));
  const command = value.run ? fillCommand(value.run, tokens) : null;
  if (!command) return "";
  const { stdout, status } = await place.run({ command: command[0]!, args: command.slice(1) });
  return status === 0 ? stdout : "";
}

export type EngineValue = (tokens: string[], place: Place) => Promise<Row[]>;

const STAGE = /^\s*FROM\s+(?:--\S+\s+)*(\S+)\s+AS\s+([\w.-]+)/gim;

async function dockerfileStages(tokens: string[], { cwd }: Place): Promise<Row[]> {
  const file = given(tokens.slice(0, -1), ["-f=", "--file="]).at(-1)?.replace(/^--file=/, "") ?? "Dockerfile";
  try {
    const text = readFileSync(isAbsolute(file) ? file : join(cwd, file), "utf8").slice(0, MAX_READ);
    return [...text.matchAll(STAGE)].map(([, image, name]) => ({ name: name!, description: `Stage from ${image}` }));
  } catch {
    return [];
  }
}

const STAGED = /^[MARCD] $/;

function shared(files: string[]): string[] {
  const counts = new Map<string, number>();
  for (const file of files) {
    const folder = file.slice(0, file.lastIndexOf("/") + 1);
    if (folder && folder !== file) counts.set(folder, (counts.get(folder) ?? 0) + 1);
  }
  return [...counts].filter(([, count]) => count > 1).map(([folder]) => folder);
}

async function gitChanges(tokens: string[], { run }: Place): Promise<Row[]> {
  const { stdout, status } = await run({ command: "git", args: ["--no-optional-locks", "-c", "core.quotePath=false", ...given(tokens.slice(0, -1), ["-C="]), "status", "--short"] });
  if (status !== 0) return [];
  const taken = new Set(tokens.slice(2, -1));
  const covered = (file: string) => [...taken].some((word) => word === file || (word.endsWith("*") && file.startsWith(word.slice(0, -1))));
  const changes = stdout.split("\n").flatMap((line) => {
    const name = line.slice(3).split(" -> ").at(-1)!.replace(/^"|"$/g, "");
    return name && !covered(name) ? [{ name, staged: STAGED.test(line.slice(0, 2)) }] : [];
  });
  return [
    ...shared(changes.map(({ name }) => name)).map((folder) => ({ name: `${folder}*`, description: "Every change in the folder", priority: 60 })),
    ...changes.map(({ name, staged }): Row => ({ name, description: staged ? "Staged file" : "Changed file", type: name.endsWith("/") ? "folder" : "file", priority: staged ? 50 : 100 })),
  ];
}

export const ENGINE_VALUES: Record<string, EngineValue> = {
  ...SYSTEM_VALUES,
  ...KUBECTL_VALUES,
  "dockerfile-stages": dockerfileStages,
  "git-changes": gitChanges,
};
