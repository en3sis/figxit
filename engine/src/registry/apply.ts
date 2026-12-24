import { compareVersions, keyFor, namesOf, type Arg, type Command, type Generated, type Option } from "./format";

type Entry = Command | Option;

function keptArgs(old: Arg[] | undefined, fresh: Arg[] | undefined): Arg[] | undefined {
  if (!old?.length) return fresh;
  if (!fresh?.length) return old;
  return fresh.map((arg, index) => {
    const { name, about, choices, values } = old[index] ?? {};
    return { ...arg, ...(!arg.name && name ? { name } : {}), ...(!arg.about && about ? { about } : {}), ...(!arg.choices && choices ? { choices } : {}), ...(!arg.values && values ? { values } : {}) };
  });
}

export function keepDetails<T extends Entry>(old: T, fresh: T): T {
  const args = keptArgs(old.args, fresh.args);
  return { ...fresh, ...(!fresh.about && old.about ? { about: old.about } : {}), ...(args ? { args } : {}) };
}

function keptNames<T>(old: string, key: string, fresh: Record<string, T>): string {
  return [...namesOf(key), ...namesOf(old).filter((name) => keyFor(fresh, [name]) === undefined)].join(", ");
}

function mergeEntries<T extends Entry>(old: Record<string, T> | undefined, fresh: Record<string, T> | undefined, version: string, update: boolean, inside: (old: T, fresh: T) => T): Record<string, T> | undefined {
  const out: Record<string, T> = {};
  const seen = new Set<string>();
  for (const [key, entry] of Object.entries(fresh ?? {})) {
    const known = keyFor(old, namesOf(key));
    if (known === undefined) {
      out[key] = update ? { ...entry, since: version } : entry;
      continue;
    }
    seen.add(known);
    const { since } = old![known]!;
    out[keptNames(known, key, fresh!)] = { ...inside(old![known]!, entry), ...(since ? { since } : {}) };
  }
  for (const [key, entry] of Object.entries(old ?? {})) {
    if (seen.has(key)) continue;
    if (entry.until) out[key] = entry;
    else if (update) out[key] = { ...entry, until: version };
  }
  return Object.keys(out).length ? out : undefined;
}

function mergeCommand(old: Command, fresh: Command, version: string, update: boolean): Command {
  const options = mergeEntries(old.options, fresh.options, version, update, keepDetails);
  const commands = mergeEntries(old.commands, fresh.commands, version, update, (before, after) => mergeCommand(before, after, version, update));
  const { options: _options, commands: _commands, ...fields } = keepDetails(old, fresh);
  return { ...fields, ...(options ? { options } : {}), ...(commands ? { commands } : {}) };
}

export function apply(old: Generated | null, fresh: Generated): Generated {
  if (!old?.checked || !fresh.checked) return fresh;
  const order = compareVersions(fresh.checked, old.checked);
  if (order < 0) throw new Error(`${fresh.name} ${fresh.checked} is older than ${old.checked}, which is already checked`);
  return { name: fresh.name, checked: fresh.checked, ...mergeCommand(old, fresh, fresh.checked, order > 0) };
}
