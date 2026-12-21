import { statSync } from "node:fs";
import { access, constants, readdir, readFile, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { shellPath } from "../generators";
import type { Spec } from "../specs";
import { addArgs, addSubcommand, emptyCommand, mergeOption, mergeOptions, type Command, type Option, type Value } from "./omarchy-args";
import { valuesFor, type Known } from "./omarchy-values";

interface Program {
  binary: string;
  text: string;
  route: string;
  fileRoute: string;
  aliases: string[];
  hidden: boolean;
  documented: boolean;
  command: Command;
}

interface Node {
  children: Map<string, Node>;
  program?: Program;
  description?: string;
  listed: boolean;
}

interface Installed {
  specs: Map<string, Spec>;
}

const HEADER_LINES = 80;
const META = /^\s*#\s*omarchy:([\w-]+)=(.*)$/;
const COMMENT = /^\s*#\s*(.+)$/;
const DANGEROUS_ROUTE = /^(reinstall|remove|refresh)\b|\b(remove|rm|drop|uninstall|reinstall|factory reset|reboot|shutdown|logout|close all)$/;
const DANGEROUS_SUBCOMMAND = new Set(["remove", "forget", "reset", "defaults", "restore"]);
const DANGEROUS_VALUE = new Set(["firmware", "forget", "logout", "reboot", "reset", "shutdown"]);
const COMMON_PRIORITY = 60;

let installed: { stamp: string; value: Promise<Installed> } | null = null;

function short(text: string): string | undefined {
  return text.trim().replace(/\.$/, "") || undefined;
}

function firstClause(text: string): string | undefined {
  return short(text.split(/ \(|[:;.] |[:;]$/)[0]!);
}

function header(binary: string, text: string): Program {
  const stem = binary.slice("omarchy-".length);
  const dash = stem.indexOf("-");
  let group = dash < 0 ? stem : stem.slice(0, dash);
  let name = dash < 0 ? "" : stem.slice(dash + 1).replaceAll("-", " ");
  let summary = "";
  let fallback = "";
  let documented = false;
  const program: Program = { binary, text, route: "", fileRoute: stem.replaceAll("-", " "), aliases: [], hidden: false, documented, command: emptyCommand() };
  for (const line of text.split("\n", HEADER_LINES)) {
    if (line.startsWith("#!") || line.trim() === "") continue;
    if (!/^\s*#/.test(line)) break;
    const meta = META.exec(line);
    if (!meta) {
      fallback ||= COMMENT.exec(line)?.[1] ?? "";
      continue;
    }
    documented = true;
    const value = meta[2]!;
    if (meta[1] === "group") group = value;
    else if (meta[1] === "name") name = value;
    else if (meta[1] === "summary") summary = value;
    else if (meta[1] === "args") addArgs(program.command, value);
    else if (meta[1] === "hidden") program.hidden = value === "true";
    else if (meta[1] === "alias" || meta[1] === "aliases") program.aliases = value.split("|").map((alias) => alias.trim().replace(/^omarchy /, ""));
    else if (meta[1] === "subcommand") {
      const [args, about] = value.split(" — ", 2);
      addSubcommand(program.command, args!, short(about ?? ""));
    }
  }
  program.documented = documented;
  program.command.description = short(summary || fallback);
  program.route = name ? `${group} ${name}` : group;
  return program;
}

function usageOption(line: string): { option: Option; indent: number } | null {
  const match = /^(\s{2,})(-\S.*?)\s{2,}(\S.*)$/.exec(line);
  if (!match) return null;
  const holder = emptyCommand();
  addArgs(holder, `[${match[2]!.replace(/,\s*/g, "|")}]`);
  const option = holder.options[0];
  if (!option || option.names.includes("--help")) return null;
  return { option: { ...option, description: firstClause(match[3]!) }, indent: match[1]!.length };
}

function withOption(command: Command, names: string[]): Command[] {
  const own = command.options.some((option) => option.names.some((name) => names.includes(name))) ? [command] : [];
  return [...own, ...[...command.subcommands.values()].flatMap((inner) => withOption(inner, names))];
}

function addUsage(program: Program, sections: Map<string, Option[]>) {
  const { command, text } = program;
  if (!/usage/i.test(text)) return;
  const lines = text.split("\n");
  const names = [program.binary, `omarchy ${program.route}`, `omarchy ${program.fileRoute}`];
  let beside = -1;
  lines.forEach((line, index) => {
    const usage = /usage:\s+(omarchy[^"'`]*)/i.exec(line)?.[1]?.trim();
    const called = usage && names.find((name) => usage.startsWith(`${name} `));
    if (called && !/[{$]/.test(usage)) {
      const parsed = emptyCommand();
      const args = usage.slice(called.length + 1);
      if (/^[a-z]/.test(args)) addSubcommand(parsed, args);
      else addArgs(parsed, args);
      if (program.documented) mergeOptions(command, parsed);
      else Object.assign(command, { ...parsed, description: command.description });
      return;
    }

    const found = usageOption(line);
    if (found) {
      const targets = withOption(command, found.option.names);
      if (targets.length) {
        for (const target of targets) mergeOption(target, { ...found.option, names: [...found.option.names] });
        return;
      }
      const above = lines.slice(0, index).findLast((earlier) => /^\s*[^\s-]/.test(earlier) && earlier.search(/\S/) < found.indent) ?? "";
      const section = /^([A-Z]\w*):$/.exec(above)?.[1]?.toLowerCase();
      const inner = /^\s+([a-z][\w-]*)\b.*\[options\]/.exec(above)?.[1];
      if (inner) mergeOption(command.subcommands.get(inner) ?? command, found.option);
      else if (section === "options") mergeOption(command, found.option);
      else if (section) sections.set(section, [...(sections.get(section) ?? []), found.option]);
      return;
    }

    const row = /^(\s{2,})([a-z][\w-]*(?: .*?)?)\s{2,}([A-Z].*)$/.exec(line);
    if (!row) {
      if (line.trim() === "") beside = -1;
      return;
    }
    const indent = row[1]!.length;
    const parsed = emptyCommand();
    addSubcommand(parsed, row[2]!, firstClause(row[3]!));
    const known = [...parsed.subcommands.keys()].some((name) => command.subcommands.has(name));
    if (!known && beside !== indent) return;
    if (known) mergeOptions(command, parsed);
    else for (const [name, inner] of parsed.subcommands) command.subcommands.set(name, inner);
    beside = indent;
  });
}

function addSections(command: Command, text: string, sections: Map<string, Option[]>) {
  for (const value of command.values) {
    for (const option of value.names.flatMap((name) => sections.get(name) ?? [])) {
      if (option.names.some((name) => text.includes(name))) mergeOption(command, option);
    }
  }
  for (const inner of command.subcommands.values()) addSections(inner, text, sections);
}

function addArgparse(programs: Program[], text: string) {
  for (const block of text.split("ArgumentParser(").slice(1)) {
    const words = /^\s*prog="omarchy ([^"]+)"/.exec(block)?.[1]?.split(" ");
    const program = words && programs.find((candidate) => candidate.route === words[0]);
    const command = words?.slice(1).reduce<Command | undefined>((node, word) => node?.subcommands.get(word), program?.command);
    if (!command) continue;
    for (const line of block.split("parse_args(")[0]!.split("\n")) {
      const args = /add_argument\((.*)\)\s*$/.exec(line)?.[1];
      const names = /^("-[\w-]+"(?:, "-[\w-]+")*)/.exec(args ?? "")?.[1]?.match(/-[\w-]+/g);
      if (!args || !names || args.includes("SUPPRESS")) continue;
      const name = names.at(-1)!.replace(/^-+/, "");
      const values: Value[] = /action="store_true"/.test(args) ? [] : [{ names: [name], literals: [], optional: false, variadic: false }];
      mergeOption(command, { names, description: firstClause(/help="([^"]*)"/.exec(args)?.[1] ?? ""), values, assigned: false, repeatable: false });
    }
  }
}

function shareArgs(programs: Program[]) {
  for (const program of programs) {
    const target = /\b(omarchy-[\w-]+) "\$@"/.exec(program.text)?.[1];
    const forwarded = programs.find((candidate) => candidate.binary === target && !candidate.documented);
    if (forwarded) forwarded.command = { ...program.command, description: forwarded.command.description };
  }
}

function argSpec(value: Value, route: string, known: Known, option?: string): Spec {
  const dynamic = valuesFor(value.names, route, option, known);
  const fixed = [...value.literals, ...(dynamic.suggestions ?? [])].map((item: Spec | string) => ({
    ...(typeof item === "string" ? { name: item, isDangerous: DANGEROUS_VALUE.has(item) } : item),
    type: "argument",
  }));
  return {
    name: value.names.join("|") || "value",
    isOptional: value.optional,
    isVariadic: value.variadic,
    ...dynamic,
    suggestions: fixed,
  };
}

function commandSpec(command: Command, route: string, known: Known): Spec {
  return {
    description: command.description,
    subcommands: [...command.subcommands].map(([name, inner]) => ({
      name,
      ...commandSpec(inner, `${route} ${name}`, known),
      isDangerous: DANGEROUS_SUBCOMMAND.has(name),
    })),
    options: command.options.map((option) => ({
      name: option.names,
      description: option.description,
      args: option.values.map((value) => argSpec(value, route, known, option.names[0])),
      requiresSeparator: option.assigned,
      isRepeatable: option.repeatable,
    })),
    args: command.values.map((value) => argSpec(value, route, known)),
    isDangerous: DANGEROUS_ROUTE.test(route),
  };
}

function nodeAt(root: Node, route: string): Node {
  return route.split(" ").reduce((node, word) => {
    let child = node.children.get(word);
    if (!child) node.children.set(word, (child = { children: new Map(), listed: false }));
    return child;
  }, root);
}

function isListed(node: Node): boolean {
  return node.listed || [...node.children.values()].some(isListed);
}

function nodeSpec(node: Node, name: string, route: string, known: Known): Spec {
  const own = node.program ? commandSpec(node.program.command, node.program.route, known) : {};
  const children = [...node.children].map(([child, inner]) => nodeSpec(inner, child, `${route} ${child}`.trim(), known));
  const inherited = (own.subcommands ?? []).filter((sub: Spec) => !node.children.has(sub.name));
  return {
    ...own,
    name,
    description: node.description ?? own.description,
    subcommands: [...inherited, ...children],
    hidden: !isListed(node),
    isDangerous: DANGEROUS_ROUTE.test(route),
  };
}

function dispatcherSpec(programs: Program[], text: string, known: Known): Spec {
  const root: Node = { children: new Map(), listed: true };
  const claim = (route: string, program: Program, listed: boolean) => {
    const node = nodeAt(root, route);
    if (node.program && node.program !== program) return;
    node.program = program;
    node.listed ||= listed;
  };
  for (const program of programs) claim(program.route, program, !program.hidden);
  for (const program of programs) {
    const regrouped = program.fileRoute.split(" ")[0] !== program.route.split(" ")[0];
    claim(program.fileRoute, program, regrouped && !program.hidden);
    for (const alias of program.aliases) {
      const passed = program.command.values.some((value) => value.literals.includes(alias));
      claim(alias, passed ? { ...program, command: emptyCommand() } : program, !program.hidden);
    }
  }
  for (const [, group, about] of text.matchAll(/^GROUP_DESCRIPTIONS\[([\w-]+)\]="(.*)"$/gm)) {
    const node = root.children.get(group!);
    if (node?.children.size) node.description = about;
  }

  const listing = emptyCommand(/^\s+omarchy commands\s{2,}(\S.*)$/m.exec(text)?.[1]);
  for (const [, args] of text.matchAll(/^\s+omarchy commands (\[.*)$/gm)) addArgs(listing, args!);
  for (const line of text.split("\n")) {
    const found = usageOption(line);
    if (found && withOption(listing, found.option.names).length) mergeOption(listing, found.option);
  }
  nodeAt(root, "commands").listed = true;
  nodeAt(root, "commands").program = { ...programs[0]!, route: "commands", command: listing };

  const spec = nodeSpec(root, "omarchy", "", known);
  const common = new Set([...(/Common commands:\n([\s\S]*?)\n\n/.exec(text)?.[1] ?? "").matchAll(/omarchy (\S+)/g)].map(([, name]) => name));
  for (const sub of spec.subcommands) if (common.has(sub.name)) sub.priority = COMMON_PRIORITY;
  spec.hidden = false;
  spec.description = /cat <<'EOF'\n(Omarchy .*)\n/.exec(text)?.[1];
  spec.options = [{ name: ["--help", "-h"], description: "Show help", isPersistent: true }];
  return spec;
}

async function executable(file: string): Promise<boolean> {
  return access(file, constants.X_OK).then(
    () => true,
    () => false,
  );
}

async function argparseText(file: string, text: string): Promise<string> {
  if (!/^#!.*python/.test(text)) return "";
  const real = await realpath(file);
  if (dirname(real) === dirname(file)) return text;
  const modules = (await readdir(dirname(real))).filter((name) => name.endsWith(".py"));
  return (await Promise.all(modules.map((name) => readFile(join(dirname(real), name), "utf8")))).join("\n");
}

async function readInstalled(dispatcher: string): Promise<Installed> {
  const dir = dirname(dispatcher);
  const files = (await readdir(dir)).filter((name) => name.startsWith("omarchy-")).sort();
  const read = await Promise.all(
    files.map(async (name) => {
      const file = join(dir, name);
      if (!(await executable(file))) return null;
      const text = await readFile(file, "utf8").catch(() => null);
      return text === null ? null : { program: header(name, text), argparse: await argparseText(file, text).catch(() => "") };
    }),
  );
  const found = read.filter((entry) => entry !== null);
  const programs = found.map((entry) => entry.program);
  const sections = new Map<string, Option[]>();
  for (const program of programs) addUsage(program, sections);
  for (const program of programs) addSections(program.command, program.text, sections);
  for (const { argparse } of found) if (argparse) addArgparse(programs, argparse);
  shareArgs(programs);

  const programOf = (binary: string) => programs.find((program) => program.binary === binary);
  const endings = (start: string) => programs.filter(({ binary }) => binary.startsWith(start)).map(({ binary }) => binary.slice(start.length));
  const known: Known = {
    agents: programOf("omarchy-default-agent")?.command.values[0]?.literals ?? [],
    harnesses: [...(programOf("omarchy-agent-instructions")?.text ?? "").matchAll(/^\s+\[([\w-]+)\]=/gm)].map((match) => match[1]!),
    agentClis: [...(programOf("omarchy-install-ai-cli")?.text ?? "").matchAll(/^([\w-]+)\) package=/gm)].map((match) => match[1]!),
    agentUsage: endings("omarchy-agent-usage-").filter((name) => name !== "update"),
    cameraControls: [...(programOf("omarchy-camera")?.command.subcommands ?? [])].filter(([, control]) => control.values[0]?.names[0]?.includes("..")).map(([name]) => name),
    dictation: endings("omarchy-install-dictation-"),
  };
  const specs = new Map<string, Spec>([["omarchy", dispatcherSpec(programs, await readFile(dispatcher, "utf8"), known)]]);
  for (const program of programs) {
    specs.set(program.binary, { ...commandSpec(program.command, program.route, known), name: program.binary, hidden: program.hidden });
  }
  return { specs };
}

function current(): Promise<Installed> | null {
  const dispatcher = Bun.which("omarchy", { PATH: shellPath() ?? "" });
  if (!dispatcher) return null;
  try {
    const stamp = [dispatcher, statSync(dirname(dispatcher)).mtimeMs, statSync(dispatcher).mtimeMs].join("\0");
    if (installed?.stamp !== stamp) installed = { stamp, value: readInstalled(dispatcher).catch(() => ({ specs: new Map() })) };
    return installed.value;
  } catch {
    return null;
  }
}

export function isOmarchy(name: string): boolean {
  return name === "omarchy" || name.startsWith("omarchy-");
}

export async function omarchySpec(name: string): Promise<Spec | null> {
  return (await current())?.specs.get(name) ?? null;
}

export async function omarchyPrograms(prefix: string): Promise<Spec[]> {
  if (!prefix.startsWith("omarchy-")) return [];
  const specs = [...((await current())?.specs.values() ?? [])];
  return specs.filter((spec) => spec.name !== "omarchy" && !spec.hidden).map(({ name, description, isDangerous, args }) => ({ name, description, isDangerous, args }));
}
