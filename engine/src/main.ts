import { readFileSync } from "node:fs";
import * as say from "./say";
import { version } from "../package.json";
import { configCommand } from "./config-command";
import { doctor } from "./doctor";
import { importOnce, storeCount } from "./history/command";
import { nerdAvailable, overSsh, shellTerminals } from "./fonts";
import { access, accessAllowed, addWaitingHelper, allowInSetup, applyInput, askAccess, prepare, quietly, sessionUi, start, statusLine, stop, unlock, waitingPackages } from "./lifecycle";
import { findShell, init, isExecutable, loginShell, setupFile, setupIn, SHELLS } from "./shells";

const HELP = `Usage:  figxit <command>

Autocomplete for zsh, bash and fish

Commands:
  config      Change settings
  status      Show what is running
  history     Browse the commands you ran
  extras      Add extra completions
  specs       Add, test and update the spec of a tool
  update      Update Figxit
  changelog   Show what changed
  start       Start the engine
  stop        Stop the engine
  access      Allow Accessibility (IDE-style, macOS)
  init        Print the shell init lines
  uninstall   Remove Figxit

v${version}
`;

function megabytes(bytes: number): string {
  return `${(bytes / 1e6).toFixed(1)} MB`;
}

async function extrasCommand(args: string[]): Promise<number> {
  const { addExtra, extras, removeExtra } = await import("./extras");
  const [action, name] = args;
  const most = action === "add" || action === "remove" ? 2 : 1;
  if (![undefined, "add", "remove", "--json"].includes(action) || args.length > most) {
    say.fail("figxit extras", "usage: figxit extras [add|remove <name>]");
    return 2;
  }
  if (action === "add" || action === "remove") {
    if (!name) {
      say.fail("figxit extras", `missing name`, "figxit extras");
      return 2;
    }
    const error = action === "add" ? await addExtra(name) : removeExtra(name);
    if (error) say.fail("figxit extras", error);
    else say.done(`${action === "add" ? "Added" : "Removed"} ${name}`);
    return error ? 1 : 0;
  }
  const list = extras();
  if (action === "--json") {
    const { brandIcon } = await import("./brands");
    const rows = list.map(({ name, title, state, bytes }) => ({ name, title, state, bytes, ...(brandIcon(name) ?? { icon: "sf:cloud.fill", tint: name === "az" ? "0078D4" : "FF9900" }) }));
    console.log(JSON.stringify(rows));
    return 0;
  }
  if (list.length === 0) {
    console.log("No extras in this version");
    return 0;
  }
  say.rows(
    list.map((extra) =>
      extra.state === "installed"
        ? { state: "ok", name: extra.name, value: extra.title }
        : { state: "off", name: extra.name, value: `${extra.title} · ${extra.state === "outdated" ? "outdated" : `${megabytes(extra.bytes)} download`}`, fix: `figxit extras add ${extra.name}` },
    ),
  );
  return 0;
}

const [command, argument] = process.argv.slice(2);
(await import("./migrate")).handOff(process.argv.slice(2));
const OPTIONS: Record<string, string[]> = { start: [], access: [], stop: [], status: ["--json"], doctor: ["--app", "--json"], update: ["--check", "--scheduled", "--background"], changelog: ["--all"] };
const stray = command !== undefined && Object.hasOwn(OPTIONS, command) ? process.argv.slice(3).find((arg) => !OPTIONS[command]!.includes(arg)) : undefined;
if (stray !== undefined) {
  say.fail(`figxit ${command}`, `unknown option ${stray}`, "figxit help");
  process.exit(2);
}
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
    if (!argument && process.stdin.isTTY && process.stdout.isTTY) process.exit(await setupCommand([]));
    process.exit(init(argument));
  case "migrate":
    process.exit(process.argv[3] === "--ask" ? await (await import("./migrate")).askReplace() : (await import("./migrate")).migrate());
  case "start":
    process.exit(await start());
  case "access":
    process.exit(await access());
  case "stop":
    process.exit(await stop());
  case "extras":
    process.exit(await extrasCommand(process.argv.slice(3)));
  case "specs":
    process.exit(await (await import("./specs-command")).specsCommand(process.argv.slice(3)));
  case "update":
    process.exit(await (await import("./update-command")).update(process.argv.slice(3)));
  case "changelog":
    process.exit((await import("./changelog")).changelog(process.argv.slice(3)));
  case "uninstall":
    process.exit(await (await import("./uninstall")).uninstall(process.argv.slice(3)));
  case "config": {
    if ((process.argv[3] ?? "set") === "set" && process.argv[4] === undefined && process.stdin.isTTY && process.stdout.isTTY) process.exit(await setupCommand([]));
    const code = configCommand(process.argv.slice(3));
    if (code === 0 && process.argv[3] === "set" && process.argv[4] === "zed-terminals") process.exit(await applyInput());
    process.exit(code);
  }
  case "setup":
    process.exit(await setupCommand(process.argv.slice(3)));
  case "history":
    process.exit(await (await import("./history/command")).historyCommand(process.argv.slice(3)));
  case "status":
  case "doctor":
    process.exit(await doctor(process.argv.includes("--app"), process.argv.includes("--json")));
  case "--version":
  case "-v":
  case "version":
    console.log(version);
    process.exit(0);
  case undefined:
  case "help":
  case "--help":
  case "-h":
    console.log(HELP);
    process.exit(0);
  default:
    say.fail("figxit", `unknown command ${command}`, "figxit help");
    process.exit(2);
}

async function setupCommand(args: string[]): Promise<number> {
  return (await import("./setup")).setup(args, {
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
    doctor: () => doctor(false, false, true),
    nerdFont: () => nerdAvailable(shellTerminals(), overSsh()),
    ask: async (question: string) => (await import("./steps")).confirm(question, { label: "Install" }, "Not now", "not now"),
    install: async (command: string) => (await Bun.spawn(["/bin/sh", "-c", command], { stdio: ["inherit", "inherit", "inherit"] }).exited) === 0,
    prepare,
    noDesktop: () => sessionUi({ value: "ide", source: "user" }).ui !== "ide",
    packages: () => waitingPackages(),
    addHelper: () => addWaitingHelper(),
    unlock,
    quietly,
    access: allowInSetup,
    again: async () => (await import("./steps")).confirm("", { label: "Try again" }, "Use Inline", "use Inline", 0),
    status: statusLine,
    accessAllowed,
    askAccess,
    applyInput,
    remembered: () => {
      try {
        return storeCount();
      } catch {
        return 0;
      }
    },
    history: () => {
      try {
        return importOnce();
      } catch {
        return null;
      }
    },
  });
}
