import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import * as say from "./say";
import { restart } from "./lifecycle";
import { configDir, ENGINE_SOCK, helperPath, HISTORY_DB, ownRoot, tilde } from "./paths";
import { setupsIn } from "./shells";
import { confirm, drawn, header, spin, stepLine } from "./steps";
import { install } from "./update";

const EARLIER_SPECS = "Library/Application Support/Figxit/specs";

type Step = { name: string; value: string; text: string; run: () => Promise<string | null> | string | null };

const USAGE = "Usage:  figxit uninstall [--yes] [--purge]";
const FLAGS = ["--yes", "--purge"];

export function withoutInit(file: string, command: string, shell: string): string | null {
  const text = readFileSync(file, "utf8");
  const init = new RegExp(String.raw`\binit\s+${shell}\b`);
  const kept = text.split("\n").filter((line) => line.trimStart().startsWith("#") || !line.includes(command) || !init.test(line));
  return kept.join("\n") === text ? null : kept.join("\n");
}

function shellSteps(): Step[] {
  return ["zsh", "bash", "fish"].flatMap((shell) =>
    setupsIn(shell).map(({ file, command }): Step => ({
      name: "Shells",
      value: `the line in ${tilde(file)}`,
      text: `Remove figxit from ${tilde(file)}`,
      run: () => {
        const rest = withoutInit(file, command, shell);
        if (rest === null) return null;
        if (basename(file) === "figxit.fish" && rest.trim() === "") rmSync(file, { force: true });
        else writeFileSync(file, rest);
        return null;
      },
    })),
  );
}

function linuxSteps(): Step[] {
  const data = process.env.XDG_DATA_HOME?.startsWith("/") ? process.env.XDG_DATA_HOME : join(homedir(), ".local/share");
  const config = process.env.XDG_CONFIG_HOME?.startsWith("/") ? process.env.XDG_CONFIG_HOME : join(homedir(), ".config");
  return [join(config, "autostart/figxit.desktop"), join(data, "gnome-shell/extensions/figxit@figxit.com")]
    .filter((path) => existsSync(path))
    .map((path) => ({ name: "IDE-style", value: tilde(path), text: `Delete ${tilde(path)}`, run: () => (rmSync(path, { recursive: true, force: true }), null) }));
}

export function steps(root = ownRoot(), kind = install(), platform = process.platform, purge = false): Step[] {
  const all: Step[] = [];
  const helper = root && platform === "darwin" ? join(helperPath(root, platform), "Contents/MacOS/figxit-helper") : null;
  if (helper && existsSync(helper)) {
    all.push({
      name: "IDE-style",
      value: "input method, login item and settings",
      text: "Clear the IDE-style helper's input method, login item and settings",
      run: async () => ((await Bun.spawn([helper, "uninstall"], { stdio: ["ignore", "ignore", "ignore"] }).exited) === 0 ? null : "the helper could not clear its settings"),
    });
  }
  all.push({ name: "Engine", value: "stopped", text: "Stop the engine and the IDE-style helper", run: restart });
  all.push(...shellSteps());
  const state = dirname(ENGINE_SOCK);
  if (existsSync(state)) {
    const kept = purge ? [] : [HISTORY_DB, `${HISTORY_DB}-wal`, `${HISTORY_DB}-shm`].filter((path) => dirname(path) === state && existsSync(path));
    const text = kept.length > 0 ? `Delete ${tilde(state)}, except ${basename(HISTORY_DB)}` : `Delete ${tilde(state)}`;
    all.push({ name: "State", value: tilde(state), text, run: () => (kept.length > 0 ? clearExcept(state, kept) : rmSync(state, { recursive: true, force: true }), null) });
  }
  const extras = process.env.FIGXIT_EXTRAS_DIR ?? join(homedir(), EARLIER_SPECS);
  if (existsSync(extras)) all.push({ name: "Specs", value: tilde(extras), text: `Delete ${tilde(extras)}`, run: () => (rmSync(extras, { recursive: true, force: true }), null) });
  const installer = root && kind === "own" ? join(root, "share/install.sh") : null;
  if (installer && existsSync(installer)) {
    all.push({ name: "Figxit", value: tilde(root!), text: `Delete ${tilde(root!)} and the figxit link`, run: async () => ((await Bun.spawn(["bash", installer, "--uninstall"], { stdio: ["ignore", drawn() ? "ignore" : "inherit", "inherit"] }).exited) === 0 ? null : "install.sh --uninstall failed") });
    return all;
  }
  if (platform !== "darwin") all.push(...linuxSteps());
  return all;
}

