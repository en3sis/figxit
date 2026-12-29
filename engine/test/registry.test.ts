import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apply } from "../src/registry/apply";
import { audit, sharedNames } from "../src/registry/audit";
import { checkFolder } from "../src/registry/check";
import { compile } from "../src/registry/compile";
import type { Command, Edits, Folder, Generated } from "../src/registry/format";
import { merge } from "../src/registry/merge";
import { readFrom } from "../src/registry/readers";
import { manOptions, parseHelp } from "../src/registry/readers/help";
import { parseMan } from "../src/registry/readers/man";
import { forThisSystem } from "../src/registry/store";
import { failuresOf } from "../src/specs-test";
import { emit, locate, registerSpec, trySpec } from "../src/specs";
import { History } from "../src/history";
import { suggest } from "../src/suggest";
import { hostsIn, programName, SYSTEM_VALUES } from "../src/registry/system-values";
import { assetFor, downloadOf } from "../src/registry/readers/download";
import { isTable, readTable } from "../src/registry/readers/tables";
import { debianVersion } from "../src/registry/readers/container";
import { ENGINE_VALUES, fillCommand } from "../src/registry/values";
import { pinnedEnv } from "./env";
import { temp } from "./temp";

const root = join(import.meta.dir, "..");
const tool = (commands: Record<string, Command>, checked = "2.0.0"): Generated => ({ name: "tool", checked, commands });
const folder = (generated: Generated, edits: Edits = {}): Folder => ({ generated, edits, source: { version: {}, read: "help" }, tests: { tests: [{ type: "tool " }] } });
const problems = (edits: Edits) => checkFolder(folder(tool({ "push, p": { options: { "--force, -f": {} } } }), edits));
const names = (spec: any) => (spec.subcommands ?? []).map((command: any) => command.name[0]);
const failures = (edits: Edits, tests: Parameters<typeof failuresOf>[1], commands: Record<string, Command> = { open: { args: [{ name: "id" }] } }) =>
  failuresOf(merge(tool(commands), edits).spec, tests);

describe("the audit of a spec", () => {
  const found = (generated: Partial<Generated>) => audit(folder({ name: "tool", checked: "2.0.0", ...generated })).map(({ kind, at }) => `${at}: ${kind}`);

  test("finds a name listed twice, as an option, a command or a value", () => {
    expect(found({ options: { "--force, -f": {}, "-f, --file": {} } })).toEqual(["tool: listed twice"]);
    expect(found({ commands: { "get, g": {}, "group, g": {} } })).toEqual(["tool: listed twice"]);
    expect(found({ options: { "--color": { args: [{ choices: ["auto", "never", "auto"] }] } } })).toEqual(["tool --color: listed twice"]);
  });

  test("finds broken names and texts", () => {
    expect(found({ commands: { "queries.": {} } })).toEqual(["tool: odd name"]);
    expect(found({ options: { "---stats": {} } })).toEqual(["tool: odd name"]);
    expect(found({ options: { "--port": { about: "] server port", args: [{ name: "PORT[:PORT2" }] } } })).toEqual(["tool --port: odd value", "tool --port: odd text"]);
  });

  test("finds a command that repeats its parent, but not help", () => {
    const four = { a: {}, b: {}, c: {}, d: {} };
    expect(found({ commands: { ...four, help: { commands: { ...four, help: {} } } } })).toEqual([]);
    expect(found({ commands: { a: { commands: { a: {}, b: {}, c: {}, d: {} } }, b: {}, c: {}, d: {} } })).toEqual(["tool a: copy of its parent"]);
  });

  test("finds commands with nothing in them beside commands that have options", () => {
    const full = { options: { "--all": {} } };
    expect(found({ commands: { a: full, b: full, c: full, d: full, db: {} } })).toEqual(["tool: empty command"]);
  });

  test("finds letters typed inside a program listed as its commands", () => {
    const letters = Object.fromEntries(["a", "b", "c", "d", "g", "h", "p", "replacement, s"].map((key) => [key, { about: `Does ${key}` }]));
    expect(found({ commands: letters })).toEqual(["tool: single letters"]);
    expect(found({ commands: { "--create, -c, c": { about: "Create" }, "--list, -t, t": { about: "List" } } })).toEqual([]);
  });

  test("finds two specs of a command for one system", () => {
    const built = { name: "ls", checked: "1.0" };
    expect(sharedNames({ ls: { ...built, os: "macos" }, "ls-linux": { ...built, os: "linux" } })).toEqual([]);
    expect(sharedNames({ ls: built, "ls-linux": { ...built, os: "linux" } }).map(({ at }) => at)).toEqual(["ls"]);
  });
});

describe("checking a spec", () => {
  test("accepts an edit that names a command by its alias", () => {
    expect(problems({ edit: { p: { options: { "-f": { danger: true } } } } })).toEqual([]);
  });

  test("refuses an edit for a command or an option that is gone", () => {
    expect(problems({ edit: { pull: { about: "Pull" } } })).toEqual(['edit "pull": there is no such command']);
    expect(problems({ edit: { push: { options: { "--fast": {} } } } })).toEqual(['edit "push": there is no option --fast']);
  });

  test("refuses a field it does not know", () => {
    expect(problems({ edit: { push: { script: "rm" } as Command } })[0]).toContain("unknown field script");
  });

  test("refuses to run shells, interpreters, paths and other programs", () => {
    for (const program of ["sh", "bash", "python3", "/tmp/tool", "curl"]) {
      const found = problems({ values: { ids: { run: [program, "x"] } }, edit: { push: { args: [{ values: "ids" }] } } });
      expect(found.join()).toContain(`can't run ${program}`);
    }
    expect(problems({ values: { ids: { run: ["tool", "x"] } }, edit: { push: { args: [{ values: "ids" }] } } })).toEqual([]);
  });

  test("an edit cannot bring back a program the engine refuses at run time", async () => {
    const { spec } = merge(tool({ open: {} }), { values: { ids: { run: ["sh", "-c", "echo x"] } }, edit: { open: { args: [{ values: "ids" }] } } });
    expect((compile(spec) as any).subcommands[0].args[0].generators).toBeUndefined();
  });
});

describe("versions of a tool", () => {
  const spec = merge(tool({ build: {}, watch: { since: "2.0.0" }, legacy: { until: "2.0.0" } }), {}).spec;

  test("an older tool does not list what came later", () => {
    expect(names(compile(spec, "1.9.0"))).toEqual(["build", "legacy"]);
  });

  test("a newer tool does not list what was removed", () => {
    expect(names(compile(spec, "2.0.0"))).toEqual(["build", "watch"]);
  });

  test("an unknown version hides only what was removed", () => {
    expect(names(compile(spec))).toEqual(["build", "watch"]);
  });

  test("reading a new version marks what was added and what is gone", () => {
    const old = tool({ build: { options: { "--fast": {} } }, legacy: {} }, "1.0.0");
    const fresh = tool({ build: { options: { "--quick": {} } }, watch: {} }, "2.0.0");
    expect(apply(old, fresh).commands).toEqual({
      build: { options: { "--quick": { since: "2.0.0" }, "--fast": { until: "2.0.0" } } },
      watch: { since: "2.0.0" },
      legacy: { until: "2.0.0" },
    });
  });

  test("a new version keeps what we know about an argument and its help leaves out", () => {
    const old = tool({ auth: { about: "Sign in", args: [{ name: "token", values: [] }], options: { "--org": { args: [{ name: "slug", choices: ["mine"] }] } } } }, "1.0.0");
    const fresh = tool({ auth: { args: [{}], options: { "--org": { about: "Organization", args: [{ name: "org" }] } } } }, "2.0.0");
    expect(apply(old, fresh).commands).toEqual({
      auth: { about: "Sign in", args: [{ name: "token", values: [] }], options: { "--org": { about: "Organization", args: [{ name: "org", choices: ["mine"] }] } } },
    });
  });

  test("a new version keeps a second name its help leaves out, unless something else has it now", () => {
    const old = tool({ "action, ac": {}, "list, ls": {} }, "1.0.0");
    expect(Object.keys(apply(old, tool({ action: {}, list: {}, ls: {} }, "2.0.0")).commands!)).toEqual(["action, ac", "list", "ls"]);
  });

  test("reading the same version again fixes the spec without marks", () => {
    expect(apply(tool({ biuld: {} }), tool({ build: {} })).commands).toEqual({ build: {} });
  });

  test("an older version than the checked one is refused", () => {
    expect(() => apply(tool({ build: {} }, "2.0.0"), tool({ build: {} }, "1.0.0"))).toThrow("older");
  });
});

