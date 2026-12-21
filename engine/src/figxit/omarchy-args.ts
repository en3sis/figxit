export interface Value {
  names: string[];
  literals: string[];
  optional: boolean;
  variadic: boolean;
}

export interface Option {
  names: string[];
  description?: string;
  values: Value[];
  assigned: boolean;
  repeatable: boolean;
}

export interface Command {
  description?: string;
  options: Option[];
  values: Value[];
  subcommands: Map<string, Command>;
  openOptions: boolean;
}

interface Word {
  kind: "word";
  text: string;
  quoted: boolean;
  variadic: boolean;
}

interface Group {
  kind: "group";
  optional: boolean;
  choices: Item[][];
  variadic: boolean;
}

type Item = Word | Group;

const CLOSES: Record<string, string> = { "[": "]", "<": ">", "(": ")" };
const WORD = /[^\s|[\]()<>"]+/y;
const SUFFIX = /\[[^\]]*\]/y;
const LONE_LITERALS = new Set(["back", "force", "sources"]);
const CHOICE_NAMES = new Set([
  "account", "agent", "dir", "interface", "percentage", "profile", "recipe", "size", "ssid", "theme-dir", "theme-name", "url", "uuid",
]);
const PATTERN = /[%=:]|\.\.|^[+-]\w|^[A-Z]+x[A-Z]|^U\+/;
const CONSTANT = /^[A-Z][A-Z0-9_]+$/;
const FILE_NAME = /\.[a-z]+$/;

export function emptyCommand(description?: string): Command {
  return { description, options: [], values: [], subcommands: new Map(), openOptions: false };
}

function isOption(item: Item | undefined): boolean {
  if (!item) return false;
  if (item.kind === "word") return !item.quoted && /^--?(?!N$)[a-zA-Z]/.test(item.text);
  return item.choices.every((choice) => isOption(choice[0]));
}

function parse(text: string): Item[][] {
  let at = 0;

  const variadic = () => {
    if (!text.startsWith("...", at)) return false;
    at += 3;
    return true;
  };

  const next = (): Item => {
    const open = text[at]!;
    if (Object.hasOwn(CLOSES, open)) {
      at++;
      const inner = choices(CLOSES[open]!);
      at++;
      return { kind: "group", optional: open === "[", choices: inner, variadic: variadic() };
    }
    if (open === '"') {
      const end = text.indexOf('"', at + 1);
      const quoted = text.slice(at + 1, end < 0 ? undefined : end);
      at = end < 0 ? text.length : end + 1;
      return { kind: "word", text: quoted, quoted: true, variadic: false };
    }
    WORD.lastIndex = at;
    let word = WORD.exec(text)?.[0] ?? "";
    at += word.length || 1;
    if (word && !word.endsWith("=")) {
      SUFFIX.lastIndex = at;
      const suffix = SUFFIX.exec(text)?.[0] ?? "";
      word += suffix;
      at += suffix.length;
    }
    const repeats = word.endsWith("...") && word !== "...";
    if (repeats) word = word.slice(0, -3);
    return { kind: "word", text: word, quoted: false, variadic: repeats && !word.endsWith(",") };
  };

  const choices = (close: string): Item[][] => {
    const out: Item[][] = [[]];
    while (at < text.length && text[at] !== close) {
      if (/\s/.test(text[at]!)) {
        at++;
        continue;
      }
      const sequence = out.at(-1)!;
      const last = sequence.at(-1);
      if (text[at] === "|") {
        const spaced = /\s/.test(text[at - 1] ?? "") || /\s/.test(text[at + 1] ?? "");
        at++;
        const valueOfOption = isOption(sequence[0]) && sequence.length > 1 && !isOption(last) && !"-<".includes(text[at] ?? "-");
        if (spaced || !last || (close !== "" && !valueOfOption)) {
          out.push([]);
          continue;
        }
        const before = last.kind === "group" ? last.choices : [[last]];
        sequence[sequence.length - 1] = { kind: "group", optional: false, choices: [...before, [next()]], variadic: false };
        continue;
      }
      if (last && variadic()) {
        last.variadic = true;
        continue;
      }
      sequence.push(next());
    }
    return out.filter((sequence) => sequence.length > 0);
  };

  return choices("");
}

