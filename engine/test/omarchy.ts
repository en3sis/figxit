import { readFileSync } from "node:fs";
import { join } from "node:path";
import { shellEnv } from "../src/generators";
import { loadSpec, type Spec } from "../src/specs";

interface Listed {
  route: string;
  binary: string;
  group: string;
  summary: string;
  hidden: boolean;
  args: string;
  aliases: string[];
  filename_route: string;
}

const vars = { ...process.env, OMARCHY_PATH: process.env.OMARCHY_PATH || "/usr/share/omarchy" };
const problems: string[] = [];
const extras: string[] = [];
const dispatcher = Bun.which("omarchy");
if (!dispatcher) {
  console.error("Omarchy isn't installed here. Run this on an Omarchy machine.");
  process.exit(1);
}

const load = (name: string) => shellEnv.run({ vars, id: "check" }, () => loadSpec(name));
const started = performance.now();
const spec = (await load("omarchy"))!;
const first = performance.now() - started;
const again = performance.now();
await load("omarchy");
const cached = performance.now() - again;

const ran = Bun.spawnSync(["omarchy", "commands", "--all", "--json"], { env: vars });
const commands: Listed[] = JSON.parse(ran.stdout.toString()).commands;
const words = (route: string) => route.replace(/^omarchy /, "").split(" ");
const subsOf = (node: Spec | undefined): Spec[] => node?.subcommands ?? [];
const child = (node: Spec | undefined, name: string) => subsOf(node).find((sub) => sub.name === name);
const at = (route: string) => words(route).reduce<Spec | undefined>(child, spec);
const listed = (route: string) => words(route).every((_, index, all) => at(all.slice(0, index + 1).join(" "))?.hidden !== true);
const everyOption = (node: Spec): string[] => [
  ...(node.options ?? []).flatMap((option: Spec) => option.name),
  ...subsOf(node).flatMap(everyOption),
];
const everyWord = (node: Spec): string[] => [
  ...[...(node.args ?? []), ...(node.options ?? []).flatMap((option: Spec) => option.args ?? [])].flatMap((arg: Spec) => [
    arg.name,
    ...(arg.suggestions ?? []).map((value: Spec | string) => (typeof value === "string" ? value : value.name)),
  ]),
  ...subsOf(node).flatMap((sub) => [sub.name, ...everyWord(sub)]),
];

const routes = new Set<string>();
for (const command of commands) {
  const all = [command.route, command.filename_route, ...command.aliases].map((route) => words(route).join(" "));
  all.forEach((route) => routes.add(route));
  for (const route of all) if (!at(route)) problems.push(`missing command: omarchy ${route}`);
  if (!command.hidden && !listed(command.route)) problems.push(`not listed: ${command.route}`);
  if (command.hidden && at(command.route)?.hidden !== true && !subsOf(at(command.route)).some((sub) => !sub.hidden)) problems.push(`listed but hidden in Omarchy: ${command.route}`);

  const program = await load(command.binary);
  if (!program) {
    problems.push(`missing executable: ${command.binary}`);
    continue;
  }
  const text = await Bun.file(join(dispatcher, "..", command.binary)).text();
  const [args] = command.args.startsWith("< ") ? [""] : command.args.split(" [-- --");
  const options = new Set(args!.replace(/"[^"]*"/g, "").match(/(?<![\w-])--?[a-zA-Z][\w-]*/g) ?? []);
  options.delete("-N");
  const known = everyOption(program);
  for (const option of options) if (!known.includes(option)) problems.push(`missing option: ${command.binary} ${option}`);
  for (const option of new Set(known)) {
    if (options.has(option)) continue;
    if (/usage/i.test(text) && text.includes(option)) extras.push(`${command.binary} ${option}`);
    else if (["omarchy-models", "omarchy-local-ai"].includes(command.binary)) extras.push(`${command.binary} ${option}`);
    else problems.push(`extra option: ${command.binary} ${option}`);
  }
  const values = args!.replace(/"[^"]*"|\[@RATE\]|\[,hex\.\.\.\]|\[options\]|-?[\d.]+\.\.[\d.]+/g, "").replace(/[\w-]+\.[a-z]+(\|png)?/g, "").match(/(?<![\w-])[a-zA-Z0-9][\w.-]*/g) ?? [];
  const has = new Set(everyWord(program).flatMap((word) => [word, ...word.split(/[^\w.-]+/)]).map((word) => word.replace(/\.+$/, "")));
  for (const value of new Set(values.map((word) => word.replace(/\.+$/, "")))) {
    if (!has.has(value) && !options.has(`-${value}`) && !options.has(`--${value}`)) problems.push(`unread value: ${command.binary} ${value}`);
  }
}

const walk = (node: Spec, path: string[]) => {
  const route = path.join(" ");
  const inner = commands.some((command) => [command.route, command.filename_route, ...command.aliases].some((name) => {
    const own = words(name).join(" ");
    return own === route || own.startsWith(`${route} `) || (route.startsWith(`${own} `) && new RegExp(`(^|[^\\w-])${path.at(-1)}([^\\w-]|$)`).test(command.args));
  }));
  if (path.length && !inner && route !== "commands") {
    const parent = commands.find((command) => words(command.route).join(" ") === path.slice(0, -1).join(" "));
    const usage = parent ? readFileSync(join(dispatcher, "..", parent.binary), "utf8") : "";
    if (/^local ai /.test(route) || new RegExp(`^ {2,}${path.at(-1)}\\b`, "m").test(usage)) extras.push(`omarchy ${route}`);
    else problems.push(`extra command: omarchy ${route}`);
  }
  for (const sub of subsOf(node)) walk(sub, [...path, sub.name]);
};
walk(spec, []);

const executables = [...new Bun.Glob("omarchy-*").scanSync({ cwd: join(dispatcher, "..") , onlyFiles: false })];
for (const name of executables) if (!(await load(name))) problems.push(`missing executable: ${name}`);

const help = Bun.spawnSync(["omarchy", "--help"], { env: vars }).stdout.toString();
for (const [, group] of help.split("Groups:")[1]!.split("Discovery:")[0]!.matchAll(/^ {2}(\S+)/gm)) {
  if (!child(spec, group!) && commands.some((command) => command.group === group)) problems.push(`missing group: ${group}`);
}

console.log(`${commands.length} commands, ${executables.length} executables, ${routes.size} routes`);
console.log(`first load ${first.toFixed(0)} ms, then ${cached.toFixed(2)} ms`);
if (process.argv.includes("--extras")) console.log(`From usage text, not in the command list:\n  ${extras.join("\n  ")}`);
else console.log(`${extras.length} options and subcommands come from usage text`);
problems.forEach((problem) => console.log(problem));
console.log(problems.length ? `${problems.length} differences` : "The spec matches this Omarchy");
process.exit(problems.length ? 1 : 0);