describe("live values", () => {
  const use = (ids: NonNullable<Edits["values"]>[string]): Edits => ({ values: { ids }, edit: { open: { args: [{ values: "ids" }] } } });

  test("come from JSON", async () => {
    const edits = use({ run: ["tool", "list"], from: "items[]", where: { kind: "open" }, each: { name: "id", about: "{title} by {by.name}" } });
    const items = [{ id: 1, kind: "open", title: "One", by: { name: "ana" } }, { id: 2, kind: "closed" }];
    expect(await failures(edits, [{ type: "tool open ", with: { ids: { items } }, show: ["1"], hide: ["2"] }])).toEqual([]);
  });

  test("come from the keys of a JSON object", async () => {
    const edits = use({ read: "package.json", from: "scripts", each: { name: "key", about: "value" } });
    expect(await failures(edits, [{ type: "tool open ", with: { ids: { scripts: { build: "tsc" } } }, show: ["build"] }])).toEqual([]);
  });

  test("come from lines, and lines that do not fit are left out", async () => {
    const edits = use({ run: ["tool", "list"], line: "{name}: {about}" });
    expect(await failures(edits, [{ type: "tool open ", with: { ids: "one: first\nno match\n" }, show: ["one"], hide: ["no match", "no"] }])).toEqual([]);
  });

  test("can depend on an option of the line", async () => {
    const edits: Edits = {
      values: { local: { run: ["tool", "a"], unless: "--global, -g" }, global: { run: ["tool", "b"], when: "--global, -g" } },
      edit: { open: { args: [{ values: ["local", "global"] }] } },
    };
    const output = { local: "here\n", global: "everywhere\n" };
    expect(
      await failures(
        edits,
        [
          { type: "tool open ", with: output, show: ["here"], hide: ["everywhere"] },
          { type: "tool open -g ", with: output, show: ["everywhere"], hide: ["here"] },
        ],
        { open: { args: [{ name: "id" }], options: { "--global, -g": {} } } },
      ),
    ).toEqual([]);
  });

  test("a failed test names the row it misses", async () => {
    expect(await failures({}, [{ type: "tool ", show: ["open", "close"] }])).toEqual(['"tool " does not show close']);
  });
});

