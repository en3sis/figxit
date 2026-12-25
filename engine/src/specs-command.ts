import { createPrivateKey } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";
import { version } from "../package.json";
import { execute } from "./generators";
import { SPEC_NAME, tilde, userSpecsDir } from "./paths";
import { apply } from "./registry/apply";
import { audit, isNote, sharedNames, type Finding } from "./registry/audit";
import { checkFile, checkFolder } from "./registry/check";
import { pack, packSeparate, type Separate } from "./registry/file";
import { readFolder, readJson } from "./registry/folder";
import { versionIn, type Built, type Command, type Generated, type Source, type Tests } from "./registry/format";
import { merge } from "./registry/merge";
import { separateName, SPECS_REPO } from "./registry/origin";
import { draft, read } from "./registry/readers";
import { forThisSystem, specsFile } from "./registry/store";
import * as say from "./say";
import { failuresOf } from "./specs-test";

const USAGE = `Usage:  figxit specs <command>

Commands:
  new <tool>       Draft a spec from the tool's package
  test [tool…]     Run the tests of a spec
  update <tool>    Read the tool again
  report <tool>    Report a wrong or old spec on GitHub
  check [tool…]    Check the files of a spec
  audit [tool…]    Look for names listed twice, broken names and texts

For the specs repository:
  read <tool>      Print what the tool lists
  build <file>     Join all specs into one signed file

new takes the package from Homebrew. Use --brew <formula> or --npm <package>
to name it. new, update and read download and run the tool only inside a
container, so they need Docker.

Specs are kept in ./tools in a checkout of the specs repository,
or else from ~/.config/figxit/specs.
`;

const VERSION_MS = 5000;
const NEEDS_NAME = new Set(["new", "update", "report", "read", "build"]);

function specsHome(): string {
  const checkout = resolve("tools");
  try {
    if (readdirSync(checkout).some((name) => existsSync(join(checkout, name, "source.json")))) return checkout;
  } catch {}
  return userSpecsDir();
}

function write(path: string, value: unknown) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o644 });
}

function foldersIn(home: string): string[] {
  try {
    return readdirSync(home).filter((name) => existsSync(join(home, name, "generated.json"))).sort();
  } catch {
    return [];
  }
}

function shown(path: string): string {
  const near = relative(process.cwd(), path);
  return near.startsWith("..") ? tilde(path) : near;
}

function packageOf(tool: string, option: string | undefined, name: string | undefined): Source["version"] {
  if (option === "--npm") return { npm: name };
  if (option === "--brew") return { brew: name };
  const program = Bun.which(tool);
  const formula = program ? /\/Cellar\/([^/]+)\//.exec(realpathSync(program))?.[1] : undefined;
  return { brew: formula ?? tool };
}

function starterTests(tool: string, generated: Generated): Tests {
  const first = [...Object.keys(generated.commands ?? {}), ...Object.keys(generated.options ?? {})][0]!.split(", ")[0]!;
  return { tests: [{ type: `${tool} ${first.startsWith("-") ? first.slice(0, -1) : ""}`, show: [first] }] };
}

async function create(tool: string, option: string | undefined, name: string | undefined): Promise<number> {
  const dir = join(specsHome(), tool);
  if (existsSync(dir)) throw new Error(`${shown(dir)} exists. Run figxit specs update ${tool}`);
  const { source, generated } = await draft(tool, packageOf(tool, option, name));
  mkdirSync(dir, { recursive: true, mode: 0o755 });
  write(join(dir, "generated.json"), generated);
  write(join(dir, "edits.json"), {});
  write(join(dir, "source.json"), source);
  write(join(dir, "tests.json"), starterTests(tool, generated));
  say.done(`Drafted ${tool} ${generated.checked} in ${shown(dir)}`);
  return 0;
}

function count(command: Command, field: "since" | "until", value: string): number {
  const entries = [...Object.values(command.options ?? {}), ...Object.values(command.commands ?? {})];
  return entries.filter((entry) => entry[field] === value).length + Object.values(command.commands ?? {}).reduce((sum, child) => sum + count(child, field, value), 0);
}

