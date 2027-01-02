import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { settings } from "./config";
import { fontCommand, nerdAvailable, overSsh, shellTerminals } from "./fonts";
import { sessionUi } from "./lifecycle";
import { basicTerminal, iconSet } from "./ui";
import { storeSummary } from "./history/command";
import { ENGINE_ERROR, ENGINE_SOCK, fileProblem, HELPER_SOCK, HISTORY_DB, LAST_ENGINE_ERROR, SOCKET_PATH_MAX, installRoot, tilde, userAliasesFile, userSpecsDir } from "./paths";
import { findShell, loginShell, MINIMUM, runnable, setupIn, SHELLS, commandPath } from "./shells";
import { readUserFolder } from "./registry/folder";
import { specsFile, specsVersion } from "./registry/store";
import { specNames } from "./specs";
import { version } from "../package.json";
import { groupedRows, type State } from "./say";
import { reachable, request } from "./socket";
import { readState, updateDetail } from "./update";

const GROUPS = {
  Engine: ["engine", "engine error", "last error", "shells", "popup helper", "accessibility", "desktop"],
  "In use": ["list", "icons", "history", "updates"],
  Shells: ["this terminal", ...Object.keys(SHELLS), "tmux"],
  Install: ["install", "specs", "user specs", "user aliases", "state folder", "socket path"],
};

type Check = [boolean | null, string, string, string?];

function accessRow(allowed: boolean): Check {
  if (process.platform !== "darwin") return [allowed, "accessibility", allowed ? "AT-SPI on" : "AT-SPI off"];
  return allowed ? [true, "accessibility", "allowed"] : [false, "accessibility", "not allowed", "figxit access"];
}

function shellRows(): Check[] {
  const rows: Check[] = [];
  for (const name of Object.keys(SHELLS)) {
    const shell = findShell(name);
    if (!shell) continue;
    const version = shell.version || shell.path;
    if (shell.old) {
      rows.push([loginShell() === name ? null : false, name, `${version} · too old · needs ${MINIMUM[name]}`, shell.newer ? `chsh -s ${shell.newer}` : undefined]);
      continue;
    }
    const found = setupIn(name);
    const path = found && commandPath(found.command);
    if (found && path?.startsWith("/") && !runnable(path)) {
      rows.push([null, name, `${version} · ${tilde(found.file)} points to a missing ${path}`, "figxit config"]);
      continue;
    }
    rows.push(found ? [true, name, `${version} · ${tilde(found.file)}`] : [false, name, `${version} · not set up`, "figxit config"]);
  }
  return rows;
}

