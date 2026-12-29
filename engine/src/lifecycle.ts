import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { version } from "../package.json";
import { dirname, join } from "node:path";
import * as say from "./say";
import { settings } from "./config";
import { launchHelper } from "./popup/launch";
import { ENGINE_SOCK, HELPER_SOCK, helperPath, installRoot, selfCommand } from "./paths";
import { isExecutable } from "./shells";
import { chooseUi, envHints } from "./ui";
import { reachable, request } from "./socket";
import { choose, spin } from "./steps";
import { terminal } from "./prompt";

export function sessionUi(setting = settings().ui) {
  return chooseUi(envHints(), setting);
}

async function startEngine(): Promise<number> {
  if (await reachable(ENGINE_SOCK)) {
    console.log("Figxit is running");
    return 0;
  }
  rmSync(join(dirname(ENGINE_SOCK), "stopped"), { force: true });
  const self = selfCommand();
  Bun.spawn(Bun.which("setsid") ? ["setsid", "-f", ...self, "daemon"] : [...self, "daemon"], { stdin: "ignore", stdout: "ignore", stderr: "ignore", cwd: "/" }).unref();
  for (let attempt = 0; attempt < 50; attempt++) {
    await Bun.sleep(100);
    if (await reachable(ENGINE_SOCK)) {
      say.done("Started Figxit");
      return 0;
    }
  }
  say.fail("figxit start", "the engine did not start", "figxit status");
  return 1;
}

export async function start(): Promise<number> {
  const engine = await startEngine();
  if (engine !== 0 || sessionUi().ui === "inline" || (await reachable(HELPER_SOCK))) return engine;
  const root = installRoot();
  if (!root) {
    if (process.platform !== "darwin") return 0;
    say.fail("figxit start", "the IDE-style helper is not installed", "figxit update");
    return 1;
  }
  if ((await launchHelper(root)) !== 0 && process.platform !== "darwin") return 0;
  for (let attempt = 0; attempt < 30; attempt++) {
    await Bun.sleep(100);
    if (await reachable(HELPER_SOCK)) return 0;
  }
  if (process.platform !== "darwin") return 0;
  say.fail("figxit start", "the IDE-style helper did not start", "figxit status");
  return 1;
}

async function tell(command: string): Promise<boolean> {
  return (await request(HELPER_SOCK, { cmd: command }, 1000)).reached;
}

async function trusted(): Promise<boolean> {
  return Boolean((await request(HELPER_SOCK, { cmd: "probe" }, 1000)).reply?.axTrusted);
}

export async function accessAllowed(): Promise<boolean> {
  return trusted();
}

export async function askAccess(): Promise<void> {
  await tell("access");
}

export async function statusLine(): Promise<string> {
  if (!(await reachable(ENGINE_SOCK))) return "! engine not running";
  let shells = 0;
  try {
    shells = Number(readFileSync(join(dirname(ENGINE_SOCK), "shells"), "utf8")) || 0;
  } catch {}
  return `• engine running · ${shells} shell${shells === 1 ? "" : "s"} · v${version}`;
}

async function allowAccess(wait: boolean): Promise<boolean> {
  if (await trusted()) {
    say.done("Accessibility allowed");
    return true;
  }
  await tell("access");
  console.log("Turn on Figxit in System Settings > Privacy & Security > Accessibility");
  if (!wait) {
    console.log(`Then run ${say.command("figxit access")}`);
    return false;
  }
  say.note("Waiting · Ctrl-C to stop");
  for (let second = 0; second < 180; second++) {
    await Bun.sleep(1000);
    if (await trusted()) {
      say.done("Accessibility allowed");
      return true;
    }
  }
  say.fail("figxit access", "Accessibility is still off", "figxit access");
  return false;
}

export function helperMissing(root: string): string {
  try {
    return readFileSync(join(root, "share/helper-missing"), "utf8").trim();
  } catch {
    return `the IDE-style helper is missing from ${root}. Run figxit update`;
  }
}

export function waitingPackages(root = installRoot(), uid = process.getuid?.() ?? 0, sudo = Bun.which("sudo")): { command: string; packages: string[] } | null {
  if (!root || !existsSync(join(root, "share/figxit-helper"))) return null;
  let packages: string[] = [];
  let tool = "";
  try {
    [tool = "", ...packages] = readFileSync(join(root, "share/helper-packages"), "utf8").trim().split(/\s+/);
  } catch {}
  const command = { apt: "apt install -y", dnf: "dnf install -y", pacman: "pacman -S --needed --noconfirm" }[tool];
  if (!command || packages.length === 0 || !packages.every((name) => /^[\w.+-]+$/.test(name)) || (uid !== 0 && !sudo)) return null;
  return { command: `${uid === 0 ? "" : "sudo "}${command} ${packages.join(" ")}`, packages };
}

export function addWaitingHelper(root = installRoot()): string | null {
  const waiting = root && join(root, "share/figxit-helper");
  if (!waiting || !existsSync(waiting)) return null;
  const lib = join(root, "lib");
  const ldd = Bun.spawnSync(["ldd", "-r", waiting], { env: { ...process.env, LC_ALL: "C", ...(existsSync(lib) ? { LD_LIBRARY_PATH: lib } : {}) }, stdout: "pipe", stderr: "pipe" });
  const missing = `${ldd.stdout}${ldd.stderr}`.split("\n").filter((line) => /not found|undefined symbol/.test(line));
  if (missing.length) return `IDE-style still needs ${missing[0]!.trim().split(/\s+/)[0]}`;
  try {
    renameSync(waiting, helperPath(root));
    for (const name of ["helper-missing", "helper-packages"]) rmSync(join(root, "share", name), { force: true });
    return null;
  } catch (error) {
    return `can't add the IDE-style helper: ${(error as Error).message}`;
  }
}

