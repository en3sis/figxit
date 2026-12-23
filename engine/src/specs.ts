import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { brandIcon, ICONS, type Icon } from "./brands";
import { expandAlias } from "./generators";
import { FIGXIT_ICONS, FIGXIT_SPECS, installedSpec, PATCHES } from "./figxit";
import { extraSource } from "./extras";
import { folderStamp, readUserFolder } from "./registry/folder";
import type { Built } from "./registry/format";
import { pickSpec, registrySpec, specsFile } from "./registry/store";
import { SPEC_NAME, specsDir, trusted, trustedPath, userSpecsDir } from "./paths";
import { loadVersioned } from "./versioned";
import type { Candidate } from "./row";
import { verbIcon } from "./verbs";

export type Spec = Record<string, any>;
type Template = "filepaths" | "folders" | "history";

interface Position {
  command: string;
  node: Spec;
  path: Spec[];
  used: Set<string>;
  optionArg: Spec | null;
  arg: Spec | null;
  allowSubcommands: boolean;
  afterDashes: boolean;
  repeated: boolean;
}

export interface Emitted {
  statics: Candidate[];
  generators: Spec[];
  templates: Set<Template>;
}

const MAX_DETAIL = 240;
const CONTROL = /[\x00-\x1f]/;
const ALIAS = /^[\w@.+:-]{1,48}$/;
const MAX_ALIAS_DEPTH = 5;
const MAX_FLAGS = 64;

const modules = new Map<string, Promise<Spec | null>>(
  Object.entries(FIGXIT_SPECS).map(([name, spec]) => [name, Promise.resolve(spec)]),
);
let directory: string | null | undefined;
let catalog: Promise<{ names: Set<string>; versioned: Set<string> }> | null = null;

async function specCatalog(dir: string): Promise<{ names: Set<string>; versioned: Set<string> }> {
  catalog ??= import(join(dir, "index.js")).then(
    (mod) => ({ names: new Set<string>(mod.default), versioned: new Set<string>(mod.diffVersionedCompletions ?? []) }),
    () => ({ names: new Set<string>(), versioned: new Set<string>() }),
  );
  return catalog;
}

export async function specNames(): Promise<string[]> {
  if (directory === undefined) directory = specsDir();
  const bundled = directory ? (await specCatalog(directory)).names : [];
  return [...new Set([...modules.keys(), ...(specsFile()?.names ?? []), ...bundled])].filter((name) => !name.includes("/"));
}

function fixSpec(name: string, spec: Spec | null): Spec | null {
  return spec && Object.hasOwn(PATCHES, name) ? PATCHES[name]!(spec) : spec;
}

export function commandIcon(command: string | undefined): Icon | null {
  if (command && Object.hasOwn(FIGXIT_ICONS, command)) return FIGXIT_ICONS[command]!;
  return brandIcon(command);
}

export function argumentIcon(command: string | undefined): Icon {
  return { icon: (commandIcon(command) ?? ICONS.command).icon, tint: ICONS.command.tint };
}

export function registerSpec(name: string, spec: Spec | null) {
  modules.set(name, Promise.resolve(fixSpec(name, spec)));
}

const tried = new Map<string, Promise<Spec | null>>();

export function trySpec(name: string, spec: Spec) {
  tried.set(name, Promise.resolve(spec));
}

async function importSpec(name: string, file: string): Promise<Spec | null> {
  try {
    const spec = (await import(file)).default;
    return spec && typeof spec === "object" ? fixSpec(name, spec as Spec) : null;
  } catch {
    return null;
  }
}

async function versionedSpec(name: string, dir: string): Promise<Spec | null> {
  try {
    return fixSpec(name, await loadVersioned(name, dir, () => modules.delete(name)));
  } catch {
    return null;
  }
}

function userSpec(name: string): { file: string; stamp: string } | null {
  const dir = userSpecsDir();
  const wanted = join(dir, `${name}.js`);
  if (!existsSync(wanted)) return null;
  const file = trustedPath(wanted);
  if (!file) return null;
  try {
    const stat = statSync(file);
    if (!stat.isFile() || !trusted(stat, file)) return null;
    return { file, stamp: `${stat.mtimeMs}:${stat.size}` };
  } catch {
    return null;
  }
}

const userModules = new Map<string, { stamp: string; spec: Promise<Spec | null> }>();

async function ourSpec(name: string): Promise<Spec | null> {
  return ((await registrySpec(name).catch(() => null)) as Spec | null) ?? bundledSpec(name);
}

const userFolders = new Map<string, { stamp: string; specs: Built[] }>();