describe("reading help", () => {
  test("of a Cobra tool", () => {
    const help = parseHelp(
      `Check out a pull request.

USAGE
  gh pr checkout [<number> | <url>] [flags]

ALIASES
  gh pr co

FLAGS
  -b, --branch string   Local branch name to use
  -f, --force           Reset the local branch
      --merge string    How to merge: {squash|rebase}

INHERITED FLAGS
  -R, --repo [HOST/]OWNER/REPO   Select another repository
`,
      ["gh", "pr", "checkout"],
    );
    expect(help.about).toBe("Check out a pull request");
    expect(help.aliases).toEqual(["co"]);
    expect(help.options.get("--branch, -b")).toEqual({ about: "Local branch name to use", args: [{}] });
    expect(help.options.get("--force, -f")).toEqual({ about: "Reset the local branch" });
    expect(help.options.get("--merge")?.args).toEqual([{ choices: ["squash", "rebase"] }]);
    expect([...help.inherited.keys()]).toEqual(["--repo, -R"]);
  });

  test("of a clap tool", () => {
    const help = parseHelp(
      `Compile the current package

Usage: cargo build [OPTIONS]

Commands:
  add     Add dependencies
  config  Inspect settings

Options:
      --color <WHEN>          Coloring [possible values: auto, always, never]
      --config <KEY=VALUE|PATH>  Override a setting
  -v, --verbose...            Use verbose output
`,
      ["cargo", "build"],
    );
    expect([...help.commands.keys()]).toEqual(["add", "config"]);
    expect(help.options.get("--color")).toEqual({ about: "Coloring", args: [{ choices: ["auto", "always", "never"] }] });
    expect(help.options.get("--config")?.args?.[0]?.choices).toBeUndefined();
    expect(help.options.get("--verbose, -v")?.repeat).toBe(true);
  });

  test("of Git, with its opposites and its manual", () => {
    const help = parseHelp("usage: git add [<options>] [--] <pathspec>...\n\n    -n, --[no-]dry-run    dry run\n    --[no-]chmod (+|-)x   override the executable bit\n", ["git", "add"]);
    expect(help.args).toEqual([{ name: "pathspec", many: true }]);
    expect([...help.options.keys()]).toContain("--no-dry-run");
    expect(help.options.get("--dry-run, -n")?.about).toBe("Dry run");
    const page = ".PP\n\\-\\-cached\n.RS 4\nWork on the index\\&. More text\\&.\n.RE\n";
    expect(manOptions(page).get("--cached")?.about).toBe("Work on the index");
  });

  test("of npm, where a one-line description has no full stop", () => {
    expect([...parseHelp("Options:\n  -e PATTERN, --regexp=PATTERN\n        A pattern to search for.\n", ["rg"]).options]).toEqual([["--regexp, -e", { args: [{ name: "PATTERN" }], about: "A pattern to search for" }]]);
    expect(parseHelp("Install a package\n\nUsage:\nnpm install [<package-spec> ...]\n\nOptions:\n[-S|--save|--no-save]\n", ["npm", "install"]).about).toBe("Install a package");
  });

  const listed = (text: string, path: string[]) => [...parseHelp(text, path).commands.values()].map((command) => [command.names.join("|"), command.about]);

  test("with commands in groups, and wrapped descriptions", () => {
    const text = "Usage: atuin <COMMAND>\n\n  search  Search the history\n\nAI:\n  threads  Read captured\n           threads\n\nOptions:\n  -h, --help  Print help\n";
    expect(listed(text, ["atuin"])).toEqual([
      ["search", "Search the history"],
      ["threads", "Read captured threads"],
    ]);
  });

  test("with commands that start at the edge, repeat the tool's name, or follow a dash", () => {
    expect(listed("Commands:\nadd [<flags>] <profile>\n    Add credentials.\n\nlist\n    List profiles.\n", ["vault"])).toEqual([
      ["add", "Add credentials"],
      ["list", "List profiles"],
    ]);
    expect(listed("Commands:\n  tool generate <name>  Generate a component  [aliases: gen]\n  tool init             Set up\n", ["tool"])).toEqual([
      ["generate|gen", "Generate a component"],
      ["init", "Set up"],
    ]);
    expect(listed("Most used commands:\n  list - list packages\n  show - show a package\n", ["apt"])).toEqual([
      ["list", "List packages"],
      ["show", "Show a package"],
    ]);
  });

  test("keeps prose out of the commands", () => {
    const text = "Usage: rg [OPTIONS] PATTERN\n\nPATTERN:\n    A regular expression used for searching. To match\n    multiple\n    patterns, use the flag\n";
    expect(listed(text, ["rg"])).toEqual([]);
  });

  test("with options split by a slash or a space, and yargs types", () => {
    const options = parseHelp("Options:\n  -c/--connections NUM  Connections to use\n  -A --after [LINES]  Lines after\n  --mode  Mode to use  [string] [choices: \"dev\", \"prod\"]\n", ["tool"]).options;
    expect([...options]).toEqual([
      ["--connections, -c", { args: [{ name: "NUM" }], about: "Connections to use" }],
      ["--after, -A", { args: [{ name: "LINES" }], about: "Lines after" }],
      ["--mode", { args: [{ choices: ["dev", "prod"] }], about: "Mode to use" }],
    ]);
  });

  test("with several options on one line, and optional signs", () => {
    const options = parseHelp("Tests:\n      -amin N -empty -name PATTERN\n\nOptions:\n  -n, --lines=[-]NUM  Print NUM lines\n", ["tool"]).options;
    expect([...options]).toEqual([
      ["-amin", { args: [{ name: "N" }] }],
      ["-empty", {}],
      ["-name", { args: [{ name: "PATTERN" }] }],
      ["--lines, -n", { args: [{ name: "NUM" }], about: "Print NUM lines" }],
    ]);
  });

  test("lists an option once when every command repeats it", async () => {
    const pages: Record<string, string> = {
      "--help": "Commands:\n  add  Add one\n  list  List all\n\nOptions:\n  --debug  Show debugging output\n",
      "add --help": "Options:\n  --debug  Show debugging output\n  --force  Replace it\n",
      "list --help": "Options:\n  --debug  Show debugging output\n",
    };
    const box = { version: "1.0.0", ask: async (args: string[]) => pages[args.join(" ")] ?? "", page: async () => "", contains: async () => false };
    expect(await readFrom(box, "tool", { version: { brew: "tool" }, read: "help" })).toEqual({
      name: "tool",
      checked: "1.0.0",
      options: { "--debug": { about: "Show debugging output", inherited: true } },
      commands: { add: { about: "Add one", options: { "--force": { about: "Replace it" } } }, list: { about: "List all" } },
    });
  });

  test("a usage line that starts with a triangle says which arguments and commands there are", () => {
    const logs = parseHelp("▲ shipit logs <id> [options]\nShow logs\n\nOptions:\n  --json  Output as JSON\n\nCommon fields:\n  level   string; for example error\n  source  string; for example function\n", ["shipit", "logs"]);
    expect([...logs.commands.keys()]).toEqual([]);
    expect(logs.args).toEqual([{ name: "id" }]);
    expect(logs.about).toBe("Show logs");
    expect([...parseHelp("▲ shipit [options] [command | path]\n\nCommands:\n  build  Build it\n", ["shipit"]).commands.keys()]).toEqual(["build"]);
  });

  test("a usage line that breaks before the values of an option is not taken as the description", () => {
    const check = parseHelp("usage: tool check [-h] [--db DB]\n                  [--output \n{json,text}]\n                  [--quiet]\n\noptions:\n  --output {json,text}\n                        Output format.\n  --quiet               Say less.\n", ["tool", "check"]);
    expect(check.about).toBeUndefined();
    expect(check.args).toEqual([]);
    expect(check.options.get("--output")).toEqual({ about: "Output format", args: [{ choices: ["json", "text"] }] });
  });

  test("the word command in a usage line is not a command, and one the help lists is", () => {
    expect([...parseHelp("Usage:\n  tool auth command [options] [arguments...]\n\nCommands:\n  login  Sign in\n", ["tool", "auth"]).commands.keys()]).toEqual(["login"]);
    expect([...parseHelp("Usage: tool aks\n\nCommands:\n  command  Run a command on a cluster\n", ["tool", "aks"]).commands.keys()]).toEqual(["command"]);
  });

  test("an error message is never taken as the description", () => {
    const about = (text: string) => parseHelp(text, ["tool", "add"]).about;
    expect(about("tool: unrecognized option '--help'\nUsage: tool add NAME\n")).toBeUndefined();
    expect(about("/opt/tool/bin/tool-add: line 18: 2: LINK\n")).toBeUndefined();
    expect(about("/opt/tool/bin/tool-add: illegal option -- -\n")).toBeUndefined();
    expect(about("sed: can't read The: No such file or directory\n")).toBeUndefined();
    expect(about("lsof: -e not followed by a path\n")).toBeUndefined();
    expect(about("2026-12-23T12:37:21Z ERR Cannot find the certificate\n")).toBeUndefined();
    expect(about("mkdir: created directory '~/.store'\n")).toBeUndefined();
    expect(about("/opt/tool/bin/tool [options] [target]\n")).toBeUndefined();
    expect(about("TOOL_DIR=\"/opt/tool/bin\"\n")).toBeUndefined();
    expect(about("/opt/lib/ssh.py:17: DeprecationWarning: Old module\n  import old\nAdd a file.\n")).toBe("Add a file");
    expect(about("Report unrecognized options in a file\n")).toBe("Report unrecognized options in a file");
  });

  test("gaps in a usage line are not taken as the description of an option", () => {
    const init = parseHelp("USAGE\n  $ tool init [--coupon <code> |\n    --plan <name>] |  | [--dataset <name>] |  |\n    --owner <id> | [-p <id> |  | --title <name>]\n\nFLAGS\n      --owner=<id>   Who owns the project\n      --plan=<name>  Plan of a new project\n", ["tool", "init"]);
    expect(init.options.get("--plan")).toEqual({ about: "Plan of a new project", args: [{ name: "name" }] });
    expect(init.options.get("--owner")).toEqual({ about: "Who owns the project", args: [{ name: "id" }] });
  });

  test("an option takes a value when its type and choices are on the lines below it", () => {
    const options = parseHelp("Options:\n      --id        App ID, e.g. com.company.app\n                                      [string]\n      --category  Store category\n        [string] [choices: \"lights\", \"video\",\n                                     \"music\"]\n      --eslint    Use ESLint, not for\n                  Python             [boolean]\n", ["tool"]).options;
    expect(options.get("--id")).toEqual({ about: "App ID, e.g. com.company.app", args: [{}] });
    expect(options.get("--category")).toEqual({ about: "Store category", args: [{ choices: ["lights", "video", "music"] }] });
    expect(options.get("--eslint")).toEqual({ about: "Use ESLint, not for Python" });
  });
});

describe("reading a macOS manual page", () => {
  const under = (word: string) => [...word].map((letter) => `_\b${letter}`).join("");
  const page = (...lines: string[]) => parseMan(["TOOL(1)", "", ...lines, ""].join("\n"));

  test("takes options from the text and their values from the synopsis", () => {
    const read = page("NAME", "     tool - do things", "", "SYNOPSIS", `     tool [-abv] [-o ${under("fmt")}] [${under("file")} ${under("...")}]`, "", "DESCRIPTION", "     -a      Show all.  Slow.", "", "     -b      Be brief.", "", "     -o      Set the format.", "", `     -s ${under("name")} ${under("value")}`, "             Set a value.", "", "EXAMPLES", "     -x      Not an option");
    expect(read).toEqual({
      about: "Do things",
      args: [{ name: "file", optional: true, many: true }],
      options: {
        "-a": { about: "Show all" },
        "-b": { about: "Be brief" },
        "-o": { about: "Set the format", args: [{ name: "fmt" }] },
        "-s": { about: "Set a value", args: [{ name: "name" }, { name: "value" }] },
        "-v": {},
      },
    });
  });

  test("keeps the options of a subcommand with it", () => {
    const read = page("SYNOPSIS", "     tool subcommand", "", "SUBCOMMANDS", "     Some subcommands need root.", "", `     ${under("start")} | ${under("stop")} [-k] ${under("job")}`, "             Start or stop a job.", "", "             -k      Kill it first.");
    const job = { about: "Start or stop a job", args: [{ name: "job" }], options: { "-k": { about: "Kill it first" } } };
    expect(read.commands).toEqual({ start: job, stop: job });
    expect(read.options).toBeUndefined();
  });
});

