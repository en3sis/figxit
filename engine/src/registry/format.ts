interface Row {
  about?: string;
  show?: string;
  insert?: string;
  priority?: number;
}

export interface Choice extends Row {
  name: string;
}

export interface Arg {
  name?: string;
  about?: string;
  optional?: boolean;
  many?: boolean;
  choices?: (string | Choice)[];
  values?: string | string[];
}

interface Entry extends Row {
  args?: Arg[];
  danger?: boolean;
  hidden?: boolean;
  rare?: boolean;
  since?: string;
  until?: string;
}

export interface Option extends Entry {
  equals?: boolean;
  separator?: string;
  repeat?: boolean;
  inherited?: boolean;
}

export interface Command extends Entry {
  like?: string;
  wholeFlags?: boolean;
  commands?: Record<string, Command>;
  options?: Record<string, Option>;
}

export interface Value {
  run?: string[];
  read?: string;
  list?: string;
  deep?: boolean;
  choices?: (string | Choice)[];
  from?: string | string[];
  each?: { name: string; show?: string; about?: string };
  where?: Record<string, string>;
  line?: string | string[];
  between?: string;
  skip?: number;
  omit?: string[];
  split?: string;
  about?: string;
  kind?: "file" | "folder";
  priority?: number;
  when?: string;
  unless?: string;
  cache?: string;
}

export interface Generated extends Command {
  name: string;
  checked?: string;
}

export interface Edits {
  aliases?: Value;
  values?: Record<string, Value>;
  edit?: Record<string, Command>;
  add?: Record<string, Command>;
}

export type Reader = "cobra" | "clap" | "help" | "man" | "manual" | "aws" | "az" | "gcloud";
export type System = "macos" | "linux";

export interface Source {
  version: { brew?: string; npm?: string; pypi?: string; crate?: string; gem?: string; cask?: string; github?: string; apt?: string };
  read: Reader;
  install?: string[];
  packages?: string[];
  fetch?: string[];
  asset?: string;
  arch?: "x86_64";
  without?: string[];
  ask?: string[];
  match?: string;
  setup?: string[];
  list?: string[];
  help?: string[];
  man?: string;
  skip?: string[];
  also?: string[];
  split?: boolean;
  os?: System;
}

export interface Case {
  type: string;
  with?: Record<string, unknown>;
  show?: string[];
  hide?: string[];
}

export interface Tests {
  tests: Case[];
}

export interface Built extends Generated {
  aliases?: Value;
  values?: Record<string, Value>;
  ask?: string[];
  match?: string;
  os?: System;
}

export interface Folder {
  generated: Generated;
  edits: Edits;
  source: Source;
  tests: Tests;
}

export const ENGINE_VALUE = "engine:";
export const FILES_VALUE = "files:";
export const HISTORY_VALUE = "history";
export const BUILT_IN_VALUES = ["files", "folders", HISTORY_VALUE];

export function namesOf(key: string): string[] {
  return key.split(",").map((name) => name.trim()).filter(Boolean);
}

export function keyFor<T>(entries: Record<string, T> | undefined, names: string[]): string | undefined {
  return Object.keys(entries ?? {}).find((key) => namesOf(key).some((name) => names.includes(name)));
}

export function valueNames(arg: Arg): string[] {
  return arg.values === undefined ? [] : [arg.values].flat();
}

export function versionIn(text: string): string | undefined {
  return /\d+\.\d+(?:\.\d+)*(?:-[\w.]+)?/.exec(text)?.[0];
}

export function compareVersions(a: string, b: string): number {
  const parts = (text: string) => text.split(/[.-]/).map((part) => (/^\d+$/.test(part) ? Number(part) : -1));
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const difference = (x[i] ?? 0) - (y[i] ?? 0);
    if (difference) return difference;
  }
  return 0;
}

export function mostlyLetters(keys: string[]): boolean {
  const letters = keys.filter((key) => namesOf(key).every((name) => name.length === 1));
  return keys.length >= 8 && letters.length > keys.length / 2;
}