function userFolderSpec(name: string): Promise<Spec | null> | null {
  const dir = join(userSpecsDir(), name);
  const stamp = folderStamp(dir);
  if (!stamp) {
    userFolders.delete(name);
    return null;
  }
  let entry = userFolders.get(name);
  if (entry?.stamp !== stamp) {
    let specs: Built[] = [];
    try {
      specs = [readUserFolder(dir)];
    } catch {}
    entry = { stamp, specs };
    userFolders.set(name, entry);
  }
  return pickSpec(entry.specs, `${name}\0${stamp}`);
}

export function loadSpec(name: string): Promise<Spec | null> {
  const own = tried.get(name);
  if (own) return own;
  if (!SPEC_NAME.test(name)) return Promise.resolve(null);
  const user = userSpec(name);
  if (!user) {
    userModules.delete(name);
    const folder = userFolderSpec(name);
    return folder ? folder.then((spec) => spec ?? ourSpec(name)) : ourSpec(name);
  }
  let entry = userModules.get(name);
  if (entry?.stamp !== user.stamp) {
    entry = { stamp: user.stamp, spec: importSpec(name, `${user.file}?${encodeURIComponent(user.stamp)}`) };
    userModules.set(name, entry);
  }
  return entry.spec.then((spec) => spec ?? ourSpec(name));
}

export function bundledSpec(name: string): Promise<Spec | null> {
  if (!SPEC_NAME.test(name)) return Promise.resolve(null);
  const hit = modules.get(name) ?? installedSpec(name);
  if (hit) return hit;
  const loading = (async () => {
    const extra = extraSource(name);
    if (extra?.file) return importSpec(name, extra.file);
    if (extra?.versioned) return versionedSpec(name, extra.versioned);
    if (directory === undefined) directory = specsDir();
    if (!directory) return null;
    const { names, versioned } = await specCatalog(directory);
    if (!names.has(name)) return null;
    if (versioned.has(name)) return versionedSpec(name, directory);
    return importSpec(name, join(directory, `${name}.js`));
  })();
  modules.set(name, loading);
  loading.then((spec) => {
    if (!spec && modules.get(name) === loading) modules.delete(name);
  });
  return loading;
}

export function specCacheSize(): number {
  return modules.size;
}

export function list<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

export function nodes(value: unknown): Spec[] {
  return list(value).filter((node): node is Spec => typeof node === "object" && node !== null);
}

function namesOf(node: Spec | string): string[] {
  if (typeof node === "string") return [node];
  return list(node.name).filter((name): name is string => typeof name === "string" && name !== "");
}

export function findOption(path: Spec[], name: string): Spec | null {
  for (let i = path.length - 1; i >= 0; i--) {
    for (const option of nodes(path[i]!.options)) {
      if ((i === path.length - 1 || option.isPersistent) && namesOf(option).includes(name)) return option;
    }
  }
  return null;
}

function splitFlags(path: Spec[], word: string): string[] | null {
  const directives = path.findLast((node) => node.parserDirectives)?.parserDirectives;
  if (word.length < 3 || word.startsWith("--") || directives?.flagsArePosixNoncompliant) return null;
  const flags: string[] = [];
  for (let i = 1; i < word.length; i++) {
    const name = `-${word[i]}`;
    const option = name === "--" || i > MAX_FLAGS ? null : findOption(path, name);
    if (!option) return null;
    if (nodes(option.args).length && i < word.length - 1) return [...flags, `${name}=${word.slice(i + 1)}`];
    flags.push(name);
  }
  return flags;
}

async function figPosition(words: string[], cwd: string, joined: boolean): Promise<Position | null> {
  const spec = await bundledSpec(words[0]!);
  return spec && locate(spec, words, cwd, joined, bundledSpec);
}

function withFig(arg: Spec, fig: Spec | null | undefined): Spec {
  const live = fig?.debounce ? [] : nodes(fig?.generators).filter((generator) => !generator.template);
  return { ...arg, generators: [...nodes(arg.generators), ...live] };
}

