import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { compile } from "../src/registry/compile";
import { readFolder } from "../src/registry/folder";
import { merge } from "../src/registry/merge";
import type { Candidate } from "../src/row";
import { bundledSpec, emit, list, locate, nodes, type Spec } from "../src/specs";

const [target, ...rest] = process.argv.slice(2);
if (!target) {
  console.error("Usage: bun run scripts/compare-fig.ts <tools folder> [tool…]");
  process.exit(2);
}

const kinds = new Map<string, { count: number; examples: string[]; tools: Set<string> }>();
let positions = 0;
let rows = 0;
let lists = 0;

function note(kind: string, tool: string, example: string) {
  const entry = kinds.get(kind) ?? { count: 0, examples: [], tools: new Set() };
  entry.count++;
  entry.tools.add(tool);
  if (entry.examples.length < Number(process.env.EXAMPLES ?? 12) && !entry.examples.some((known) => known.startsWith(`${tool} `))) entry.examples.push(example);
  kinds.set(kind, entry);
}

function byLabel(statics: Candidate[]): Map<string, Candidate> {
  const out = new Map<string, Candidate>();
  for (const row of statics) if (!out.has(row.label)) out.set(row.label, row);
  return out;
}

function has(generators: Spec[], wanted: Spec): boolean {
  return generators.some((generator) => generator === wanted || Bun.inspect(generator) === Bun.inspect(wanted));
}

async function compareAt(tool: string, fig: Spec, ours: Spec, words: string[], prefix: string) {
  const [before, after] = [emit(await locate(fig, words, "/", true, bundledSpec), prefix), emit(await locate(ours, words, "/", true, bundledSpec), prefix)];
  positions++;
  const at = `${words.join(" ")} ${prefix}`;
  const [old, now] = [byLabel(before.statics), byLabel(after.statics)];
  for (const [label, row] of old) {
    rows++;
    const mine = now.get(label);
    if (!mine) {
      note(prefix && !/^[-+]/.test(label) ? "row lost, an option without a dash" : "row lost", tool, `${at}: ${label}`);
      continue;
    }
    const opposite = label.startsWith("--no-") && now.has(`--${label.slice(5)}`);
    const same = row.detail.replace(/[\x00-\x1f]+/g, " ").trim() === mine.detail;
    if (!same && !(opposite && !row.detail)) note(row.detail ? "description differs" : "description gained", tool, `${at}: ${label}: ${JSON.stringify(row.detail)} → ${JSON.stringify(mine.detail)}`);
    const joined = row.insert === `${label}=` && mine.insert === `${label} `;
    if (row.insert !== mine.insert && !joined && !(row.insert === undefined && /[=:/]$/.test(label))) note("inserts another text", tool, `${at}: ${label}: ${JSON.stringify(row.insert)} → ${JSON.stringify(mine.insert)}`);
    if (row.score !== mine.score && !opposite) note("priority differs", tool, `${at}: ${label}: ${row.score} → ${mine.score}`);
    if (Boolean(row.hold) !== Boolean(mine.hold)) note(row.hold ? "Enter runs it now" : "Enter inserts it now", tool, `${at}: ${label}`);
    if (row.icon !== mine.icon || row.tint !== mine.tint) note("icon differs", tool, `${at}: ${label}`);
    const missing = (row.aliases ?? []).filter((name) => !mine.aliases?.includes(name));
    if (missing.length) note("another name lost", tool, `${at}: ${label}: ${missing.join(" ")}`);
  }
  for (const label of now.keys()) if (!old.has(label)) note("row gained", tool, `${at}: ${label}`);
  if ([...before.templates].sort().join() !== [...after.templates].sort().join()) note("files or folders differ", tool, `${at}: ${[...before.templates]} → ${[...after.templates]}`);
  lists += before.generators.length;
  if (before.generators.some((generator) => !has(after.generators, generator))) note("live list lost", tool, at);
  if (after.generators.some((generator) => !has(before.generators, generator))) note("live list gained", tool, at);
}

async function walk(tool: string, fig: Spec, ours: Spec, node: Spec, words: string[], loaded: string[]) {
  if (typeof node.loadSpec === "string" && !loaded.includes(node.loadSpec)) {
    loaded = [...loaded, node.loadSpec];
    node = { ...node, ...(await bundledSpec(node.loadSpec)), name: node.name };
  }
  await compareAt(tool, fig, ours, words, "");
  await compareAt(tool, fig, ours, words, "-");
  const args = nodes(node.args).length;
  for (let index = 1; index < args; index++) await compareAt(tool, fig, ours, [...words, ...Array(index).fill("x")], "");
  for (const option of nodes(node.options)) {
    const name = list<string>(option.name)[0];
    const count = nodes(option.args).length;
    if (!name || !/^[-+][^=,\s]*$/.test(name)) continue;
    for (let index = 0; index < count; index++) await compareAt(tool, fig, ours, [...words, name, ...Array(index).fill("x")], "");
  }
  for (const child of nodes(node.subcommands)) {
    const name = list<string>(child.name).find((word) => typeof word === "string" && word && !word.startsWith("-") && !/[\s,]/.test(word));
    if (name) await walk(tool, fig, ours, child, [...words, name], loaded);
  }
}

const tools = rest.length ? rest : readdirSync(resolve(target)).filter((name) => !name.startsWith("."));
for (const tool of tools) {
  const folder = readFolder(join(resolve(target), tool));
  if (folder.generated.checked) continue;
  const fig = await bundledSpec(tool);
  if (!fig) continue;
  await walk(tool, fig, compile(merge(folder.generated, folder.edits, folder.source).spec), fig, [tool], [tool]);
}
console.log(`${tools.length} tools, ${positions} places on the line, ${rows} rows, ${lists} live lists`);
for (const [kind, { count, examples, tools: where }] of [...kinds].sort((a, b) => b[1].count - a[1].count)) {
  console.log(`\n${kind}: ${count} in ${where.size} tools`);
  for (const example of examples) console.log(`  ${example.slice(0, 220)}`);
}
