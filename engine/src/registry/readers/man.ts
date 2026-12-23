import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { mostlyLetters, namesOf, type Arg, type Command, type Option } from "../format";
import { macosVersion } from "../system";
import type { Box } from "./container";
import { addOption, bracketOptions, brief, commandFrom, groups, hasName, joinChoices, positional, readUsage, scanOption, type Help } from "./help";

const FOLDERS = [
  "/usr/share/man",
  "/Applications/Xcode.app/Contents/Developer/usr/share/man",
  "/Library/Developer/CommandLineTools/usr/share/man",
  "/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/share/man",
];
const SECTIONS = ["1", "8", "6"];
const PROGRAMS = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];
const WIDTH = 1000;
const NAME = /^[\w@.+-]+$/;
const OPTIONS_NOT_IN = /^(name|synopsis|syntax|usage|examples?|environment|see also|history|bugs|exit status|diagnostics|compatibility|standards|files|caveats|authors?|notes?|legacy description|return values?)\b/i;
const COMMANDS_IN = /\b(sub)?(commands|verbs)\b/i;
const NOT_COMMANDS = /editing|interactive|key|special|execution|examples?|variable|dot.?commands/i;
const COMMAND = /^([a-z][\w-]*)((?: ?[|,] ?[a-z][\w-]*)*)(?: \(([a-z][\w-]*)\))?(?=$| )/;
const OTHER_SYSTEM = /^\[(?!.*(?:unix|mac|general|most|non-|when|support))[^\]]+\] /i;
const BROKEN = /[[\]<>~]|^\|/;
const BUNDLE = /\[-([^\s\-\]<=|][^\s\]<=|]+)\]/g;

export function manPage(name: string): string | undefined {
  if (!NAME.test(name)) return undefined;
  return FOLDERS.flatMap((folder) => SECTIONS.flatMap((section) => ["", ".gz"].map((end) => join(folder, `man${section}`, `${name}.${section}${end}`)))).find((path) => existsSync(path));
}

