import * as say from "../say";
import { settings } from "../config";
import { HISTORY_DB, tilde } from "../paths";
import { importAll, type Imported } from "./import";
import { ignoreList, matcher } from "./secrets";
import { browse, groupText, headings, ignorePattern, matching, runsText } from "./browse";
import { Store, type Group } from "./store";
import { nerdAvailable, overSsh, shellTerminals } from "../fonts";
import { terminal } from "../prompt";
import { confirm } from "../steps";

const USAGE = `Usage:  figxit history [list [n] | search <text> | forget <pattern> | ignore <pattern> | import | stats | clear [--yes]]`;

function show(groups: Group[]) {
  if (groups.length === 0) return console.log("No commands");
  const width = process.stdout.columns || 120;
  say.note(headings(width));
  for (const group of groups) console.log(groupText(group, width).trimEnd());
}

async function open(store: Store): Promise<number> {
  const { io, restore } = await terminal();
  try {
    return await browse(io, store, process.cwd(), !process.env.NO_COLOR, () => nerdAvailable(shellTerminals(), overSsh()));
  } finally {
    restore();
  }
}

function commands(count: number): string {
  return `${count.toLocaleString("en-US")} command${count === 1 ? "" : "s"}`;
}

function megabytes(bytes: number): string {
  return `${(bytes / 1e6).toFixed(1)} MB`;
}

function importedText(found: Imported[]): string {
  if (found.length === 0) return "No shell or atuin history found";
  const added = found.reduce((sum, item) => sum + item.added, 0);
  return `Imported ${added.toLocaleString("en-US")} commands from ${found.map((item) => tilde(item.source)).join(", ")}`;
}

export function importOnce(path = HISTORY_DB): string | null {
  const store = new Store(path);
  try {
    if (store.meta("imported") !== null || store.count() > 0) return null;
    const found = importAll(store, ignoreList(settings()["history-ignore"].value));
    return found.length ? importedText(found) : null;
  } finally {
    store.close();
  }
}

export function storeCount(path = HISTORY_DB): number {
  const store = new Store(path);
  try {
    return store.count();
  } finally {
    store.close();
  }
}

export function storeSummary(path = HISTORY_DB): string {
  const store = new Store(path);
  try {
    const recording = settings().history.value === "on" ? "" : " · recording off";
    return `${store.count().toLocaleString("en-US")} commands · ${megabytes(store.bytes())}${recording}`;
  } finally {
    store.close();
  }
}

export async function historyCommand(args: string[], path = HISTORY_DB): Promise<number> {
  const [action = process.stdin.isTTY && process.stdout.isTTY ? "browse" : "list", ...rest] = args;
  if (action === "--help" || action === "-h") {
    console.log(USAGE);
    return 0;
  }
  const known = ["browse", "list", "search", "forget", "ignore", "import", "stats", "clear"];
  if (!known.includes(action)) {
    say.fail("figxit history", `unknown action ${action}`, "figxit history --help");
    return 2;
  }
  const text = rest.filter((arg) => arg !== "--yes").join(" ");
  if (["search", "forget", "ignore"].includes(action) && text.trim() === "") {
    say.fail(`figxit history ${action}`, action === "search" ? "missing text to look for" : "missing pattern", action === "search" ? "figxit history search <text>" : `figxit history ${action} 'vault *'`);
    return 2;
  }
  if (action === "list" && rest.length > 0 && !/^\d+$/.test(rest[0]!)) {
    say.fail("figxit history list", `${rest[0]} is not a number`, "figxit history list 50");
    return 2;
  }
  let store: Store;
  try {
    store = new Store(path);
  } catch (error) {
    say.fail("figxit history", `can't open ${tilde(path)}: ${(error as Error).message}`);
    return 1;
  }
  try {
    switch (action) {
      case "browse":
        return await open(store);
      case "list":
        show(store.groups().slice(0, Number(rest[0] ?? 20)));
        return 0;
      case "search":
        show(matching(store.groups(), text).slice(0, 50));
        return 0;
      case "forget": {
        const count = store.forget(matcher(text));
        say.done(`Forgot ${commands(count)}`);
        return 0;
      }
      case "ignore": {
        const { error, deleted } = ignorePattern(store, text.trim());
        if (error) {
          say.fail("figxit history ignore", error);
          return 1;
        }
        say.done(`Never records ${text.trim()} · deleted ${runsText(deleted)}`);
        return 0;
      }
      case "import":
        const found = importAll(store, ignoreList(settings()["history-ignore"].value));
        if (found.length) say.done(importedText(found));
        else console.log(importedText(found));
        return 0;
      case "stats": {
        say.rows([
          { state: "ok", name: "stored", value: `${store.count().toLocaleString("en-US")} commands · ${megabytes(store.bytes())} · ${tilde(path)}` },
          settings().history.value === "on" ? { state: "ok", name: "recording", value: "on" } : { state: "off", name: "recording", value: "off", fix: "figxit config set history on" },
        ]);
        console.log("\nTop commands");
        for (const { name, count } of store.top("command", 10)) console.log(`  ${String(count).padStart(6)}  ${name}`);
        console.log("\nTop folders");
        for (const { name, count } of store.top("cwd", 5)) console.log(`  ${String(count).padStart(6)}  ${tilde(name)}`);
        return 0;
      }
      case "clear": {
        const count = store.count();
        if (!rest.includes("--yes")) {
          if (!process.stdin.isTTY) {
            say.fail("figxit history clear", "input is not a terminal", "figxit history clear --yes");
            return 2;
          }
          if (!(await confirm(`Delete all ${count.toLocaleString("en-US")} stored commands?`, { label: "Delete", danger: true }, "Keep"))) {
            console.log("Nothing deleted");
            return 1;
          }
        }
        store.clear();
        say.done(`Deleted ${commands(count)}`);
        return 0;
      }
    }
    return 2;
  } finally {
    store.close();
  }
}
