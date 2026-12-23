import { compareVersions, keyFor, namesOf, type Command, type Generated, type Option } from "./format";

type Entry = Command | Option;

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
    out[key] = { ...inside(old![known]!, entry), ...(since ? { since } : {}) };
  }
  for (const [key, entry] of Object.entries(old ?? {})) {
    if (seen.has(key)) continue;
    if (entry.until) out[key] = entry;
    else if (update) out[key] = { ...entry, until: version };
  }
  return Object.keys(out).length ? out : undefined;
}

function mergeCommand(old: Command, fresh: Command, version: string, update: boolean): Command {
  const options = mergeEntries(old.options, fresh.options, version, update, (_, entry) => entry);
  const commands = mergeEntries(old.commands, fresh.commands, version, update, (before, after) => mergeCommand(before, after, version, update));
  const { options: _options, commands: _commands, ...fields } = fresh;
  return { ...fields, ...(options ? { options } : {}), ...(commands ? { commands } : {}) };
}

export function apply(old: Generated | null, fresh: Generated): Generated {
  if (!old?.checked || !fresh.checked) return fresh;
  const order = compareVersions(fresh.checked, old.checked);
  if (order < 0) throw new Error(`${fresh.name} ${fresh.checked} is older than ${old.checked}, which is already checked`);
  return { name: fresh.name, checked: fresh.checked, ...mergeCommand(old, fresh, fresh.checked, order > 0) };
}
