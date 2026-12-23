import { BUILT_IN_VALUES, ENGINE_VALUE, FILES_VALUE, keyFor, namesOf, valueNames, type Arg, type Built, type Command, type Edits, type Generated, type Option, type Source } from "./format";

export const ROOT = ".";
export const EVERY = "*";

function mergeArgs(base: Arg[] | undefined, edit: Arg[]): Arg[] {
  const longest = Math.max(base?.length ?? 0, edit.length);
  return Array.from({ length: longest }, (_, index) => ({ ...base?.[index], ...edit[index] }));
}

function mergeEntry<T extends Option | Command>(base: T, edit: T): T {
  return { ...base, ...edit, ...(edit.args ? { args: mergeArgs(base.args, edit.args) } : {}) };
}

export function findCommand(root: Command, path: string): Command | null {
  if (path === ROOT) return root;
  let node: Command | undefined = root;
  for (const word of path.split(/\s+/)) {
    const key: string | undefined = keyFor(node?.commands, [word]);
    node = key === undefined ? undefined : node!.commands![key];
  }
  return node ?? null;
}

function everyCommand(root: Command): Command[] {
  return [root, ...Object.values(root.commands ?? {}).flatMap(everyCommand)];
}

function editCommand(node: Command, edit: Command, path: string, problems: string[], loose: boolean): string[] {
  const { options, commands, ...fields } = edit;
  Object.assign(node, mergeEntry(node, fields));
  if (commands) problems.push(`edit "${path}": write commands as their own path, such as "${path === ROOT ? "" : `${path} `}${Object.keys(commands)[0]}"`);
  const found: string[] = [];
  for (const [name, change] of Object.entries(options ?? {})) {
    const key = keyFor(node.options, namesOf(name));
    if (key === undefined) {
      if (!loose) problems.push(`edit "${path}": there is no option ${name}`);
      continue;
    }
    found.push(name);
    const names = [...new Set([...namesOf(key), ...namesOf(name)])].join(", ");
    node.options = Object.fromEntries(Object.entries(node.options!).map(([old, option]) => (old === key ? [names, mergeEntry(option, change)] : [old, option])));
  }
  return found;
}

function addTo(node: Command, extra: Command) {
  for (const [name, option] of Object.entries(extra.options ?? {})) {
    if (keyFor(node.options, namesOf(name)) === undefined) (node.options ??= {})[name] = structuredClone(option);
  }
  for (const [name, command] of Object.entries(extra.commands ?? {})) {
    const key = keyFor(node.commands, namesOf(name));
    if (key === undefined) (node.commands ??= {})[name] = structuredClone(command);
    else addTo(node.commands![key]!, command);
  }
}

function dropListedTwice(node: Command) {
  const commands = new Set(Object.keys(node.commands ?? {}).flatMap(namesOf).filter((name) => name.startsWith("-")));
  if (!commands.size || !node.options) return;
  node.options = Object.fromEntries(
    Object.entries(node.options).flatMap(([key, option]) => {
      const left = namesOf(key).filter((name) => !commands.has(name));
      return left.length ? [[left.join(", "), option]] : [];
    }),
  );
}

export function merge(generated: Generated, edits: Edits, source?: Source): { spec: Built; problems: string[] } {
  const spec: Built = structuredClone(generated);
  const problems: string[] = [];
  for (const [path, extra] of Object.entries(edits.add ?? {})) {
    const node = findCommand(spec, path);
    if (node) addTo(node, extra);
    else problems.push(`add "${path}": there is no such command`);
  }
  const every = edits.edit?.[EVERY];
  if (every) {
    const found = new Set(everyCommand(spec).flatMap((node) => editCommand(node, every, EVERY, problems, true)));
    for (const name of Object.keys(every.options ?? {})) if (!found.has(name)) problems.push(`edit "*": no command has the option ${name}`);
  }
  for (const [paths, edit] of Object.entries(edits.edit ?? {})) {
    if (paths === EVERY) continue;
    for (const path of namesOf(paths)) {
      const node = findCommand(spec, path);
      if (node) editCommand(node, edit, path, problems, false);
      else problems.push(`edit "${path}": there is no such command`);
    }
  }
  for (const node of everyCommand(spec)) dropListedTwice(node);
  if (edits.aliases) spec.aliases = edits.aliases;
  if (edits.values) spec.values = edits.values;
  if (source?.ask) spec.ask = source.ask;
  if (source?.match) spec.match = source.match;
  if (source?.os) spec.os = source.os;

  const known = new Set([...Object.keys(edits.values ?? {}), ...BUILT_IN_VALUES]);
  const used = new Set(everyCommand(spec).flatMap((node) => [node, ...Object.values(node.options ?? {})].flatMap((entry) => (entry.args ?? []).flatMap(valueNames))));
  for (const name of used) if (!known.has(name) && !name.startsWith(ENGINE_VALUE) && !name.startsWith(FILES_VALUE)) problems.push(`there is no value ${name}`);
  for (const name of Object.keys(edits.values ?? {})) if (!used.has(name)) problems.push(`the value ${name} is not used`);
  return { spec, problems };
}