test("a subcommand that starts with a dash shows before and after the dash", async () => {
  const commands = { "--build": { about: "Build" }, open: {} };
  expect(await failures({}, [{ type: "tool ", show: ["--build", "open"] }, { type: "tool --b", show: ["--build"] }, { type: "tool -", show: ["--build"], hide: ["open"] }], commands)).toEqual([]);
});

test("a name that is both a command and an option is listed once", () => {
  const { spec } = merge({ name: "tool", options: { "--build, -b": {}, "--fast": {} } }, { add: { ".": { commands: { "--build": { options: { "--target": {} } } } } } });
  expect(Object.keys(spec.options!)).toEqual(["-b", "--fast"]);
  expect(Object.keys(spec.commands!)).toEqual(["--build"]);
});

test("reads values with brackets inside brackets", () => {
  const { options } = parseHelp(["Options:", "  --port=PORT[:PORT2]   Server port", "  -R, --repo [HOST/]OWNER/REPO   Repository", "  -D <macro>=<value>   Define a macro", "  --stat[=<width>[,<count>]]   Show a summary", "  --service --serviceId [NAME]   Service to use"].join("\n"), ["tool"]);
  expect([...options].map(([key, option]) => [key, option.args?.[0]?.name, option.about])).toEqual([
    ["--port", "PORT[:PORT2]", "Server port"],
    ["--repo, -R", "[HOST/]OWNER/REPO", "Repository"],
    ["-D", "macro=value", "Define a macro"],
    ["--stat", "width[,count]", "Show a summary"],
    ["--service, --serviceId", "NAME", "Service to use"],
  ]);
});

describe("lists of commands", () => {
  const read = (listed: string) => readFrom({ version: "1", ask: async (args) => (args[0] === "list" ? listed : ""), page: async () => "", contains: async () => false }, "tool", { version: {}, read: "help", list: ["list"] });

  test("lines that are usages give options and values", async () => {
    const { commands } = await read("attach-session (attach) [-dErx] [-c working-directory]\nkill-pane [-a] [-t target-pane]\n");
    expect(Object.keys(commands!)).toEqual(["attach-session, attach", "kill-pane"]);
    expect(Object.keys(commands!["kill-pane"]!.options!)).toEqual(["-a", "-t"]);
  });

  test("lines of one word give names", async () => {
    expect(Object.keys((await read("audit\nautoremove\nbundle\n")).commands!)).toEqual(["audit", "autoremove", "bundle"]);
  });
});

describe("layouts of help", () => {
  const rows = (text: string, path = ["tool"]) => {
    const { commands, options } = parseHelp(text, path);
    return [...[...commands].map(([, { names, about }]) => [names.join(", "), about]), ...[...options].map(([key, { about }]) => [key, about])];
  };

  test("a value attached to a short option", () => {
    const { options } = parseHelp("Options:\n  -i[SUFFIX], --in-place[=SUFFIX]\n                 edit files in place\n  -l[MAX-LINES]  similar to -L\n", ["sed"]);
    expect([...options]).toEqual([["--in-place, -i", { equals: true, args: [{ optional: true, name: "SUFFIX" }], about: "Edit files in place" }], ["-l", { about: "Similar to -L" }]]);
  });

  test("two options on one line", () => {
    expect(rows("Usage:\n  -f   freshen: only changed files  -u   update: only changed or new files\n  -F   fix zipfile (-FF try harder) -D   do not add directory entries\n", ["zip"])).toEqual([["-f", "Freshen: only changed files"], ["-u", "Update: only changed or new files"], ["-F", "Fix zipfile (-FF try harder)"], ["-D", "Do not add directory entries"]]);
  });

  test("descriptions in brackets", () => {
    expect(rows("Usage: dig [domain] {q-opt}\nWhere:  domain  is in the Domain Name System\n        q-opt    is one of:\n                 -4                  (use IPv4 only)\n                 -p port             (specify port number)\n", ["dig"])).toEqual([["-4", "Use IPv4 only"], ["-p", "Specify port number"]]);
  });

  test("indented headings, and names aligned to the right", () => {
    expect(rows("\n   tool  v1.0.0 Build sites.\n\n   Commands\n                add  Add an integration.\n         create-key  Create a key\n                dev  Start the server.\n\n   Global Flags\n     --config <path>  Config file.\n")).toEqual([["add", "Add an integration"], ["create-key", "Create a key"], ["dev", "Start the server"], ["--config", "Config file"]]);
  });

  test("commands with their values in capitals, also when they fill the column", () => {
    expect(rows("Session Commands:\n  list-sessions            List sessions\n  kill-session ID...       Send a signal\n  disable-linger [USER...] Disable linger state\n  ntp-servers INTERFACE SERVER…\n                           Set the servers\n  set-ntp BOOL             Turn it on\n")).toEqual([["list-sessions", "List sessions"], ["kill-session", "Send a signal"], ["disable-linger", "Disable linger state"], ["ntp-servers", "Set the servers"], ["set-ntp", "Turn it on"]]);
  });

  test("commands in groups, bullets and brackets", () => {
    expect(rows("Usage: tool GROUP_OR_COMMAND ...\n\nPositional Arguments:\n  GROUP_OR_COMMAND\n\n    Groups\n      assets            Manage assets\n\n    Commands:\n      info              Show information\n")).toEqual([["assets", "Manage assets"], ["info", "Show information"]]);
    expect(rows("Commands:\n  + add      Add a row\n  + remove   Remove a row\n")).toEqual([["add", "Add a row"], ["remove", "Remove a row"]]);
    expect(rows("Commands:\n  g[eneral]    General settings\n  r[adio]      Radio switches\n")).toEqual([["general", "General settings"], ["radio", "Radio switches"]]);
  });

  test("names with a bare letter between them", () => {
    expect(rows("Selection:\n -p, p, --pid <PID>   process id\n -t, t, --tty <tty>   terminal\n")).toEqual([["--pid, -p", "Process id"], ["--tty, -t", "Terminal"]]);
  });

  test("a leading Optional or Description is left out", () => {
    expect(rows("Flags:\n  --region string   Optional. The region to use.\n  --app string      Description: The app\n")).toEqual([["--region", "The region to use"], ["--app", "The app"]]);
  });

  test("a heading is not a description", () => {
    expect(parseHelp("Options\n    -i, --ios   Open in a simulator\n\nExamples\n    $ npx tool start\n", ["tool", "start"]).about).toBeUndefined();
  });

  test("an error is not a description", () => {
    for (const text of ["Did you mean one of these perhaps?", "tool: invalid plugin: '--help'", '"tool has --help" is an invalid command', "Symfony CLI version 5.23.0 (c) 2021"]) expect(parseHelp(`${text}\n`, ["tool", "x"]).about).toBeUndefined();
  });

  test("a version or a hint is not a description", () => {
    expect(parseHelp("tool 3.2.2 (arm64)\nUsage: tool [options]\n\nOptions:\n  -v  Version\n\nFor more details see tool(1).\n", ["tool"]).about).toBeUndefined();
  });

  test("descriptions after a hash", () => {
    expect(rows("Commands:\n  tool docs [SECTION]  # Show the docs\n  tool init            # Create a config\n\nOptions:\n  -q, [--quiet], [--no-quiet], [--skip-quiet]  # Minimal logging\n      [--version=VERSION]                      # Use a version\n                                               # Default: latest\n")).toEqual([["docs", "Show the docs"], ["init", "Create a config"], ["--quiet, --no-quiet, -q", "Minimal logging"], ["--version", "Use a version Default: latest"]]);
  });

  test("options at the margin with their text on the next line", () => {
    expect(rows("Usage: tool [OPTION]... [FILE]...\n-clean\n    \tClean the folder and exit\n-config-dir dir\n    \tUse another folder\n")).toEqual([["-clean", "Clean the folder and exit"], ["-config-dir", "Use another folder"]]);
  });

  test("tagged entries of a manual page", () => {
    expect([...manOptions(".SH OPTIONS\n.TP\n.B \\-\\-allow\\-all\\-names\nAllow any name.\nMore text.\n.TP\n\\fB\\-g\\fR, \\fB\\-\\-gid\\fR \\fIID\\fR\nUse this group.\n.SH FILES\n")]).toEqual([["--allow-all-names", { about: "Allow any name" }], ["--gid, -g", { args: [{ name: "ID" }], about: "Use this group" }]]);
  });

  test("a table with a frame", () => {
    expect(rows("Options:\n┌─────┬──────┬──────┐\n│short│ long │ text │\n├─────┼──────┼──────┤\n│  -d │--dates│Show the last date │\n│     │      │of files │\n│     │--color <color>│Colors. Possible values: [auto, yes]│\n└─────┴──────┴──────┘\n")).toEqual([["--dates, -d", "Show the last date of files"], ["--color", "Colors"]]);
  });

  test("groups in a list of commands", () => {
    expect(rows("Available subcommands:\n\n[django]\n    check\n    migrate\n[auth]\n    createsuperuser\n").map(([name]) => name)).toEqual(["check", "migrate", "createsuperuser"]);
  });
});

