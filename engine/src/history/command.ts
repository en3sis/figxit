import { settings } from "../config";
import { HISTORY_DB, tilde } from "../paths";
import { importAll, type Imported } from "./import";
import { ignoreList, matcher } from "./secrets";
import { Store, type Row } from "./store";

const USAGE = "Usage: figxit history list [n] | search <text> | forget <pattern> | import | stats | clear [--yes]";

function when(ts: number): string {
  const date = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function show(rows: Row[]) {
  for (const row of rows) console.log(`${when(row.ts)}  ${String(row.exit === -1 ? "" : row.exit).padStart(3)}  ${row.command.replaceAll("\n", " ⏎ ")}`);
}

function commands(count: number): string {
  return `${count.toLocaleString("en-US")} command${count === 1 ? "" : "s"}`;
}

function megabytes(bytes: number): string {
  return `${(bytes / 1e6).toFixed(1)} MB`;
}

export function importedText(found: Imported[]): string {
  if (found.length === 0) return "Found no atuin database and no shell history files to import";
  const added = found.reduce((sum, item) => sum + item.added, 0);
  return `Imported ${added.toLocaleString("en-US")} commands from ${found.map((item) => tilde(item.source)).join(", ")}`;
}

export function importOnce(path = HISTORY_DB): string | null {
  const store = new Store(path);
  try {
    if (store.meta("imported") !== null || store.count() > 0) return null;
    return importedText(importAll(store, ignoreList(settings()["history-ignore"].value)));
  } finally {
    store.close();
  }
}

export function storeSummary(path = HISTORY_DB): string {
  const store = new Store(path);
  try {
    const recording = settings().history.value === "on" ? "" : ", recording is off";
    return `${store.count().toLocaleString("en-US")} commands in ${tilde(path)}, ${megabytes(store.bytes())}${recording}`;
  } finally {
    store.close();
  }
}

export function historyCommand(args: string[], path = HISTORY_DB): number {
  const [action = "list", ...rest] = args;
  const known = ["list", "search", "forget", "import", "stats", "clear"];
  if (!known.includes(action)) {
    console.error(`figxit history: unknown action '${action}'\n${USAGE}`);
    return 2;
  }
  const text = rest.filter((arg) => arg !== "--yes").join(" ");
  if ((action === "search" || action === "forget") && text.trim() === "") {
    console.error(`figxit history ${action}: give ${action === "search" ? "the text to look for" : "a pattern, like 'vault *'"}\n${USAGE}`);
    return 2;
  }
  if (action === "list" && rest.length > 0 && !/^\d+$/.test(rest[0]!)) {
    console.error(`figxit history list: give a number of commands, like 50\n${USAGE}`);
    return 2;
  }
  let store: Store;
  try {
    store = new Store(path);
  } catch (error) {
    console.error(`figxit history: can't open ${tilde(path)}: ${(error as Error).message}`);
    return 1;
  }
  try {
    switch (action) {
      case "list":
        show(store.newest(Number(rest[0] ?? 20)));
        return 0;
      case "search":
        show(store.search(text, 50));
        return 0;
      case "forget": {
        const count = store.forget(matcher(text));
        console.log(`Forgot ${commands(count)}.`);
        return 0;
      }
      case "import":
        console.log(importedText(importAll(store, ignoreList(settings()["history-ignore"].value))));
        return 0;
      case "stats": {
        const recording = settings().history.value === "on" ? "on" : "off, run figxit config set history on to record";
        console.log(`${store.count().toLocaleString("en-US")} commands in ${tilde(path)}, ${megabytes(store.bytes())}`);
        console.log(`Recording: ${recording}`);
        console.log("\nMost used commands:");
        for (const { name, count } of store.top("command", 10)) console.log(`  ${String(count).padStart(6)}  ${name}`);
        console.log("\nMost used folders:");
        for (const { name, count } of store.top("cwd", 5)) console.log(`  ${String(count).padStart(6)}  ${tilde(name)}`);
        return 0;
      }
      case "clear": {
        const count = store.count();
        if (!rest.includes("--yes")) {
          if (!process.stdin.isTTY) {
            console.error("figxit history clear: input is not a terminal, so pass --yes");
            return 2;
          }
          if (!/^y(es)?$/i.test((prompt(`Delete all ${count.toLocaleString("en-US")} stored commands? [y/N]`) ?? "").trim())) {
            console.log("Nothing was deleted.");
            return 1;
          }
        }
        store.clear();
        console.log(`Deleted ${commands(count)}.`);
        return 0;
      }
    }
    return 2;
  } finally {
    store.close();
  }
}
