import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { escapePath } from "../generators";
import type { Spec } from "../specs";
import { compareVersions, ENGINE_VALUE, FIG_VALUE, FILES_VALUE, HISTORY_VALUE, namesOf, valueNames, type Arg, type Built, type Choice, type Command, type Option, type Value } from "./format";
import { changesWithTyping, ENGINE_VALUES, isGiven, outputOf, readRows, scopeOf, type Place, type Row } from "./values";
import { runnable } from "./check";
import { VALUE_TRIGGERS } from "./system-values";

export type Outputs = Record<string, unknown>;

interface Context {
  spec: Built;
  version: string | undefined;
  outputs: Outputs | undefined;
  generators: Map<string, Spec | null>;
}

const UNITS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
const FILE_NAME = /(^|[^a-z])(file|path|pathspec|filename|filepath)s?$/i;
const FOLDER_NAME = /(^|[^a-z])(dir|directory|folder)$/i;
const NO_SPACE = /[=:/]$/;
const BRACES = /^[\w@./-]+\{\d+\}$/;
const RARE_PRIORITY = 40;

function visible(entry: { since?: string; until?: string }, version: string | undefined): boolean {
  if (version === undefined) return entry.until === undefined;
  return (entry.since === undefined || compareVersions(version, entry.since) >= 0) && (entry.until === undefined || compareVersions(version, entry.until) < 0);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value ?? "");
}

function milliseconds(cache: string | undefined): number | undefined {
  const match = /^(\d+)([smhd])$/.exec(cache ?? "");
  return match ? Number(match[1]) * UNITS[match[2]!]! : undefined;
}

function fileGenerator(files: string): Spec {
  const [, scheme = "", pattern = ""] = /^([a-z]+:\/\/)?(.*)$/.exec(files)!;
  const wanted = new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")}$`);
  return {
    trigger: "/",
    getQueryTerm: "/",
    custom: async (tokens: string[], _run: unknown, { currentWorkingDirectory: cwd }: Spec) => {
      const word = tokens.at(-1)!.replace(/^--?[\w-]+=/, "");
      if (!word.startsWith(scheme)) return word.includes("/") ? [] : [{ name: scheme, insertValue: scheme }];
      const typed = word.slice(scheme.length);
      const folder = typed.slice(0, typed.lastIndexOf("/") + 1);
      try {
        return readdirSync(folder.startsWith("~/") ? join(homedir(), folder.slice(2)) : folder.startsWith("/") ? folder : join(cwd, folder), { withFileTypes: true }).flatMap((entry): Spec[] => {
          if (entry.isDirectory()) return [{ name: `${entry.name}/`, type: "folder", insertValue: `${entry.name}/` }];
          return wanted.test(entry.name) ? [{ name: entry.name, type: "file", priority: 32 }] : [];
        });
      } catch {
        return [];
      }
    },
  };
}

function valueGenerator(name: string, many: boolean, context: Context): Spec | null {
  const { spec, outputs } = context;
  const engine = name.startsWith(ENGINE_VALUE) ? name.slice(ENGINE_VALUE.length) : null;
  const value: Value | undefined = spec.values?.[name];
  if (engine !== null ? !Object.hasOwn(ENGINE_VALUES, engine) : !value || (value.run && !runnable(spec.name, value.run))) return null;
  const typing = value ? changesWithTyping(value) : false;
  const ttl = milliseconds(value?.cache);
  const split = value?.split;
  const trigger = engine !== null ? VALUE_TRIGGERS[engine] : split;
  const rows = async (tokens: string[], place: Place): Promise<Row[]> => {
    if (engine !== null) return ENGINE_VALUES[engine]!(tokens, place);
    if ((value!.when && !isGiven(tokens, value!.when)) || isGiven(tokens, value!.unless)) return [];
    return readRows(value!, outputs ? text(outputs[name]) : await outputOf(value!, tokens, place));
  };
  return {
    ...(trigger ? { trigger } : {}),
    ...(split ? { getQueryTerm: split } : {}),
    ...(typing ? { trigger: typing === true ? { on: "change" } : typing } : {}),
    ...(ttl === undefined ? {} : { cache: { ttl } }),
    ...(value ? { scope: (tokens: string[]) => scopeOf(value, tokens) + (many ? tokens.slice(2, -1).join("\0") : "") } : {}),
    custom: async (tokens: string[], run: Place["run"], { currentWorkingDirectory: cwd, environmentVariables: env }: Spec) => {
      const taken = new Set([...(many ? tokens.slice(2, -1) : []), ...(split ? tokens.at(-1)!.replace(/^--?[\w-]+=/, "").split(split).slice(0, -1) : [])]);
      const place: Place = { cwd, env, run: outputs ? async () => ({ stdout: text(outputs[name]), status: 0 }) : run };
      return (await rows(tokens, place))
        .filter((row) => !taken.has(row.name))
        .map((row) => ({ ...row, ...(engine === null ? escaped(row.name) : insertOf(row.name)), description: row.description?.replaceAll(`${cwd}/`, "") }));
    },
  };
}

function insertOf(name: string): { insertValue?: string } {
  if (NO_SPACE.test(name)) return { insertValue: name };
  return BRACES.test(name) ? { insertValue: `${name} ` } : {};
}

function escaped(name: string): { insertValue?: string } {
  const safe = escapePath(name);
  return safe === name || BRACES.test(name) ? insertOf(name) : { insertValue: NO_SPACE.test(name) ? safe : `${safe} ` };
}