export async function renderPage(path: string): Promise<string> {
  const proc = Bun.spawn(["/usr/bin/mandoc", "-T", "ascii", "-O", `width=${WIDTH}`, path], { cwd: join(path, "../.."), env: {}, stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  const text = await new Response(proc.stdout).text();
  await proc.exited;
  return text;
}

export function placeholders(text: string): string {
  return text
    .replace(/(?:_\x08[^\s_\x08](?:\x08[^\s])?)(?:_\x08[^\s\x08]|_(?=_\x08))*/g, (run) => `<${run.replace(/_\x08/g, "")}>`)
    .replace(/.\x08/g, "")
    .replace(/<([^<>]*?) ?\.{3}>/g, (_, name: string) => (name ? `<${name}> ...` : "..."))
    .replace(/<<([^<>]*)>>/g, "<$1>")
    .replace(/<(--?[\w-]+)>/g, "$1");
}

interface Section {
  title: string;
  lines: string[];
}

function sectionsOf(text: string): Section[] {
  const out: Section[] = [];
  for (const line of text.split("\n").slice(1)) {
    if (/^\S/.test(line)) out.push({ title: line.trim(), lines: [] });
    else out.at(-1)?.lines.push(line);
  }
  return out;
}

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

interface Tagged {
  tag: string;
  beside: string;
  below: string[];
}

function tagged(lines: string[], isTag: (body: string) => boolean): Tagged[] {
  const tags = lines.filter((line) => line.trim() && isTag(line.trim()));
  const indent = Math.min(...tags.map(indentOf));
  const out: Tagged[] = [];
  let open = false;
  for (const line of lines) {
    if (line.trim() && indentOf(line) <= indent) {
      open = indentOf(line) === indent && isTag(line.trim());
      const [tag, beside] = line.trim().split(/ {2,}(.*)/s);
      if (open) out.push({ tag: tag!, beside: beside ?? "", below: [] });
    } else if (open) out.at(-1)!.below.push(line);
  }
  return out;
}

function firstText({ beside, below }: Tagged): string {
  return beside || (below.find((line) => line.trim())?.trim() ?? "");
}

function described(text: string): string | undefined {
  const about = brief(text.replace(/[<>{}]/g, "").replace(/^(?:\([^)]*\)|\[[^\]]*\])\s*(?=\S)/, "").replace(/`(\S+?)'/g, "$1"));
  return about && /[a-z]{2}/i.test(about) ? about : undefined;
}

function simpler(tag: string): string {
  return tag
    .replace(/^\+\|-/, "-")
    .replace(/\[-\|\+\]|\[\+\|-\]/g, "")
    .replace(/ (?:\||or|and) (?=-)/g, ", ")
    .replace(/ ?\{([\w-]+)\}/g, " <$1>")
    .replace(/>\[[\w|]+\]/g, ">")
    .replace(/\[(<?[\w-]+>?(?: \| <?[\w-]+>?)+)\]/g, (_, names: string) => {
      const words = names.replace(/[<>]/g, "").split(" | ");
      return words.every((word) => word === word.toUpperCase()) ? `<${words.join("|")}>` : `<${words[0]}>`;
    });
}

function argsIn(text: string): Arg[] {
  const words = text.replace(/[<>]/g, "").split(" | ");
  if (words.length > 1 && words.every((word) => /^[\w-]+$/.test(word))) return [{ choices: words }];
  return joinChoices(groups(text)).flatMap((group) => (/^[[<]/.test(group) ? (positional(group) ?? []) : []));
}

function readOptions(lines: string[], help: Help, synopsis: string) {
  const waiting: string[][] = [];
  for (const entry of tagged(lines, (body) => /^(?:\+\|)?[-+]{1,2}[^\s-]/.test(body))) {
    const scanned = scanOption(simpler(entry.tag));
    if (!scanned || scanned.names.some((name) => /^-\d+$/.test(name) && !synopsis.includes(name) && !synopsis.includes(name.slice(1)))) continue;
    const { option, rest } = scanned;
    const text = firstText(entry);
    if (OTHER_SYSTEM.test(text)) continue;
    const takes = /^[<[]/.test(rest);
    const about = described(text || (takes ? "" : rest));
    if ((text || takes) && rest) option.args = [...(option.args ?? []), ...argsIn(rest)];
    if (option.args?.some((arg) => arg.choices?.some((name) => !/\w/.test(String(name))))) delete option.args;
    if (option.args?.length === 0) delete option.args;
    const last = waiting.at(-1);
    const names = last && scanned.names.every((name) => name.startsWith("--")) && last.every((name) => !name.startsWith("--")) ? [...waiting.pop()!, ...scanned.names] : scanned.names;
    if (names !== scanned.names) for (const name of last!) help.options.delete(name);
    if (!hasName(help.options, names)) addOption(help.options, names, { ...option, ...(about ? { about } : {}) });
    if (!about) waiting.push(names);
    else for (const before of waiting.splice(0)) hasName(help.options, before)!.about ??= about;
  }
}

function bareNames(line: string): string {
  return line.replace(/^( *)((?:<[a-z][\w-]*>(?: \| )?)+)(?=$| )/, (_, indent: string, names: string) => indent + names.replace(/[<>]/g, ""));
}

function empty(): Help {
  return { args: [], aliases: [], commands: new Map(), options: new Map(), inherited: new Map() };
}

function readUsages(lines: string[], tool: string, help: Help) {
  const plain = lines.map((line) => bundles(line, help));
  for (const line of plain) {
    for (const group of groups(line)) {
      const found = new Map<string, Option>();
      if (group.startsWith("[")) bracketOptions(group, found);
      for (const [key, option] of found) {
        const known = hasName(help.options, namesOf(key));
        if (known && option.args) known.args ??= option.args;
      }
    }
  }
  readUsage(plain, [tool], help);
  help.args = help.args.filter((arg) => !/^[+-]|[\]~]/.test(arg.name ?? "")).map((arg) => (arg.name ? { ...arg, name: arg.name.replace(/^\| /, "") } : arg));
}

function tidy(args: Arg[] | undefined): Arg[] | undefined {
  return args?.map(({ name, ...arg }) => (name && !BROKEN.test(name) ? { name, ...arg } : arg));
}

function tidied(help: Help): Command {
  help.args = help.args.filter((arg) => !arg.name || !BROKEN.test(arg.name));
  for (const option of help.options.values()) if (option.args) option.args = tidy(option.args);
  return commandFrom(help);
}

function readCommands(section: Section): Map<string, Command> {
  const found = new Map<string, Command>();
  for (const entry of tagged(section.lines.map(bareNames), (body) => COMMAND.test(body) && !/[a-z)]\. |[.:]$/.test(body.split("  ")[0]!))) {
    const [whole, first, others, short] = COMMAND.exec(entry.tag)!;
    const inside = empty();
    const text = firstText(entry);
    const usage = /^usage: \S+ ?(.*)$/i.exec(text)?.[1] ?? entry.tag.slice(whole.length);
    if (/^ ?[a-z]+ [a-z]+ [a-z]+/.test(usage)) continue;
    readOptions(entry.below, inside, usage);
    readUsages([`${first} ${usage}`], first!, inside);
    const later = entry.below.filter((line) => line.trim())[1]?.trim() ?? "";
    const about = described(/^usage:/i.test(text) ? later : text);
    const names = [first!, ...(others ?? "").split(/[|, ]+/).filter(Boolean)];
    for (const name of names) {
      const key = short && names.length === 1 ? `${name}, ${short}` : name;
      if (!found.has(key)) found.set(key, { ...(about ? { about } : {}), ...tidied(inside) });
    }
  }
  return found;
}

function bundles(line: string, help: Help): string {
  return line.replace(BUNDLE, (group, letters: string) => {
    if (hasName(help.options, [`-${letters}`]) || new Set(letters).size !== letters.length) return group;
    for (const letter of letters) if (/[\w@%]/.test(letter) && !hasName(help.options, [`-${letter}`])) addOption(help.options, [`-${letter}`], {});
    return "";
  });
}

export function parseMan(page: string): Command {
  const help = empty();
  const sections = sectionsOf(placeholders(page));
  const named = (title: RegExp) => sections.find((section) => title.test(section.title));
  const synopsis = (named(/^(synopsis|syntax|usage)$/i)?.lines ?? []).filter((line) => line.trim()).map((line) => line.trim());
  const commands = new Map<string, Command>();
  for (const section of sections) {
    const listed = COMMANDS_IN.test(section.title) && !NOT_COMMANDS.test(section.title) ? readCommands(section) : new Map<string, Command>();
    if (!mostlyLetters([...listed.keys()])) for (const [name, command] of listed) if (!commands.has(name)) commands.set(name, command);
    if (!listed.size && !OPTIONS_NOT_IN.test(section.title)) readOptions(section.lines, help, synopsis.join("\n"));
  }
  const tool = synopsis[0]?.split(" ")[0] ?? "";
  if (tool) readUsages(synopsis, tool, help);
  const about = described((named(/^name$/i)?.lines.join(" ") ?? "").replace(/^.*? -+ /s, ""));
  return { ...(about ? { about } : {}), ...tidied(help), ...(commands.size ? { commands: Object.fromEntries(commands) } : {}) };
}

export function manBox(tool: string): Box {
  const program = NAME.test(tool) ? PROGRAMS.map((folder) => join(folder, tool)).find((path) => existsSync(path)) : undefined;
  let bytes: Buffer | undefined;
  const programBytes = () => {
    try {
      return (bytes ??= program ? readFileSync(program) : Buffer.alloc(0));
    } catch {
      return (bytes = Buffer.alloc(0));
    }
  };
  const page = async (name: string) => {
    const path = manPage(name);
    return path ? renderPage(path) : "";
  };
  return { version: macosVersion(), ask: async () => "", page, contains: async (text) => programBytes().includes(`\0${text}\0`) };
}
