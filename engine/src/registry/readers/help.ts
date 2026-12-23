import type { Arg, Choice, Command, Option } from "../format";

export interface Help {
  about?: string;
  args: Arg[];
  aliases: string[];
  commands: Map<string, { names: string[]; about?: string; rare?: boolean; fromUsage?: boolean }>;
  options: Map<string, Option>;
  inherited: Map<string, Option>;
}

const MAX_ABOUT = 140;
const FLAG = /^(?:--\[no-\][\w-]+|--?[A-Za-z0-9?#@][\w-]*(?:\.[\w-]+)*)/;
const COMMAND_LINE = /^\s{1,8}([a-z0-9][\w.+-]*)\*?((?:, [\w.+-]+)*)(?::\s+|\s{2,}|\s*$)(.*)$/i;
const WORD_LIST = /^[a-z][\w-]*(?:, ?[\w-]+)*,?$/;
const CHOICE = /^[\w.:+-]+$/;
const LITERAL = /^[a-z][a-z0-9-]*$/;
const TYPE = /^(string|bool|u?int\d*|float\d*|decimal|list|strings|stringArray|stringSlice|stringToString|map|value|bytes)$/;
const LISTED = /: ([a-z][\w-]*(?:, (?:or )?[a-z][\w-]*)+)\.?$/;
const PLACEHOLDER = /(^|[-\s_])(options?|opts|flags)$/i;
const RARE = /^(low-level|ancillary) /;
const REPEATED = /^(list|strings|stringArray|stringSlice|stringToString|map)$/;

export function brief(text: string): string | undefined {
  const flat = text
    .replace(/\s+/g, " ")
    .replace(/\s*\[possible values: [^\]]*\]/g, "")
    .replace(/\s+'[\w ]+': .*$/, "")
    .replace(/\s*(?:[:.]\s*|\s)(?:\{[^{}\s]*\|[^{}\s]*\}|\([^()\s]*\|[^()\s]*\)|"[^"\s]*"(?:\|"[^"\s]*")+)/g, "")
    .trim();
  const sentence = /^(.*?[^.\s]{2})\.(?:\s|$)/.exec(flat)?.[1] ?? flat;
  const cut = (/(?:e\.g|i\.e|etc|vs)$/.test(sentence) ? flat : sentence).replace(/[.:,;]+$/, "").trim();
  if (!cut) return undefined;
  const short = cut.length > MAX_ABOUT ? `${cut.slice(0, cut.lastIndexOf(" ", MAX_ABOUT))}…` : cut;
  return short[0]!.toUpperCase() + short.slice(1);
}

