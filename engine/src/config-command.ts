import { readFileSync } from "node:fs";
import { invalidLines, isKey, SETTINGS, setSetting, settings, sourceText, systemConfig, userConfig, valid, type Key } from "./config";
import { fontHint, nerdAvailable, overSsh, shellTerminals } from "./fonts";
import { tilde } from "./paths";
import * as say from "./say";

const GROUPS: Record<string, Key[]> = {
  Look: ["ui", "look", "icons", "theme", "panel", "hints", "preview", "rows"],
  Keys: ["enter", "keys-next", "keys-previous", "keys-insert", "keys-run", "keys-close", "keys-update"],
  History: ["history", "history-ignore"],
  Files: ["files-first", "folders-first"],
  Updates: ["updates"],
  "IDE-style": ["popup-theme", "compact", "editor-terminals", "zed-terminals"],
};

function shownValue(key: Key, value: string): string {
  return key === "ui" && value === "ide" ? "ide (IDE-style)" : value;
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