test("reads a command whose name fills its column", () => {
  const { commands } = parseHelp(["Commands:", "  db                   Manage databases", "  network-restrictions Manage restrictions"].join("\n"), ["tool"]);
  expect([...commands].map(([name, { about }]) => [name, about])).toEqual([["db", "Manage databases"], ["network-restrictions", "Manage restrictions"]]);
});

test("a command that differs between macOS and Linux has a spec for each", () => {
  const specs = [{ name: "ls", os: "macos" as const }, { name: "ls", os: "linux" as const }, { name: "ls" }];
  expect(forThisSystem(specs, "linux")).toEqual([specs[1]!, specs[2]!]);
  expect(forThisSystem(specs, "macos")).toEqual([specs[0]!, specs[2]!]);
});

describe("getting specs", () => {
  const work = temp(mkdtempSync(join(tmpdir(), "figxit-registry-")));
  let result: Record<string, any> = {};

  beforeAll(async () => {
    mkdirSync(join(work, "state"));
    const fake = join(work, "bin/gadget");
    mkdirSync(join(work, "bin"));
    writeFileSync(fake, '#!/bin/sh\necho "gadget 1.0.0"\n');
    chmodSync(fake, 0o755);
    writeFileSync(
      join(work, "run.ts"),
      `
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { pack } from "${root}/src/registry/file";
import { refreshSpecs } from "${root}/src/registry/store";
import { loadSpec } from "${root}/src/specs";
const mine = generateKeyPairSync("ed25519");
const other = generateKeyPairSync("ed25519");
process.env.FIGXIT_SPECS_KEY = mine.publicKey.export({ format: "der", type: "spki" }).toString("base64");
const file = (released: number, command: string, key = mine.privateKey) =>
  pack(released, { gadget: { name: "gadget", checked: "1.0.0", commands: { [command]: {}, later: { since: "1.5.0" } } } }, key);
let served = file(100, "first");
const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(served) });
const url = "http://127.0.0.1:" + server.port;
const names = async () => ((await loadSpec("gadget"))?.subcommands ?? []).map((command: any) => command.name[0]);
const out: Record<string, unknown> = { before: await names() };
const step = async (name: string, data: Uint8Array) => {
  served = data;
  const { error } = await refreshSpecs(true, Date.now(), url);
  out[name] = { error, names: (await names()).filter((name: string) => name !== "later") };
};
await step("first", served);
await step("changed", file(200, "second"));
await step("forged", file(300, "forged", other.privateKey));
await step("truncated", file(300, "short").slice(0, -20));
await step("older", file(150, "older"));
server.stop(true);
await step("offline", file(300, "third"));
for (let i = 0; i < 60 && (await names()).includes("later"); i++) await Bun.sleep(50);
out.old = await names();
const own = process.env.FIGXIT_USER_SPECS + "/gadget";
mkdirSync(own, { recursive: true, mode: 0o755 });
writeFileSync(own + "/generated.json", JSON.stringify({ name: "gadget", checked: "1.0.0", commands: { own: {} } }), { mode: 0o644 });
out.own = await names();
console.log(JSON.stringify(out));
`,
    );
    const env = { ...pinnedEnv(work), PATH: `${join(work, "bin")}:${process.env.PATH}`, SHELL: "/bin/sh", FIGXIT_SOCK: join(work, "state/engine.sock") };
    const run = Bun.spawn([process.execPath, join(work, "run.ts")], { env, stdout: "pipe" });
    result = JSON.parse(await new Response(run.stdout).text());
  });

  afterAll(() => rmSync(work, { recursive: true, force: true }));

  test("a new file is used without a restart", () => {
    expect(result.before).toEqual([]);
    expect(result.first).toEqual({ names: ["first"] });
    expect(result.changed).toEqual({ names: ["second"] });
  });

  test("a wrong signature, a cut file, an older file and no network keep the specs in use", () => {
    expect(result.forged).toEqual({ error: "the signature is wrong", names: ["second"] });
    expect(result.truncated).toEqual({ error: "the signature is wrong", names: ["second"] });
    expect(result.older).toEqual({ error: "the file is older than the one in use", names: ["second"] });
    expect(result.offline.names).toEqual(["second"]);
    expect(result.offline.error).toBeString();
  });

  test("the installed version decides what is listed", () => {
    expect(result.old).toEqual(["second"]);
  });

  test("your own spec comes first", () => {
    expect(result.own).toEqual(["own"]);
  });
});

describe("a large spec in the main file", () => {
  let result: Record<string, any> = {};
  const work = temp(mkdtempSync(join(tmpdir(), "figxit-large-")));

  beforeAll(async () => {
    mkdirSync(join(work, "state"));
    for (const name of ["specs-aws", "specs-az", "specs-gcloud", "extra-prompts", "other"]) writeFileSync(join(work, "state", name), "old");
    writeFileSync(
      join(work, "run.ts"),
      `
import { generateKeyPairSync } from "node:crypto";
import { readdirSync, writeFileSync } from "node:fs";
import { History } from "${root}/src/history";
import { pack, split, unpack } from "${root}/src/registry/file";
import { forgetSeparate } from "${root}/src/registry/store";
import { suggest } from "${root}/src/suggest";
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
process.env.FIGXIT_SPECS_KEY = publicKey.export({ format: "der", type: "spki" }).toString("base64");
const aws = {
  name: "aws",
  values: { buckets: { choices: ["photos"] } },
  options: { "--region": { inherited: true, args: [{ choices: ["eu-west-1"] }] } },
  commands: { s3: { about: "Storage", commands: { ls: { args: [{ values: "buckets" }] } } }, help: { about: "Show help" } },
};
const data = pack(100, { ...split(aws), git: { name: "git", commands: { add: {} } } }, privateKey);
writeFileSync("${work}/state/specs", data);
const labels = async (line: string) => {
  const { now, more } = await suggest(line, line.length, "/", new History("/nonexistent"), 0);
  return ((more ? await more : now)?.items ?? []).filter((item) => !item.run).map((item) => item.label);
};
const out: Record<string, unknown> = { parts: [...unpack(data, publicKey).names].sort() };
out.services = await labels("aws ");
out.nested = await labels("aws s3 ls ");
out.inherited = await labels("aws s3 ls --region ");
forgetSeparate();
out.files = readdirSync("${work}/state").sort();
console.log(JSON.stringify(out));
`,
    );
    const run = Bun.spawn([process.execPath, join(work, "run.ts")], { env: { ...pinnedEnv(work), FIGXIT_SOCK: join(work, "state/engine.sock") }, stdout: "pipe" });
    result = JSON.parse(await new Response(run.stdout).text());
  });

  test("each service is a part that loads on its own, with the options of the whole tool", () => {
    expect(result.parts).toEqual(["aws", "aws/s3", "git"]);
    expect(result.services).toEqual(["help", "s3"]);
    expect(result.nested).toEqual(["photos"]);
    expect(result.inherited).toEqual(["eu-west-1"]);
  });

  test("the files that earlier versions downloaded on their own are removed", () => {
    expect(result.files).toEqual(["other", "specs"]);
  });
});