export async function unlock(command: string): Promise<boolean> {
  if (!command.startsWith("sudo ")) return true;
  return (await Bun.spawn(["sudo", "-v", "-p", "  [sudo] password for %p: "], { stdio: ["inherit", "inherit", "inherit"] }).exited) === 0;
}

export async function quietly(command: string): Promise<string | null> {
  const run = Bun.spawn(["/bin/sh", "-c", `{ ${command}; } 2>&1`], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  const [output, code] = await Promise.all([new Response(run.stdout).text(), run.exited]);
  return code === 0 ? null : output.trim() || `exit ${code}`;
}

export async function allowInSetup(): Promise<boolean> {
  if (await trusted()) return true;
  const colors = say.shades(process.stdout);
  if (!colors) return allowAccess(true);
  console.log("\n  Allow Figxit in Accessibility");
  say.note("  System Settings > Privacy & Security > Accessibility");
  console.log("");
  const { io, restore } = await terminal(false);
  let picked: number | string;
  try {
    picked = await choose(io, [{ label: "Open it" }, { label: "Later" }], 0, "later", colors);
  } finally {
    restore();
  }
  if (picked !== 0) return false;
  await tell("access");
  let stopped = false;
  return spin("Access", waitForAccess(() => stopped), () => void (stopped = true));
}

async function waitForAccess(stopped: () => boolean): Promise<boolean> {
  for (let half = 0; half < 360 && !stopped(); half++) {
    await Bun.sleep(500);
    if (await trusted()) return true;
  }
  return false;
}

export async function prepare(step: "helper" | "access"): Promise<string | null> {
  if (step === "access") return (await allowAccess(Boolean(process.stdin.isTTY)), null);
  if (await reachable(HELPER_SOCK)) return null;
  const root = installRoot();
  if (!root) return "the IDE-style helper is not installed. Run figxit update";
  if (process.platform !== "darwin" && !isExecutable(helperPath(root)) && (addWaitingHelper(root) !== null || !isExecutable(helperPath(root)))) return helperMissing(root);
  await launchHelper(root);
  for (let attempt = 0; attempt < 50; attempt++) {
    await Bun.sleep(100);
    if (await reachable(HELPER_SOCK)) return null;
  }
  return "the IDE-style helper did not start. Run figxit status";
}

export async function applyInput(): Promise<number> {
  if (process.platform !== "darwin" || !(await reachable(HELPER_SOCK))) return 0;
  const answer = await request(HELPER_SOCK, { cmd: "apply" }, 90_000);
  if (answer.reply?.ok !== false) return 0;
  say.fail("figxit config", String(answer.reply.error ?? "the input method could not be changed"));
  return 1;
}

export async function access(): Promise<number> {
  if (process.platform !== "darwin") {
    console.log("Not needed on Linux");
    return 0;
  }
  if (sessionUi().ui !== "ide") {
    console.log(`Only IDE-style needs Accessibility. Run ${say.command("figxit config set ui ide")}`);
    return 0;
  }
  const problem = await prepare("helper");
  if (problem) {
    say.fail("figxit access", problem);
    return 1;
  }
  return (await allowAccess(Boolean(process.stdin.isTTY))) ? 0 : 1;
}

async function quitHelper(): Promise<boolean | null> {
  const answer = await request(HELPER_SOCK, { cmd: "quit" }, 1000);
  return answer.reached ? answer.reply !== null : null;
}

async function gone(path: string): Promise<boolean> {
  for (let attempt = 0; attempt < 30; attempt++) {
    await Bun.sleep(100);
    if (!(await reachable(path))) return true;
  }
  return false;
}

function byHand(name: string): string {
  return process.platform === "darwin" ? `Quit ${name} in Activity Monitor` : `Run pkill -f ${name}`;
}

async function quitAll(): Promise<{ problem: string | null; ran: boolean }> {
  const helper = await quitHelper();
  if (helper === false) return { problem: `the IDE-style helper did not answer. ${byHand("figxit-helper")}`, ran: true };
  if (helper && !(await gone(HELPER_SOCK))) return { problem: `the IDE-style helper is still running. ${byHand("figxit-helper")}`, ran: true };
  if (!(await reachable(ENGINE_SOCK))) return { problem: null, ran: helper === true };
  try {
    const engine = await Bun.connect({ unix: ENGINE_SOCK, socket: { data() {} } });
    engine.write("T\n");
    engine.end();
  } catch {}
  if (!(await gone(ENGINE_SOCK))) return { problem: `the engine is still running. ${byHand("figxit-engine")}`, ran: true };
  return { problem: null, ran: true };
}

export async function restart(): Promise<string | null> {
  return (await quitAll()).problem;
}

export async function stop(): Promise<number> {
  mkdirSync(dirname(ENGINE_SOCK), { recursive: true });
  writeFileSync(join(dirname(ENGINE_SOCK), "stopped"), "");
  const { problem, ran } = await quitAll();
  if (problem) {
    say.fail("figxit stop", problem);
    return 1;
  }
  if (ran) say.done("Stopped Figxit");
  else console.log("Figxit is not running");
  return 0;
}