export async function locate(spec: Spec, words: string[], cwd = "/", joined = false, load = loadSpec): Promise<Position> {
  let node = spec;
  let seen = [words[0]!];
  const path = [spec];
  const used = new Set<string>();
  let argIndex = 0;
  let positional = false;
  let pending: Spec[] = [];
  let variadicTaken = false;
  let afterDashes = false;
  let repeated = false;
  let aliasDepth = 0;
  const queue = words.slice(1);

  while (queue.length) {
    const word = queue.shift()!;
    seen.push(word);
    const dashed = !afterDashes && word.startsWith("-") && word !== "-";
    if (pending.length) {
      const arg = pending[0]!;
      if (!(dashed && (arg.isOptional || variadicTaken))) {
        if (arg.isVariadic) variadicTaken = true;
        else pending.shift();
        continue;
      }
      pending = [];
    }
    const command = positional ? undefined : nodes(node.subcommands).find((candidate) => namesOf(candidate).includes(word));
    if (dashed && !(command && (command.args || command.subcommands || command.options))) {
      if (word === "--") {
        afterDashes = true;
        continue;
      }
      const equals = word.indexOf("=");
      const name = equals > 0 ? word.slice(0, equals) : word;
      const option = findOption(path, name);
      const flags = option || equals >= 0 ? null : splitFlags(path, word);
      if (flags) {
        seen.pop();
        queue.unshift(...flags);
        continue;
      }
      used.add(name);
      if (option) {
        for (const alias of namesOf(option)) used.add(alias);
        if (equals < 0 && (!option.joined || (joined && queue.length === 0))) {
          pending = nodes(option.args);
          variadicTaken = false;
        }
      }
      continue;
    }
    if (!positional) {
      let sub = command;
      if (sub) {
        if (typeof sub.loadSpec === "string") {
          const loaded = await load(sub.loadSpec);
          if (loaded) {
            sub = { ...sub, ...loaded, name: sub.name };
            seen = [sub.loadSpec];
          }
        }
        node = sub;
        path.push(sub);
        argIndex = 0;
        continue;
      }
      const taking = list<Spec>(node.args)[argIndex];
      const directive = (taking?.fig ? (await figPosition(seen.slice(0, -1), cwd, false))?.arg : taking)?.parserDirectives?.alias;
      if (directive && aliasDepth < MAX_ALIAS_DEPTH && ALIAS.test(word)) {
        const expanded = await expandAlias(directive, word, cwd);
        if (expanded && expanded[0] !== word) {
          aliasDepth++;
          seen.pop();
          queue.unshift(...expanded);
          continue;
        }
      }
    }
    positional = true;
    const arg = list<Spec>(node.args)[argIndex];
    if (arg && !arg.isVariadic) argIndex++;
    else if (arg) repeated = true;
  }

  let optionArg = pending[0] ?? null;
  let arg = list<Spec>(node.args)[argIndex] ?? null;
  if (optionArg?.fig || arg?.fig) {
    const fig = await figPosition(seen, cwd, joined);
    if (optionArg?.fig) optionArg = withFig(optionArg, fig?.optionArg);
    if (arg?.fig) arg = withFig(arg, fig?.arg);
  }

  return {
    command: words[0]!,
    node,
    path,
    used,
    optionArg,
    arg,
    allowSubcommands: !positional,
    afterDashes,
    repeated: repeated && pending.length === 0,
  };
}

const BRANCHES: Record<string, Icon> = { branch: ICONS.branch, "local branch": ICONS.branch, "current branch": ICONS.current, "remote branch": ICONS.remote, remote: ICONS.remote, tag: ICONS.tag };

const LONGEST_KIND = 40;

function kindOf(item: Spec): string {
  return typeof item.description === "string" && item.description.length <= LONGEST_KIND ? item.description.trim().toLowerCase() : "";
}

const SHOWN_BY_ICON = new Set(["subcommand", "option", "folder", "file", "suggestion", "argument"]);

function detailOf(item: Spec, fallback: string): string {
  const about = typeof item.description === "string" ? item.description : "";
  const end = about.indexOf("\n");
  const text = (end < 0 ? about : about.slice(0, end)).trim();
  if (!text) return SHOWN_BY_ICON.has(fallback) ? "" : fallback;
  return text.length > MAX_DETAIL ? text.slice(0, MAX_DETAIL - 1) + "…" : text;
}

function hintIcon(item: Spec, fallback: Icon): Icon {
  if (item.type === "folder") return ICONS.folder;
  if (item.type === "file") return ICONS.file;
  if (item.icon === ICONS.jump.icon) return ICONS.jump;
  if (item.icon === ICONS.best.icon) return ICONS.best;
  const kind = kindOf(item);
  if (Object.hasOwn(BRANCHES, kind)) return BRANCHES[kind]!;
  const hint = typeof item.icon === "string" ? item.icon : "";
  if (hint.includes("type=git")) return ICONS.branch;
  if (hint.includes("\u{1F3F7}")) return ICONS.tag;
  return fallback;
}

function pickName(aliases: string[], prefix: string, first: boolean): string {
  const matching = prefix ? aliases.filter((name) => name.startsWith(prefix)) : aliases;
  const pool = matching.length ? matching : aliases;
  return first ? pool[0]! : pool.reduce((best, name) => (name.length > best.length ? name : best));
}

