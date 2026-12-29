import { namesOf, versionIn, type Command, type Generated, type Option, type Source } from "../format";
import { checkFile } from "../check";
import { inContainer, type Box } from "./container";
import { commandFrom, manOptions, parseHelp, type Help } from "./help";
import { manBox, parseMan } from "./man";
import { isTable, readTable } from "./tables";
import { tidy } from "./tidy";

type HelpCommand = Help["commands"] extends Map<string, infer Entry> ? Entry : never;

const AT_ONCE = 4;
const REPEATED = 0.8;
const CHOICES = 3;
const MAX_DEPTH = 5;
const MAX_COMMANDS = 4000;
const HELP_FLAG = { cobra: ["--help"], clap: ["-h"], help: ["--help"] };

type Ask = Box["ask"];

interface Written {
  names: string[];
  command: Command;
}

function limited(ask: Ask): Ask {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async (args) => {
    if (active >= AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve));
    active++;
    try {
      return await ask(args);
    } finally {
      active--;
      waiting.shift()?.();
    }
  };
}

const separate = (usage: string) => usage.replace(/\[-(\w{2,})\]/g, (_, letters: string) => [...letters].map((letter) => `[-${letter}]`).join(" "));

function usageLines(text: string, tool: string): [string, Written][] {
  const found = text.split("\n").flatMap((line): [string, Written][] => {
    const [, name, alias, usage] = /^([a-z][\w-]*)(?: \(([\w-]+)\))?( .*)?$/.exec(line) ?? [];
    return name ? [[name, { names: alias ? [name, alias] : [name], command: commandFrom(parseHelp(`Usage: ${tool} ${name}${separate(usage ?? "")}`, [tool, name])) }]] : [];
  });
  return found.filter(([, { command }]) => command.options).length > found.length / 2 ? found : [];
}

async function cobraCommands(ask: Ask, path: string[]): Promise<[string, string][]> {
  const text = await ask(["__complete", ...path, ""]);
  if (!/^:\d+$/m.test(text)) return [];
  return text
    .split("\n")
    .map((line) => line.split("\t"))
    .filter((parts): parts is [string, string] => parts.length === 2 && /^[a-z][\w.-]*$/i.test(parts[0]!) && !/^alias for/i.test(parts[1]!));
}

function sharesName(options: Record<string, Option>, key: string): string | undefined {
  return Object.keys(options).find((other) => namesOf(other).some((name) => namesOf(key).includes(name)));
}

function liftRepeated(command: Command) {
  const children = Object.entries(command.commands ?? {}).filter(([key]) => !namesOf(key).includes("help")).map(([, child]) => child);
  for (const child of children) liftRepeated(child);
  if (children.length < 2) return;
  for (const [key, option] of Object.entries(command.options ?? {})) {
    const repeating = children.filter((child) => child.options?.[key]?.about === option.about).length;
    if (!option.about || repeating < Math.max(2, children.length * REPEATED)) continue;
    option.inherited = true;
    for (const child of children) {
      if (child.options?.[key]?.about !== option.about) continue;
      delete child.options[key];
      if (Object.keys(child.options).length === 0) delete child.options;
    }
  }
}

function checkedReading(tool: string, checked: string, command: Command): Generated {
  if (!command.commands && !command.options) throw new Error(`nothing found in the help of ${tool}`);
  const generated = JSON.parse(JSON.stringify({ name: tool, checked, ...tidy(command) })) as Generated;
  const wrong = checkFile("generated", generated);
  if (wrong.length) throw new Error(wrong[0]);
  return generated;
}

