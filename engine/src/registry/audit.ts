import { checkFolder } from "./check";
import { mostlyLetters, namesOf, type Arg, type Built, type Command, type Folder, type Option } from "./format";
import { merge } from "./merge";

export type Kind = "invalid" | "listed twice" | "odd name" | "odd text" | "odd value" | "copy of its parent" | "same text" | "empty command" | "single letters";

const NOTES: Kind[] = ["same text", "empty command", "single letters"];

export const isNote = (finding: Finding) => NOTES.includes(finding.kind);

export interface Finding {
  kind: Kind;
  at: string;
  what: string;
}

const OPTION = /^(-{1,2}|\+)[\p{L}\p{N}?#@$%^:,.!*/_+=~][^\s<>[\]{}()|,"'`]*$|^(--?|\+)$/u;
const COMMAND = /^[^\s<>[\]{}()|"'`…]+$/;
const SAME_TEXT = 6;
const COPY = 4;
const SIBLINGS = 5;
const DESCRIBED = 0.8;

function walk(node: Command, at: string, visit: (node: Command, at: string, parent?: Command) => void, parent?: Command) {
  visit(node, at, parent);
  for (const [key, command] of Object.entries(node.commands ?? {})) walk(command, `${at} ${namesOf(key)[0]}`, visit, node);
}

function repeated(names: string[]): string[] {
  return [...new Set(names.filter((name, index) => names.indexOf(name) !== index))];
}

function balanced(text: string): boolean {
  const open: string[] = [];
  for (const sign of text) {
    if ("[<{(".includes(sign)) open.push(sign);
    else if ("]>})".includes(sign) && "[<{("["]>})".indexOf(sign)] !== open.pop()) return false;
  }
  return open.length === 0;
}

function textProblem(text: string): string | undefined {
  if (/[\u0000-\u001f\u007f\u001b]/.test(text)) return "has control characters";
  if (text.trim() === "") return "is empty";
  if (/^[\]})>|,;:=]/.test(text) || /^[-*•]+\s/.test(text)) return "starts with a leftover sign";
  if (!/[\p{L}\p{N}]/u.test(text)) return "has no words";
  if (/\S {3,}\S/.test(text)) return "has a table in it";
  return undefined;
}

function argFindings(at: string, args: Arg[] | undefined): Finding[] {
  return (args ?? []).flatMap((arg): Finding[] => {
    const choices = (arg.choices ?? []).map((choice) => (typeof choice === "string" ? choice : choice.name));
    const odd = choices.filter((choice) => choice === "" || /^<.*>$/.test(choice));
    return [
      ...repeated(choices).map((what): Finding => ({ kind: "listed twice", at, what: `value ${what}` })),
      ...odd.map((what): Finding => ({ kind: "odd value", at, what: JSON.stringify(what) })),
      ...(arg.name !== undefined && (!balanced(arg.name) || arg.name.length > 60) ? [{ kind: "odd value" as const, at, what: `argument ${JSON.stringify(arg.name)}` }] : []),
    ];
  });
}

function nodeFindings(node: Command, at: string, parent?: Command): Finding[] {
  const found: Finding[] = [];
  const options = Object.entries(node.options ?? {});
  const commands = Object.entries(node.commands ?? {});
  const optionNames = options.flatMap(([key]) => namesOf(key));
  const commandNames = commands.flatMap(([key]) => namesOf(key));
  for (const name of repeated(optionNames)) found.push({ kind: "listed twice", at, what: `option ${name}` });
  for (const name of repeated(commandNames)) found.push({ kind: "listed twice", at, what: `command ${name}` });
  for (const name of commandNames) if (optionNames.includes(name)) found.push({ kind: "listed twice", at, what: `${name} is an option and a command` });
  for (const name of optionNames) if (!OPTION.test(name)) found.push({ kind: "odd name", at, what: `option ${JSON.stringify(name)}` });
  for (const name of commandNames) if (name !== "." && (!COMMAND.test(name) || /[.,:;]$/.test(name))) found.push({ kind: "odd name", at, what: `command ${JSON.stringify(name)}` });
  found.push(...argFindings(at, node.args));

  const texts = new Map<string, string[]>();
  for (const [key, entry] of [...options, ...commands] as [string, Option | Command][]) {
    found.push(...argFindings(`${at} ${namesOf(key)[0]}`, key in (node.options ?? {}) ? entry.args : undefined));
    if (entry.about === undefined) continue;
    const problem = textProblem(entry.about);
    if (problem) found.push({ kind: "odd text", at: `${at} ${namesOf(key)[0]}`, what: `${problem}: ${JSON.stringify(entry.about.slice(0, 80))}` });
    texts.set(entry.about, [...(texts.get(entry.about) ?? []), namesOf(key)[0]!]);
  }
  for (const [text, names] of texts) if (names.length >= SAME_TEXT) found.push({ kind: "same text", at, what: `${names.length} rows say ${JSON.stringify(text.slice(0, 60))}` });

  const bare = commands.filter(([key, child]) => !child.options && !child.commands && !child.args && !namesOf(key).includes("help") && !child.like).map(([key]) => namesOf(key)[0]);
  const full = commands.filter(([, child]) => child.options).length;
  if (bare.length && commands.length >= SIBLINGS && full / commands.length >= DESCRIBED) found.push({ kind: "empty command", at, what: `${bare.length} of ${commands.length}: ${bare.slice(0, 8).join(", ")}` });

  if (mostlyLetters(commands.map(([key]) => key))) found.push({ kind: "single letters", at, what: commandNames.slice(0, 12).join(" ") });

  const same = parent && !at.endsWith(" help") && commandNames.length >= COPY && Object.keys(parent.commands ?? {}).join() === commands.map(([key]) => key).join();
  if (same) found.push({ kind: "copy of its parent", at, what: `the same ${commandNames.length} commands` });
  return found;
}

export function audit(folder: Folder): Finding[] {
  const problems = checkFolder(folder);
  if (problems.length) return problems.map((what) => ({ kind: "invalid", at: folder.generated.name, what }));
  const { spec } = merge(folder.generated, folder.edits, folder.source);
  const found: Finding[] = [];
  walk(spec, spec.name, (node, at, parent) => found.push(...nodeFindings(node, at, parent)));
  return found;
}

export function sharedNames(specs: Record<string, Built>): Finding[] {
  const found: Finding[] = [];
  for (const os of ["macos", "linux"] as const) {
    const folders = new Map<string, string[]>();
    for (const [folder, spec] of Object.entries(specs)) if (!spec.os || spec.os === os) folders.set(spec.name, [...(folders.get(spec.name) ?? []), folder]);
    for (const [at, names] of folders) if (names.length > 1) found.push({ kind: "listed twice", at, what: `${names.join(" and ")} are both for ${os}` });
  }
  return found;
}