describe("tools read from their own tables", () => {
  const box = (out: string, asked: string[] = []) => ({
    version: "1.0.0",
    ask: async () => "",
    page: async () => "",
    contains: async () => false,
    script: async (python: string, text: string) => {
      asked.push(python, text);
      return out;
    },
  });

  test("each has its script and its Python", async () => {
    for (const [tool, python, text] of [["aws", "readlink", "create_clidriver"], ["az", "uv/azure-cli/bin/python", "get_default_cli"], ["gcloud", "python3", "cli-trees"]] as const) {
      const asked: string[] = [];
      expect(isTable(tool)).toBe(true);
      expect(await readTable(box(JSON.stringify({ name: tool, commands: { list: { about: "List" } } }), asked), tool)).toEqual({ commands: { list: { about: "List" } } });
      expect(asked[0]).toContain(python);
      expect(asked[1]).toContain(text);
    }
    expect(isTable("help")).toBe(false);
  });
});

describe("lists from folders, files and the system", () => {
  const rowsOf = async (values: NonNullable<Edits["values"]>, line: string, cwd = "/", outputs?: Record<string, unknown>) => {
    const { spec, problems: found } = merge(tool({ open: { args: [{ name: "id" }] } }), { values, edit: { open: { args: [{ values: Object.keys(values) }] } } });
    expect(found).toEqual([]);
    trySpec("tool", compile(spec, undefined, outputs));
    const { now, more } = await suggest(line, line.length, cwd, new History());
    return ((more ? await more : now)?.items ?? []).filter((item) => !item.run).map((item) => (item.insert ?? item.label).trim());
  };

  test("a folder's names come from the nearest one above, and a pattern keeps some of them", async () => {
    const root = temp(mkdtempSync(join(tmpdir(), "figxit-list-")));
    mkdirSync(join(root, "sites/blog"), { recursive: true });
    mkdirSync(join(root, "deep/er"), { recursive: true });
    for (const name of ["main.conf", "notes.txt", "blog/post.conf"]) writeFileSync(join(root, "sites", name), "");
    expect(await rowsOf({ sites: { list: "sites", line: "{name}.conf" } }, "tool open ", join(root, "deep/er"))).toEqual(["main"]);
    expect(await rowsOf({ places: { list: "sites", line: "{name}/" } }, "tool open ", root)).toEqual(["blog"]);
    expect((await rowsOf({ all: { list: "sites", deep: true, line: "{name}.conf" } }, "tool open ", root)).sort()).toEqual(["blog/post", "main"]);
  });

  test("a value that needs file:// offers it first, then lists files after it", async () => {
    const root = temp(mkdtempSync(join(tmpdir(), "figxit-list-")));
    mkdirSync(join(root, "input"));
    for (const name of ["a.json", "notes.txt", "input/b.json"]) writeFileSync(join(root, name), "");
    const { spec } = merge(tool({ open: { args: [{ name: "id", values: "files:file://*.json" }] } }), {});
    const listed = async (line: string) => {
      trySpec("tool", compile(spec));
      const { now, more } = await suggest(line, line.length, root, new History());
      return ((more ? await more : now)?.items ?? []).filter((item) => !item.run).map((item) => (item.insert ?? item.label).trim());
    };
    expect(await listed("tool open ")).toEqual(["file://"]);
    expect((await listed("tool open file://")).sort()).toEqual(["file://a.json", "file://input/"]);
    expect(await listed("tool open file://input/")).toEqual(["file://input/b.json"]);
    expect(await listed(`tool open file://${root}/input/`)).toEqual([`file://${root}/input/b.json`]);
    expect(await listed("tool open input/")).toEqual([]);
  });

  test("a star at the end reads every file whose name starts that way, with or without a byte order mark", async () => {
    const root = temp(mkdtempSync(join(tmpdir(), "figxit-list-")));
    mkdirSync(join(root, "configs"));
    writeFileSync(join(root, "configs/config_a"), "[core]\nproject = one\n");
    writeFileSync(join(root, "configs/config_b"), "[core]\nproject = two\npassword = three\n");
    writeFileSync(join(root, "configs/other"), "project = four\n");
    writeFileSync(join(root, "profile.json"), '\uFEFF{"subscriptions":[{"name":"Dev"}]}');
    expect(await rowsOf({ projects: { read: "configs/config_*", line: "project = {name}" } }, "tool open ", root)).toEqual(["one", "two"]);
    expect(await rowsOf({ subscriptions: { read: "profile.json", from: "subscriptions", each: { name: "name" } } }, "tool open ", root)).toEqual(["Dev"]);
  });

  test("a name with spaces or shell signs is escaped on the line", async () => {
    const ids = { run: ["tool", "ls"] };
    expect((await rowsOf({ ids }, "tool open ", "/", { ids: "Pay As You Go\n$(date)\nplain\nstash@{0}\n" })).sort()).toEqual(["Pay\\ As\\ You\\ Go", "\\$\\(date\\)", "plain", "stash@{0}"]);
  });

  test("a list can't leave its folder", () => {
    const list = (place: string) => problems({ values: { ids: { list: place } }, edit: { push: { args: [{ values: "ids" }] } } }).length;
    expect(["../x", "a/../../x", "/etc", "~/.."].map(list)).toEqual([1, 1, 1, 1]);
    expect(["sites", "~/.tool/sites", "node_modules/.bin"].map(list)).toEqual([0, 0, 0]);
  });

  test("the first pattern that fits reads a line, after the header", async () => {
    const ids = { run: ["tool", "ls"], skip: 1, line: ["* {name} {about}", "{name} {about}", "{name}"] };
    expect(await rowsOf({ ids }, "tool open ", "/", { ids: "NAME  STATE\n* web  up\ndb  down\ncache\n" })).toEqual(["cache", "db", "web"]);
  });

  test("several names in one word complete after the comma, without the ones already there", async () => {
    const ids = { run: ["tool", "ls"], split: "," };
    expect(await rowsOf({ ids }, "tool open web,", "/", { ids: "web\ndb\ncache\n" })).toEqual(["web,cache", "web,db"]);
    expect(await rowsOf({ ids }, "tool open web,d", "/", { ids: "web\ndb\ncache\n" })).toEqual(["web,db"]);
  });

  test("the word before the one you type goes into the command", () => {
    expect(fillCommand(["tool", "versions", "{previous}"], ["tool", "install", "node", ""])).toEqual(["tool", "versions", "node"]);
    expect(fillCommand(["tool", "versions", "{previous}"], ["tool", "--all", ""])).toBeNull();
  });

  test("lines to leave out, joined fields and several names on one line", async () => {
    const joined = { run: ["tool", "ls"], omit: ["["], line: "{owner} {repo}", each: { name: "{owner}/{repo}" } };
    expect(await rowsOf({ ids: joined }, "tool open ", "/", { ids: "[group one]\nana site\nben api\n" })).toEqual(["ana/site", "ben/api"]);
    expect(await rowsOf({ ids: { run: ["tool", "ls"], between: ";", line: "*.{name}" } }, "tool open ", "/", { ids: "*.obj;*.stl\n" })).toEqual(["obj", "stl"]);
  });

  test("fixed choices complete after the comma too", async () => {
    expect(await rowsOf({ ids: { choices: ["HIGH", "LOW"], split: "," } }, "tool open HIGH,", "/")).toEqual(["HIGH,LOW"]);
  });

  test("a command that starts with a dash lists its argument", async () => {
    const { spec } = merge(tool({ "-getinfo": { args: [{ choices: ["Wi-Fi"] }] } }), {});
    trySpec("tool", compile(spec));
    const { now } = await suggest("tool -getinfo ", 14, "/", new History());
    expect(now?.items.map((item) => item.label)).toContain("Wi-Fi");
  });

  test("SSH hosts come from the config and the known hosts, without patterns and hashed names", () => {
    const config = "Host web db\n  HostName 10.0.0.1\nHost *.internal !old\nhost=mail\n";
    const known = "|1|abc=|def= ssh-ed25519 AAAA\n[git.example.com]:2222,10.0.0.9 ssh-ed25519 AAAA\n@cert-authority *.corp ssh-rsa AAAA\nweb ssh-rsa AAAA\n";
    expect(hostsIn(config, known)).toEqual(["web", "db", "mail", "git.example.com", "10.0.0.9"]);
  });
});

