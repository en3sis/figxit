import { accessSync, constants, existsSync } from "node:fs";
import { join } from "node:path";
import { helperPath } from "../paths";

const UNIT = "figxit-helper";
const SESSION = ["WAYLAND_DISPLAY", "DISPLAY", "DBUS_SESSION_BUS_ADDRESS", "XDG_CURRENT_DESKTOP", "XDG_SESSION_TYPE"];

export async function launchHelper(root: string): Promise<number> {
  const helper = helperPath(root);
  if (process.platform === "darwin") return run(["open", "-g", helper]);
  try {
    accessSync(helper, constants.X_OK);
  } catch {
    return 1;
  }
  const bundle = await bundledQt(root, helper);
  if (Bun.which("systemd-run")) {
    const session = SESSION.filter((name) => process.env[name]).map((name) => `--setenv=${name}`);
    session.push(...Object.entries(bundle).map(([name, value]) => `--setenv=${name}=${value}`));
    const service = ["systemd-run", "--user", `--unit=${UNIT}`, "--collect", "--quiet", "--property=Type=exec", ...session];
    for (let attempt = 0; attempt < 30; attempt++) {
      if ((await run([...service, "--", helper])) === 0) return 0;
      if (!(await unitExists())) break;
      await Bun.sleep(100);
    }
    if (await unitExists()) return 0;
  }
  return run(["setsid", "-f", helper], "/", bundle);
}

async function bundledQt(root: string, helper: string): Promise<Record<string, string>> {
  const frameworks = join(root, "lib");
  if (!existsSync(frameworks)) return {};
  try {
    const ldd = Bun.spawn(["ldd", "-r", helper], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const output = (await new Response(ldd.stdout).text()) + (await new Response(ldd.stderr).text());
    if ((await ldd.exited) === 0 && !/not found|undefined symbol/.test(output)) return {};
  } catch {}
  return { LD_LIBRARY_PATH: frameworks, FIGXIT_QT_PLUGINS: join(root, "plugins") };
}

async function unitExists(): Promise<boolean> {
  try {
    const query = Bun.spawn(["systemctl", "--user", "show", "--property=LoadState", "--value", UNIT], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    return (await new Response(query.stdout).text()).trim() === "loaded";
  } catch {
    return false;
  }
}

async function run(command: string[], cwd?: string, env: Record<string, string> = {}): Promise<number> {
  try {
    return await Bun.spawn(command, { stdin: "ignore", stdout: "ignore", stderr: "ignore", cwd, env: { ...process.env, ...env } }).exited;
  } catch {
    return 1;
  }
}
