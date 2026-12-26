import type { Arg, Choice, Command, Option } from "../format";

export interface Help {
  about?: string;
  args: Arg[];
  aliases: string[];
  commands: Map<string, { names: string[]; about?: string; rare?: boolean; fromUsage?: boolean; choice?: boolean }>;
  options: Map<string, Option>;
  inherited: Map<string, Option>;
}

const MAX_ABOUT = 140;
const FLAG = /^(?:--\[no-?\][\w-]+|--?[A-Za-z0-9?#@][\w-]*(?:\.[\w-]+)*)/;
const COMMAND_LINE = /^\s{1,20}([a-z0-9][\w.+-]*)\*?((?:, [\w.+-]+)*)(?::\s+|\s+-\s+|\s{2,}|\s*$)(.*)$/i;
const SYNOPSIS = /^\s{1,8}([A-Za-z0-9][\w.+-]*(?::[\w.+-]+)*)((?:[|,] ?[\w.:+-]+)*)(?: (?:[[<(]\S*|\S*[\])>]|\.{3}|\||[A-Z][A-Z_]+(?:[^\w\s]\S*)?(?=\s|$)))*(?:\s+-\s+|\s{2,}|\s*$)(.*)$/;
const HEADING = /^(?:[a-z ]*\b(?:commands|verbs)|examples?|notes?):$/i;
const DESCRIBED = /^ {1,8}([a-z][\w.+-]*(?::[\w.+-]+)*)(?:(?:,? [\w[<(|.\])>-]\S*)*? {2,}(\S.*))?$/;
const TAKES_COMMAND = /[<[{(](?:sub-?)?(?:command|verb)|\b(?:SUB)?COMMAND\b|(?:^|\s)command(?:\s|$)/;
const UNLISTED = /usage|option|flag|arg|param|env|variable|example|alias|topic|learn|note|more|see |default|config|format|exit/i;
const FLUSH = /^([a-z][\w-]*(?::[\w-]+)*)(?: (?:[[<(-][^\s:]*|[^\s:]*[\])>]|\.{3}|[A-Z_]+))*:?$/;
const FLUSH_SECTION = /^(?:available )?(?:sub)?commands:?$/;
const BRACES = /^\{([\w.:+-]+(?:,[\w.:+-]+)+)\}/;
const MARK = /\s*\[(?:(?:aliases?|choices): [^\]]*|boolean|string|number|array|count|required|deprecated)\]/g;
const TRAILING = /\s*(?:\(default[:=]? ?(?:""|\[\]|false|0)\)|[[(]\$[A-Z_][\w, $]*[\])]|\(accepts multiple inputs\))/g;
const PROSE = /^(?:and|or|the|to|is|with)$/;
const PLACE = /-(?:names?|ids?|paths?|directory|dir|keys?|files?|wf)$|^(?:sub)?command$/;
const PACKED = /^-[a-z][\w-]{2,}(?: \S+)*? -[a-z][\w-]{2,}/;
const WRAPPED = 10;
const FULL_COLUMN = /^ {1,8}[a-z][\w:.-]*(?:, [\w:.-]+)*(?: (?:[[<(]\S*|\S*[\])>]|[A-Z][A-Z_.|…]+))* $/;
const WORD_LIST = /^[a-z][\w:-]*(?:, ?[\w:-]+)*,?$/;
const CHOICE = /^[\w.:+-]+$/;
const LITERAL = /^[a-z][a-z0-9-]*$/;
const COMPLAINT = /^(?:\/\S+: ?(?:line )?\d+:.*(?:\n[ \t]+\S.*)?|[\w./-]+: (?:.*: )?(?:(?:un(?:recognized|known)|illegal|invalid) (?:option|argument|command|flag)\b.*|(?:cannot|can't) (?:stat|open|read|access|find)\b.*|.*: (?:No such file or directory|Permission denied|command not found)|created directory .*|-\S+ .*)|\d{4}-\d\d-\d\dT\S+ (?:ERR|FTL|WRN) .*)$\n?/gim;
const PROGRAM = /^\/[\w.-]+(?:\/[\w.@+-]+){2,} |^\w+="/;
const INDENTED_HEADING = /^(?:(?:available|global|common|other|core|main|additional) )?(?:(?:sub)?commands|options|flags|groups|usage|examples?|arguments):?$/i;
const POSSIBLE = /\[possible values: ([^\]]+)\]|Possible values: \[([^\]]+)\]/;
const NOT_ABOUT = /<\S+@\S+>|^see \S+\(\d\)|^for (?:more )?(?:details|information|help)\b|^\S+(?: \S+)?(?: \S+)? v?\d+\.\d+\.\d|^\S+(?: \S+)?(?: version)? v?\d+\.\d+|^(?:cli )?version: |^did you mean\b|^(?:to see|for example)\b|^(?:documentation|docs|homepage|website):? https?:|\bis an invalid command\b|: invalid |^\W*unknown (?:option|command)\b|^error ~ |^©/i;
const GROUP = /^\[[\w.-]+\]$/;
const ATTACHED = /^\[[A-Z][\w-]*\](?=[,\s]|$)/;
const TWO_COLUMNS = /^(\s{1,4}-{1,2}[\w@?#][\w-]*(?: [A-Z]+)? {1,4}[^\s-].*?)(?: {2,}|(?<=\)) )(-{1,2}[\w@?#][\w-]* {1,4}[^\s-].*)$/;
const IN_BRACKETS = /^\(([a-z][^()]* [^()]*)\)$/;
const TYPE = /^(string|bool|u?int\d*|float\d*|decimal|list|strings|stringArray|stringSlice|stringToString|map|value|bytes)$/;
const LISTED = /: ([a-z][\w-]*(?:, (?:or )?[a-z][\w-]*)+)\.?$/;
const PLACEHOLDER = /(^|[-\s_])(options?|opts|flags)$/i;
const RARE = /^(low-level|ancillary) /;
const REPEATED = /^(list|strings|stringArray|stringSlice|stringToString|map)$/;

export function brief(text: string): string | undefined {
  const flat = text
    .trim()
    .replace(IN_BRACKETS, "$1")
    .replace(/^(?:Optional|Required|Description)[.:]\s+(?=\S)/, "")
    .replace(MARK, "")
    .replace(TRAILING, "")
    .replace(/\s+/g, " ")
    .replace(/^\]\S*\s+/, "")
    .replace(/^(?:[:=|*]|--?)\s+|^[\])]+(?=\s|$|\.)/, "")
    .replace(/\s*(?:\[possible values: |Possible values: \[)[^\]]*\]/g, "")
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
  const clap = POSSIBLE.exec(text)?.slice(1).find(Boolean)?.split(/,\s*/);
  const group = clap ?? /(?:^|[\s(<{[=])["']?([\w.:+-]+["']?(?:\|["']?[\w.:+-]+["']?)+)(?=$|[\s)>}\]])/.exec(text)?.[1]?.split("|").map((name) => name.replace(/["']/g, ""));
  return group && group.length > 1 && group.every((name) => CHOICE.test(name)) ? group : undefined;
}

function argOf(value: string, about: string): Arg {
  const braced = /^\{([\w.-]+(?:,[\w.-]+)+)\}$/.exec(value)?.[1]?.split(",");
  const listed = braced ?? LISTED.exec(about.replace(/\.?\s*\(default[^)]*\)$/i, ""))?.[1]?.replace(/ or /g, " ").split(/, ?/);
  const choices = listed ?? (value.includes("=") ? undefined : choicesIn(value)) ?? choicesIn(/\[?possible values|\{[^}\s]*\|/i.test(about) ? about : (/\(([^()\s]*\|[^()\s]*)\)/.exec(about)?.[0] ?? ""));
  const name = bare(value.replace(/\.{3}$/, "").replace(/^\[[-+]\](?=\w)/, "")).replace(/[<>]/g, "").trim();
  return { ...(name && name !== "..." && !choices && !TYPE.test(name) ? { name } : {}), ...(choices ? { choices } : {}) };
}

function depthOf(text: string): number {
  return [...text].reduce((depth, sign) => depth + ("[<(".includes(sign) ? 1 : "]>)".includes(sign) ? -1 : 0), 0);
}

function bare(value: string): string {
  const inner = /^(?:\[(.*)\]|<(.*)>|\((.*)\))$/s.exec(value)?.slice(1).find((part) => part !== undefined);
  if (inner === undefined) return value;
  let depth = 0;
  for (const sign of inner) if ((depth += depthOf(sign)) < 0) return value;
  return bare(inner);
}

function restOfValue(value: string, rest: string): string {
  let depth = depthOf(value);
  let end = 0;
  while (depth > 0 && end < rest.length && !/^\s{2}/.test(rest.slice(end))) depth += depthOf(rest[end++]!);
  return depth === 0 ? rest.slice(0, end) : "";
}

interface Scanned {
  names: string[];
  option: Option;
  rest: string;
}

function typed(about: string): Pick<Option, "args" | "repeat"> {
  const kind = /\[(string|number|array)\]/.exec(about)?.[1];
  if (!kind) return {};
  const choices = /\[choices: ([^\]]+)\]/.exec(about)?.[1]?.split(/,\s*/).map((name) => name.replace(/"/g, ""));
  return { args: [choices?.every((name) => CHOICE.test(name)) ? { choices } : {}], ...(kind === "array" ? { repeat: true } : {}) };
}

export function scanOption(line: string): Scanned | null {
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
    if (!flag.startsWith("--")) rest = rest.replace(ATTACHED, "");
    const joined = /^ ?\[=([^\]]+)\]|^ ?=(<[^>]+>[^\s,|\]]*|\{[^}\s]+\}|\([^)]+\)|(?:\[[^\]\s]*\]+|[^\s,|\]]|\|(?=\w))+)/.exec(rest);
    const loose = /^,? (\[?<[^>]+>\]?(?:\.{3}|[=,:[]\S+)?|\[[^-\]\s][^\]\s]*\]\S*|\([^)\s]+\)\S*)|^ ([A-Za-z][^\s,]*|\[[^-\s]\S*)(?=\s{2,}|\s*$|\]|,\s+-|\s+\|\s+-)/.exec(rest);
    const found = joined ?? loose ?? /^ (<[^>]+>(?=: )|\{[\w.-]+(?:,[\w.-]+)+\}(?=\s|$))/.exec(rest);
    if (found) {
      value = found[1] ?? found[2]!;
      rest = rest.slice(found[0].length);
      const closed = joined?.[1] !== undefined;
      const more = restOfValue(closed ? `[${value}]` : value, rest);
      value = closed ? `${value}]${more}`.slice(0, -1) : value + more;
      rest = rest.slice(more.length);
      if (joined && found[1] !== undefined) option.equals = true;
      if ((joined && found[1] !== undefined) || /^\[</.test(value)) option.args = [{ optional: true }];
      const fallback = /^([a-z]\w*)\[="?([^"\]]*)"?\]$/.exec(value);
      if (fallback) {
        value = fallback[1]!;
        option.equals = true;
        option.args = [{ optional: true }];
      }
    }
    const next = /^\s*[,|/]\s*(?:[A-Za-z], )?(?=-)/.exec(rest) ?? (names.some((name) => name.startsWith("--")) ? /^ (?=--[A-Za-z][\w-]*(?: [[<]\S+)?(?: {2,}|$))/.exec(rest) : /^\s+(?=--[a-z[])/.exec(rest));
    if (!next) break;
    rest = rest.slice(next[0].length);
  }
  if (/^\S*:$/.test(value) && !rest.trim() && line.trim().endsWith(`=${value}`)) {
    if (!/^(?:true|false):$/.test(value)) option.args = [{}];
    value = "";
  }
  if (!names.length || (rest && !/^(?:[\s\])]|: )/.test(rest))) return null;
  if (value) {
    option.args = [{ ...argOf(value, rest), ...option.args?.[0] }];
    if (REPEATED.test(value)) option.repeat = true;
  }
  return { names, option, rest: rest.trim() };
}