test("a process is named by its file, and a kernel thread by its whole name", () => {
  expect(["/usr/lib/systemd/systemd-journald", "zsh", "kworker/R-mld", "/Applications/Zed.app/Contents/MacOS/zed"].map(programName)).toEqual(["systemd-journald", "zsh", "kworker/R-mld", "zed"]);
});

test("packages come from the system's own commands", async () => {
  const run = async ({ command, args }: { command: string; args: string[] }) => {
    if (command === "apt-cache") return { stdout: args[1] === "gi" ? "git\ngimp\n" : "", status: 0 };
    return { stdout: "bash GNU Bourne Again SHell\nvim-common\n", status: 0 };
  };
  const rows = async (name: string, typed: string) => (await SYSTEM_VALUES[name]!(["apt-get", "install", typed], { run, cwd: "/" })).map(({ name, description }) => [name, description]);
  expect(await rows("apt-packages", "gi")).toEqual([["git", "Package"], ["gimp", "Package"]]);
  expect(await rows("apt-packages", "g")).toEqual([]);
  expect(await rows("apt-installed", "")).toEqual([["bash", "GNU Bourne Again SHell"], ["vim-common", "Installed package"]]);
});

test("a release download is picked for the machine, without checksums and other systems", () => {
  const assets = ["tool-darwin-arm64.tar.gz", "tool-linux-arm64.deb", "tool-linux-arm64.tar.gz", "tool-linux-arm64-musl.tar.gz", "tool-linux-arm64.tar.gz.sha256", "tool-linux-x64.tar.gz"].map((name) => ({ name, browser_download_url: "" }));
  expect(assetFor(assets, "arm64_linux")?.name).toBe("tool-linux-arm64-musl.tar.gz");
  expect(assetFor(assets, "x86_64_linux")?.name).toBe("tool-linux-x64.tar.gz");
  expect(assetFor(assets.slice(0, 5), "x86_64_linux")).toBeUndefined();
});

test("the version of an Ubuntu package is the tool's own", () => {
  expect(["1:9.18.30-0ubuntu1", "259.9-0ubuntu2", "3.2.2", "4.17.4+dfsg-1", ""].map(debianVersion)).toEqual(["9.18.30", "259.9", "3.2.2", "4.17.4", undefined]);
});

describe("figxit specs", () => {
  const work = temp(mkdtempSync(join(tmpdir(), "figxit-specs-command-")));
  const bin = join(work, "bin");
  const log = join(work, "docker.log");
  const script = (path: string, text: string) => {
    mkdirSync(bin, { recursive: true });
    writeFileSync(path, `#!/bin/sh\n${text}`);
    chmodSync(path, 0o755);
  };
  const publish = (version: string, commands: string, { refusedThreads = 0, slow = "none", answersIn = 60 } = {}) => {
    script(join(work, "inside"), `case "$*" in\n  --version) echo "gadget ${version}" ;;\n  *) printf 'A gadget.\\n\\nCommands:\\n${commands}' ;;\nesac\n`);
    script(join(bin, "docker"), `echo "$*" >>"${log}"
case "$1 $2" in
  "info "*) echo linux/aarch64 ;;
  "volume create") echo vol ;;
  "run --detach") echo box ;;
  "run --interactive") cat >/dev/null ;;
  "exec box") case "$*" in *pids.events) echo "max ${refusedThreads}"; exit ;; *" gadget ${slow} "*) if [ "$6" -lt ${answersIn} ]; then echo "  --warning  Old module" >&2; exit 124; fi ;; esac; shift 6; if [ "$1" = gadget ]; then shift; exec "${join(work, "inside")}" "$@"; fi; exit 1 ;;
esac
`);
  };
  writeFileSync(
    join(work, "homebrew.ts"),
    `const url = "https://ghcr.io/v2/homebrew/core/gadget/blobs/sha256:${"a".repeat(64)}";
globalThis.fetch = (async (from: string) => from.endsWith("/gadget.json") ? Response.json({ bottle: { stable: { files: { arm64_linux: { url, sha256: "${"a".repeat(64)}" } } } } }) : new Response("", { status: 404 })) as unknown as typeof fetch;
`,
  );
  script(join(bin, "gadget"), `echo "gadget 1.1.0"; echo "$*" >>"${join(work, "host.log")}"\n`);
  const figxit = async (...args: string[]) => {
    const env = { ...pinnedEnv(work), PATH: `${bin}:/usr/bin:/bin`, FIGXIT_SOCK: join(work, "engine.sock") };
    const run = Bun.spawn([process.execPath, "--preload", join(work, "homebrew.ts"), join(root, "src/main.ts"), "specs", ...args], { cwd: work, env, stdout: "pipe", stderr: "pipe" });
    const [out, error] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text()]);
    return { code: await run.exited, text: out + error };
  };
  const drafted = () => JSON.parse(readFileSync(join(work, "user-specs/gadget/generated.json"), "utf8")) as Generated;

  afterAll(() => rmSync(work, { recursive: true, force: true }));

  test("drafts a spec, tests it, and reads the tool again after an update", async () => {
    publish("1.0.0", "  build  Build it\\n  clean  Clean up\\n");
    expect((await figxit("new", "gadget")).code).toBe(0);
    expect(Object.keys(drafted().commands!)).toEqual(["build", "clean"]);
    expect(statSync(join(work, "user-specs/gadget/generated.json")).mode & 0o022).toBe(0);
    expect(statSync(join(work, "user-specs/gadget")).mode & 0o022).toBe(0);
    expect((await figxit("test", "gadget")).text).toContain("gadget: 1 test passed");
    publish("1.1.0", "  build  Build it\\n  watch  Build on changes\\n");
    expect((await figxit("update", "gadget")).text).toContain("gadget 1.0.0 to 1.1.0: 1 added, 1 removed");
    expect(drafted().commands).toMatchObject({ watch: { since: "1.1.0" }, clean: { until: "1.1.0" } });
  });

  test("a tool is downloaded and run only in a container that has no network, no rights and none of your files", () => {
    const runs = readFileSync(log, "utf8").split("\n").filter((line) => line.startsWith("run "));
    expect(runs.length).toBe(4);
    for (const line of runs) {
      for (const limit of ["--user 1001:1001", "--cap-drop ALL", "--security-opt no-new-privileges", "--read-only", "--memory ", "--cpus ", "--pids-limit "]) expect(line).toContain(limit);
      expect(line).not.toMatch(/ -v |--volume|type=bind|docker\.sock|--privileged/);
      expect(line).not.toContain(work);
      if (line.startsWith("run --detach")) expect(line).toContain("--network none");
    }
    expect(existsSync(join(work, "host.log"))).toBe(false);
  });

  test("a tool that could not start all its threads is not read, and its spec stays as it was", async () => {
    const before = drafted();
    publish("1.2.0", "  watch  Build on changes\\n", { refusedThreads: 3 });
    const { code, text } = await figxit("update", "gadget");
    expect(code).toBe(1);
    expect(text).toContain("some of its help is missing");
    expect(drafted()).toEqual(before);
  });

  test("a command that is slow to answer is asked again with more time, and its warnings are never read as help", async () => {
    publish("1.3.0", "  watch  Build on changes\\n", { slow: "watch" });
    script(join(work, "inside"), `case "$*" in\n  --version) echo "gadget 1.3.0" ;;\n  "watch --help") printf 'Watch.\\n\\nOptions:\\n  --poll  Check every second\\n' ;;\n  *) printf 'A gadget.\\n\\nCommands:\\n  watch  Build on changes\\n' ;;\nesac\n`);
    expect((await figxit("update", "gadget")).code).toBe(0);
    expect(Object.keys(drafted().commands!.watch!.options!)).toEqual(["--poll"]);
    publish("1.4.0", "  watch  Build on changes\\n", { slow: "watch", answersIn: 61 });
    const { text } = await figxit("update", "gadget");
    expect(text).toContain("gadget watch --help did not answer");
    expect(Object.keys(drafted().commands!.watch!.options!)).not.toContain("--warning");
  });

  test("without a container nothing is read, and the message says to start Docker", async () => {
    script(join(bin, "docker"), "exit 1\n");
    const { code, text } = await figxit("update", "gadget");
    expect(code).toBe(1);
    expect(text).toContain("Start Docker");
    expect(existsSync(join(work, "host.log"))).toBe(false);
  });

  test("a package Homebrew does not have is reported", async () => {
    publish("1.0.0", "  build  Build it\\n");
    const { code, text } = await figxit("new", "widget");
    expect(code).toBe(1);
    expect(text).toContain("Homebrew has no formula widget");
  });

  test("a failing test says which line and which row, and exits 1", async () => {
    cpSync(join(work, "user-specs/gadget"), join(work, "user-specs/broken"), { recursive: true });
    writeFileSync(join(work, "user-specs/broken/tests.json"), JSON.stringify({ tests: [{ type: "gadget ", show: ["deploy"] }] }));
    const { code, text } = await figxit("test", "broken");
    expect(code).toBe(1);
    expect(text).toContain('"gadget " does not show deploy');
  });

  test("a report has the version of the tool and nothing about you", async () => {
    const { text } = await figxit("report", "gadget");
    const body = new URL(text.trim()).searchParams.get("body")!;
    expect(body).toContain("gadget 1.1.0");
    expect(body).not.toContain(work);
  });

  test("a wrong command is a usage error", async () => {
    expect((await figxit("frobnicate")).code).toBe(2);
    expect((await figxit("new")).code).toBe(2);
    expect((await figxit("new", "../x")).code).toBe(2);
  });
});

