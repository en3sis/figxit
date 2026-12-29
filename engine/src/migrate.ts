import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import * as say from "./say";
import { adoptEarlier } from "./config";
import { restart } from "./lifecycle";
import { oldBundle, selfPath, tilde } from "./paths";
import { figxitCommand, initLine, apply } from "./setup";
import { setupsIn, SHELLS } from "./shells";
import { install } from "./update";

const OLD_ENGINE = /\.app\/Contents\/MacOS\/figxit-engine$/;
const BUNDLE_ID = "dev.figxit.helper";

export function oldApps(home = homedir(), listed = process.env.FIGXIT_OLD_APPS): string[] {
  return listed ? listed.split(":").filter(Boolean) : ["/Applications/Figxit.app", join(home, "Applications/Figxit.app")];
}

function onPath(): string | null {
  const found = Bun.which("figxit");
  if (!found) return null;
  try {
    return realpathSync(found) === selfPath() ? found : null;
  } catch {
    return null;
  }
}

export function moveShellLines(command = figxitCommand(onPath())): string[] {
  const moved: string[] = [];
  for (const name of Object.keys(SHELLS)) {
    for (const found of setupsIn(name)) {
      const bare = initLine(name, ["figxit"]);
      const from = OLD_ENGINE.test(found.command) ? found.command : readFileSync(found.file, "utf8").split("\n").includes(bare) ? bare : null;
      if (!from) continue;
      const problem = apply({ action: "fix", file: found.file, text: initLine(name, command), shell: name, from });
      if (problem) say.fail("figxit migrate", problem);
      else moved.push(found.file);
    }
  }
  return moved;
}

function bundleId(app: string): string | null {
  const read = Bun.spawnSync(["defaults", "read", join(app, "Contents/Info"), "CFBundleIdentifier"], { stdout: "pipe", stderr: "ignore" });
  return read.exitCode === 0 ? read.stdout.toString().trim() : null;
}

function trash(path: string, home = homedir()): string {
  const bin = join(home, ".Trash");
  mkdirSync(bin, { recursive: true });
  let target = join(bin, basename(path));
  for (let count = 2; existsSync(target); count++) target = join(bin, `${basename(path, ".app")} ${count}.app`);
  renameSync(path, target);
  return target;
}

export function removeOldApps(apps = oldApps(), self = selfPath()): string[] {
  if (process.platform !== "darwin") return [];
  const removed: string[] = [];
  for (const app of apps) {
    if (!existsSync(app) || self.startsWith(`${app}/`) || bundleId(app) !== BUNDLE_ID) continue;
    try {
      trash(app);
      removed.push(app);
    } catch (error) {
      say.fail("figxit migrate", `can't move ${tilde(app)} to the Trash: ${(error as Error).message}`);
    }
  }
  return removed;
}

export function installedEngine(home = homedir()): string {
  return join(process.env.FIGXIT_PREFIX ?? join(home, ".local/lib/figxit"), "bin/figxit-engine");
}

export function payload(bundle = oldBundle()): string | null {
  const from = bundle ? join(bundle, "Contents/Resources/figxit") : null;
  return from && existsSync(join(from, "bin/figxit-engine")) ? from : null;
}

export function handOff(args: string[], from = payload(), engine = installedEngine()): void {
  if (!from || process.env.FIGXIT_HANDED_OFF) return;
  const env = { ...process.env, FIGXIT_HANDED_OFF: "1" };
  if (!existsSync(engine)) {
    Bun.spawnSync(["bash", join(from, "share/install.sh"), "--from", from], { stdio: ["ignore", 2, 2], env: { ...env, FIGXIT_UPDATING: "1" } });
  }
  if (!existsSync(engine)) {
    say.fail("figxit", `could not install Figxit into ${tilde(engine)}`);
    process.exit(1);
  }
  process.exit(Bun.spawnSync([engine, ...args], { stdio: ["inherit", "inherit", "inherit"], env }).exitCode ?? 1);
}

export async function askReplace(apps = oldApps()): Promise<number> {
  const app = apps.find((path) => existsSync(path) && bundleId(path) === BUNDLE_ID);
  if (process.platform !== "darwin" || !app) return 0;
  if (!process.stdin.isTTY) {
    say.fail("figxit", `${tilde(app)} is still there. Run the install in a terminal, so it can ask before it replaces the app.`);
    return 1;
  }
  const read = Bun.spawnSync(["defaults", "read", join(app, "Contents/Info"), "CFBundleShortVersionString"], { stdout: "pipe", stderr: "ignore" });
  const number = read.exitCode === 0 ? ` ${read.stdout.toString().trim()}` : "";
  const { confirm, drawn } = await import("./steps");
  if (!drawn()) return (await confirm(`Replace Figxit.app${number}? It moves to the Trash and your settings stay.`, { label: "Replace" }, "Cancel")) ? 0 : 1;
  console.log(`\n  \x1b[1mReplace Figxit.app${number}?\x1b[0m`);
  say.note("  Moves the app to the Trash and keeps your settings");
  console.log("");
  return (await confirm("", { label: "Replace" }, "Cancel", "cancel", 0)) ? 0 : 1;
}

export async function leaveOldApp(kind = install()): Promise<void> {
  if (process.platform !== "darwin" || kind !== "brew" || !oldApps().some((app) => existsSync(app))) return;
  const problem = await restart();
  if (problem) say.fail("figxit setup", problem);
  else migrate();
}

export function migrate(): number {
  adoptEarlier();
  for (const file of moveShellLines()) say.done(`Updated the figxit line in ${tilde(file)}`);
  for (const app of removeOldApps()) say.done(`Moved ${tilde(app)} to the Trash`);
  return 0;
}