function isPlaceholder(word: Word, siblings: Word[]): boolean {
  if (word.quoted || PATTERN.test(word.text) || FILE_NAME.test(word.text)) return true;
  if (siblings.length === 0) return !LONE_LITERALS.has(word.text);
  if (CONSTANT.test(word.text)) return siblings.some((sibling) => /^[a-z-]+$/.test(sibling.text));
  if (word.text === "name") return siblings.every((sibling) => CHOICE_NAMES.has(sibling.text));
  return CHOICE_NAMES.has(word.text);
}

function namedWord(item: Item): Word | null {
  if (item.kind === "word" || item.choices.length !== 1 || item.choices[0]!.length !== 1) return null;
  const inner = item.choices[0]![0]!;
  if (isOption(inner) || (inner.kind === "word" && inner.text === "--")) return null;
  return inner.kind === "word" ? { ...inner, variadic: inner.variadic || item.variadic } : namedWord(inner);
}

function valueOf(items: Item[], optional: boolean, variadic: boolean, siblings: Item[] = items): Value {
  const value: Value = { names: [], literals: [], optional, variadic };
  const words = items.filter((item): item is Word => item.kind === "word");
  const beside = siblings.filter((item): item is Word => item.kind === "word");
  const extensions = words.length === items.length && FILE_NAME.test(words[0]?.text ?? "");
  for (const item of items) {
    const named = namedWord(item);
    const word = named ?? (item as Word);
    if (word.variadic) value.variadic = true;
    if (item.kind === "group" && item.optional) value.optional = true;
    if (FILE_NAME.test(word.text)) value.names.push("file");
    else if (named || isPlaceholder(word, beside.filter((other) => other !== word))) value.names.push(word.text);
    else if (!extensions) value.literals.push(word.text);
  }
  return value;
}

function isSimple(sequence: Item[]): boolean {
  const [only] = sequence;
  return sequence.length === 1 && (only!.kind === "word" ? only!.text !== "--" : namedWord(only!) !== null);
}

function leaves(item: Item): Item[] {
  return item.kind === "group" && !namedWord(item) ? item.choices.flatMap((choice) => choice.slice(0, 1).flatMap(leaves)) : [item];
}

function union<T>(a: T[], b: T[]): T[] {
  return [...new Set([...a, ...b])];
}

function place(command: Command, at: number, value: Value) {
  const present = command.values[at];
  if (!present) {
    command.values.push(value);
    return;
  }
  present.names = union(present.names, value.names);
  present.literals = union(present.literals, value.literals);
  present.optional ||= value.optional;
  present.variadic ||= value.variadic;
}

function longFirst(names: string[]): string[] {
  return names.sort((a, b) => Number(b.startsWith("--")) - Number(a.startsWith("--")));
}

export function mergeOption(command: Command, option: Option) {
  const present = command.options.find((other) => other.names.some((name) => option.names.includes(name)));
  if (!present) {
    command.options.push(option);
    return;
  }
  present.names = longFirst(union(present.names, option.names));
  present.description ??= option.description;
  if (present.values.length === 0) present.values = option.values;
}

function subcommand(command: Command, name: string): Command {
  let found = command.subcommands.get(name);
  if (!found) command.subcommands.set(name, (found = emptyCommand()));
  return found;
}

function areAliases(a: string, b: string): boolean {
  return a.startsWith("--") !== b.startsWith("--") && Math.min(a.length, b.length) === 2;
}

function addOption(command: Command, names: string[], sequence: Item[], takesAll: boolean, repeatable: boolean): number {
  const assigned = names.some((name) => name.endsWith("="));
  const values: Value[] = [];
  let used = 1;
  for (const item of sequence.slice(1)) {
    if (isOption(item) || (item.kind === "group" && item.optional && !takesAll) || (item.kind === "word" && item.text === "--")) break;
    values.push(valueOf(leaves(item), item.kind === "group" && item.optional, item.variadic));
    used++;
    if (!takesAll) break;
  }
  mergeOption(command, { names: longFirst(names.map((name) => name.replace(/=$/, ""))), values, assigned, repeatable });
  return used;
}

