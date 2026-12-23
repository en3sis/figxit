import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { EXTRAS } from "../src/extras";
import { FIGXIT_SPECS } from "../src/figxit";
import { checkFolder } from "../src/registry/check";
import { compile } from "../src/registry/compile";
import { FIG_VALUE, HISTORY_VALUE, type Arg, type Case, type Choice, type Command, type Edits, type Generated, type Option } from "../src/registry/format";
import { merge } from "../src/registry/merge";
import { failuresOf } from "../src/specs-test";
import { bundledSpec, list, nodes, specNames, type Spec } from "../src/specs";

const [target, ...only] = process.argv.slice(2);
if (!target) {
  console.error("Usage: bun run scripts/convert-fig.ts <tools folder> [tool…]");
  process.exit(2);
}

const FIELDS = ["danger", "hidden", "priority", "insert", "show"] as const;
const PLAIN_NAME = /^[^\s,.*-][^\s,]*$/;
const SHOWN = 3;
const TRIED = 40;

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.split("\n").map((line) => line.replace(/[\x00-\x1f]+/g, " ").trim()).find(Boolean);
}

function insertOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const insert = value.replace("{cursor}", "");
  return insert && !/[\x00-\x1f]/.test(insert) ? insert : undefined;
}

function defined<T extends object>(entry: T): T {
  return Object.fromEntries(Object.entries(entry).filter(([, value]) => value !== undefined && value !== false)) as T;
}

function rowOf(node: Spec) {
  return defined({
    show: text(node.displayName),
    insert: insertOf(node.insertValue),
    priority: typeof node.priority === "number" && node.priority !== 50 ? Math.round(Math.min(Math.max(node.priority, 1), 100)) : undefined,
  });
}

function choiceOf(item: Spec | string): (string | Choice)[] {
  const node: Spec = typeof item === "string" ? { name: item } : item;
  if (node.hidden || node.deprecated) return [];
  return list<string>(node.name)
    .filter((name) => typeof name === "string" && name !== "" && !/[\x00-\x1f]/.test(name))
    .map((name) => {
      const entry = defined({ name, about: text(node.description), ...rowOf(node) });
      return Object.keys(entry).length === 1 ? name : entry;
    });
}

function argOf(node: Spec): Arg {
  const generators = nodes(node.generators);
  const templates = [node, ...generators].flatMap((entry) => list<string>(entry.template));
  const live = generators.some((generator) => !generator.template) && !node.debounce;
  const values = [
    ...(templates.includes("filepaths") ? ["files"] : []),
    ...(templates.includes("folders") ? ["folders"] : []),
    ...(templates.includes("history") ? [HISTORY_VALUE] : []),
    ...(live || node.parserDirectives?.alias ? [FIG_VALUE] : []),
  ];
  const choices = list<Spec | string>(node.suggestions).flatMap(choiceOf);
  return defined({
    name: text(node.name),
    about: text(node.description),
    optional: Boolean(node.isOptional),
    many: Boolean(node.isVariadic),
    choices: choices.length ? choices : undefined,
    values,
  });
}

function argsOf(node: Spec): Arg[] | undefined {
  const args = nodes(node.args).map(argOf);
  const extra = list<Spec | string>(node.additionalSuggestions).flatMap(choiceOf);
  if (extra.length) args[0] = { ...(args[0] ?? { optional: true, values: [] }), choices: [...(args[0]?.choices ?? []), ...extra] };
  return args.length ? args : undefined;
}

function keyOf(names: string[], taken: Set<string>): string | undefined {
  const free = [...new Set(names)].filter((name) => !taken.has(name));
  for (const name of free) taken.add(name);
  return free.length ? free.join(", ") : undefined;
}

function optionsOf(node: Spec): Record<string, Option> | undefined {
  const taken = new Set<string>();
  const out: Record<string, Option> = {};
  const plain = new Set(nodes(node.options).flatMap((option) => list<string>(option.name)));
  for (const option of nodes(node.options)) {
    if (list<string>(option.name).every((name) => /=./.test(name) && plain.has(name.replace(/=.*$/, "")))) continue;
    const written = list<string>(option.name).filter((name) => typeof name === "string").flatMap((name) => name.split(/[,\s]+/)).map((name) => name.replace(/^–-?/, "--")).filter((name) => /^[-+]/.test(name));
    const equals = written.length > 0 && written.every((name) => name.includes("="));
    const placeholder = written.map((name) => /=(.+)$/.exec(name)?.[1]?.replace(/[.<>[\]]/g, "").toLowerCase()).find(Boolean);
    const key = keyOf(written.map((name) => name.replace(/=.*$/, "")), taken);
    if (!key) continue;
    const separator = typeof option.requiresSeparator === "string" && option.requiresSeparator !== "=" ? option.requiresSeparator : undefined;
    out[key] = defined({
      about: text(option.description),
      args: argsOf(option) ?? (placeholder ? [{ name: placeholder }] : undefined),
      equals: !separator && (equals || Boolean(option.requiresSeparator)),
      separator,
      repeat: Boolean(option.isRepeatable),
      inherited: Boolean(option.isPersistent),
      danger: Boolean(option.isDangerous),
      hidden: Boolean(option.hidden || option.deprecated),
      ...rowOf(option),
    });
  }
  return Object.keys(out).length ? out : undefined;
}

