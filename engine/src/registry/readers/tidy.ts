import { namesOf, type Arg, type Choice, type Command, type Option } from "../format";

const LONGEST_NAME = 60;
const PAIRS: Record<string, string> = { "]": "[", ")": "(", "}": "{" };

export function tidyText(text: string): string | undefined {
  const plain = text
    .replace(/[\s\u0000-\u001f\u007f]+/g, " ")
    .replace(/^(?:[:=|*•]|--?)\s+|^[\])]+,?(?=\s|$|\.)/, "")
    .trim();
  return /[\p{L}\p{N}]/u.test(plain) ? plain : undefined;
}

export function tidyName(name: string): string | undefined {
  const open: { sign: string; at: number }[] = [];
  let out = "";
  for (const sign of name.split(/\s{2,}/)[0]!.replace(/[<>]/g, "")) {
    if (PAIRS[sign] && open.at(-1)?.sign !== PAIRS[sign]) continue;
    if (PAIRS[sign]) open.pop();
    if ("[({".includes(sign)) open.push({ sign, at: out.length });
    out += sign;
  }
  const whole = out.slice(0, open[0]?.at).trim();
  return /[\p{L}\p{N}]/u.test(whole) && whole.length <= LONGEST_NAME ? whole : undefined;
}

function tidyArg({ name, choices, ...arg }: Arg): Arg {
  const nameOf = (choice: string | Choice) => (typeof choice === "string" ? choice : choice.name);
  const kept = choices?.filter((choice, index, all) => nameOf(choice) !== "" && !/^<.*>$/.test(nameOf(choice)) && all.findIndex((other) => nameOf(other) === nameOf(choice)) === index);
  const clean = name === undefined ? undefined : tidyName(name);
  return { ...(clean ? { name: clean } : {}), ...arg, ...(kept?.length ? { choices: kept } : {}) };
}

function tidyEntry<T extends Option | Command>({ about, ...entry }: T): T {
  const text = about === undefined ? undefined : tidyText(about);
  return { ...(text ? { about: text } : {}), ...entry, ...(entry.args ? { args: entry.args.map(tidyArg) } : {}) } as T;
}

function listOnce<T extends Option | Command>(entries: Record<string, T>): Record<string, T> {
  const first = new Set(Object.keys(entries).map((key) => namesOf(key)[0]!));
  const taken = new Set<string>();
  return Object.fromEntries(
    Object.entries(entries).flatMap(([key, entry]): [string, T][] => {
      const names = [...new Set(namesOf(key))].filter((name, index) => !taken.has(name) && (index === 0 || !first.has(name)));
      for (const name of names) taken.add(name);
      return names.length ? [[names.join(", "), entry]] : [];
    }),
  );
}

export function tidy<T extends Command>(command: T): T {
  const each = <E extends Option | Command>(entries: Record<string, E>, change: (entry: E) => E) => Object.fromEntries(Object.entries(listOnce(entries)).map(([key, entry]) => [key, change(entry)]));
  return {
    ...tidyEntry(command),
    ...(command.options ? { options: each(command.options, tidyEntry) } : {}),
    ...(command.commands ? { commands: each(command.commands, tidy) } : {}),
  };
}