export function addOption(options: Map<string, Option>, names: string[], option: Option) {
  const [negated, plain] = [names.filter((name) => /^--\[no-?\]/.test(name)), names.map((name) => name.replace(/\[no-?\]/, ""))];
  const long = plain.filter((name) => name.startsWith("--"));
  const short = plain.filter((name) => !name.startsWith("--"));
  if (long.length === 0 && short.length > 3 && short.every((name) => name.length === 2)) {
    for (const name of short) if (!hasName(options, [name])) options.set(name, option);
    return;
  }
  for (const name of long) if (plain.length > 1 && Object.keys(options.get(name) ?? { known: true }).length === 0) options.delete(name);
  const key = [...long, ...short].filter((name) => !hasName(options, [name])).join(", ");
  if (key) options.set(key, option);
  for (const name of negated) {
    const opposite = name.replace("[no-]", "no-").replace("[no]", "no");
    if (!options.has(opposite)) options.set(opposite, {});
  }
}

export function hasName(options: Map<string, Option>, names: string[]): Option | undefined {
  for (const [key, option] of options) if (key.split(", ").some((name) => names.includes(name))) return option;
  return undefined;
}

export function groups(text: string): string[] {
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

function isBundle(text: string): boolean {
  const letters = [...(/^-([A-Za-z0-9]{4,})$/.exec(text)?.[1] ?? "")];
  return letters.length > 0 && new Set(letters).size === letters.length && letters.every((letter, index) => index === 0 || letters[index - 1]!.toLowerCase() <= letter.toLowerCase());
}

export function bracketOptions(group: string, options: Map<string, Option>) {
  const inner = unwrap(group).replace(/\[(--?[\w-]+ <[^>]+>) \.{3}\]$/, "").trim();
  if (isBundle(inner)) {
    for (const letter of inner.slice(1)) if (!hasName(options, [`-${letter}`])) addOption(options, [`-${letter}`], {});
    return;
  }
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

export function positional(group: string): Arg | null {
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

export function joinChoices(parts: string[]): string[] {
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
  return out.map((line) => line.replace(/…/g, "...").replace(/([\w\]>.)]) +[-–] [A-Z][a-z].*$/, "$1"));
}

function alternatives(group: string): string[] {
  return pieces(unwrap(group)).filter((word) => LITERAL.test(word));
}

export function readUsage(lines: string[], path: string[], help: Help) {
  const bare: string[] = [];
  const choices = new Set<string>();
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
    if (rest.some((part) => PROSE.test(part))) continue;
    const next = rest.find((part) => !/^[[(]\(?[-+]|^\[(options|flags)/i.test(part));
    if (next && LITERAL.test(next)) bare.push(next);
    else if (next && /^[[(]/.test(next)) {
      const words = alternatives(next).includes("command") ? [] : alternatives(next);
      if (next.startsWith("(")) for (const word of words) choices.add(word);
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
  for (const name of names) if (!help.commands.has(name) && !PLACE.test(name)) help.commands.set(name, { names: [name], fromUsage: true, ...(choices.has(name) ? { choice: true } : {}) });
  if (help.args.length === 0) help.args = candidates.find((args) => args.length > 0) ?? [];
}

function hashed(text: string, tool: string): string {
  const lines = text.split("\n");
  if (!lines.some((line) => /^ +(?:-\w, +)?\[?--[^#]* # /.test(line) || (line.startsWith(`  ${tool} `) && / {2}# /.test(line)))) return text;
  return lines
    .map((line) => {
      const [, names, about] = /^(.*?) +# (.*)$/.exec(line) ?? [];
      if (names === undefined) return line;
      if (!names.trim()) return `${" ".repeat(line.indexOf("#"))}${about}`;
      return `${names.replace(/\[(--[^\]]+)\]/g, "$1").replace(/(, --no-([\w-]+)), --skip-\2/g, "$1")}  ${about}`;
    })
    .join("\n");
}

export function parseHelp(text: string, path: string[]): Help {
  const help: Help = { args: [], aliases: [], commands: new Map(), options: new Map(), inherited: new Map() };
  const clean = hashed(framed(text.replace(/\x1b(?:\[[?\d;]*[A-Za-z]|\([A-Z])/g, "").replace(/.\x08/g, "").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")), path[0]!).replace(/\t/g, "    ").replace(/^#+ (?=[A-Z])/gm, "").replace(/^│ (?= ?[a-z])/gm, "  ").replace(/^(--?[\w?][\w-]*(?:, --?[\w?][\w-]*)*)\n(?=[A-Z])/gm, "$1    ").replace(/^( +)([a-z]+)\[([a-z]+)\](?= {2,}\S)/gm, "$1$2$3").replace(/^( +)\+ (?=[a-z][\w-]* {2,}\S)/gm, "$1  ").replace(COMPLAINT, "").replace(/^▲ (?=[a-z])/m, "Usage: ").replace(/(\[--?[\w-]+) *\n(?=\{)/g, "$1 ").replace(/^( +)\$ (?=[a-z][\w:-]* {2,}\S)/gm, "$1").replace(/ (?:\.{4,}|·{2,}) /g, "  ").replace(/^-{3,}$\n?/gm, "").replace(/^\| `(-[^`]+|[\w-]+)`\s*\| (.*?)\s*\|$/gm, "  $1  $2").replace(/^\|.*\n?/gm, "").replace(/^`(.*)`$/gm, "$1").replace(/(?<=[>\]])…/g, "...");
  const escaped = path.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const own = new RegExp(`^(\\s+)(?:${escaped[0]} )${path.length > 1 ? `?${escaped.slice(1).join(" ")} ` : ""}(?=[a-z0-9])`, "i");
  const loose: Help["commands"] = new Map();
  const start = `${path.join(" ")} `;
  const lines = clean.split("\n").flatMap((line) => {
    const columns = TWO_COLUMNS.exec(line);
    return columns ? [columns[1]!, `  ${columns[2]}`] : [line];
  });
  let listed = false;
  let column = 0;
  let section = "";
  let last: { indent: number; bare?: boolean; add: (more: string) => void } | null = null;
  for (const [at, raw] of lines.entries()) {
    const flush = raw.startsWith(start) && / {2,}\S/.test(raw) && !UNLISTED.test(section);
    const listing = FLUSH_SECTION.test(section) && /^[a-z][\w-]* {2,}\S/.test(raw);
    const plain = (flush ? `  ${raw.slice(start.length)}` : listing ? `  ${raw}` : raw).trimEnd();
    const line = column && FULL_COLUMN.test(plain.slice(0, column)) && /\S/.test(plain[column] ?? "") ? `${plain.slice(0, column)} ${plain.slice(column)}` : plain;
    if (!line) {
      last = null;
      if (section.startsWith("usage")) section = "";
      continue;
    }
    const body = line.trim();
    const depth = line.length - line.trimStart().length;
    const indent = depth <= 8 && !lines[at - 1]?.trim() && INDENTED_HEADING.test(body) && /^\s*\S/.test(lines[at + 1] || lines[at + 2] || "") ? 0 : depth;
    const margin = indent === 0 && /^--?\w[\w-]*(?: \S+)?$/.test(body) && /^ {4,}\S/.test(lines[at + 1] ?? "");
    if (indent === 0 && GROUP.test(body) && /commands:?$/.test(section)) {
      last = null;
      continue;
    }
    if (indent === 0 && last && lines[at - 1]?.trim() && /^[a-z][^:]*$/.test(body) && !flush && !listing) {
      last.add(body);
      continue;
    }
    if (indent === 0 && FLUSH_SECTION.test(section) && FLUSH.test(body) && /^ {2,}\S/.test(lines[at + 1] ?? "")) {
      const name = FLUSH.exec(body)![1]!;
      const about = brief(lines.slice(at + 1, at + 3).find((next) => !/^\s*aliases:/.test(next)) ?? "");
      help.commands.set(name, { names: [name], ...(about ? { about } : {}) });
      last = null;
      continue;
    }
    if ((indent === 0 && !(/^--?[\w?]/.test(body) && (/ {2,}\S/.test(body) || margin))) || (indent <= 4 && HEADING.test(body)) || (indent <= 2 && /^examples?/.test(section) && /^[A-Z].*:$/.test(body))) {
      last = null;
      listed = false;
      column = 0;
      section = body.toLowerCase();
      if (/^alias(es)?:\s*\S/.test(section)) help.aliases.push(...section.replace(/^alias(es)?:\s*/, "").split(/,\s*/));
      if (!help.about && help.options.size === 0 && ![...help.commands.values()].some((entry) => !entry.fromUsage) && !/^usage|^-|:$|^(fatal|error|warning):|\bdoes not exist\b/i.test(body) && !/^[^a-z]+$|^\[/.test(body) && !PROGRAM.test(body) && !NOT_ABOUT.test(body) && !/^(?:info|description|options|usage|commands|arguments|flags|examples?)$/i.test(body) && !(/^[a-z]/.test(body) && lines[at - 1]?.trim()) && !body.startsWith(`${path[0]} `)) help.about = brief(body);
      continue;
    }
    const packed = PACKED.test(body) && !/ {2,}|, /.test(body) && !/^(?:usage|examples?)/.test(section) ? body.split(/\s+(?=-[a-z])/) : [];
    if (packed.length > 2) {
      for (const piece of packed) {
        const found = scanOption(piece.replace(/ [;{].*$/, ""));
        if (found && !hasName(help.options, found.names)) addOption(help.options, found.names, found.option);
      }
      last = null;
      continue;
    }
    const options = /inherited|global (flags|options)/.test(section) && path.length > 1 ? help.inherited : help.options;
    const scanned = body.startsWith("-") && (!/^usage/.test(section) || margin || / {2,}\S/.test(body) || /^ {9,}[^\s[(<-]/.test(lines[at + 1] ?? "")) && !/examples?/.test(section) ? scanOption(body) : null;
    if (scanned && !(/^usage/.test(section) && /^[\])|[({<]/.test(scanned.rest) && !IN_BRACKETS.test(scanned.rest)) && (!last || indent < last.indent || indent <= 8 || last.bare)) {
      const { names, option } = scanned;
      let about = scanned.rest;
      const valued = option.args !== undefined;
      const keep = () => {
        if (!valued) Object.assign(option, typed(about));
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
        bare: !about,
        add: (more) => {
          about += ` ${more}`;
          keep();
        },
      };
      continue;
    }
    const aligned = column > 0 && /^ +[a-z][\w:.-]*(?:, \S+)* {2,}(?=\S)/i.exec(line)?.[0].length === column;
    if (last && indent >= last.indent && !aligned) {
      last.add(body);
      continue;
    }
    const braces = BRACES.exec(body)?.[1];
    if (braces && !/^usage/.test(section)) {
      for (const name of braces.split(",")) if (!help.commands.has(name)) help.commands.set(name, { names: [name] });
      listed = true;
      continue;
    }
    if (/arguments/.test(section) && /^<(?:sub-?)?command>$/.test(body)) {
      section = "commands:";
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
    if (!listed && ((!/^(?:.*\b(?:(?:sub)?commands|verbs)\b.*:|(?:\S+ ){0,4}(?:(?:sub)?commands|verbs)\b.{0,40})$|^command is one of/.test(section) && !/^(?:topics|groups|objects?|actions)$/.test(section)) || /alias|external|topics.|interfaces/.test(section))) {
      last = null;
      const found = UNLISTED.test(section) || body.startsWith("-") ? null : DESCRIBED.exec(line);
      if (found && !loose.has(found[1]!)) {
        const about = /^ +[\w.:+-]+(?: [[<(]\S*)* {2,}/.test(line) ? brief(found[2] ?? "") : undefined;
        const entry: { names: string[]; about?: string } = { names: [found[1]!], ...(about ? { about } : {}) };
        loose.set(found[1]!, entry);
        let text = found[2] ?? "";
        if (about) last = { indent: WRAPPED, bare: true, add: (more) => void (entry.about = brief((text += ` ${more}`)) ?? about) };
      }
      continue;
    }
    if (WORD_LIST.test(body) && (body.includes(",") || /^all commands/.test(section)) && !/\s{2,}/.test(body)) {
      for (const name of body.split(/,\s*/).filter(Boolean)) help.commands.set(name, { names: [name] });
      continue;
    }
    const others = /^aliases: (.+)$/.exec(body)?.[1];
    if (others) {
      [...help.commands.values()].at(-1)?.names.push(...others.split(/,\s*/));
      continue;
    }
    const command = /^(\s+[a-z][\w-]*) \((\w[\w-]*(?:, [\w-]+)*)\)$/.test(line) ? COMMAND_LINE.exec(line.replace(" (", ", ").replace(")", "")) : COMMAND_LINE.exec(line) ?? SYNOPSIS.exec(line.replace(own, "$1"));
    if (!command || (listed && !help.commands.has(command[1]!))) continue;
    column = (/^ +\S+(?:, \S+)* {2,}(?=\S)/.exec(line)?.[0].length ?? column) || column;
    const aliased = /^alias(?: for)?:? "?([\w-]+)"?$/i.exec(command[3]!)?.[1];
    if (aliased) {
      help.commands.get(aliased)?.names.push(command[1]!);
      continue;
    }
    if (/^alias(?: for)?\b/i.test(command[3]!)) continue;
    const entry = { names: [command[1]!, ...command[2]!.split(/[|,]\s*/).filter(Boolean)], about: undefined as string | undefined, ...(RARE.test(section) ? { rare: true } : {}) };
    let text = command[3]!;
    const describe = () => {
      const short = brief(text);
      if (short) entry.about = short;
      for (const name of /\[aliases?: ([^\]]+)\]/.exec(text)?.[1]?.split(/,\s*/) ?? []) if (!entry.names.includes(name)) entry.names.push(name);
    };
    describe();
    if (entry.about || !help.commands.get(command[1]!)?.about) help.commands.set(command[1]!, entry);
    last = {
      indent: Math.max(indent + 1, WRAPPED),
      add: (more) => {
        text += ` ${more}`;
        describe();
      },
    };
  }
  const usage = usageOf(clean);
  if (help.commands.size === 0 && loose.size > 1 && [...loose.values()].filter((command) => command.about).length * 2 >= loose.size && (usage.length === 0 || usage.some((line) => TAKES_COMMAND.test(line)) || [...loose.keys()].filter((name) => usage.some((line) => line.includes(`[${name}]`))).length > 1)) for (const [name, command] of loose) help.commands.set(name, command);
  readUsage(usage, path, help);
  const named = /\b(?:OBJECT|COMMAND) :?= \{([^{}]+)\}/.exec(clean)?.[1]?.split("|").map((word) => word.trim()) ?? [];
  if (help.commands.size === 0) for (const name of named.filter((word) => LITERAL.test(word))) help.commands.set(name, { names: [name] });
  for (const group of clean.matchAll(/^\[-.*(?:\n\[?-.*)*/gm)) for (const part of groups(group[0])) mergeBracket(part, help.options);
  return help;
}

function framed(text: string): string {
  return text.replace(/^│(.*)│ *$/gm, (_, inner: string) => {
    const cells = inner.split("│").map((cell) => cell.trim());
    const about = cells.pop()!;
    const names = cells.filter(Boolean).join(", ");
    return names ? `  ${names}  ${about}` : `          ${about}`;
  }).replace(/^[┌├└][─┬┼┴]+[┐┤┘] *$\n?/gm, "");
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

const TAGGED_ENTRY = /^\.TP(?: .*)?\n(.*\\-.*)\n([\s\S]*?)(?=\n\.(?:TP|SH|SS|PP|IP|P)\b)/gm;
const MAN_ENTRY = /^\.PP\n(.*)\n\.RS 4\n([\s\S]*?)(?=\n\.(?:RE|sp|PP|RS))/gm;

function plain(roff: string): string {
  return roff
    .replace(/^\.(?:RS|RE|PP|nf|fi|sp|br|in|ad|na)\b.*$/gm, "")
    .replace(/^\.(?:B|I|BR|BI|IR|RB|RI|IB) /gm, "")
    .replace(/\\f[BIRP]|\\&|\\:/g, "")
    .replace(/\\-/g, "-")
    .replace(/\\\(cq|\\\(aq|\\\*\(Aq/g, "'")
    .replace(/\\\(co/g, "©")
    .replace(/\\\(en|\\\(em/g, "-")
    .replace(/\n/g, " ");
}

export function manOptions(page: string): Map<string, Option> {
  const options = new Map<string, Option>();
  for (const [, heading, text] of [...page.matchAll(MAN_ENTRY), ...page.replace(/\n\.TQ\n(?:\.[A-Z]+ )?/g, ", ").matchAll(TAGGED_ENTRY)]) {
    const about = brief(plain(text!));
    let short: string[] = [];
    let value: Option = {};
    for (const part of plain(heading!).replace(/"/g, "").replace(/ {2,}/g, " ").split(/,\s+(?=-)/)) {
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