export function toCandidate(
  item: Spec | string | null | undefined,
  fallback: Icon,
  kind: string,
  prefix = "",
): Candidate | null {
  if (item === null || item === undefined) return null;
  const node: Spec = typeof item === "string" ? { name: item } : item;
  const aliases = namesOf(node);
  if (aliases.length === 0 || node.hidden || node.deprecated) return null;
  const name = kind === "subcommand" ? pickName(aliases, prefix, node.firstName === true) : aliases[0]!;
  if (kindOf(node) === "remote branch" && /(^|\/)HEAD$/.test(name)) return null;
  const aliased = /^Alias for '([\w-]+)/.exec(String(node.description ?? ""))?.[1];
  const own = kind === "subcommand" || aliased ? verbIcon(aliased ?? name) : fallback;
  const label = typeof node.displayName === "string" && node.displayName ? node.displayName : name;
  if (typeof node.type === "string" && node.type !== "arg" && node.type !== "special") kind = node.type;
  const priority = kindOf(node) === "current branch" ? 1 : typeof node.priority === "number" ? node.priority : 50;
  const candidate: Candidate = {
    label,
    detail: detailOf(node, kind),
    score: Math.min(Math.max(priority, 1), 100) / 50,
    aliases,
    ...hintIcon(node, own),
  };
  if (typeof node.insertValue === "string") {
    const value = node.insertValue.replace("{cursor}", "");
    if (value && !CONTROL.test(value)) candidate.insert = value;
  }
  if (candidate.insert === undefined && label !== name) candidate.insert = `${name} `;
  const first = list<Spec>(node.args)[0];
  if (node.isDangerous || (first && !first.isOptional)) candidate.hold = true;
  return candidate;
}

function optionCandidate(option: Spec, prefix: string): Candidate | null {
  const aliases = namesOf(option);
  if (aliases.length === 0 || option.hidden || option.deprecated) return null;
  const long = prefix.startsWith("--") ? aliases.find((name) => name.startsWith("--")) : undefined;
  const label = long ?? aliases[0]!;
  const separator = option.requiresSeparator
    ? typeof option.requiresSeparator === "string"
      ? option.requiresSeparator
      : "="
    : " ";
  const priority = typeof option.priority === "number" ? option.priority : 50;
  const candidate: Candidate = {
    label,
    detail: detailOf(option, "option"),
    score: Math.min(Math.max(priority, 1), 100) / 50,
    aliases,
    insert: label + separator,
    ...ICONS.flag,
  };
  const first = list<Spec>(option.args)[0];
  if (option.isDangerous || (first && !first.isOptional)) candidate.hold = true;
  return candidate;
}

export function emit(position: Position, prefix: string): Emitted {
  const out: Emitted = { statics: [], generators: [], templates: new Set() };
  const brand = argumentIcon(position.command);
  const push = (candidate: Candidate | null) => {
    if (candidate) out.statics.push(candidate);
  };
  const addTemplates = (value: unknown) => {
    for (const template of list(value as string | string[])) {
      if (template === "filepaths" || template === "folders" || template === "history") out.templates.add(template);
    }
  };
  const addArg = (arg: Spec) => {
    const label = typeof arg.name === "string" && arg.name ? arg.name : "argument";
    for (const suggestion of list<Spec | string>(arg.suggestions)) push(toCandidate(suggestion, brand, label));
    addTemplates(arg.template);
    for (const generator of nodes(arg.generators)) {
      if (generator.template) addTemplates(generator.template);
      else if (!arg.debounce) out.generators.push(generator);
    }
  };

  if (position.optionArg) {
    addArg(position.optionArg);
    if (!position.optionArg.isOptional) return out;
  }

  if (prefix.startsWith("-") && !position.afterDashes) {
    if (position.allowSubcommands && position.used.size === 0) {
      for (const sub of nodes(position.node.subcommands)) if (namesOf(sub).some((name) => name.startsWith("-"))) push(toCandidate(sub, brand, "subcommand", prefix));
    }
    const last = position.path.length - 1;
    position.path.forEach((node, index) => {
      for (const option of nodes(node.options)) {
        if (index !== last && !option.isPersistent) continue;
        if (!option.isRepeatable && namesOf(option).some((name) => position.used.has(name))) continue;
        push(optionCandidate(option, prefix));
      }
    });
    return out;
  }

  if (position.allowSubcommands) {
    for (const sub of list<Spec>(position.node.subcommands)) push(toCandidate(sub, brand, "subcommand", prefix));
  }
  if (position.arg) addArg(position.arg);
  for (const extra of list<Spec | string>(position.node.additionalSuggestions)) {
    push(toCandidate(extra, brand, "suggestion"));
  }
  return out;
}
