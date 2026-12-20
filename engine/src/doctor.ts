import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { settings, sourceText } from "./config";
import { fontHint, nerdAvailable, overSsh, shellTerminals } from "./fonts";
import { sessionUi } from "./lifecycle";
import { basicTerminal, iconSet } from "./ui";
import { storeSummary } from "./history/command";
import { appPath, ENGINE_ERROR, ENGINE_SOCK, fileProblem, HELPER_SOCK, HISTORY_DB, LAST_ENGINE_ERROR, SOCKET_PATH_MAX, specsDir, tilde, userAliasesFile, userSpecsDir } from "./paths";
import { findShell, isExecutable, loginShell, MINIMUM, setupHint, setupIn, SHELLS, shellVersion } from "./shells";
import { reachable, request } from "./socket";
import { readState, updateDetail } from "./update";

function accessDetail(allowed: boolean, splitSeen: boolean): string {
  if (process.platform !== "darwin") {
    return allowed
      ? 'AT-SPI is on, the popup works in editor terminals that show their text area to it (VS Code: "force-renderer-accessibility": true in ~/.vscode/argv.json)'
      : "AT-SPI is off, the popup stays hidden in editor terminals, optional";
  }
  if (allowed) return "allowed, the popup works in split panes (Cmd+D), and in VS Code and Cursor with figxit config set editor-terminals on";
  const hidden = "not allowed, the popup stays hidden in split panes (Cmd+D) and editor terminals. Run figxit access";
  return splitSeen ? hidden : `${hidden}, optional`;
}

function shellRows(short: boolean): [boolean | null, string, string][] {
  const rows: [boolean | null, string, string][] = [];
  for (const name of Object.keys(SHELLS)) {
    const shell = findShell(name);
    if (!shell) continue;
    const place = shell.version ? `${shell.version} at ${shell.path}` : shell.path;
    if (shell.old) {
      const fix = shell.newer ? `switch to ${shellVersion(shell.newer)} at ${shell.newer} with chsh -s ${shell.newer}` : `${name} ${MINIMUM[name]} or later is needed`;
      rows.push([loginShell() === name ? null : false, name, `${place}, too old, ${fix}`]);
      continue;
    }
    const found = setupIn(name);
    const file = found ? tilde(found.file) : undefined;
    if (found && found.command.startsWith("/") && !isExecutable(found.command)) {
      rows.push([null, name, `${place}, ${file} points to a missing Figxit at ${found.command}`]);
      continue;
    }
    rows.push([found !== null, name, found ? `${place}, ${short ? "loaded from" : "set up in"} ${file}` : short ? place : `${place}, not set up, ${setupHint(name)}`]);
  }
  return rows;
}

