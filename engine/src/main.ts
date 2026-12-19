import { accessSync, closeSync, constants, existsSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { version } from "../package.json";
import { configCommand, settings } from "./config";
import { readState, updateDetail } from "./update";
import { launchApp } from "./launch";
import { chooseUi, envHints } from "./render";
import { appPath, atuinDb, atuinPaths, bundlePath, ENGINE_ERROR, ENGINE_SOCK, fileProblem, HELPER_SOCK, SOCKET_PATH_MAX, specsDir, tilde, userAliasesFile, userSpecsDir } from "./paths";

const HELP = `figxit ${version}

Usage:
  figxit init zsh    Print the lines that load figxit in zsh. Also: init bash, init fish
  figxit start       Start the engine, and the popup helper when ui = popup
  figxit open        Open the popup helper's Settings
  figxit stop        Stop the engine and the popup helper
  figxit setup       Set up your shells and pick how the list looks. Also: setup --shell zsh,bash --ui inline --yes
  figxit doctor      Check the installation
  figxit config      List the settings. Also: config get ui, config set ui popup
  figxit update      Install the latest version. Also: update --check
  figxit extras      List the extra completions you can download, like aws
  figxit extras add aws     Download one. Also: extras remove aws
  figxit --version   Print the version
`;

async function reachable(path: string): Promise<boolean> {
  try {
    const socket = await Bun.connect({ unix: path, socket: { data() {} } });
    socket.end();
    return true;
  } catch {
    return false;
  }
}

async function probeHelper(): Promise<Record<string, unknown> | null> {
  return new Promise((resolve) => {
    let reply = "";
    const timer = setTimeout(() => resolve(null), 300);
    Bun.connect({
      unix: HELPER_SOCK,
      socket: {
        open(socket) {
          socket.write('{"cmd":"probe"}\n');
        },
        data(socket, chunk) {
          reply += chunk.toString();
          let newline: number;
          while ((newline = reply.indexOf("\n")) >= 0) {
            const line = reply.slice(0, newline);
            reply = reply.slice(newline + 1);
            let probe: Record<string, unknown> | null = null;
            try {
              probe = JSON.parse(line);
            } catch {}
            if (probe?.event !== undefined) continue;
            clearTimeout(timer);
            socket.end();
            return resolve(probe);
          }
        },
      },
    }).catch(() => {
      clearTimeout(timer);
      resolve(null);
    });
  });
}

function accessDetail(allowed: boolean, splitSeen: boolean): string {
  if (process.platform !== "darwin") {
    return allowed
      ? 'AT-SPI is on, the popup works in editor terminals that show their text area to it (VS Code: "force-renderer-accessibility": true in ~/.vscode/argv.json)'
      : "AT-SPI is off, the popup stays hidden in editor terminals, optional";
  }
  if (allowed) return "allowed, the popup works in split panes (Cmd+D), and in VS Code and Cursor once their setting is on in Figxit Settings";
  const hidden = "not allowed, the popup stays hidden in split panes (Cmd+D) and editor terminals";
  return splitSeen ? `${hidden}. One was used: open Figxit Setup and click Allow… on Panes and editors` : `${hidden}, optional`;
}

const SHELLS: Record<string, { file: string; lines: string[]; setup: string; reload: string }> = {
  zsh: {
    file: "shell/zsh/figxit.zsh",
    lines: ['source "$FIGXIT_APP/Contents/Resources/shell/zsh/figxit.zsh"'],
    setup: 'eval "$(figxit init zsh)"',
    reload: "exec zsh",
  },
  bash: {
    file: "shell/bash/figxit.bash",
    lines: ['source "$FIGXIT_APP/Contents/Resources/shell/bash/figxit.bash"'],
    setup: 'eval "$(figxit init bash)"',
    reload: "exec bash",
  },
  fish: {
    file: "shell/fish/figxit.fish",
    lines: ['source "$FIGXIT_APP/Contents/Resources/shell/fish/figxit.fish"'],
    setup: "figxit init fish | source",
    reload: "exec fish",
  },
};

const RC: Record<string, string[]> = {
  zsh: [".zshrc"],
  bash: [".bashrc", ".bash_profile", ".bash_login", ".profile"],
  fish: ["conf.d/figxit.fish", "config.fish"],
};

let zdotdir: string | undefined;

function rcDir(name: string): string {
  if (name === "bash") return homedir();
  if (name === "fish") return join(process.env.XDG_CONFIG_HOME?.startsWith("/") ? process.env.XDG_CONFIG_HOME : join(homedir(), ".config"), "fish");
  if (zdotdir === undefined) {
    let dir = "";
    const work = mkdtempSync(join(tmpdir(), "figxit-zsh-"));
    try {
      const zsh = findShell("zsh")?.path;
      const out = openSync(join(work, "out"), "w");
      const result = zsh ? Bun.spawnSync([zsh, "-c", 'print -r -- "${ZDOTDIR:-$HOME}"'], { stdin: "ignore", stdout: out, stderr: "ignore", timeout: 2000, killSignal: "SIGKILL" }) : null;
      closeSync(out);
      if (result?.success) dir = readFileSync(join(work, "out"), "utf8").trim().split("\n").pop() ?? "";
    } catch {}
    rmSync(work, { recursive: true, force: true });
    zdotdir = dir.startsWith("/") ? dir : homedir();
  }
  return zdotdir;
}

function setupFile(name: string): string {
  if (name !== "bash" || process.platform !== "darwin") return join(rcDir(name), RC[name]![0]!);
  const logins = [".bash_profile", ".bash_login", ".profile"].map((rc) => join(homedir(), rc));
  const login = logins.find((file) => existsSync(file));
  if (!login) return logins[0]!;
  try {
    if (readFileSync(login, "utf8").includes(".bashrc")) return join(homedir(), ".bashrc");
  } catch {}
  return login;
}

function setupHint(name: string): string {
  return `add to ${tilde(setupFile(name))}: ${SHELLS[name]!.setup}`;
}

function unquoted(command: string, shell: string): string {
  if (command.startsWith('"')) return command.slice(1, -1);
  if (!command.startsWith("'")) return command;
  return shell === "fish" ? command.slice(1, -1).replace(/\\([\\'])/g, "$1") : command.slice(1, -1).replaceAll("'\\''", "'");
}

function setupCommand(text: string, shell: string): string | null {
  const single = shell === "fish" ? String.raw`'(?:[^'\\]|\\.)*'` : String.raw`'(?:[^']|'\\'')*'`;
  const pattern = new RegExp(String.raw`(${single}|"[^"]*"|[^\s'"()\`;|&]+)\s+init\s+${shell}\b`, "g");
  for (const line of text.split("\n")) {
    if (line.trimStart().startsWith("#")) continue;
    for (const match of line.matchAll(pattern)) {
      const command = unquoted(match[1]!, shell);
      if (["figxit", "figxit-engine"].includes(command.split("/").pop()!) || command.endsWith("/engine/src/main.ts")) return command;
    }
  }
  return null;
}

function setupIn(name: string): { file: string; command: string } | null {
  for (const rc of RC[name]!) {
    const file = join(rcDir(name), rc);
    try {
      const command = setupCommand(readFileSync(file, "utf8"), name);
      if (command !== null) return { file, command };
    } catch {}
  }
  return null;
}

function quoted(value: string, shell?: string): string {
  return shell === "fish" ? `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'` : `'${value.replaceAll("'", "'\\''")}'`;
}

const MINIMUM: Record<string, number> = { bash: 5, fish: 4 };

function loginPath(): string {
  try {
    return userInfo().shell || process.env.SHELL || "/bin/zsh";
  } catch {
    return process.env.SHELL ?? "/bin/zsh";
  }
}

function loginShell(): string {
  const name = loginPath().split("/").pop() ?? "";
  return Object.hasOwn(SHELLS, name) ? name : "zsh";
}

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function shellVersion(path: string): string {
  try {
    return /\d+\.\d+(\.\d+)?/.exec(Bun.spawnSync([path, "--version"], { stderr: "ignore" }).stdout.toString())?.[0] ?? "";
  } catch {
    return "";
  }
}

function findShell(name: string): { path: string; version: string; old: boolean; newer?: string } | null {
  const dirs = `${process.env.PATH ?? ""}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`.split(":").filter(Boolean);
  const login = loginShell() === name && loginPath().endsWith(`/${name}`) ? [loginPath()] : [];
  const seen = new Set<string>();
  const found = [...login, ...dirs.map((dir) => join(dir, name))].filter((path) => {
    if (!isExecutable(path)) return false;
    const real = realpathSync(path);
    return !seen.has(real) && Boolean(seen.add(real));
  });
  if (found.length === 0) return null;
  const meets = (path: string) => {
    const major = parseInt(shellVersion(path));
    return !MINIMUM[name] || Number.isNaN(major) || major >= MINIMUM[name]!;
  };
  const path = login.length && found[0] === login[0] ? found[0]! : (found.find(meets) ?? found[0]!);
  const old = !meets(path);
  return { path, version: shellVersion(path), old, newer: old ? found.find((other) => other !== path && meets(other)) : undefined };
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

function init(shell: string | undefined): number {
  const entry = shell && Object.hasOwn(SHELLS, shell) ? SHELLS[shell] : undefined;
  if (!entry) {
    console.error("figxit init: give one of zsh, bash, fish. For example: figxit init zsh");
    return 1;
  }
  const app = bundlePath() ?? appPath();
  if (!app || !existsSync(join(app, "Contents/Resources", entry.file))) {
    console.error("figxit init: Figxit.app with its shell files was not found. Run make build first.");
    return 1;
  }
  console.log(shell === "fish" ? `set -gx FIGXIT_APP ${quoted(app, shell)}` : `export FIGXIT_APP=${quoted(app, shell)}`);
  for (const line of entry.lines) console.log(line);
  return 0;
}

function sessionUi() {
  return chooseUi(envHints(), settings().ui);
}

async function startEngine(): Promise<number> {
  if (await reachable(ENGINE_SOCK)) {
    console.log("figxit is running");
    return 0;
  }
  rmSync(join(dirname(ENGINE_SOCK), "stopped"), { force: true });
  const self = Bun.main.startsWith("/$bunfs/") ? [process.execPath] : [process.execPath, Bun.main];
  Bun.spawn(Bun.which("setsid") ? ["setsid", "-f", ...self, "daemon"] : [...self, "daemon"], { stdin: "ignore", stdout: "ignore", stderr: "ignore", cwd: "/" }).unref();
  for (let attempt = 0; attempt < 50; attempt++) {
    await Bun.sleep(100);
    if (await reachable(ENGINE_SOCK)) {
      console.log("figxit started");
      return 0;
    }
  }
  console.error("figxit start: the engine did not start");
  return 1;
}

async function start(): Promise<number> {
  if (sessionUi().ui === "inline") return startEngine();
  if (await reachable(HELPER_SOCK)) {
    console.log("figxit is running");
    return 0;
  }
  const app = appPath();
  if (!app) {
    if (process.platform !== "darwin") return startEngine();
    console.error("figxit start: Figxit.app was not found");
    return 1;
  }
  await launchApp(app);
  for (let attempt = 0; attempt < 30; attempt++) {
    await Bun.sleep(100);
    if (await reachable(HELPER_SOCK)) {
      console.log("figxit started");
      return 0;
    }
  }
  if (process.platform !== "darwin") return startEngine();
  console.error("figxit start: the helper did not start");
  return 1;
}

async function tell(command: string): Promise<boolean> {
  try {
    const socket = await Bun.connect({ unix: HELPER_SOCK, socket: { data() {} } });
    socket.write(`${JSON.stringify({ cmd: command })}\n`);
    await Bun.sleep(100);
    socket.end();
    return true;
  } catch {
    return false;
  }
}

async function prepare(step: "helper" | "access"): Promise<string | null> {
  if (step === "access") return (await tell("access")) ? null : "the popup helper did not answer, so open Figxit and allow Accessibility there";
  if (await reachable(HELPER_SOCK)) return null;
  const app = appPath();
  if (!app) return "Figxit.app was not found, so the popup helper was not started";
  await launchApp(app);
  for (let attempt = 0; attempt < 50; attempt++) {
    await Bun.sleep(100);
    if (await reachable(HELPER_SOCK)) return null;
  }
  return "the popup helper did not start. Run figxit doctor to see why";
}

async function open(): Promise<number> {
  try {
    const socket = await Bun.connect({ unix: HELPER_SOCK, socket: { data() {} } });
    socket.write('{"cmd":"open"}\n');
    await Bun.sleep(100);
    socket.end();
    console.log("figxit is running, Settings is open");
    return 0;
  } catch {}
  const app = appPath();
  if (!app) {
    console.error("figxit open: Figxit.app was not found");
    return 1;
  }
  return launchApp(app, { background: false, args: ["--show-menu-bar"] });
}

async function quitHelper(): Promise<boolean | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 1000);
    Bun.connect({
      unix: HELPER_SOCK,
      socket: {
        open(socket) {
          socket.write('{"cmd":"quit"}\n');
        },
        data(socket) {
          clearTimeout(timer);
          socket.end();
          resolve(true);
        },
      },
    }).catch(() => {
      clearTimeout(timer);
      resolve(null);
    });
  });
}

async function gone(path: string): Promise<boolean> {
  for (let attempt = 0; attempt < 30; attempt++) {
    await Bun.sleep(100);
    if (!(await reachable(path))) return true;
  }
  return false;
}

function byHand(name: string): string {
  return process.platform === "darwin" ? `Quit ${name} in Activity Monitor.` : `Run pkill -f ${name} to quit it.`;
}

async function stop(): Promise<number> {
  const helper = await quitHelper();
  if (helper === false) {
    console.error(`figxit stop: the popup helper did not answer. ${byHand("figxit-helper")}`);
    return 1;
  }
  if (helper && !(await gone(HELPER_SOCK))) {
    console.error(`figxit stop: the popup helper is still running. ${byHand("figxit-helper")}`);
    return 1;
  }
  if (await reachable(ENGINE_SOCK)) {
    try {
      writeFileSync(join(dirname(HELPER_SOCK), "stopped"), "");
      const engine = await Bun.connect({ unix: ENGINE_SOCK, socket: { data() {} } });
      engine.write("T\n");
      engine.end();
    } catch {}
    if (!(await gone(ENGINE_SOCK))) {
      console.error(`figxit stop: the engine is still running. ${byHand("figxit-engine")}`);
      return 1;
    }
  } else if (helper === null) {
    console.log("figxit is not running");
    return 0;
  }
  console.log("figxit stopped");
  return 0;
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

function engineErrorRows(): [boolean, string, string][] {
  try {
    const reason = readFileSync(ENGINE_ERROR, "utf8").split("\n")[0]!.trim();
    return [[false, "engine error", `${reason || "stopped"}, details in ${tilde(ENGINE_ERROR)}`]];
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

async function doctor(fromApp: boolean, json: boolean): Promise<number> {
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
  const atuin = atuinDb();
  const looked = atuinPaths().map(tilde).join(", ");
  const checks: [boolean | null, string, string][] = [
    [app !== null, "app bundle", app ?? "not found"],
    [helperUp, "popup helper", helperUp || ui.ui === "popup" ? HELPER_SOCK : "not running, only the popup needs it"],
    [await reachable(ENGINE_SOCK), "engine", ENGINE_SOCK],
    ...engineErrorRows(),
    ...stateRows(),
    [specCount > 0, "completion specs", specs ? `${specCount} in ${specs}` : "not found"],
    ...userFileRows(),
    [atuin !== null, "atuin history", atuin ?? `not found in ${looked}, ranking is off`],
    [shells > 0, "shells connected", shells > 0 ? String(shells) : `none, run ${login.reload} in each open terminal`],
  ];
  const shell: [boolean, string, string][] = [
    [true, "list", `${ui.ui === "inline" ? "inline, in the terminal" : "popup"}: ${ui.reason}`],
    [true, "updates", updateDetail(settings().updates.value, readState(), Date.now())],
    ...(ui.ui === "popup" ? [[true, "popup position", process.env.TMUX ? "from tmux" : "from the terminal, which must report its cursor position"] as [boolean, string, string]] : []),
    [
      Boolean(process.env.FIGXIT_APP),
      "shell integration",
      process.env.FIGXIT_APP ? "loaded" : `not loaded, ${setupHint(loginShell())}`,
    ],
  ];
  const tmux = Bun.which("tmux", { PATH: `${process.env.PATH ?? ""}:/opt/homebrew/bin:/usr/local/bin` });
  const probe = fromApp ? null : await probeHelper();
  const access = probe ? Boolean(probe.axTrusted) : null;
  if (typeof probe?.placeable === "boolean") {
    const gnome = probe.desktop === "gnome";
    const missing = gnome
      ? "the Figxit GNOME Shell extension is not loaded or is out of date. Log out and back in to load it"
      : "the list needs KDE Plasma 6.6 or later or GNOME 50 on Wayland, so it does not show on this desktop";
    checks.push([probe.placeable, "desktop", probe.placeable ? (gnome ? "GNOME" : "KDE Plasma") : missing]);
  }
  checks.push(...shellRows(json), [tmux !== null, "tmux", tmux ?? "optional"]);
  const splitSeen = existsSync(join(dirname(HELPER_SOCK), "split-pane"));
  if (access !== null) checks.push([access, "accessibility", accessDetail(access, splitSeen)]);
  if (!fromApp) checks.push(...shell);
  const optional = new Set(["atuin history", "tmux", ...(ui.ui === "inline" ? ["popup helper"] : []), ...(splitSeen ? [] : ["accessibility"]), ...Object.keys(SHELLS)]);
  if (json) {
    console.log(JSON.stringify(checks.map(([ok, name, detail]) => ({ level: ok ? "ok" : ok !== null && optional.has(name) ? "off" : "bad", name, detail }))));
    return 0;
  }
  for (const [ok, name, detail] of checks) console.log(`${ok ? "ok  " : "--  "} ${name.padEnd(18)} ${detail}`);
  return checks.every(([ok, name]) => ok || (ok !== null && optional.has(name))) ? 0 : 1;
}

function megabytes(bytes: number): string {
  return `${(bytes / 1e6).toFixed(1)} MB`;
}

async function extrasCommand(args: string[]): Promise<number> {
  const { addExtra, extras, removeExtra } = await import("./extras");
  const [action, name] = args;
  if (action === "add" || action === "remove") {
    if (!name) {
      console.error(`Usage: figxit extras ${action} <name>`);
      return 1;
    }
    const error = action === "add" ? await addExtra(name) : removeExtra(name);
    if (error) console.error(`figxit: ${error}`);
    return error ? 1 : 0;
  }
  const list = extras();
  if (action === "--json") {
    const { brandIcon } = await import("./brands");
    const rows = list.map(({ name, title, state, bytes, size }) => ({ name, title, state, bytes, size, ...(brandIcon(name) ?? { icon: "sf:cloud.fill", tint: name === "az" ? "0078D4" : "FF9900" }) }));
    console.log(JSON.stringify(rows));
    return 0;
  }
  if (list.length === 0) {
    console.log("This version has no extras. All completions are included.");
    return 0;
  }
  for (const extra of list) {
    console.log(`${extra.name.padEnd(8)} ${extra.state.padEnd(10)} ${megabytes(extra.bytes)} download, ${megabytes(extra.size)} on disk  ${extra.title}`);
  }
  return 0;
}

const [command, argument] = process.argv.slice(2);
switch (command) {
  case "daemon":
    await (await import("./daemon")).daemon();
    break;
  case "bridge":
    await (await import("./bridge")).bridge(process.argv.slice(3));
    break;
  case "retype":
    process.exit((await import("./bridge")).retype(readFileSync(0)) ? 0 : 1);
  case "init":
    process.exit(init(argument));
  case "start":
    process.exit(await start());
  case "open":
    process.exit(await open());
  case "stop":
    process.exit(await stop());
  case "extras":
    process.exit(await extrasCommand(process.argv.slice(3)));
  case "update":
    process.exit(await (await import("./update")).update(process.argv.slice(3)));
  case "config":
    process.exit(configCommand(process.argv.slice(3)));
  case "setup":
    process.exit(
      await (await import("./setup")).setup(process.argv.slice(3), {
        names: Object.keys(SHELLS),
        findShell,
        setupFile,
        setupIn,
        loginShell,
        executable: isExecutable,
        which: (name: string) => Bun.which(name),
        initFails: (command: string[], shell: string) => {
          const result = Bun.spawnSync([...command, "init", shell], { stdin: "ignore", stdout: "ignore", stderr: "pipe" });
          return result.exitCode === 0 ? null : result.stderr.toString().trim() || `exit ${result.exitCode}`;
        },
        doctor: () => doctor(false, false),
        prepare,
      }),
    );
  case "doctor":
    process.exit(await doctor(process.argv.includes("--app"), process.argv.includes("--json")));
  case "--version":
  case "-v":
  case "version":
    console.log(version);
    process.exit(0);
  default:
    console.log(HELP);
    process.exit(command === undefined || command === "help" || command === "--help" ? 0 : 1);
}