async function commandOf(node: Spec, tool: string, loaded: string[]): Promise<Command> {
  let whole = node;
  let like: string | undefined;
  if (typeof node.loadSpec === "string") {
    if (node.loadSpec.split("/")[0] !== tool || loaded.includes(node.loadSpec)) like = node.loadSpec;
    else {
      const more = await bundledSpec(node.loadSpec);
      if (more) whole = { ...node, ...more, name: node.name, loadSpec: more.loadSpec, description: node.description ?? more.description };
      loaded = [...loaded, node.loadSpec];
    }
  }
  const taken = new Set<string>();
  const commands: Record<string, Command> = {};
  for (const child of nodes(whole.subcommands)) {
    const names = list<string>(child.name).filter((name) => typeof name === "string" && name !== "").map((name) => name.replaceAll(",", "").trim().replace(/\s+/g, " "));
    const key = keyOf(names.sort((a, b) => b.length - a.length), taken);
    if (key) commands[key] = await commandOf(child, tool, loaded);
  }
  return defined({
    about: text(whole.description),
    like,
    wholeFlags: Boolean(whole.parserDirectives?.flagsArePosixNoncompliant),
    args: argsOf(whole),
    commands: Object.keys(commands).length ? commands : undefined,
    options: optionsOf(whole),
    danger: Boolean(whole.isDangerous),
    hidden: Boolean(whole.hidden || whole.deprecated),
    ...rowOf(whole),
  });
}

function editOf(entry: Command | Option): Command {
  const edit: Command = {};
  for (const field of FIELDS) {
    if (entry[field] === undefined) continue;
    Object.assign(edit, { [field]: entry[field] });
    delete entry[field];
  }
  if (entry.args?.some((arg) => arg.values?.length)) {
    edit.args = entry.args.map((arg) => (arg.values?.length ? { values: arg.values } : {}));
    for (const arg of entry.args) if (arg.values?.length) delete arg.values;
  }
  return edit;
}

function moveEdits(root: Generated): Edits {
  const edit: Record<string, Command> = {};
  const walk = (node: Command, path: string[]) => {
    const own = editOf(node);
    for (const [key, option] of Object.entries(node.options ?? {})) {
      const change = editOf(option);
      if (Object.keys(change).length) (own.options ??= {})[key.split(", ")[0]!] = change;
    }
    if (Object.keys(own).length) edit[path.join(" ") || "."] = own;
    for (const [key, child] of Object.entries(node.commands ?? {})) {
      const name = key.split(", ")[0]!;
      if (PLAIN_NAME.test(name)) walk(child, [...path, name]);
    }
  };
  walk(root, []);
  return Object.keys(edit).length ? { edit } : {};
}

async function testsOf(tool: string, root: Generated, edits: Edits) {
  const { spec } = merge(root, edits);
  const tests: Case[] = [];
  for (const [type, entries] of [[`${tool} `, spec.commands], [`${tool} -`, spec.options]] as const) {
    const show: string[] = [];
    for (const key of Object.keys(entries ?? {}).slice(0, TRIED)) {
      const name = key.split(", ")[0]!;
      if (show.length < SHOWN && !(await failuresOf(spec, [{ type, show: [name] }])).length) show.push(name);
    }
    if (show.length) tests.push({ type, show });
  }
  return { tests: tests.length ? tests : [{ type: `${tool} ` }] };
}

function write(path: string, value: unknown) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

const names = only.length ? only : (await specNames()).filter((name) => !Object.hasOwn(FIGXIT_SPECS, name));
const failed: string[] = [];
let written = 0;
for (const tool of names) {
  const dir = join(resolve(target), tool);
  if (existsSync(join(dir, "source.json")) && !only.length) continue;
  const spec = await bundledSpec(tool);
  if (!spec) {
    failed.push(`${tool}: Fig has no spec to read`);
    continue;
  }
  const { hidden: _hidden, ...root } = await commandOf({ ...spec, name: tool }, tool, [tool]);
  const generated: Generated = { name: tool, ...root };
  const edits = moveEdits(generated);
  const folder = { generated, edits, source: { version: {}, read: "manual" as const, ...(Object.hasOwn(EXTRAS, tool) ? { separate: true } : {}) }, tests: await testsOf(tool, generated, edits) };
  const problems = checkFolder(folder);
  if (problems.length) failed.push(`${tool}: ${problems.slice(0, 2).join("; ")}`);
  compile(merge(generated, edits).spec);
  mkdirSync(dir, { recursive: true });
  for (const [name, value] of Object.entries(folder)) if (name !== "edits" || edits.edit) write(join(dir, `${name}.json`), value);
  written++;
}
console.log(`${written} converted, ${failed.length} with problems`);
for (const line of failed) console.log(line);
