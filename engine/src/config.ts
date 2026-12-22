import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import * as say from "./say";
import { fontHint, nerdAvailable, overSsh, shellTerminals } from "./fonts";
import { ACTIONS, type Action, clash, DEFAULT_KEYS, keyProblem, type KeyTable, keyTable, validKeys } from "./keys";
import { configDir, ENGINE_SOCK, tilde } from "./paths";

export const SETTINGS = {
  ui: { values: ["inline", "ide"] },
  rows: { values: ["auto"] },
  enter: { values: ["run", "insert"] },
  "keys-next": { values: [] },
  "keys-previous": { values: [] },
  "keys-insert": { values: [] },
  "keys-run": { values: [] },
  "keys-close": { values: [] },
  look: { values: ["plain", "card"] },
  icons: { values: ["auto", "nerd", "unicode", "none", "ascii"] },
  hints: { values: ["on", "off"] },
  theme: { values: ["auto", "omarchy", "en3sis", "terminal"] },
  updates: { values: ["notify", "auto", "off"] },
  panel: { values: ["none", "tint"] },
  preview: { values: ["on", "off"] },
  history: { values: ["on", "off"] },
  "history-ignore": { values: [] },
  "files-first": { values: [] },
  "folders-first": { values: [] },
  "popup-theme": { values: ["system", "light", "dark"] },
  compact: { values: ["off", "on"] },
  "editor-terminals": { values: ["off", "on"] },
  "zed-terminals": { values: ["off", "on"] },
} as const;

export type Key = keyof typeof SETTINGS;

const GROUPS: Record<string, Key[]> = {
  Look: ["ui", "look", "icons", "theme", "panel", "hints", "preview", "rows"],
  Keys: ["enter", "keys-next", "keys-previous", "keys-insert", "keys-run", "keys-close"],
  History: ["history", "history-ignore"],
  Files: ["files-first", "folders-first"],
  Updates: ["updates"],
  "IDE-style": ["popup-theme", "compact", "editor-terminals", "zed-terminals"],
};

const COMMANDS = /^\s*([\w.+@-]+\s*(,\s*[\w.+@-]+\s*)*)?$/;

export function commandList(value: string): string[] {
  return value.split(",").map((name) => name.trim()).filter(Boolean);
}
type Source = "default" | "system" | "user" | "helper" | "env" | "earlier";

export interface Setting {
  value: string;
  source: Source;
}

export function userConfig(): string {
  return process.env.FIGXIT_CONFIG ?? join(configDir(), "config");
}

function systemConfig(): string {
  return process.env.FIGXIT_SYSTEM_CONFIG ?? "/etc/figxit/config";
}

function enterFlag(): string {
  return join(dirname(ENGINE_SOCK), "enter-inserts");
}

function earlierApp(): string {
  return process.env.FIGXIT_EARLIER_APP ?? join(homedir(), "Library/Preferences/dev.figxit.helper.plist");
}

export function adoptEarlier(): void {
  const state = dirname(ENGINE_SOCK);
  const marker = join(state, "earlier-adopted");
  if (process.platform !== "darwin" || !existsSync(earlierApp()) || existsSync(marker)) return;
  const read = (key: string) => {
    const result = Bun.spawnSync(["defaults", "read", earlierApp(), key], { stdout: "pipe", stderr: "ignore" });
    return result.exitCode === 0 ? result.stdout.toString().trim() : null;
  };
  const current = settings();
  const found: [Key, string | null][] = [
    ["popup-theme", read("theme")],
    ["compact", read("compact") === "1" ? "on" : null],
    ["editor-terminals", read("editorTree") === "1" ? "on" : null],
    ["zed-terminals", existsSync(join(state, "zed-input")) ? "on" : null],
    ["enter", existsSync(enterFlag()) ? "insert" : null],
  ];
  for (const [key, value] of found) {
    if (value && valid(key, value) && current[key].source !== "user" && current[key].source !== "system") setSetting(key, value);
  }
  try {
    rmSync(join(state, "zed-input"), { force: true });
    mkdirSync(state, { recursive: true });
    writeFileSync(marker, "");
  } catch {}
}

export function uiName(value: string): string {
  return value === "popup" ? "ide" : value;
}

function isKey(key: string): key is Key {
  return Object.hasOwn(SETTINGS, key);
}