function userFileRows(): [boolean, string, string][] {
  const rows: [boolean, string, string][] = [];
  const dir = userSpecsDir();
  let files: string[] = [];
  try {
    files = readdirSync(dir, { recursive: true }).map(String).filter((name) => name.endsWith(".js")).sort().slice(0, 500);
  } catch {}
  if (files.length > 0) {
    const skipped = files.flatMap((name) => {
      const problem = fileProblem(join(dir, name));
      return problem ? [`${name} skipped: ${problem}`] : [];
    });
    const more = skipped.length > 1 ? `, and ${skipped.length - 1} more` : "";
    rows.push(skipped[0] ? [false, "user specs", skipped[0] + more] : [true, "user specs", `${files.length} in ${tilde(dir)}`]);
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

function engineErrorRows(): [boolean, string, string][] {
  try {
    return [[false, "engine error", `${firstLine(ENGINE_ERROR)}, details in ${tilde(ENGINE_ERROR)}`]];
  } catch {}
  try {
    const at = statSync(LAST_ENGINE_ERROR).mtime;
    const day = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
    const time = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
    return [[false, "last error", `${day} ${time}, ${firstLine(LAST_ENGINE_ERROR)}, details in ${tilde(LAST_ENGINE_ERROR)}`]];
  } catch {
    return [];
  }
}

function stateRows(): [boolean, string, string][] {
  const dir = dirname(ENGINE_SOCK);
  let found = dir;
  while (!existsSync(found)) found = dirname(found);
  let writable = true;
  try {
    accessSync(found, constants.W_OK | constants.X_OK);
  } catch {
    writable = false;
  }
  const created = found === dir ? "" : ", created when Figxit starts";
  const problem = found === dir ? `${tilde(dir)} is not writable` : `${tilde(dir)} can't be created, ${tilde(found)} is not writable`;
  const longest = Math.max(Buffer.byteLength(ENGINE_SOCK), Buffer.byteLength(HELPER_SOCK));
  return [
    [writable, "state folder", writable ? tilde(dir) + created : problem],
    [longest <= SOCKET_PATH_MAX, "socket path", longest <= SOCKET_PATH_MAX ? `${longest} bytes, the limit is ${SOCKET_PATH_MAX}` : `${longest} bytes, over the limit of ${SOCKET_PATH_MAX}, so Figxit can't start. Set FIGXIT_SOCK and FIGXIT_HELPER_SOCK to shorter paths`],
  ];
}

const DESKTOPS: Record<string, string> = { gnome: "GNOME", kde: "KDE Plasma", hyprland: "Hyprland" };

function integrationRow(): [boolean, string, string] {
  if (process.env.FIGXIT_APP) return [true, "shell integration", "loaded"];
  const found = setupIn(loginShell());
  if (found) return [true, "shell integration", `set up in ${tilde(found.file)}, open a new terminal to load it`];
  return [false, "shell integration", `not loaded, ${setupHint(loginShell())}`];
}

export function iconsRow(found = nerdAvailable(shellTerminals(), overSsh()), setting = settings().icons, basic = basicTerminal(process.env.TERM ?? "")): [boolean, string, string] {
  const set = iconSet(setting.value, basic, () => found);
  const how = setting.value === "auto" ? "chosen from the terminal and fonts" : sourceText(setting);
  const font = found ? "a Nerd Font was found" : `no Nerd Font found. ${fontHint()}`;
  return [found || set !== "nerd", "icons", `${set}, ${how}, ${font}`];
}

export function engineRow(running: boolean, stopped: boolean): [boolean, string, string] {
  if (running) return [true, "engine", ENGINE_SOCK];
  if (stopped) return [false, "engine", "stopped by figxit stop, run figxit start"];
  return [true, "engine", "not running yet, it starts at the next prompt, or run figxit start"];
}

export async function doctor(fromApp: boolean, json: boolean): Promise<number> {
  const app = appPath();
  const specs = specsDir();
  let specCount = 0;
  if (specs) {
    try {
      specCount = (await import(join(specs, "index.js"))).default.length;
    } catch {}
  }
  let shells = 0;
  try {
    if (await reachable(ENGINE_SOCK)) shells = Number(readFileSync(join(dirname(ENGINE_SOCK), "shells"), "utf8")) || 0;
  } catch {}
  const login = SHELLS[loginShell()]!;
  const ui = sessionUi();
  const helperUp = await reachable(HELPER_SOCK);
  const checks: [boolean | null, string, string][] = [
    [app !== null, "app bundle", app ?? "not found"],
    [helperUp, "popup helper", helperUp || ui.ui === "popup" ? HELPER_SOCK : "not running, only IDE-style needs it"],
    engineRow(await reachable(ENGINE_SOCK), existsSync(join(dirname(ENGINE_SOCK), "stopped"))),
    ...engineErrorRows(),
    ...stateRows(),
    [specCount > 0, "completion specs", specs ? `${specCount} in ${specs}` : "not found"],
    ...userFileRows(),
    historyRow(),
    [shells > 0, "shells connected", shells > 0 ? String(shells) : `none, run ${login.reload} in each open terminal`],
  ];
  const shell: [boolean, string, string][] = [
    [true, "list", `${ui.ui === "inline" ? "inline, in the terminal" : "popup (IDE-style)"}: ${ui.reason}`],
    [true, "updates", updateDetail(settings().updates.value, readState(), Date.now())],
    ...(ui.ui === "popup" ? [[true, "popup position", process.env.TMUX ? "from tmux" : "from the terminal, which must report its cursor position"] as [boolean, string, string]] : []),
    integrationRow(),
    iconsRow(),
  ];
  const tmux = Bun.which("tmux", { PATH: `${process.env.PATH ?? ""}:/opt/homebrew/bin:/usr/local/bin` });
  const probe = fromApp ? null : (await request(HELPER_SOCK, { cmd: "probe" }, 300)).reply;
  const access = probe ? Boolean(probe.axTrusted) : null;
  if (typeof probe?.placeable === "boolean") {
    const gnome = probe.desktop === "gnome";
    const missing = gnome
      ? "the Figxit GNOME Shell extension is not loaded or is out of date. Log out and back in to load it"
      : "the popup needs KDE Plasma 6.6 or later, GNOME 50 or Hyprland on Wayland, so it does not show on this desktop";
    checks.push([probe.placeable, "desktop", probe.placeable ? (Object.hasOwn(DESKTOPS, String(probe.desktop)) ? DESKTOPS[String(probe.desktop)]! : "KDE Plasma") : missing]);
  }
  checks.push(...shellRows(json), [tmux !== null, "tmux", tmux ?? "optional"]);
  const splitSeen = existsSync(join(dirname(HELPER_SOCK), "split-pane"));
  if (access !== null) checks.push([access, "accessibility", accessDetail(access, splitSeen)]);
  if (!fromApp) checks.push(...shell);
  const shellsSeen = existsSync(join(dirname(ENGINE_SOCK), "shells"));
  const optional = new Set(["history", "last error", "tmux", "icons", ...(ui.ui === "inline" ? ["popup helper"] : []), ...(splitSeen ? [] : ["accessibility"]), ...(shellsSeen ? [] : ["shells connected"]), ...Object.keys(SHELLS)]);
  if (json) {
    console.log(JSON.stringify(checks.map(([ok, name, detail]) => ({ level: ok ? "ok" : ok !== null && optional.has(name) ? "off" : "bad", name, detail }))));
    return 0;
  }
  for (const [ok, name, detail] of checks) console.log(`${ok ? "ok  " : "--  "} ${name.padEnd(18)} ${detail}`);
  return checks.every(([ok, name]) => ok || (ok !== null && optional.has(name))) ? 0 : 1;
}

function historyRow(): [boolean, string, string] {
  if (!existsSync(HISTORY_DB)) return [false, "history", `${tilde(HISTORY_DB)} is made when the engine starts`];
  try {
    return [true, "history", storeSummary()];
  } catch (error) {
    return [false, "history", `can't read ${tilde(HISTORY_DB)}: ${(error as Error).message}`];
  }
}