export function choicesIn(text: string): string[] | undefined {
  const clap = /\[possible values: ([^\]]+)\]/.exec(text)?.[1]?.split(/,\s*/);
  const group = clap ?? /(?:^|[\s(<{[=])["']?([\w.:+-]+["']?(?:\|["']?[\w.:+-]+["']?)+)(?=$|[\s)>}\]])/.exec(text)?.[1]?.split("|").map((name) => name.replace(/["']/g, ""));
  return group && group.length > 1 && group.every((name) => CHOICE.test(name)) ? group : undefined;
}

function argOf(value: string, about: string): Arg {
  const listed = LISTED.exec(about.replace(/\.?\s*\(default[^)]*\)$/i, ""))?.[1]?.replace(/ or /g, " ").split(/, ?/);
  const choices = listed ?? (value.includes("=") ? undefined : choicesIn(value)) ?? choicesIn(/\[possible values|\{[^}\s]*\|/.test(about) ? about : (/\(([^()\s]*\|[^()\s]*)\)/.exec(about)?.[0] ?? ""));
  const name = value.replace(/\.{3}$/, "").replace(/^[[<(]+|[\])>]+$/g, "").trim();
  return { ...(name && name !== "..." && !choices && !TYPE.test(name) ? { name } : {}), ...(choices ? { choices } : {}) };
}

interface Scanned {
  names: string[];
  option: Option;
  rest: string;
}

function scanOption(line: string): Scanned | null {
  let rest = line.trim();
  const names: string[] = [];
  let value = "";
  const option: Option = {};
  for (;;) {
    const flag = FLAG.exec(rest)?.[0];
    if (!flag) break;
    names.push(flag);
    rest = rest.slice(flag.length);
    if (rest.startsWith("...")) {
      option.repeat = true;
      rest = rest.slice(3);
    }
    const joined = /^\[=([^\]]+)\]|^=(<[^>]+>|\([^)]+\)|[^\s,|\]]+)/.exec(rest);
    const loose = /^ (\[?<[^>]+>\]?(?:\.{3})?|\[[^-\]\s][^\]\s]*\]\S*|\([^)\s]+\)\S*)|^ ([A-Za-z][^\s,]*|\[[^-\s]\S*)(?=\s{2,}|\s*$|\]|,\s+-)/.exec(rest);
    const found = joined ?? loose;
    if (found) {
      value = found[1] ?? found[2]!;
      rest = rest.slice(found[0].length);
      if (joined && found[1] !== undefined) option.equals = true;
      if ((joined && found[1] !== undefined) || /^\[</.test(value)) option.args = [{ optional: true }];
      const fallback = /^([\w]+)\[="?([^"\]]*)"?\]$/.exec(value);
      if (fallback) {
        value = fallback[1]!;
        option.equals = true;
        option.args = [{ optional: true }];
      }
    }
    const next = /^\s*[,|]\s*(?=-)/.exec(rest);
    if (!next) break;
    rest = rest.slice(next[0].length);
  }
  if (!names.length || (rest && !/^[\s\])]/.test(rest))) return null;
  if (value) {
    option.args = [{ ...argOf(value, rest), ...option.args?.[0] }];
    if (REPEATED.test(value)) option.repeat = true;
  }
  return { names, option, rest: rest.trim() };
}

function addOption(options: Map<string, Option>, names: string[], option: Option) {
  const [negated, plain] = [names.filter((name) => name.startsWith("--[no-]")), names.map((name) => name.replace("[no-]", ""))];
  const long = plain.filter((name) => name.startsWith("--"));
  const short = plain.filter((name) => !name.startsWith("--"));
  const key = [...long, ...short].join(", ");
  if (!options.has(key)) options.set(key, option);
  for (const name of negated) {
    const opposite = name.replace("[no-]", "no-");
    if (!options.has(opposite)) options.set(opposite, {});
  }
}

function hasName(options: Map<string, Option>, names: string[]): Option | undefined {
  for (const [key, option] of options) if (key.split(", ").some((name) => names.includes(name))) return option;
  return undefined;
}

function groups(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of text) {
    if ("[(<".includes(char)) depth++;
    if ("])>".includes(char)) depth--;
    if (/\s/.test(char) && depth <= 0) {
      if (current) out.push(current);
      current = "";
    } else current += char;
  }
  return current ? [...out, current] : out;
}

function unwrap(group: string): string {
  return /^[[(].*[\])]$/s.test(group) ? group.slice(1, -1).trim() : group;
}

function pieces(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of text) {
    if ("[(<".includes(char)) depth++;
    if ("])>".includes(char)) depth--;
    if (char === "|" && depth <= 0) {
      out.push(current.trim());
      current = "";
    } else current += char;
  }
  return [...out, current.trim()];
}

function bracketOptions(group: string, options: Map<string, Option>) {
  const inner = unwrap(group).replace(/\[(--?[\w-]+ <[^>]+>) \.{3}\]$/, "").trim();
  if (!/^\(?-/.test(inner)) return;
  const repeat = /\.{3}\]?$/.test(unwrap(group));
  let pending: string[] = [];
  const flush = (option: Option) => {
    if (pending.length && !hasName(options, pending)) addOption(options, pending, { ...option, ...(repeat ? { repeat } : {}) });
    pending = [];
  };
  const outer = /^\((-[^)]*)\)\s*(\S.*)$/.exec(inner);
  for (const piece of pieces(outer ? outer[1]! : inner)) {
    const scanned = scanOption(outer ? `${piece} ${outer[2]}` : piece);
    if (!scanned) {
      flush({});
      continue;
    }
    if (pending.length && !(pending.length === 1 && !pending[0]!.startsWith("--") && scanned.names[0]!.startsWith("--"))) flush({});
    pending.push(...scanned.names);
    if (pending.some((name) => name.startsWith("--")) || (scanned.option.args && !outer)) flush(scanned.option);
  }
  flush({});
}

