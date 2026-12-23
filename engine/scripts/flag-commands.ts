import { keyFor, namesOf, type Command, type Edits, type Generated } from "../src/registry/format";
import { findCommand } from "../src/registry/merge";

export function updateFlagCommands(generated: Generated, edits: Edits): Edits {
  const out = structuredClone(edits);
  for (const [path, extra] of Object.entries(out.add ?? {})) {
    const node = findCommand(generated, path);
    if (!extra.commands) continue;
    const taken = new Set(Object.keys(extra.commands).flatMap(namesOf));
    extra.commands = Object.fromEntries(
      Object.entries(extra.commands).map(([key, command]): [string, Command] => {
        const option = keyFor(node?.options, namesOf(key).filter((name) => name.startsWith("-")));
        if (option === undefined) return [key, command];
        const { about, args } = node!.options![option]!;
        const names = [...namesOf(key), ...namesOf(option).filter((name) => !taken.has(name))];
        const better = (args?.length ?? 0) > (command.args?.length ?? 0) ? args!.map((arg, index) => ({ ...arg, ...command.args?.[index] })) : command.args;
        return [names.join(", "), { ...command, ...(about ? { about } : {}), ...(better ? { args: better } : {}) }];
      }),
    );
  }
  return out;
}