function addChoices(command: Command, choices: Item[][], at: number, optional: boolean, variadic: boolean, top: boolean): number {
  const many = choices.length > 1;
  const positional: Item[][] = [];
  for (let i = 0; i < choices.length; i++) {
    const sequence = choices[i]!;
    const head = sequence[0]!;
    if (head.kind !== "word" || !isOption(head)) {
      positional.push(sequence);
      continue;
    }
    const following = choices[i + 1];
    const alias = sequence.length === 1 && following?.[0]?.kind === "word" && areAliases(head.text, following[0].text) ? following : null;
    if (alias) {
      const used = addOption(command, [head.text, (alias[0] as Word).text], alias, many, variadic);
      addSequence(command, alias.slice(used), at, optional, variadic);
      i++;
    } else if (many) addSequence(command, sequence.slice(addOption(command, [head.text], sequence, true, variadic)), at, optional, variadic);
    else return addSequence(command, sequence, at, optional, variadic);
  }
  if (positional.length === 0) return at;
  if (!top && positional.every(isSimple)) {
    const value = valueOf(positional.map((sequence) => sequence[0]!), optional || positional.length < choices.length, variadic);
    if (value.names.includes("options")) {
      command.openOptions = true;
      return at;
    }
    place(command, at, value);
    return at + 1;
  }
  if (!many) return addSequence(command, positional[0]!, at, optional, variadic);
  const allHeads = positional.flatMap((sequence) => leaves(sequence[0]!));
  let end = at;
  for (const sequence of positional) {
    const heads = leaves(sequence[0]!);
    const value = valueOf(heads, optional, false, allHeads);
    if (at === 0 && value.names.length === 0 && value.literals.every((name) => /^\w/.test(name))) {
      for (const name of value.literals) addSequence(subcommand(command, name), sequence.slice(1), 0, false, false);
    } else end = Math.max(end, addSequence(command, sequence, at, optional, variadic));
  }
  return end;
}

function addSequence(command: Command, sequence: Item[], at: number, optional: boolean, variadic: boolean): number {
  const [head, second] = sequence;
  if (at === 0 && head?.kind === "word" && /^[a-z][a-z-]*$/.test(head.text) && second?.kind === "group" && !second.optional && !isOption(second)) {
    addSequence(subcommand(command, head.text), sequence.slice(1), 0, false, false);
    return at;
  }
  let afterDashes = false;
  for (let i = 0; i < sequence.length; i++) {
    const item = sequence[i]!;
    if (item.kind === "word" && item.text === "--") afterDashes = true;
    else if (item.kind === "word" && isOption(item)) i += addOption(afterDashes ? emptyCommand() : command, [item.text], sequence.slice(i), false, variadic) - 1;
    else if (item.kind === "word") place(command, at++, valueOf([item], optional, item.variadic));
    else at = addChoices(command, item.choices, at, optional || item.optional, item.variadic, false);
  }
  return at;
}

export function addArgs(command: Command, text: string) {
  if (text.startsWith("< ")) return;
  const choices = parse(text);
  addChoices(command, choices, 0, false, false, choices.length > 1);
}

export function addSubcommand(command: Command, text: string, description?: string) {
  const sequence = parse(text)[0];
  if (!sequence) return;
  const heads = leaves(sequence[0]!);
  if (!heads.every((head) => head.kind === "word" && /^[a-z]/.test(head.text))) {
    const before = command.options.length;
    addArgs(command, text);
    for (const option of command.options.slice(before)) option.description ??= description;
    return;
  }
  for (const head of heads) {
    const target = subcommand(command, (head as Word).text);
    target.description ??= description;
    addSequence(target, sequence.slice(1), 0, false, false);
  }
}

export function mergeOptions(into: Command, from: Command) {
  for (const option of from.options) mergeOption(into, option);
  for (const [name, inner] of from.subcommands) {
    const target = into.subcommands.get(name);
    if (target) mergeOptions(target, inner);
  }
}