export function valid(key: Key, value: string): boolean {
  if (key === "ui") return value === "inline" || value === "ide" || value === "popup";
  if (key === "rows") return value === "auto" || (/^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 50);
  if (key === "history-ignore") return !/[\n#]/.test(value);
  if (key.startsWith("keys-")) return validKeys(key.slice(5) as Action, value);
  if (key === "files-first" || key === "folders-first") return COMMANDS.test(value);
  return (SETTINGS[key].values as readonly string[]).includes(value);
}

export function parseConfig(text: string): Partial<Record<Key, string>> {
  const found: Partial<Record<Key, string>> = {};
  for (const raw of text.split("\n")) {
    const line = raw.replace(/#.*/, "").trim();
    const match = /^([a-z-]+)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    const [, key, value] = match;
    if (isKey(key!) && valid(key, value!.trim())) found[key] = key === "ui" ? uiName(value!.trim()) : value!.trim();
  }
  return found;
}

function invalidLines(text: string): string[] {
  return text.split("\n").flatMap((raw, at) => {
    const match = /^([a-z-]+)\s*=\s*(.*)$/.exec(raw.replace(/#.*/, "").trim());
    if (!match || !isKey(match[1]!) || valid(match[1], match[2]!.trim())) return [];
    return [`line ${at + 1}: ${match[1]} = ${match[2]!.trim()} is not valid and is ignored`];
  });
}

function read(path: string): Partial<Record<Key, string>> {
  try {
    return parseConfig(readFileSync(path, "utf8"));
  } catch {
    return {};
  }
}

function fallback(key: Key): string {
  if (key === "history-ignore" || key === "files-first" || key === "folders-first") return "";
  if (key.startsWith("keys-")) return DEFAULT_KEYS[key.slice(5) as Action].join(",");
  return SETTINGS[key].values[0]!;
}

export function settings(): Record<Key, Setting> {
  const system = read(systemConfig());
  const user = read(userConfig());
  const all = {} as Record<Key, Setting>;
  for (const key of Object.keys(SETTINGS) as Key[]) {
    if (user[key] !== undefined) all[key] = { value: user[key]!, source: "user" };
    else if (system[key] !== undefined) all[key] = { value: system[key]!, source: "system" };
    else if (key === "enter" && existsSync(enterFlag())) all[key] = { value: "insert", source: "helper" };
    else if (key === "ui" && process.platform === "darwin" && existsSync(earlierApp())) all[key] = { value: "ide", source: "earlier" };
    else all[key] = { value: fallback(key), source: "default" };
  }
  const theme = process.env.FIGXIT_THEME;
  if (theme && valid("theme", theme)) all.theme = { value: theme, source: "env" };
  return all;
}

function chosenKeys(all: Record<Key, Setting>): Partial<Record<Action, string>> {
  return Object.fromEntries(ACTIONS.filter((action) => all[`keys-${action}`].source !== "default").map((action) => [action, all[`keys-${action}`].value]));
}

export function keys(all = settings()): KeyTable {
  return keyTable(chosenKeys(all));
}

export function sourceText(setting: Setting): string {
  if (setting.source === "user") return tilde(userConfig());
  if (setting.source === "system") return systemConfig();
  if (setting.source === "helper") return "Figxit Settings";
  if (setting.source === "env") return "environment";
  if (setting.source === "earlier") return "old Figxit app";
  return "default";
}

function shownValue(key: Key, value: string): string {
  return key === "ui" && value === "ide" ? "ide (IDE-style)" : value;
}

export function setSetting(key: Key, given: string): string | null {
  const value = key === "ui" ? uiName(given) : given;
  if (!valid(key, value)) {
    if (key === "rows") return "rows must be auto or a number from 1 to 50";
    if (key === "history-ignore") return "history-ignore must be patterns separated by commas, without #";
    if (key.startsWith("keys-")) return keyProblem(key.slice(5) as Action);
    if (key === "files-first" || key === "folders-first") return `${key} must be command names separated by commas`;
    const values = SETTINGS[key].values;
    return `${key} must be ${values.slice(0, -1).join(", ")} or ${values.at(-1)}`;
  }
  if (key.startsWith("keys-")) {
    const problem = clash(key.slice(5) as Action, value, chosenKeys(settings()));
    if (problem) return problem;
  }
  const path = userConfig();
  let lines: string[] = [];
  try {
    lines = readFileSync(path, "utf8").split("\n");
    if (lines.at(-1) === "") lines.pop();
  } catch {}
  const at = lines.findLastIndex((line) => new RegExp(`^\\s*${key}\\s*=`).test(line));
  if (at >= 0) lines[at] = `${key} = ${value}`;
  else lines.push(`${key} = ${value}`);
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, lines.join("\n") + "\n");
    if (key === "enter") rmSync(enterFlag(), { force: true });
    return null;
  } catch (error) {
    return `can't write ${path}: ${(error as Error).message}`;
  }
}

export function unsetSetting(key: Key): string | null {
  const path = userConfig();
  try {
    const lines = readFileSync(path, "utf8").split("\n");
    const kept = lines.filter((line) => !new RegExp(`^\\s*${key}\\s*=`).test(line));
    if (kept.length !== lines.length) writeFileSync(path, kept.join("\n"));
    return null;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : `can't write ${path}: ${(error as Error).message}`;
  }
}

export function configCommand(args: string[], nerdFont = () => nerdAvailable(shellTerminals(), overSsh())): number {
  const [action, key, value] = args;
  const all = settings();
  if (action === undefined || action === "list") {
    const lines = (Object.keys(SETTINGS) as Key[]).map((name): [string, string, string] => [name, shownValue(name, all[name].value) || "none", sourceText(all[name])]);
    if (process.stdout.isTTY) say.groupedTable(lines, GROUPS);
    else say.table(lines);
    for (const path of [systemConfig(), userConfig()]) {
      let text = "";
      try {
        text = readFileSync(path, "utf8");
      } catch {}
      for (const problem of invalidLines(text)) say.fail("figxit config", `${tilde(path)}: ${problem}`);
    }
    return 0;
  }
  if ((action === "get" || action === "set") && (key === undefined || !isKey(key))) {
    const keys = Object.keys(SETTINGS).join(", ");
    say.fail("figxit config", key === undefined ? `missing key. Keys: ${keys}` : `unknown key ${key}. Keys: ${keys}`);
    return 2;
  }
  if (action === "get") {
    console.log(all[key as Key].value);
    return 0;
  }
  if (action === "set" && value !== undefined) {
    const error = setSetting(key as Key, value);
    if (error) say.fail("figxit config", error);
    else if (key === "icons" && value === "nerd" && !nerdFont()) say.problem(...fontHint());
    else if (key!.startsWith("keys-")) say.done("New shells use these keys");
    return error ? (valid(key as Key, value) && !key!.startsWith("keys-") ? 1 : 2) : 0;
  }
  const usage = "Usage:  figxit config [list | get <key> | set <key> <value>]";
  if (action === "--help" || action === "-h") {
    console.log(usage);
    return 0;
  }
  console.error(usage);
  return 2;
}
