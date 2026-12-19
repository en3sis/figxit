import { rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { settings } from "./config";
import { launchApp } from "./launch";
import { appPath, ENGINE_SOCK, HELPER_SOCK } from "./paths";
import { chooseUi, envHints } from "./render";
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

export async function start(): Promise<number> {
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
  return (await request(HELPER_SOCK, { cmd: command }, 1000)).reached;
}

export async function prepare(step: "helper" | "access"): Promise<string | null> {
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

export async function open(): Promise<number> {
  if (await tell("open")) {
    console.log("figxit is running, Settings is open");
    return 0;
  }
  const app = appPath();
  if (!app) {
    console.error("figxit open: Figxit.app was not found");
    return 1;
  }
  return launchApp(app, { background: false, args: ["--show-menu-bar"] });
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

export async function stop(): Promise<number> {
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
