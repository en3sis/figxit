import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { version } from "../package.json";
import { dirname, join } from "node:path";
import { settings } from "./config";
import { launchApp } from "./popup/launch";
import { appPath, ENGINE_SOCK, HELPER_SOCK, selfCommand } from "./paths";
import { isExecutable } from "./shells";
import { chooseUi, envHints } from "./ui";
import { reachable, request } from "./socket";

export function sessionUi() {
  return chooseUi(envHints(), settings().ui);
}

async function startEngine(): Promise<number> {
  if (await reachable(ENGINE_SOCK)) {
    console.log("figxit is running");
    return 0;
  }
  rmSync(join(dirname(ENGINE_SOCK), "stopped"), { force: true });
  const self = selfCommand();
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

export async function start(): Promise<number> {
  const engine = await startEngine();
  if (engine !== 0 || sessionUi().ui === "inline" || (await reachable(HELPER_SOCK))) return engine;
  const app = appPath();
  if (!app) {
    if (process.platform !== "darwin") return 0;
    console.error("figxit start: Figxit.app was not found");
    return 1;
  }
  if ((await launchApp(app)) !== 0 && process.platform !== "darwin") return 0;
  for (let attempt = 0; attempt < 30; attempt++) {
    await Bun.sleep(100);
    if (await reachable(HELPER_SOCK)) return 0;
  }
  if (process.platform !== "darwin") return 0;
  console.error("figxit start: the helper did not start");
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
  if (!(await reachable(ENGINE_SOCK))) return "! engine not running, open a new terminal to start it";
  let shells = 0;
  try {
    shells = Number(readFileSync(join(dirname(ENGINE_SOCK), "shells"), "utf8")) || 0;
  } catch {}
  return `✓ engine running · ${shells} shell${shells === 1 ? "" : "s"} connected · v${version}`;
}

export async function allowAccess(wait: boolean): Promise<boolean> {
  if (await trusted()) {
    console.log("Accessibility is allowed for Figxit.");
    return true;
  }
  await tell("access");
  console.log("Turn on Figxit in System Settings > Privacy & Security > Accessibility. macOS opened it for you.");
  if (!wait) {
    console.log("Then run figxit access to check.");
    return false;
  }
  console.log("Waiting for it to be turned on. Press Ctrl-C to stop waiting.");
  for (let second = 0; second < 180; second++) {
    await Bun.sleep(1000);
    if (await trusted()) {
      console.log("Accessibility is allowed. IDE-style now shows in split panes and editors.");
      return true;
    }
  }
  console.error("figxit access: Accessibility is still off. Run figxit access again after you turn Figxit on.");
  return false;
}

function helperMissing(app: string): string {
  try {
    return readFileSync(join(app, "Contents/Resources/helper-missing"), "utf8").trim();
  } catch {
    return `the IDE-style helper is not in ${app}. Install Figxit again to add it`;
  }
}

export async function prepare(step: "helper" | "access"): Promise<string | null> {
  if (step === "access") return (await allowAccess(Boolean(process.stdin.isTTY)), null);
  if (await reachable(HELPER_SOCK)) return null;
  const app = appPath();
  if (!app) return "Figxit.app was not found, so the popup helper was not started";
  if (process.platform !== "darwin" && !isExecutable(join(app, "Contents/MacOS/figxit-helper"))) return helperMissing(app);
  await launchApp(app);
  for (let attempt = 0; attempt < 50; attempt++) {
    await Bun.sleep(100);
    if (await reachable(HELPER_SOCK)) return null;
  }
  return "the popup helper did not start. Run figxit doctor to see why";
}

export async function applyInput(): Promise<number> {
  if (process.platform !== "darwin" || !(await reachable(HELPER_SOCK))) return 0;
  const answer = await request(HELPER_SOCK, { cmd: "apply" }, 90_000);
  if (answer.reply?.ok !== false) return 0;
  console.error(`figxit config: ${String(answer.reply.error ?? "the input method could not be changed")}`);
  return 1;
}

export async function access(): Promise<number> {
  if (process.platform !== "darwin") {
    console.log("IDE-style needs no Accessibility permission on Linux.");
    return 0;
  }
  if (sessionUi().ui !== "popup") {
    console.log("Only IDE-style needs Accessibility. Turn it on with figxit config set ui popup.");
    return 0;
  }
  const problem = await prepare("helper");
  if (problem) {
    console.error(`figxit access: ${problem}`);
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
  return process.platform === "darwin" ? `Quit ${name} in Activity Monitor.` : `Run pkill -f ${name} to quit it.`;
}

async function quitAll(): Promise<{ problem: string | null; ran: boolean }> {
  const helper = await quitHelper();
  if (helper === false) return { problem: `the popup helper did not answer. ${byHand("figxit-helper")}`, ran: true };
  if (helper && !(await gone(HELPER_SOCK))) return { problem: `the popup helper is still running. ${byHand("figxit-helper")}`, ran: true };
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
    console.error(`figxit stop: ${problem}`);
    return 1;
  }
  console.log(ran ? "figxit stopped" : "figxit is not running");
  return 0;
}
