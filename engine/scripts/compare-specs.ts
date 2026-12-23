import { join, resolve } from "node:path";
import { compile } from "../src/registry/compile";
import { readFolder } from "../src/registry/folder";
import { merge } from "../src/registry/merge";
import { list, nodes, type Spec } from "../src/specs";

const [tools, tool, detail] = process.argv.slice(2);
if (!tools || !tool) {
  console.error("Usage: bun run scripts/compare-specs.ts <tools folder> <tool> [--all]");
  process.exit(2);
}

interface Entry {
  danger: boolean;
  live: boolean;
  files: boolean;
  choices: string[];
}

function listsFiles(generator: Spec): boolean {
  return /readdirSync|"-1ApL"/.test(String(generator.custom));
}

function argsOf(node: Spec): Entry {
  const args = nodes(node.args);
  const generators = args.flatMap((arg) => (arg.debounce ? [] : nodes(arg.generators)));
  const templates = [...args, ...generators].flatMap((entry) => list(entry.template));
  return {
    danger: Boolean(node.isDangerous),
    live: generators.some((generator) => !generator.template && !listsFiles(generator)),
    files: templates.length > 0 || generators.some(listsFiles),
    choices: args.flatMap((arg) => list<Spec | string>(arg.suggestions)).map((item) => (typeof item === "string" ? item : list(item.name)[0])),
  };
}

function flatten(spec: Spec): { commands: Map<string, Entry>; options: Map<string, Entry> } {
  const commands = new Map<string, Entry>();
  const options = new Map<string, Entry>();
  const walk = (node: Spec, paths: string[], inherited: Spec[]) => {
    for (const path of paths) commands.set(path, argsOf(node));
    const own = nodes(node.options).filter((option) => !option.hidden && !option.deprecated);
    for (const option of [...own, ...inherited]) for (const name of list(option.name)) for (const path of paths) options.set(`${path} ${name}`, argsOf(option));
    const passed = [...inherited, ...own.filter((option) => option.isPersistent)];
    for (const child of nodes(node.subcommands)) {
      if (child.hidden || child.deprecated) continue;
      walk(child, paths.flatMap((path) => list(child.name).map((name) => `${path} ${name}`)), passed);
    }
  };
  walk(spec, [tool!], []);
  return { commands, options };
}

const fig = flatten((await import(join(import.meta.dir, `../node_modules/@withfig/autocomplete/build/${tool}.js`))).default);
const folder = readFolder(join(resolve(tools), tool));
const { spec, problems } = merge(folder.generated, folder.edits, folder.source);
if (problems.length) console.log(problems.join("\n"));
const ours = flatten(compile(spec, folder.generated.checked));

const missing = (from: Map<string, Entry>, to: Map<string, Entry>) => [...from.keys()].filter((key) => !to.has(key));
const parentKept = (key: string) => ours.commands.has(key.slice(0, key.lastIndexOf(" ")));
const lost = (kind: "live" | "files" | "danger") => [...fig.commands, ...fig.options].filter(([key, entry]) => entry[kind] && (ours.commands.get(key) ?? ours.options.get(key))?.[kind] === false).map(([key]) => key);
const lostChoices = [...fig.commands, ...fig.options].flatMap(([key, entry]) => {
  const now = ours.commands.get(key) ?? ours.options.get(key);
  const gone = now ? entry.choices.filter((choice) => !now.choices.includes(choice)) : [];
  return gone.length && !(now!.live && !now!.choices.length) ? [`${key}: ${gone.join(" ")}`] : [];
});
const gainedLive = [...ours.commands, ...ours.options].filter(([key, entry]) => entry.live && !(fig.commands.get(key) ?? fig.options.get(key))?.live).map(([key]) => key);

const sections: [string, string[]][] = [
  ["commands gained", missing(ours.commands, fig.commands)],
  ["commands lost", missing(fig.commands, ours.commands)],
  ["options gained", missing(ours.options, fig.options)],
  ["options lost, in commands both have", missing(fig.options, ours.options).filter(parentKept)],
  ["live values gained", gainedLive],
  ["live values lost", lost("live")],
  ["file lists lost", lost("files")],
  ["choices lost", lostChoices],
  ["danger marks lost", lost("danger")],
];
console.log(`${tool} ${folder.generated.checked}: ${ours.commands.size} commands, ${ours.options.size} options. Fig: ${fig.commands.size}, ${fig.options.size}`);
for (const [title, found] of sections) {
  console.log(`\n${title}: ${found.length}`);
  if (detail || title.includes("lost")) for (const line of found) console.log(`  ${line}`);
}