async function update(tool: string, from: string | undefined): Promise<number> {
  const dir = join(specsHome(), tool);
  const folder = readFolder(dir);
  const fresh = from ? readJson<Generated>(from) : await read(folder.generated.name, folder.source);
  const wrong = checkFile("generated", fresh);
  if (wrong.length || fresh!.name !== folder.generated.name) throw new Error(wrong[0] ?? `the reading is for ${fresh!.name}`);
  const generated = apply(folder.generated, fresh!);
  write(join(dir, "generated.json"), generated);
  const [before, after] = [folder.generated.checked, generated.checked!];
  const changes = !before || before === after ? "read again" : `${count(generated, "since", after)} added, ${count(generated, "until", after)} removed`;
  say.done(`${tool} ${!before || before === after ? after : `${before} to ${after}`}: ${changes}`);
  return report(tool, checkFolder({ ...folder, generated }));
}

function report(tool: string, problems: string[]): number {
  for (const problem of problems) say.problem(`${tool}: ${problem}`);
  return problems.length ? 1 : 0;
}

async function check(names: string[], run: boolean): Promise<number> {
  const home = specsHome();
  const all = names.length ? names : foldersIn(home);
  if (all.length === 0) throw new Error(`no specs in ${shown(home)}. Run figxit specs new <tool>`);
  let failed = 0;
  for (const name of all) {
    let problems: string[];
    let tests = 0;
    try {
      const folder = readFolder(join(home, name));
      problems = checkFolder(folder);
      tests = folder.tests.tests.length;
      if (run && problems.length === 0) problems = await failuresOf(merge(folder.generated, folder.edits, folder.source).spec, folder.tests.tests);
    } catch (error) {
      problems = [(error as Error).message];
    }
    failed += report(name, problems);
    if (problems.length === 0) say.done(run ? `${name}: ${tests} ${tests === 1 ? "test" : "tests"} passed` : `${name} is valid`);
  }
  return failed ? 1 : 0;
}

function auditAll(names: string[]): number {
  const home = specsHome();
  const all = names.length ? names : foldersIn(home);
  if (all.length === 0) throw new Error(`no specs in ${shown(home)}. Run figxit specs new <tool>`);
  const specs: Record<string, Built> = {};
  const found: Finding[] = [];
  for (const name of all) {
    const folder = readFolder(join(home, name));
    found.push(...audit(folder));
    specs[name] = merge(folder.generated, folder.edits, folder.source).spec;
  }
  found.push(...sharedNames(specs));
  const line = ({ at, kind, what }: Finding) => `${at}: ${kind}, ${what}`;
  const wrong = found.filter((finding) => !isNote(finding));
  for (const finding of wrong) say.problem(line(finding));
  for (const finding of found.filter(isNote)) say.note(line(finding));
  if (wrong.length === 0) say.done(`${all.length} ${all.length === 1 ? "spec" : "specs"}, nothing wrong`);
  return wrong.length ? 1 : 0;
}

function build(out: string, released: number): number {
  const secret = process.env.FIGXIT_SPECS_SIGNING_KEY;
  if (!secret) throw new Error("FIGXIT_SPECS_SIGNING_KEY is not set");
  const key = createPrivateKey(secret);
  const home = specsHome();
  const specs: Record<string, Built> = {};
  const separate: Record<string, Separate> = {};
  for (const name of foldersIn(home)) {
    const folder = readFolder(join(home, name));
    const problems = checkFolder(folder);
    if (problems.length) return report(name, problems);
    const { spec } = merge(folder.generated, folder.edits, folder.source);
    if (!folder.source.separate) {
      specs[name] = spec;
      continue;
    }
    const alone = packSeparate(released, spec, key);
    writeFileSync(separateName(out, name), alone.data);
    separate[name] = alone.separate;
    say.done(`${separateName(out, name)}: ${Math.ceil(alone.data.length / 1024)} KB`);
  }
  const data = pack(released, specs, key, { separate });
  writeFileSync(out, data);
  say.done(`${out}: ${Object.keys(specs).length} specs, ${Math.ceil(data.length / 1024)} KB`);
  return 0;
}