function folderProblem(dir: string): string | null {
  try {
    readUserFolder(dir);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

function userFileRows(): Check[] {
  const rows: Check[] = [];
  const dir = userSpecsDir();
  let files: string[] = [];
  try {
    files = readdirSync(dir, { recursive: true }).map(String).filter((name) => name.endsWith(".js") || basename(name) === "generated.json").sort().slice(0, 500);
  } catch {}
  if (files.length > 0) {
    const skipped = files.flatMap((name) => {
      const problem = name.endsWith(".js") ? fileProblem(join(dir, name)) : folderProblem(join(dir, dirname(name)));
      return problem ? [`${name.endsWith(".js") ? name : dirname(name)} skipped: ${problem}`] : [];
    });
    const more = skipped.length > 1 ? `, and ${skipped.length - 1} more` : "";
    rows.push(skipped[0] ? [false, "user specs", skipped[0] + more] : [true, "user specs", `${files.length} · ${tilde(dir)}`]);
  }
  const aliases = userAliasesFile();
  if (existsSync(aliases)) {
    const problem = fileProblem(aliases);
    rows.push(problem ? [false, "user aliases", `skipped: ${problem}`] : [true, "user aliases", tilde(aliases)]);
  }
  return rows;
}

function firstLine(path: string) {
  return readFileSync(path, "utf8").split("\n")[0]!.trim() || "stopped";
}

function engineErrorRows(): Check[] {
  try {
    return [[false, "engine error", `${firstLine(ENGINE_ERROR)} · ${tilde(ENGINE_ERROR)}`]];
  } catch {}
  try {
    const at = statSync(LAST_ENGINE_ERROR).mtime;
    const day = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
    const time = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
    return [[false, "last error", `${day} ${time} · ${firstLine(LAST_ENGINE_ERROR)} · ${tilde(LAST_ENGINE_ERROR)}`]];
  } catch {
    return [];
  }
}

function stateRows(): Check[] {
  const dir = dirname(ENGINE_SOCK);
  let found = dir;
  while (!existsSync(found)) found = dirname(found);
  let writable = true;
  try {
    accessSync(found, constants.W_OK | constants.X_OK);
  } catch {
    writable = false;
  }
  const longest = Math.max(Buffer.byteLength(ENGINE_SOCK), Buffer.byteLength(HELPER_SOCK));
  return [
    [writable, "state folder", writable ? tilde(dir) : `${tilde(found)} not writable`],
    [longest <= SOCKET_PATH_MAX, "socket path", longest <= SOCKET_PATH_MAX ? `${longest} of ${SOCKET_PATH_MAX} bytes` : `${longest} of ${SOCKET_PATH_MAX} bytes · set a shorter FIGXIT_SOCK`],
  ];
}

const DESKTOPS: Record<string, string> = { gnome: "GNOME", kde: "KDE Plasma", hyprland: "Hyprland" };

function integrationRow(): Check {
  if (process.env.FIGXIT_ROOT) return [true, "this terminal", "loaded"];
  const login = loginShell();
  if (setupIn(login)) return [true, "this terminal", "loads in a new terminal"];
  return [false, "this terminal", "not set up", "figxit config"];
}

export function iconsRow(found = nerdAvailable(shellTerminals(), overSsh()), setting = settings().icons, basic = basicTerminal(process.env.TERM ?? "")): Check {
  if (setting.value === "none") return [true, "icons", "none"];
  const set = iconSet(setting.value, basic, () => found);
  if (set === "nerd" && !found) return [false, "icons", "nerd · no Nerd Font found", fontCommand()];
  return [true, "icons", found ? set : `${set} · no Nerd Font found`];
}

function engineRow(running: boolean, stopped: boolean, shells: number): Check {
  if (running) return [true, "engine", `running · ${shells} shell${shells === 1 ? "" : "s"} · v${version}`];
  if (stopped) return [false, "engine", "stopped", "figxit start"];
  return [false, "engine", "not running", "figxit start"];
}

export async function doctor(fromApp: boolean, json: boolean, afterSetup = false): Promise<number> {
  const root = installRoot();
  const tools = specsFile() ? specNames().length : 0;
  const running = await reachable(ENGINE_SOCK);
  const stopped = existsSync(join(dirname(ENGINE_SOCK), "stopped"));
  let shells = 0;
  try {
    if (running) shells = Number(readFileSync(join(dirname(ENGINE_SOCK), "shells"), "utf8")) || 0;
  } catch {}
  const login = SHELLS[loginShell()]!;
  const ui = sessionUi();
  const helperUp = await reachable(HELPER_SOCK);
  const shellsSeen = existsSync(join(dirname(ENGINE_SOCK), "shells"));
  const checks: Check[] = [
    engineRow(running, stopped, shells),
    ...engineErrorRows(),
    ...(running && shells === 0 ? [(afterSetup ? [false, "shells", "none yet · open a new terminal"] : [false, "shells", "none connected", login.reload]) as Check] : []),
    [root !== null, "install", root ? tilde(root) : "not found", root ? undefined : "figxit update"],
    helperUp ? [true, "popup helper", "running"] : ui.ui === "ide" ? [false, "popup helper", "not running", "figxit start"] : [false, "popup helper", "off"],
    ...stateRows(),
    [tools > 0, "specs", tools ? [`${tools} tools`, specsVersion()].filter(Boolean).join(" · ") : "not found", tools ? undefined : "figxit update"],
    ...userFileRows(),
    historyRow(),
  ];
  const fallback = / but (.*)$/.exec(ui.reason)?.[1];
  const shell: Check[] = [
    [true, "list", `${ui.ui === "inline" ? "inline" : "IDE-style"}${fallback ? ` · ${fallback}` : ""}`],
    ((detail) => [true, "updates", detail, detail.includes(" is out") ? "figxit update" : undefined] as Check)(updateDetail(settings().updates.value, readState(), Date.now())),
    integrationRow(),
    iconsRow(),
  ];
  const tmux = Bun.which("tmux", { PATH: `${process.env.PATH ?? ""}:/opt/homebrew/bin:/usr/local/bin` });
  const probe = fromApp ? null : (await request(HELPER_SOCK, { cmd: "probe" }, 300)).reply;
  const access = probe ? Boolean(probe.axTrusted) : null;
  if (typeof probe?.placeable === "boolean") {
    const gnome = probe.desktop === "gnome";
    const desktop = Object.hasOwn(DESKTOPS, String(probe.desktop)) ? DESKTOPS[String(probe.desktop)]! : "KDE Plasma";
    checks.push(probe.placeable ? [true, "desktop", desktop] : gnome ? [false, "desktop", "GNOME · Figxit extension not loaded · log out and back in"] : [false, "desktop", "not supported · needs KDE Plasma 6.6, GNOME 50 or 51, or Hyprland"]);
  }
  checks.push(...shellRows(), tmux ? [true, "tmux", tilde(tmux)] : [false, "tmux", "not installed"]);
  const splitSeen = existsSync(join(dirname(HELPER_SOCK), "split-pane"));
  if (access !== null) checks.push(accessRow(access));
  if (!fromApp) checks.push(...shell);
  const optional = new Set([...(stopped ? [] : ["engine"]), "history", "last error", "tmux", "icons", ...(ui.ui === "inline" ? ["popup helper"] : []), ...(shellsSeen && !afterSetup ? [] : ["shells"]), ...(splitSeen ? [] : ["accessibility"]), ...Object.keys(SHELLS)]);
  const level = ([ok, name]: Check): State => (ok ? "ok" : ok === false && optional.has(name) ? "off" : "bad");
  if (json) {
    console.log(JSON.stringify(checks.map((check) => ({ level: level(check), name: check[1], detail: check[2], ...(check[3] ? { fix: check[3] } : {}) }))));
    return 0;
  }
  groupedRows(checks.map((check) => ({ state: level(check), name: check[1], value: check[2], fix: check[3] })), GROUPS);
  return checks.every((check) => level(check) !== "bad") ? 0 : 1;
}

function historyRow(): Check {
  if (!existsSync(HISTORY_DB)) return [false, "history", "empty"];
  try {
    return [true, "history", storeSummary()];
  } catch (error) {
    return [false, "history", `can't read ${tilde(HISTORY_DB)} · ${(error as Error).message}`];
  }
}

export async function geometryStatus(json: boolean): Promise<number> {
  const { reached, reply } = await request(HELPER_SOCK, { cmd: "geometry" }, 500);
  const fields = ["cols", "rows", "cellWidth", "cellHeight", "insetX", "insetY", "popupX", "popupY", "gap"] as const;
  if (!reply || !fields.every((key) => Number.isFinite(reply[key]))) {
    const error = !reached ? "Popup helper is not running. Start IDE-style with figxit config."
      : reply && !Object.keys(reply).length ? "No popup measured yet. Open an IDE-style list and try again."
      : "Popup geometry unavailable. Check figxit status and update the helper.";
    if (json) console.log(JSON.stringify({ error }));
    else console.error(`figxit status: ${error}`);
    return 1;
  }
  const label = (value: unknown) => typeof value === "string" && value ? value.replace(/[\x00-\x1f\x7f-\x9f]/g, "") : "unknown";
  const terminal = label(reply.terminal);
  const desktop = label(reply.desktop);
  const scale = Number.isFinite(reply.scale) ? reply.scale : null;
  const source = label(reply.source);
  const balance = label(reply.balance);
  if (json) {
    const measurements = Object.fromEntries(fields.map((key) => [key, reply[key]]));
    console.log(JSON.stringify({ terminal, desktop, scale, source, balance, ...measurements }));
    return 0;
  }
  const number = (key: typeof fields[number]) => Number((reply[key] as number).toFixed(2));
  const rows = [
    ["Terminal", terminal], ["Desktop", desktop], ["Scale", scale ?? "unknown"],
    ["Grid", `${number("cols")} × ${number("rows")}`],
    ["Cell", `${number("cellWidth")} × ${number("cellHeight")}`],
    ["Grid inset", `${number("insetX")}, ${number("insetY")}`],
    ["Balance", balance], ["Source", source === "ax" ? "focused pane" : source === "cg" ? "window" : source],
    ["Popup origin", `${number("popupX")}, ${number("popupY")}`], ["Cursor gap", number("gap")],
  ] as const;
  console.log("Last IDE-style popup (logical screen units)");
  for (const [name, value] of rows) console.log(`${name.padEnd(16)}${value}`);
  return 0;
}
