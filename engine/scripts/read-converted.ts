import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { checkFolder } from "../src/registry/check";
import { readFolder, readJson } from "../src/registry/folder";
import { keyFor, namesOf, type Arg, type Command, type Edits, type Generated, type Option, type Source } from "../src/registry/format";
import { findCommand, merge } from "../src/registry/merge";
import { readFrom, readMan } from "../src/registry/readers";
import { inContainer, type Box } from "../src/registry/readers/container";
import { manBox, placeholders } from "../src/registry/readers/man";
import { failuresOf } from "../src/specs-test";
import { tidy } from "../src/registry/readers/tidy";
import { updateFlagCommands } from "./flag-commands";

const [target, texts, tool, kind, name, sure] = process.argv.slice(2);
if (!target || !texts || !tool || !kind || !name) {
  console.error("Usage: bun run scripts/read-converted.ts <tools folder> <folder for help texts> <tool> brew|npm|man <package or page> [sure]");
  process.exit(2);
}

const needs = process.env.NEEDS?.split(" ") ?? [];
const RECOGNIZED = 0.5;
const IN_PROGRAM = 4;
const MAX_REFUSAL = 160;
const USAGE_LINES = 5;
const REFUSED = /unknown|unrecogni[sz]ed|invalid|no such|not a |not found|unexpected|does not exist|isn't a|no help/i;
const UNKNOWN = /unknown|unrecogni[sz]ed|unexpected (?:argument|option|flag)|(?:could not find|no|does not have) an? (?:option|flag)|no option named|not defined|no such (?:option|flag)|(?:invalid|illegal|bad|unsupported|undefined) (?:option|flag|argument:? -)|not a (?:valid|recogni[sz]ed) (?:option|flag|argument)|not expected|nonexistent/i;
const MISSING = "--no-such-option-here";
const CLAP: Partial<Source>[] = [{}, { help: ["--help"] }];
const FULL: Partial<Source>[] = process.env.HELP ? [{ help: process.env.HELP.split(" "), ...(process.env.LIST ? { list: process.env.LIST.split(" ") } : {}) }] : [];
const WAYS: Partial<Source>[] = [{}, { help: ["-h"] }, { help: ["help"] }, { help: ["--help", "all"] }, { list: ["list"] }, { list: ["help", "commands"] }];

interface Texts {
  version?: string;
  installed?: string;
  ask: Record<string, string>;
  page: Record<string, string>;
  contains: Record<string, boolean>;
}

function remembering(box: Box | null, known: Texts): Box {
  const from = <T>(store: Record<string, T>, key: string, live: () => Promise<T>): Promise<T> => {
    if (Object.hasOwn(store, key)) return Promise.resolve(store[key]!);
    if (!box) throw new Error("NEEDS_CONTAINER");
    return live().then((value) => (store[key] = value));
  };
  return {
    version: known.version,
    installed: known.installed,
    ask: (args) => from(known.ask, args.join("\0"), () => box!.ask(args)),
    page: (page) => from(known.page, page, () => box!.page(page)),
    contains: (text) => from(known.contains, text, () => box!.contains(text)),
  };
}

function every(command: Command, path = ""): Set<string> {
  const out = new Set<string>();
  for (const key of Object.keys(command.options ?? {})) for (const option of namesOf(key)) out.add(`${path} ${option}`);
  for (const [key, child] of Object.entries(command.commands ?? {})) {
    for (const word of namesOf(key)) out.add(`${path} ${word}`);
    if (path === "") for (const inside of every(child, `${path} ${namesOf(key)[0]}`)) out.add(inside);
  }
  return out;
}

function recognized(old: Command, fresh: Command): number {
  const names = (command: Command) => new Set([...Object.keys(command.commands ?? {}), ...Object.keys(command.options ?? {})].flatMap(namesOf));
  const before = [...names(old)].filter((word) => !["help", "version", "completion", "-h", "--help", "--version", "-v", "-V"].includes(word));
  const after = new Set([...Object.keys(fresh.commands ?? {}), ...Object.keys(fresh.options ?? {})].flatMap(namesOf));
  const share = (words: string[]) => (words.length ? words.filter((word) => after.has(word)).length / words.length : 0);
  const commands = before.filter((word) => !word.startsWith("-"));
  return commands.length > 2 ? Math.max(share(commands), share(before)) : share(before);
}