export async function uninstall(args: string[]): Promise<number> {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(USAGE);
    return 0;
  }
  const stray = args.find((arg) => !FLAGS.includes(arg));
  if (stray !== undefined) {
    say.fail("figxit uninstall", `unknown option ${stray}`, "figxit uninstall --help");
    return 2;
  }
  const purge = args.includes("--purge");
  const plan = steps(undefined, undefined, undefined, purge);
  const settings = configDir();
  if (purge && existsSync(settings)) plan.push({ name: "Settings", value: tilde(settings), text: `Delete your settings in ${tilde(settings)}`, run: () => (rmSync(settings, { recursive: true, force: true }), null) });
  const ask = !args.includes("--yes");
  if (ask && process.stdin.isTTY && drawn()) return uninstallDrawn(plan, purge, settings);
  console.log("Uninstall will:");
  for (const step of plan) console.log(`  ${step.text}`);
  if (ask) {
    if (!process.stdin.isTTY) {
      say.fail("figxit uninstall", "input is not a terminal", "figxit uninstall --yes");
      return 2;
    }
    if (!(await confirm("Remove Figxit?", { label: "Remove", danger: true }, "Keep"))) {
      console.log("Nothing removed");
      return 1;
    }
  }
  let failed = false;
  for (const step of plan) {
    const problem = await step.run();
    if (problem) {
      failed = true;
      say.fail("figxit uninstall", problem);
    }
  }
  if (!failed) say.done("Removed Figxit");
  if (!purge) console.log(`Kept ${kept(settings)}`);
  if (!failed) console.log("Open a new terminal");
  return failed ? 1 : 0;
}

function kept(settings: string): string {
  return [settings, HISTORY_DB].filter((path) => existsSync(path)).map((path) => tilde(path)).join(" and ") || "nothing";
}

async function uninstallDrawn(plan: Step[], purge: boolean, settings: string): Promise<number> {
  const row = (label: string, value: string) => console.log(`  ${say.dim(label.padEnd(11))}${value}`);
  header("Remove Figxit?");
  plan.filter((step) => step.name !== "Engine").forEach((step, at) => row(at === 0 ? "Removes" : "", step.value));
  if (!purge) row("Keeps", `your settings${existsSync(HISTORY_DB) ? " and history" : ""}`);
  console.log("");
  if (!(await confirm("", { label: "Remove", danger: true }, "Keep"))) {
    console.log("  Nothing removed");
    return 1;
  }
  let failed = false;
  for (const step of plan) {
    const problem = await spin(step.name, Promise.resolve(step.run()));
    if (problem) failed = true;
    console.log(stepLine(problem ? "problem" : "done", step.name, problem ?? step.value));
  }
  console.log(failed ? "" : "\n  Removed Figxit");
  if (!purge) console.log(`  ${say.dim(`Kept ${kept(settings)}`)}`);
  if (!failed) console.log(`  ${say.dim("Open a new terminal")}`);
  return failed ? 1 : 0;
}

function clearExcept(dir: string, kept: string[]) {
  for (const name of readdirSync(dir)) {
    if (!kept.includes(join(dir, name))) rmSync(join(dir, name), { recursive: true, force: true });
  }
}