export async function issueUrl(tool: string): Promise<string> {
  const own = existsSync(join(userSpecsDir(), tool)) || existsSync(join(userSpecsDir(), `${tool}.js`));
  const file = specsFile();
  const ours = forThisSystem(file?.read(tool) ?? [])[0];
  const lines = [
    `Tool: ${tool} ${versionIn((await execute([tool, ...(ours?.ask ?? ["--version"])], homedir(), VERSION_MS, false)).stdout) ?? "(version unknown)"}`,
    ours ? `Spec: ${ours.checked ? `checked for ${ours.checked}` : "not read from the tool yet"}, released ${new Date(file!.released * 1000).toISOString().slice(0, 10)}` : "Spec: none",
    ...(own ? ["A spec in ~/.config/figxit/specs is used instead"] : []),
    `Figxit: ${version}, ${process.platform} ${process.arch}`,
    "",
    "What is wrong or missing:",
    "",
  ];
  return `https://github.com/${SPECS_REPO}/issues/new?${new URLSearchParams({ title: `${tool}: `, body: lines.join("\n") })}`;
}

async function openReport(tool: string): Promise<number> {
  if (!Bun.which(tool)) throw new Error(`${tool} is not installed`);
  const url = await issueUrl(tool);
  const opener = Bun.which(process.platform === "darwin" ? "open" : "xdg-open");
  if (process.stdout.isTTY && opener && (await Bun.spawn([opener, url], { stdout: "ignore", stderr: "ignore" }).exited) === 0) {
    say.done("Opened the report in your browser. Nothing is sent until you submit it");
    return 0;
  }
  console.log(url);
  return 0;
}

export async function specsCommand(args: string[]): Promise<number> {
  const [command, name, ...rest] = args;
  if (command === undefined || command === "help" || command === "--help") {
    console.log(USAGE);
    return 0;
  }
  const usage = (text: string) => {
    say.fail("figxit specs", text, "figxit specs help");
    return 2;
  };
  if (!["new", "test", "update", "report", "check", "audit", "read", "build"].includes(command)) return usage(`unknown command ${command}`);
  if (NEEDS_NAME.has(command) && !name) return usage(`missing ${command === "build" ? "file" : "tool"}`);
  if (command !== "build" && [name, ...(command === "update" || command === "new" ? [] : rest)].some((tool) => tool !== undefined && !SPEC_NAME.test(tool))) return usage("a tool name has letters, digits and @ . _ + -");
  const options = { new: ["--brew", "--npm"], update: ["--from"], build: ["--released"] }[command] ?? [];
  if (!["test", "check", "audit"].includes(command) && rest.length && (!options.includes(rest[0]!) || rest.length !== 2)) return usage(`unknown argument ${rest[0]}`);
  try {
    if (command === "new") return await create(name!, rest[0], rest[1]);
    if (command === "test" || command === "check") return await check(args.slice(1), command === "test");
    if (command === "audit") return auditAll(args.slice(1));
    if (command === "update") return await update(name!, rest[1]);
    if (command === "report") return await openReport(name!);
    if (command === "build") {
      const released = rest[1] === undefined ? Math.floor(Date.now() / 1000) : Number(rest[1]);
      return Number.isInteger(released) ? build(name!, released) : usage("--released needs a number of seconds");
    }
    const source = readJson<Source>(join(specsHome(), name!, "source.json"));
    if (!source) throw new Error(`${name} has no source.json. Run figxit specs new ${name}`);
    const tool = readJson<Generated>(join(specsHome(), name!, "generated.json"))?.name ?? name!;
    console.log(JSON.stringify(await read(tool, source), null, 2));
    return 0;
  } catch (error) {
    say.fail(`figxit specs ${command}`, (error as Error).message);
    return 1;
  }
}