function explains(text: string, path: string[]): boolean {
  const lines = text.split("\n");
  const at = lines.findIndex((line) => /\b(?:usage|synopsis)\b/i.test(line));
  const words = lines.slice(at, at + USAGE_LINES).join(" ").replace(/[`$]/g, " ");
  return at >= 0 && new RegExp(`(?:^|\\s)${path.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+(?:\\[[^\\]]*\\]\\s+)*")}(?:\\s|$)`).test(words);
}

function covered(old: Command, fresh: Command): number {
  const after = every(fresh);
  return [...every(old)].filter((word) => after.has(word)).length;
}

function argsOf(old: Arg[] | undefined, fresh: Arg[] | undefined): Arg[] | undefined {
  if (!old?.length) return fresh;
  if (!fresh?.length) return old;
  return fresh.map((arg, index) => {
    const before = old[index];
    if (!before) return arg;
    return { ...arg, ...(!arg.name && before.name ? { name: before.name } : {}), ...(!arg.about && before.about ? { about: before.about } : {}), ...(!arg.choices && before.choices ? { choices: before.choices } : {}), ...(before.values && !arg.values ? { values: before.values } : {}) };
  });
}

function fill<T extends Command | Option>(old: T, fresh: T): T {
  const args = argsOf(old.args, fresh.args);
  return { ...fresh, ...(fresh.about || !old.about ? {} : { about: old.about }), ...(args ? { args } : {}) };
}

function namedBy(old: string, fresh: string, taken: (name: string) => boolean): string {
  return [...namesOf(fresh), ...namesOf(old).filter((word) => !namesOf(fresh).includes(word) && !taken(word))].join(", ");
}

const lost: string[] = [];
const unlisted = new Set<string>();
const everywhere = new Set<string>();

async function combine(old: Command, fresh: Command, path: string[], box: Box, source: Source, extra: Record<string, Command>): Promise<Command> {
  const flag = source.help ?? (source.read === "clap" ? ["-h"] : ["--help"]);
  const text = (await box.ask([...path, ...flag]).catch(() => "")) + (source.man ? await box.page(path.length ? source.man.replace("{command}", path.join("-")) : tool!).catch(() => "") : "");
  const words = new Set(text.replaceAll("\\-", "-").replace(/\\f(\(..|\[[^\]]*\]|.)/g, "").replace(/--\[no-?\]-?([\w-]+)/g, "--$1 --no-$1").match(/[-+\w][\w.:+-]*/g)?.flatMap((word) => [word.replace(/[.:]+$/, ""), word.split(":")[0]!]) ?? []);
  const out: Command = fill(old, fresh);
  const options: Record<string, Option> = {};
  const kept: Command = {};
  const known = Object.keys(fresh.options ?? {}).length > 0;
  const seen = new Set<string>();
  for (const [key, option] of Object.entries(fresh.options ?? {})) {
    const before = keyFor(old.options, namesOf(key));
    if (before) seen.add(before);
    options[before ? namedBy(before, key, (word) => keyFor(fresh.options, [word]) !== undefined || !words.has(word)) : key] = before ? fill(old.options![before]!, option) : option;
  }
  const accepts = async (word: string, option: Option) => {
    const answer = await box.ask([...path, option.args?.some((arg) => !arg.optional) && word.startsWith("--") ? `${word}=1` : word, ...flag]).catch(() => "");
    return answer.trim() !== "" && !UNKNOWN.test(answer.split("\n").slice(0, 6).join("\n"));
  };
  const inProgram = async (word: string) => source.read === "man" && word.replace(/^-+/, "").length >= IN_PROGRAM && ((await box.contains(word)) || (await box.contains(word.replace(/^-+/, ""))));
  let strict: Promise<boolean> | undefined;
  for (const [key, option] of Object.entries(old.options ?? {})) {
    if (seen.has(key)) continue;
    const listed = namesOf(key).filter((word) => words.has(word));
    if (known && !listed.length) for (const word of namesOf(key)) if (await inProgram(word)) listed.push(word);
    if (known && !listed.length) {
      strict ??= accepts(MISSING, {}).then((accepted) => !accepted);
      if (!(await strict) && (sure === "keep" || namesOf(key).some((word) => everywhere.has(word)))) listed.push(...namesOf(key));
      else if (await strict) for (const word of namesOf(key)) if (/^-/.test(word) && (await accepts(word, option))) listed.push(word);
    }
    if (known && !listed.length) lost.push(`${[tool, ...path].join(" ")} ${key}`);
    else (kept.options ??= {})[known ? listed.join(", ") : key] = option;
  }
  const commands: Record<string, Command> = {};
  const done = new Set<string>();
  for (const [key, command] of Object.entries(fresh.commands ?? {})) {
    const before = keyFor(old.commands, namesOf(key));
    if (before) done.add(before);
    if (before && path.length === 0 && key === "help") {
      commands[key] = old.commands![before]!;
      continue;
    }
    const next = [...path, namesOf(key)[0]!];
    const about = before && source.also?.includes(next.join(" ")) ? old.commands![before]!.about : undefined;
    commands[before ? namedBy(before, key, (word) => keyFor(fresh.commands, [word]) !== undefined) : key] = before ? { ...(await combine(old.commands![before]!, command, next, box, source, extra)), ...(about ? { about } : {}) } : command;
  }
  for (const [key, command] of Object.entries(old.commands ?? {})) {
    if (done.has(key) || !key) continue;
    const word = namesOf(key)[0]!;
    const answer = /[\s-]/.test(word[0]!) || word.includes(" ") ? "" : await box.ask([...path, word, ...flag]).catch(() => "");
    const exists = answer.trim() !== "" && answer.trim() !== text.trim() && !answer.split("\n").slice(0, 3).some((line) => line.length < MAX_REFUSAL && REFUSED.test(line));
    if (exists && source.read !== "man" && explains(answer, [...path, word])) unlisted.add([...path, word].join(" "));
    if (namesOf(key).some((other) => words.has(other)) || exists || (await inProgram(word)) || (source.read === "man" && sure === "keep")) (kept.commands ??= {})[key] = command;
    else lost.push(`${[tool, ...path].join(" ")} ${key}`);
  }
  if (Object.keys(options).length) out.options = options;
  if (Object.keys(commands).length) out.commands = commands;
  if (kept.options || kept.commands) extra[path.join(" ") || "."] = kept;
  return out;
}

function fitting(generated: Generated, edits: Edits): Edits {
  const { spec } = merge(generated, { add: edits.add });
  const edit = Object.fromEntries(
    Object.entries(edits.edit ?? {}).flatMap(([path, change]): [string, Command][] => {
      const node = findCommand(spec, path);
      if (!node) return [];
      const options = Object.fromEntries(Object.entries(change.options ?? {}).filter(([key]) => keyFor(node.options, namesOf(key)) !== undefined));
      const { options: _options, ...rest } = change;
      const next = { ...rest, ...(Object.keys(options).length ? { options } : {}) };
      return Object.keys(next).length ? [[path, next]] : [];
    }),
  );
  return { ...(edits.values ? { values: edits.values } : {}), ...(Object.keys(edit).length ? { edit } : {}), ...(edits.add && Object.keys(edits.add).length ? { add: edits.add } : {}) };
}

async function work(box: Box, old: Generated, edits: Edits) {
  const base: Source = { version: { [kind!]: name }, ...(needs.length ? { install: [kind === "brew" ? name! : "node", ...needs] } : {}), ...(process.env.FOLDER ? { os: "linux" as const } : {}), read: (await box.contains("spf13/cobra")) ? "cobra" : (await box.contains("clap_builder")) ? "clap" : "help" };
  if ((await box.page(tool!)).length > 0) base.man = `${tool}-{command}`;
  let best: { source: Source; generated: Generated; score: number } | null = null;
  let problem = "";
  for (const way of FULL.length ? FULL : base.read === "help" ? WAYS : base.read === "clap" ? CLAP : [{}]) {
    const source = { ...base, ...way };
    try {
      const generated = await readFrom(box, tool!, source);
      const score = covered(old, generated);
      if (!best || score > best.score) best = { source, generated, score };
      if (recognized(old, generated) > 0.9) break;
    } catch (error) {
      if ((error as Error).message === "NEEDS_CONTAINER") throw error;
      problem ||= (error as Error).message;
    }
  }
  if (!best) throw new Error(problem);
  const first = await settle(box, old, edits, best.source, best.generated);
  if (unlisted.size === 0) return first;
  const source = { ...best.source, also: [...unlisted] };
  lost.length = 0;
  return settle(box, old, edits, source, await readFrom(box, tool!, source));
}

async function settle(box: Box, old: Generated, edits: Edits, source: Source, read: Generated) {
  const share = recognized(old, read);
  if (share < RECOGNIZED && !sure) throw new Error(`only ${Math.round(share * 100)}% of the names in the old spec are there`);
  const extra: Record<string, Command> = {};
  for (const word of every(read)) if (word.split(" ").at(-1)!.startsWith("-")) everywhere.add(word.split(" ").at(-1)!);
  const { name: _name, checked, ...fresh } = read;
  const { name: _old, ...before } = old;
  const generated = JSON.parse(JSON.stringify({ name: tool, checked, ...tidy(await combine(before, fresh, [], box, source, extra)) })) as Generated;
  return { source, generated, edits: updateFlagCommands(generated, fitting(generated, { ...edits, add: { ...edits.add, ...extra } })), share };
}

const dir = join(resolve(target), process.env.FOLDER ?? tool);
const folder = readFolder(dir);
if (folder.generated.checked) throw new Error(`${tool} is already read`);
mkdirSync(resolve(texts), { recursive: true });
async function workMan(old: Generated, edits: Edits) {
  const box = manBox(tool!);
  const source: Source = { version: {}, read: "man", os: "macos", ...(name === tool ? {} : { man: name }) };
  const text = placeholders(await box.page(name!)).replace(/[<>]/g, " ");
  return settle({ ...box, page: async () => "", ask: async () => text }, old, edits, source, await readMan(box, tool!, source));
}

const saved = join(resolve(texts), `${process.env.FOLDER ?? tool}.json`);
const found = readJson<Texts>(saved);
const count = (command: Command): number => Object.values(command.commands ?? {}).reduce((sum, child) => sum + 1 + count(child), Object.keys(command.options ?? {}).length);

try {
  const attempt = async (box: Box | null, known: Texts) => {
    try {
      return await work(remembering(box, known), folder.generated, folder.edits);
    } finally {
      if (box) writeFileSync(saved, JSON.stringify(known));
    }
  };
  const inside = () => inContainer(tool, { version: { [kind]: name }, read: "help", ...(needs.length ? { install: [kind === "brew" ? name : "node", ...needs] } : {}) }, (box) => attempt(box, { ask: {}, page: {}, contains: {}, ...found, version: box.version, installed: box.installed }));
  const result = kind === "man" ? await workMan(folder.generated, folder.edits) : found ? await attempt(null, found).catch((error) => (error.message === "NEEDS_CONTAINER" ? inside() : Promise.reject(error))) : await inside();
  const { spec } = merge(result.generated, result.edits, result.source);
  const kept: typeof folder.tests.tests = [];
  for (const test of folder.tests.tests) {
    const show: string[] = [];
    for (const word of test.show ?? []) if (!(await failuresOf(spec, [{ ...test, show: [word] }])).length) show.push(word);
    if (show.length) kept.push({ ...test, show });
  }
  const next = { generated: result.generated, edits: result.edits, source: result.source, tests: { tests: kept.length ? kept : [{ type: `${tool} ` }] } };
  const problems = checkFolder(next);
  if (problems.length) throw new Error(problems[0]);
  const { spec: before } = merge(folder.generated, folder.edits);
  for (const [file, value] of Object.entries(next)) if (file !== "edits" || Object.keys(value).length || existsSync(join(dir, "edits.json"))) writeFileSync(join(dir, `${file}.json`), `${JSON.stringify(value, null, 2)}\n`);
  console.log(JSON.stringify({ tool, version: result.generated.checked, read: result.source.read, recognized: Math.round(result.share * 100), before: count(before), after: count(spec), lost }));
} catch (error) {
  console.log(JSON.stringify({ tool, error: (error as Error).message.slice(0, 200) }));
  process.exit(1);
}