function positional(group: string): Arg | null {
  const many = /\.{3}/.test(group);
  const inner = unwrap(group.replace(/\.{3}$/, ""));
  if (group === "..." || /^\(?-/.test(inner) || /^<?\[?(options?|flags|command|subcommand|global options)\]?>?$/i.test(inner)) return null;
  const optional = group.startsWith("[");
  const listed = inner.includes("=") ? undefined : choicesIn(inner);
  const choices = listed?.every((name) => LITERAL.test(name)) ? listed : undefined;
  const literal = !optional && LITERAL.test(inner);
  if (literal) return null;
  const name = inner
    .replace(/\s*\[[^\]]*\.{3}\]/g, "")
    .replace(/\.{3}/g, "")
    .replace(/[<>{}]/g, "")
    .replace(/\[(.*?)\]/g, "$1")
    .trim();
  if (!/\w/.test(name) || name.startsWith("-") || name.includes("`") || PLACEHOLDER.test(name)) return null;
  return { ...(choices ? { choices } : { name }), ...(optional ? { optional } : {}), ...(many ? { many } : {}) };
}

function flatten(group: string): string[] {
  if (!/^\[.*\]$/s.test(group)) return [group];
  const inner = groups(unwrap(group));
  if (inner.length < 2 || pieces(unwrap(group)).length > 1 || inner.includes("...") || inner.some((part) => /^[([]?-/.test(part))) return [group];
  return inner.flatMap((part) => flatten(part.startsWith("[") ? part : `[${part}]`));
}

function joinChoices(parts: string[]): string[] {
  const out: string[] = [];
  for (const [index, part] of parts.entries()) {
    if (part === "|" || (index > 0 && parts[index - 1] === "|" && out.length)) out[out.length - 1] += part === "|" ? " | " : part;
    else out.push(part);
  }
  return out;
}

function usageOf(text: string): string[] {
  const lines = text.split("\n");
  const at = lines.findIndex((line) => /^\s*usage:?/i.test(line));
  if (at < 0) return [];
  const out: string[] = [];
  const first = lines[at]!.replace(/^\s*usage:?\s*/i, "");
  if (first) out.push(first);
  for (const line of lines.slice(at + 1)) {
    if (!line.trim()) {
      if (out.length) break;
      continue;
    }
    if (/^\S/.test(line) && !/^\s*or:/.test(line) && out.length && !/^[a-z][\w-]* /.test(line)) break;
    if (/^\s*or:/.test(line)) out.push(line.replace(/^\s*or:\s*/, ""));
    else if (/^\s*[[(<-]/.test(line) && out.length) out[out.length - 1] += ` ${line.trim()}`;
    else out.push(line.trim());
  }
  return out;
}

function alternatives(group: string): string[] {
  return pieces(unwrap(group)).filter((word) => LITERAL.test(word));
}

function readUsage(lines: string[], path: string[], help: Help) {
  const bare: string[] = [];
  const bracketed: string[] = [];
  const candidates: Arg[][] = [];
  for (const line of lines) {
    const parts = groups(line.replace(/\s+#.*$/, ""));
    let at = 0;
    let fits = true;
    const before: string[] = [];
    for (const word of path) {
      while (at < parts.length && at > 0 && /^\[\(?[-+]|^\[(options|flags)/i.test(parts[at]!)) before.push(parts[at++]!);
      const part = parts[at++];
      if (part === undefined || (part !== word && !alternatives(part).includes(word))) {
        fits = false;
        break;
      }
    }
    if (!fits) continue;
    const rest = parts.slice(at);
    const next = rest.find((part) => !/^[[(]\(?[-+]|^\[(options|flags)/i.test(part));
    if (next && LITERAL.test(next)) bare.push(next);
    else if (next && /^[[(]/.test(next)) {
      const words = alternatives(next);
      (words.length > 1 || next.startsWith("(") ? bare : bracketed).push(...words);
      if (words.length && !next.startsWith("(")) rest.splice(rest.indexOf(next), 1);
    }
    const inner = next !== undefined && (LITERAL.test(next) || (/^\(/.test(next) && alternatives(next).length > 0));
    for (const part of inner ? [...before, ...rest.slice(0, Math.max(rest.indexOf(next!), 0))] : [...before, ...rest]) if (/^[[(]\(?-/.test(part)) bracketOptions(part, help.options);
    if (inner) continue;
    for (const [index, part] of rest.entries()) {
      const scanned = /^--?\w/.test(part) ? scanOption(rest[index + 1]?.startsWith("<") ? `${part} ${rest[index + 1]}` : part) : null;
      if (scanned && !hasName(help.options, scanned.names)) addOption(help.options, scanned.names, scanned.option);
    }
    const args: Arg[] = [];
    const flat = joinChoices(rest.flatMap(flatten));
    for (const [index, part] of flat.entries()) {
      const arg = positional(part);
      if (!arg) continue;
      const previous = args.at(-1);
      if (previous && (flat[index + 1] === "..." || (arg.many && arg.name?.toLowerCase() === previous.name?.toLowerCase()))) previous.many = true;
      if (previous && arg.name?.toLowerCase() === previous.name?.toLowerCase()) continue;
      if (flat[index + 1] === "...") arg.many = true;
      args.push(arg);
    }
    candidates.push(args);
  }
  const names = bare.length ? [...bare, ...bracketed] : bracketed.length > 1 ? bracketed : [];
  for (const name of names) if (!help.commands.has(name)) help.commands.set(name, { names: [name], fromUsage: true });
  if (help.args.length === 0) help.args = candidates.find((args) => args.length > 0) ?? [];
}

export function parseHelp(text: string, path: string[]): Help {
  const help: Help = { args: [], aliases: [], commands: new Map(), options: new Map(), inherited: new Map() };
  const clean = text.replace(/\x1b\[[\d;]*m/g, "").replace(/.\x08/g, "").replace(/\t/g, "    ");
  let section = "";
  let last: { indent: number; add: (more: string) => void } | null = null;
  for (const raw of clean.split("\n")) {
    const line = raw.trimEnd();
    if (!line) {
      last = null;
      if (section.startsWith("usage")) section = "";
      continue;
    }
    const indent = line.length - line.trimStart().length;
    const body = line.trim();
    if (indent === 0) {
      last = null;
      section = body.toLowerCase();
      if (/^alias(es)?:\s*\S/.test(section)) help.aliases.push(...section.replace(/^alias(es)?:\s*/, "").split(/,\s*/));
      if (!help.about && !/^usage|^-|:$|^(fatal|error|warning):/i.test(body) && !/^[^a-z]+$|^\[/.test(body) && !body.startsWith(`${path[0]} `)) help.about = brief(body);
      continue;
    }
    const options = /inherited|global (flags|options)/.test(section) && path.length > 1 ? help.inherited : help.options;
    const scanned = body.startsWith("-") && !/^usage/.test(section) && !/examples?/.test(section) ? scanOption(body) : null;
    if (scanned && (!last || indent < last.indent || indent <= 8)) {
      const { names, option } = scanned;
      let about = scanned.rest;
      const keep = () => {
        const short = brief(about);
        if (short) option.about = short;
        const arg = option.args?.[0];
        if (arg && !arg.choices) {
          const choices = argOf("", about).choices;
          if (choices) arg.choices = choices as (string | Choice)[];
        }
      };
      keep();
      addOption(options, names, option);
      last = {
        indent: indent + 1,
        add: (more) => {
          about += ` ${more}`;
          keep();
        },
      };
      continue;
    }
    if (last && indent >= last.indent) {
      last.add(body);
      continue;
    }
    if (/^arguments/.test(section)) {
      const argument = /^([[<][^\s]*(?:\.{3})?)(?:\s{2,}(.*))?$/.exec(body);
      const arg = argument && positional(argument[1]!);
      if (arg) {
        const about = argument[2] ?? "";
        const choices = choicesIn(/\[possible values/.test(about) ? about : "");
        help.args.push({ ...arg, ...(choices ? { choices } : {}) });
      }
      continue;
    }
    if (/^aliases/.test(section)) {
      for (const entry of body.split(/,\s*/)) {
        const words = entry.trim().split(" ");
        if (words.length === 1 || words.slice(0, -1).join(" ") === path.slice(0, -1).join(" ")) help.aliases.push(words.at(-1)!);
      }
      continue;
    }
    if (!/commands\b/.test(section) || /alias|external|topics|interfaces/.test(section)) continue;
    if (WORD_LIST.test(body) && (body.includes(",") || /^all commands/.test(section)) && !/\s{2,}/.test(body)) {
      for (const name of body.split(/,\s*/).filter(Boolean)) help.commands.set(name, { names: [name] });
      continue;
    }
    const command = COMMAND_LINE.exec(line);
    if (!command) continue;
    const aliased = /^alias(?: for)?:? "?([\w-]+)"?$/i.exec(command[3]!)?.[1];
    if (aliased) {
      help.commands.get(aliased)?.names.push(command[1]!);
      continue;
    }
    if (/^alias(?: for)?\b/i.test(command[3]!)) continue;
    const about = brief(command[3]!);
    help.commands.set(command[1]!, { names: [command[1]!, ...command[2]!.split(", ").filter(Boolean)], ...(about ? { about } : {}), ...(RARE.test(section) ? { rare: true } : {}) });
    last = null;
  }
  readUsage(usageOf(clean), path, help);
  for (const group of clean.matchAll(/^\[-.*(?:\n\[?-.*)*/gm)) for (const part of groups(group[0])) mergeBracket(part, help.options);
  return help;
}

function mergeBracket(part: string, options: Map<string, Option>) {
  const found = new Map<string, Option>();
  bracketOptions(part, found);
  for (const [key, option] of found) {
    const known = hasName(options, key.split(", "));
    if (!known) options.set(key, option);
    else {
      if (option.args) known.args = option.args;
      if (option.repeat) known.repeat = true;
    }
  }
}

export function commandFrom(help: Help): Command {
  return {
    ...(help.about ? { about: help.about } : {}),
    ...(help.args.length ? { args: help.args } : {}),
    ...(help.options.size ? { options: Object.fromEntries(help.options) } : {}),
  };
}

const MAN_ENTRY = /^\.PP\n(.*)\n\.RS 4\n([\s\S]*?)(?=\n\.(?:RE|sp|PP|RS))/gm;

function plain(roff: string): string {
  return roff
    .replace(/\\f[BIRP]|\\&|\\:/g, "")
    .replace(/\\-/g, "-")
    .replace(/\\\(cq|\\\(aq|\\\*\(Aq/g, "'")
    .replace(/\\\(co/g, "©")
    .replace(/\\\(en|\\\(em/g, "-")
    .replace(/\n/g, " ");
}

export function manOptions(page: string): Map<string, Option> {
  const options = new Map<string, Option>();
  for (const [, heading, text] of page.matchAll(MAN_ENTRY)) {
    const about = brief(plain(text!));
    let short: string[] = [];
    let value: Option = {};
    for (const part of plain(heading!).split(/,\s+(?=-)/)) {
      const scanned = part.startsWith("-") ? scanOption(part) : null;
      if (!scanned) continue;
      if (scanned.names.every((name) => !name.startsWith("--"))) {
        short.push(...scanned.names);
        value = scanned.option;
        continue;
      }
      const names = [...short, ...scanned.names.filter((name) => !short.includes(name))];
      short = [];
      addOption(options, names, { ...scanned.option, ...(about ? { about } : {}) });
    }
    if (short.length) addOption(options, short, { ...value, ...(about ? { about } : {}) });
  }
  return options;
}