export async function readFrom(box: Box, tool: string, source: Source): Promise<Generated> {
  const ask = limited(box.ask);
  const flag = source.help ?? HELP_FLAG[source.read as keyof typeof HELP_FLAG];
  const skip = new Set(source.skip ?? []);
  const joined = new Map<string, HelpCommand>();
  const written = new Map<string, Written>();
  let count = 0;

  const visit = async (path: string[], parentText: string): Promise<{ command: Command; help: Help; same: boolean }> => {
    const text = await ask([...path, ...flag]);
    const help = parseHelp(text, [tool, ...path]);
    const same = path.length > 0 && text.trim() === parentText.trim();
    if (path.length === 0 && source.list) {
      const listed = await ask(source.list);
      const names = listed.split("\n").filter((line) => line.trim());
      if (names.every((name) => /^-{0,2}[a-z][\w-]*$/.test(name))) for (const name of names) if (!name.startsWith("-") && !help.commands.has(name)) help.commands.set(name, { names: [name] });
      for (const [name, entry] of usageLines(listed, tool)) {
        written.set(name, entry);
        help.commands.set(name, { names: entry.names });
      }
      for (const [name, entry] of written.size ? [] : parseHelp(listed, [tool]).commands) {
        const known = help.commands.get(name);
        if (known) Object.assign(known, { names: [...new Set([...known.names, ...entry.names])], ...(entry.rare ? { rare: true } : {}) });
        else if (![...help.commands.values()].some((other) => other.names.includes(name))) help.commands.set(name, entry);
      }
    }
    if (source.read === "cobra") {
      const guessed = [...help.commands].filter(([, entry]) => entry.fromUsage && !entry.choice);
      if (guessed.length < CHOICES) for (const [name] of guessed) help.commands.delete(name);
    }
    if (source.read === "cobra" && help.commands.size) {
      for (const [name, about] of await cobraCommands(ask, path)) if (!help.commands.has(name)) help.commands.set(name, { names: [name], about });
    }
    for (const unlisted of source.also ?? []) {
      const words = unlisted.split(" ");
      const name = words.pop()!;
      if (words.join(" ") === path.join(" ") && !help.commands.has(name)) help.commands.set(name, { names: [name] });
    }
    const page = source.man ? await box.page(path.length ? source.man.replace("{command}", path.join("-")) : tool) : "";
    const described = page ? Object.fromEntries(manOptions(page)) : {};
    for (const [key, option] of Object.entries(described)) {
      const known = sharesName(Object.fromEntries(help.options), key);
      if (known === undefined && (path.length === 0 || help.commands.size === 0)) help.options.set(key, option);
      else if (known !== undefined) help.options.get(known)!.about ??= option.about;
    }

    const command = commandFrom(help);
    if (same) delete command.about;
    for (const [name, entry] of help.commands) {
      if (path.length === 0 || !name.startsWith(`${path.at(-1)}:`)) continue;
      help.commands.delete(name);
      joined.set(name, entry);
    }
    const children = [...help.commands].filter(([name, entry]) => name !== path.at(-1) && !name.endsWith(".") && (!same || entry.fromUsage));
    if (children.length && path.length < MAX_DEPTH && (count += children.length) < MAX_COMMANDS) {
      const seen = await Promise.all(
        children.map(async ([name, entry]) => {
          const bare = { command: {} as Command, help: null, same: false };
          const own = path.length === 0 ? written.get(name) : undefined;
          const child = own ? { ...bare, command: own.command } : name === "help" || skip.has([...path, name].join(" ")) ? bare : await visit([...path, name], text);
          const names = [...new Set([...entry.names, ...(child.help?.aliases ?? [])])].filter((alias) => /^[\w.:+-]+$/.test(alias) && (alias === name || !help.commands.has(alias)));
          return { key: names.join(", "), child, command: { ...child.command, ...(entry.about ?? child.command.about ? { about: entry.about ?? child.command.about } : {}), ...(entry.rare ? { rare: true } : {}) } };
        }),
      );
      command.commands = Object.fromEntries(seen.map((entry) => [entry.key, entry.command]));
      for (const { child, command: listed } of seen) {
        for (const [key, option] of Object.entries(child.command.options ?? {})) {
          const known = option.about || key.startsWith("--no-") ? undefined : (sharesName(described, key) ?? sharesName(command.options ?? {}, key));
          const about = known && (described[known] ?? command.options?.[known])?.about;
          if (about) option.about = about;
        }
        for (const key of child.help?.inherited.keys() ?? []) {
          const own = sharesName(command.options ?? {}, key);
          if (own) command.options![own]!.inherited = true;
        }
        if (!child.same) continue;
        for (const key of Object.keys(child.command.options ?? {})) {
          const own = sharesName(command.options ?? {}, key);
          if (!own) continue;
          command.options![own]!.inherited = true;
          delete child.command.options![key];
        }
        if (Object.keys(listed.options ?? {}).length === 0) delete listed.options;
      }
    }
    return { command, help, same };
  };

  if (source.setup) await ask(source.setup);
  const checked = box.version ?? versionIn(await ask(source.ask ?? ["--version"])) ?? versionIn(box.installed ?? "");
  if (!checked) throw new Error(`${tool} does not print a version`);
  const { command, help } = await visit([], "");
  const listed = new Set([...help.commands.values()].flatMap((entry) => entry.names));
  for (const [name, entry] of joined) {
    if (listed.has(name) || skip.has(name) || ++count > MAX_COMMANDS) continue;
    const child = await visit([name], "");
    (command.commands ??= {})[name] = { ...child.command, ...(entry.about ? { about: entry.about } : {}) };
  }
  liftRepeated(command);
  return checkedReading(tool, checked, command);
}

export async function readMan(box: Box, tool: string, source: Source): Promise<Generated> {
  if (!box.version) throw new Error("macOS manual pages are read only on a Mac");
  const page = await box.page(source.man ?? tool);
  if (!page) throw new Error(`this Mac has no manual page for ${source.man ?? tool}`);
  return checkedReading(tool, box.version, parseMan(page));
}

export async function read(tool: string, source: Source): Promise<Generated> {
  if (source.read === "manual") throw new Error(`${tool} is written by hand`);
  if (source.read === "man") return readMan(manBox(tool), tool, source);
  const { read } = source;
  if (isTable(read)) {
    return inContainer(tool, source, async (box) => {
      if (!box.version) throw new Error(`${tool} needs a version in source.json`);
      return checkedReading(tool, box.version, await readTable(box, read));
    });
  }
  return inContainer(tool, source, (box) => readFrom(box, tool, source));
}

export function draft(tool: string, version: Source["version"]): Promise<{ source: Source; generated: Generated }> {
  return inContainer(tool, { version, read: "help" }, async (box) => {
    const source: Source = { version, read: (await box.contains("spf13/cobra")) ? "cobra" : (await box.contains("clap_builder")) ? "clap" : "help" };
    return { source, generated: await readFrom(box, tool, source) };
  });
}
