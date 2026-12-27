import { accessSync, closeSync, constants, existsSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import * as say from "./say";
import { keys } from "./config";
import { shellKeys } from "./keys";
import { installRoot, linkedRoot, ownRoot } from "./paths";

export const SHELLS: Record<string, { file: string; lines: string[]; setup: string; reload: string }> = {
  zsh: {
    file: "shell/zsh/figxit.zsh",
    lines: ['source "$FIGXIT_ROOT/share/shell/zsh/figxit.zsh"'],
    setup: 'eval "$(figxit init zsh)"',
    reload: "exec zsh",
  },
  bash: {
    file: "shell/bash/figxit.bash",
    lines: ['source "$FIGXIT_ROOT/share/shell/bash/figxit.bash"'],
    setup: 'eval "$(figxit init bash)"',
    reload: "exec bash",
  },
  fish: {
    file: "shell/fish/figxit.fish",
    lines: ['source "$FIGXIT_ROOT/share/shell/fish/figxit.fish"'],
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

export function setupFile(name: string): string {
  if (name !== "bash" || process.platform !== "darwin") return join(rcDir(name), RC[name]![0]!);
  const logins = [".bash_profile", ".bash_login", ".profile"].map((rc) => join(homedir(), rc));
  const login = logins.find((file) => existsSync(file));
  if (!login) return logins[0]!;
  try {
    if (readFileSync(login, "utf8").includes(".bashrc")) return join(homedir(), ".bashrc");
  } catch {}
  return login;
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

export function setupsIn(name: string): { file: string; command: string }[] {
  const found: { file: string; command: string }[] = [];
  for (const rc of RC[name]!) {
    const file = join(rcDir(name), rc);
    try {
      const command = setupCommand(readFileSync(file, "utf8"), name);
      if (command !== null) found.push({ file, command });
    } catch {}
  }
  return found;
}

export function setupIn(name: string): { file: string; command: string } | null {
  return setupsIn(name)[0] ?? null;
}

export function shellQuote(value: string, shell?: string): string {
  return shell === "fish" ? `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'` : `'${value.replaceAll("'", "'\\''")}'`;
}

export function commandPath(command: string): string {
  return command.replace(/^\$HOME(?=\/)/, () => homedir());
}

export const MINIMUM: Record<string, number> = { bash: 5, fish: 4 };

function loginPath(): string {
  try {
    return userInfo().shell || process.env.SHELL || "/bin/zsh";
  } catch {
    return process.env.SHELL ?? "/bin/zsh";
  }
}

export function loginShell(): string {
  const name = loginPath().split("/").pop() ?? "";
  return Object.hasOwn(SHELLS, name) ? name : "zsh";
}

export function runnable(path: string): boolean {
  return path.endsWith(".ts") ? existsSync(path) : isExecutable(path);
}

export function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function shellVersion(path: string): string {
  try {
    return /\d+\.\d+(\.\d+)?/.exec(Bun.spawnSync([path, "--version"], { stderr: "ignore" }).stdout.toString())?.[0] ?? "";
  } catch {
    return "";
  }
}

export function findShell(name: string): { path: string; version: string; old: boolean; newer?: string } | null {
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

export function init(shell: string | undefined): number {
  const entry = shell && Object.hasOwn(SHELLS, shell) ? SHELLS[shell] : undefined;
  if (!entry) {
    say.fail("figxit init", `${shell ? "unknown" : "missing"} shell, use zsh, bash or fish`, "figxit init zsh");
    return 2;
  }
  const tree = join(import.meta.dir, "../..", entry.file);
  const ownDist = join(import.meta.dir, "../../dist/figxit");
  const pinned = process.env.FIGXIT_ROOT && process.env.FIGXIT_ROOT.replace(/\/+$/, "") !== ownDist;
  if (!ownRoot() && !pinned && !Bun.main.startsWith("/$bunfs/") && existsSync(tree)) {
    console.log(shell === "fish" ? "set -e FIGXIT_ROOT" : "unset FIGXIT_ROOT");
    console.log(shellKeys(shell as "zsh" | "bash" | "fish", keys()));
    console.log(`source ${shellQuote(tree, shell)}`);
    return 0;
  }
  const root = ownRoot() ?? installRoot();
  if (!root || !existsSync(join(root, "share", entry.file))) {
    say.fail("figxit init", "shell files not found", "figxit update");
    return 1;
  }
  const link = linkedRoot(root);
  const stable = shellQuote(link && existsSync(link) ? link : root, shell);
  console.log(shell === "fish" ? `set -gx FIGXIT_ROOT ${stable}` : `export FIGXIT_ROOT=${stable}`);
  console.log(shellKeys(shell as "zsh" | "bash" | "fish", keys()));
  for (const line of entry.lines) console.log(line);
  return 0;
}
