import { basename } from "node:path";
import { INTERPRETERS } from "../generators";
import { ENGINE_VALUE, type Built, type Folder, type Value } from "./format";
import { merge } from "./merge";
import schema from "./schema.json";
import { ENGINE_VALUES } from "./values";

type Rule = Record<string, any>;

export const PROGRAMS = new Set(["cargo", "conda", "docker", "git", "kubectl", "npm", "rustc", "rustup", "tmux"]);

const TYPES: Record<string, (value: unknown) => boolean> = {
  object: (value) => value !== null && typeof value === "object" && !Array.isArray(value),
  array: Array.isArray,
  string: (value) => typeof value === "string",
  boolean: (value) => typeof value === "boolean",
  integer: Number.isInteger,
};

function validate(rule: Rule, value: any, at: string): string[] {
  if (rule.$ref) return validate((schema.$defs as Rule)[rule.$ref.slice("#/$defs/".length)], value, at);
  if (rule.anyOf) return rule.anyOf.some((option: Rule) => validate(option, value, at).length === 0) ? [] : [`${at} has the wrong form`];
  if (rule.enum) return rule.enum.includes(value) ? [] : [`${at} must be one of ${rule.enum.join(", ")}`];
  if (rule.type && !TYPES[rule.type]!(value)) return [`${at} must be of type ${rule.type}`];
  const problems: string[] = [];
  if (typeof value === "string" && rule.pattern && !new RegExp(rule.pattern).test(value)) problems.push(`${at} is not valid: ${JSON.stringify(value)}`);
  if (typeof value === "number" && (value < (rule.minimum ?? value) || value > (rule.maximum ?? value))) problems.push(`${at} must be from ${rule.minimum} to ${rule.maximum}`);
  if (Array.isArray(value)) {
    if (value.length < (rule.minItems ?? 0)) problems.push(`${at} is empty`);
    if (rule.items) value.forEach((item, index) => problems.push(...validate(rule.items, item, `${at}[${index}]`)));
  } else if (TYPES.object!(value)) {
    for (const name of rule.required ?? []) if (!Object.hasOwn(value, name)) problems.push(`${at} needs ${name}`);
    for (const [name, item] of Object.entries(value)) {
      const inside = `${at} > ${name}`;
      if (rule.propertyNames) problems.push(...validate(rule.propertyNames, name, inside));
      const known = Object.hasOwn(rule.properties ?? {}, name) ? rule.properties[name] : rule.additionalProperties;
      if (known === false) problems.push(`${at} has an unknown field ${name}`);
      else if (known) problems.push(...validate(known, item, inside));
    }
  }
  return problems;
}

export function checkFile(kind: "generated" | "edits" | "source" | "tests", value: unknown): string[] {
  return validate(schema.$defs[kind], value, `${kind}.json`);
}

export function runnable(tool: string, command: string[]): boolean {
  const program = command[0] ?? "";
  if (program.includes("/") || INTERPRETERS.has(basename(program))) return false;
  return program === tool || PROGRAMS.has(program);
}

function checkValue(tool: string, name: string, value: Value): string[] {
  const problems: string[] = [];
  if ([value.run, value.read, value.list, value.choices].filter((source) => source !== undefined).length !== 1) problems.push(`the value ${name} needs one of run, read, list or choices`);
  const fields = [value.line ?? []].flat();
  if (value.each && fields.some((line) => !/\{\w+\}/.test(line))) problems.push(`the value ${name} has a line with no field`);
  if (!value.each && fields.some((line) => !/\{(name|expands)\}/.test(line))) problems.push(`the value ${name} has a line with no name`);
  if (value.deep && !value.list) problems.push(`the value ${name} has deep without list`);
  if (value.run && !runnable(tool, value.run)) problems.push(`the value ${name} can't run ${value.run[0]}: a spec runs its own tool, or ${[...PROGRAMS].join(", ")}`);
  return problems;
}

export function checkBuilt(spec: Built): string[] {
  const values = Object.entries({ ...spec.values, ...(spec.aliases ? { aliases: spec.aliases } : {}) });
  const problems = values.flatMap(([name, value]) => checkValue(spec.name, name, value));
  for (const [, name] of JSON.stringify(spec).matchAll(new RegExp(`"${ENGINE_VALUE}([^"]+)"`, "g"))) {
    if (!Object.hasOwn(ENGINE_VALUES, name!)) problems.push(`this version of Figxit has no value ${ENGINE_VALUE}${name}`);
  }
  return problems;
}

export function checkFolder(folder: Folder): string[] {
  const shape = (["generated", "edits", "source", "tests"] as const).flatMap((kind) => checkFile(kind, folder[kind]));
  if (shape.length) return shape;
  const { spec, problems } = merge(folder.generated, folder.edits, folder.source);
  return [...problems, ...checkBuilt(spec)];
}

