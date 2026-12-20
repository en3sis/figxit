import { readFileSync } from "node:fs";
import { version } from "../package.json";
import { configCommand } from "./config";
import { doctor } from "./doctor";
import { importOnce } from "./history/command";
import { nerdAvailable, overSsh, shellTerminals } from "./fonts";
import { access, accessAllowed, applyInput, askAccess, prepare, start, statusLine, stop } from "./lifecycle";
import { findShell, init, isExecutable, loginShell, setupFile, setupIn, SHELLS } from "./shells";

const HELP = `figxit ${version}

Usage:
  figxit init zsh    Print the lines that load figxit in zsh. Also: init bash, init fish
  figxit start       Start the engine, and the popup helper when ui = popup
  figxit access      Allow Accessibility, which IDE-style needs in split panes and editors on macOS
  figxit stop        Stop the engine and the popup helper
  figxit setup       Set up your shells and pick how the list looks. Also: setup --shell zsh,bash --ui inline --yes
  figxit doctor      Check the installation
  figxit config      List the settings. Also: config get ui, config set ui popup
  figxit history     The commands you ran. Also: history search <text>, forget <pattern>, import, stats, clear
  figxit update      Update Figxit, the IDE-style app included. Also: update --check
  figxit uninstall   Remove Figxit and its lines in your shell files. Keeps your settings. Also: uninstall --purge --yes
  figxit extras      List the extra completions you can download, like aws
  figxit extras add aws     Download one. Also: extras remove aws
  figxit --version   Print the version
`;

function megabytes(bytes: number): string {
  return `${(bytes / 1e6).toFixed(1)} MB`;
}

async function extrasCommand(args: string[]): Promise<number> {
  const { addExtra, extras, removeExtra } = await import("./extras");
  const [action, name] = args;
  const most = action === "add" || action === "remove" ? 2 : 1;
  if (![undefined, "add", "remove", "--json"].includes(action) || args.length > most) {
    console.error("Usage: figxit extras | extras add <name> | extras remove <name>");
    return 2;
  }
  if (action === "add" || action === "remove") {
    if (!name) {
      console.error(`Usage: figxit extras ${action} <name>`);
      return 2;
    }
    const error = action === "add" ? await addExtra(name) : removeExtra(name);
    if (error) console.error(`figxit extras: ${error}`);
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
const OPTIONS: Record<string, string[]> = { start: [], access: [], stop: [], doctor: ["--app", "--json"], update: ["--check", "--scheduled", "--background"] };
const stray = command !== undefined && Object.hasOwn(OPTIONS, command) ? process.argv.slice(3).find((arg) => !OPTIONS[command]!.includes(arg)) : undefined;
if (stray !== undefined) {
  console.error(`figxit ${command}: unknown option '${stray}'. Run figxit help.`);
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
    process.exit(init(argument));
  case "start":
    process.exit(await start());
  case "access":
    process.exit(await access());
  case "stop":
    process.exit(await stop());
  case "extras":
    process.exit(await extrasCommand(process.argv.slice(3)));
  case "update":
    process.exit(await (await import("./update")).update(process.argv.slice(3)));
  case "uninstall":
    process.exit(await (await import("./uninstall")).uninstall(process.argv.slice(3)));
  case "config": {
    const code = configCommand(process.argv.slice(3));
    if (code === 0 && process.argv[3] === "set" && process.argv[4] === "zed-terminals") process.exit(await applyInput());
    process.exit(code);
  }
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
        nerdFont: () => nerdAvailable(shellTerminals(), overSsh()),
        prepare,
        status: statusLine,
        accessAllowed,
        askAccess,
        history: () => {
          try {
            return importOnce();
          } catch {
            return null;
          }
        },
      }),
    );
  case "history":
    process.exit((await import("./history/command")).historyCommand(process.argv.slice(3)));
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
    console.error(`figxit: unknown command '${command}'. Run figxit help.`);
    process.exit(2);
}