test("lists another tool's commands where it works like that tool", async () => {
  registerSpec("othertool", { name: "othertool", subcommands: [{ name: "start", args: { suggestions: ["web"] } }] });
  const at = async (words: string[]) => emit(await locate(compile({ name: "tool", commands: { run: { like: "othertool" } } }), words), "").statics.map((row) => row.label);
  expect(await at(["tool", "run"])).toEqual(["start"]);
  expect(await at(["tool", "run", "start"])).toEqual(["web"]);
});

describe("kubectl lists", () => {
  const asked = async (name: string, line: string, stdout = "", status = 0) => {
    const commands: string[] = [];
    const run = async ({ command, args }: { command: string; args: string[] }) => (commands.push([command, ...args].join(" ")), { stdout, status });
    const rows = await ENGINE_VALUES[`kubectl-${name}`]!(line.split(" "), { run, cwd: "/" });
    return { command: commands[0], rows: rows.map((row) => row.name) };
  };
  const command = async (name: string, line: string) => (await asked(name, line)).command;

  test("names come from the type on the line, without the ones already given", async () => {
    expect(await asked("names", "kubectl get pods web ", "pod/web\npod/api\n")).toEqual({ command: "kubectl get pods -o name", rows: ["api"] });
    expect(await asked("types", "kubectl get pod/", "pod/web\n")).toEqual({ command: "kubectl get pod -o name", rows: ["pod/web"] });
    expect(await command("names", "kubectl set image deployment ")).toBe("kubectl get deployment -o name");
    expect(await command("names", "kubectl auth can-i get pods ")).toBe("kubectl get pods -o name");
  });

  test("the namespace and connection on the line are used, wherever they are", async () => {
    expect(await command("names", "kubectl -n kube-system get pods ")).toBe("kubectl -n kube-system get pods -o name");
    expect(await command("names", "kubectl get pods --namespace=staging ")).toBe("kubectl --namespace=staging get pods -o name");
    expect(await command("types", "kubectl --context prod -n web get ")).toBe("kubectl --context prod api-resources -o name");
    expect(await command("names", "kubectl get pods -wn staging ")).toBe("kubectl -n staging get pods -o name");
    expect(await command("names", "kubectl get pods -lapp=web ")).toBe("kubectl -lapp=web get pods -o name");
    expect(await command("pods", "kubectl logs -pfnkube-system ")).toBe("kubectl -nkube-system get pods -o name");
    expect(await command("pods", "kubectl logs -fn kube-system ")).toBe("kubectl -n kube-system get pods -o name");
  });

  test("the value of another option is not read as a namespace or a type", async () => {
    expect(await command("names", "kubectl get pods -oname ")).toBe("kubectl get pods -o name");
    expect(await command("names", "kubectl get -fn pods ")).toBe("kubectl get pods -o name");
    expect(await command("pods", "kubectl logs -fc nginx ")).toBe("kubectl get pods -o name");
    expect(await command("pods", "kubectl logs --tail 10 ")).toBe("kubectl get pods -o name");
  });

  test("exec lists running pods, and -c the containers of the pod", async () => {
    expect(await command("pods", "kubectl exec -it ")).toBe("kubectl get pods --field-selector=status.phase=Running -o name");
    const found = await asked("containers", "kubectl logs web -n shop -c ", "app\nproxy\n");
    expect(found.command).toStartWith("kubectl -n shop get pod/web -o jsonpath=");
    expect(found.rows).toEqual(["app", "proxy"]);
  });

  test("a failed call lists nothing", async () => {
    expect((await asked("names", "kubectl get pods ", "The connection to the server was refused\n", 1)).rows).toEqual([]);
  });
});

test("a row can show one text and insert another", async () => {
  const spec = compile(tool({ forward: { args: [{ choices: [{ name: "tcp", show: "tcp port", insert: "tcp:", priority: 90 }] }] } }));
  const [row] = emit(await locate(spec, ["tool", "forward"]), "").statics;
  expect(row).toMatchObject({ label: "tcp port", insert: "tcp:", score: 1.8 });
});

test("an option written with one dash and several letters isn't split into flags", async () => {
  const labels = async (whole: boolean, word: string) => emit(await locate(compile({ name: "tool", wholeFlags: whole, options: { "-a": {}, "-b": { args: [{ choices: ["x"] }] } } }), ["tool", word]), "").statics.map((row) => row.label);
  expect(await labels(false, "-ab")).toEqual(["x"]);
  expect(await labels(true, "-ab")).toEqual([]);
});

test("a Homebrew cask gives the version before its build number", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ version: "596.0.2,abc" })) as unknown as typeof fetch;
  try {
    expect(await downloadOf("gcloud", { version: { cask: "gcloud-cli" }, read: "gcloud", fetch: ["true"] }, "arm64_linux")).toEqual({ version: "596.0.2", lines: ["true"] });
  } finally {
    globalThis.fetch = real;
  }
});