function rowOf({ about, show, insert, priority }: Omit<Choice, "name">): Spec {
  return {
    ...(about ? { description: about } : {}),
    ...(show ? { displayName: show } : {}),
    ...(insert ? { insertValue: insert } : {}),
    ...(priority ? { priority } : {}),
  };
}

function choice(item: string | Choice): Spec {
  if (typeof item === "string") return { name: item, ...insertOf(item) };
  return { name: item.name, ...insertOf(item.name), ...rowOf(item) };
}

function compileArg(arg: Arg, context: Context, owner = ""): Spec {
  const templates: string[] = [];
  const generators: Spec[] = [];
  let fig = false;
  const suggestions = (arg.choices ?? []).map(choice);
  let names = valueNames(arg);
  if (arg.values === undefined && !arg.choices?.length) {
    const about = arg.name ?? owner;
    names = FILE_NAME.test(about) ? ["files"] : FOLDER_NAME.test(about) ? ["folders"] : [];
  }
  for (const name of names) {
    const value = context.spec.values?.[name];
    const choices = value?.split ? undefined : value?.choices;
    if (name === "files") templates.push("filepaths");
    else if (name === "folders") templates.push("folders");
    else if (name === HISTORY_VALUE) templates.push("history");
    else if (name === FIG_VALUE) fig = true;
    else if (choices) suggestions.push(...choices.map(choice));
    else {
      const key = `${name}\0${arg.many ?? false}`;
      if (!context.generators.has(key)) context.generators.set(key, name.startsWith(FILES_VALUE) ? fileGenerator(name.slice(FILES_VALUE.length)) : valueGenerator(name, arg.many ?? false, context));
      const generator = context.generators.get(key);
      if (generator) generators.push(generator);
    }
  }
  return {
    ...(arg.name ? { name: arg.name } : {}),
    ...(arg.optional ? { isOptional: true } : {}),
    ...(arg.many ? { isVariadic: true } : {}),
    ...(suggestions.length ? { suggestions } : {}),
    ...(templates.length ? { template: templates } : {}),
    ...(generators.length ? { generators } : {}),
    ...(fig && !context.outputs ? { fig } : {}),
  };
}

function common(key: string, entry: Command | Option, context: Context): Spec {
  return {
    name: namesOf(key),
    ...(entry.rare ? { priority: RARE_PRIORITY } : {}),
    ...rowOf(entry),
    ...(entry.args?.length ? { args: entry.args.map((arg) => compileArg(arg, context, key.startsWith("-") ? namesOf(key)[0] : "")) } : {}),
    ...(entry.danger ? { isDangerous: true } : {}),
    ...(entry.hidden ? { hidden: true } : {}),
  };
}

function compileOption(key: string, option: Option, all: Set<string>, context: Context): Spec {
  const joined = option.equals && option.args?.[0]?.optional;
  const opposite = namesOf(key).length === 1 && key.startsWith("--no-") && all.has(`--${key.slice(5)}`) ? `--${key.slice(5)}` : null;
  return {
    ...common(key, opposite && !option.about ? { ...option, about: `Opposite of ${opposite}` } : option, context),
    ...(option.repeat ? { isRepeatable: true } : {}),
    ...(option.inherited ? { isPersistent: true } : {}),
    ...(joined ? { joined: true } : option.separator || option.equals ? { requiresSeparator: option.separator ?? true } : {}),
    ...(opposite && !option.priority ? { priority: RARE_PRIORITY } : {}),
  };
}

function compileCommand(key: string, command: Command, context: Context): Spec {
  const shown = <T extends Command | Option>(entries: Record<string, T> | undefined) => Object.entries(entries ?? {}).filter(([, entry]) => visible(entry, context.version));
  const options = shown(command.options);
  const all = new Set(options.flatMap(([name]) => namesOf(name)));
  const commands = shown(command.commands);
  return {
    ...common(key, command, context),
    firstName: true,
    ...(command.like ? { loadSpec: command.like } : {}),
    ...(command.wholeFlags ? { parserDirectives: { flagsArePosixNoncompliant: true } } : {}),
    ...(commands.length ? { subcommands: commands.map(([name, child]) => compileCommand(name, child, context)) } : {}),
    ...(options.length ? { options: options.map(([name, option]) => compileOption(name, option, all, context)) } : {}),
  };
}

function addAliases(root: Spec, value: Value, context: Context) {
  const read = async (run: Place["run"], cwd: string) => readRows(value, context.outputs ? text(context.outputs.aliases) : await outputOf(value, [context.spec.name, ""], { run, cwd }));
  const generator: Spec = {
    scope: () => "",
    custom: async (_tokens: string[], run: Place["run"], { currentWorkingDirectory: cwd }: Spec) => (await read(run, cwd)).map(({ name, expands }) => ({ name, description: `Alias for '${expands}'` })),
  };
  const first: Spec = root.args?.[0] ?? { name: "alias" };
  const alias = async (word: string, run: Place["run"]) => (await read(run, "/")).find(({ name }) => name === word)?.expands;
  root.args = [{ ...first, generators: [...(first.generators ?? []), generator], parserDirectives: { alias } }, ...(root.args ?? []).slice(1)];
}

export function compile(spec: Built, version?: string, outputs?: Outputs): Spec {
  const context: Context = { spec, version, outputs, generators: new Map() };
  const root = compileCommand(spec.name, spec, context);
  if (spec.aliases?.run && runnable(spec.name, spec.aliases.run)) addAliases(root, spec.aliases, context);
  return root;
}
