import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

const src = join(import.meta.dir, "../src");
const ENTRY = "main.ts";

const MODULES: Record<string, { files: string[]; may: string[] }> = {
  core: { files: ["paths", "libc", "socket", "protocol", "keys", "config", "tokenize", "repo"], may: [] },
  rows: { files: ["brands", "verbs", "row"], may: [] },
  bridge: { files: ["bridge"], may: ["core"] },
  updates: { files: ["update"], may: ["core"] },
  history: { files: ["history/index", "history/store", "history/import", "history/secrets"], may: ["core"] },
  specs: { files: ["specs", "generators", "extras", "figxit/", "registry/"], may: ["core", "rows"] },
  render: { files: ["inline", "palette", "logo", "fonts", "ui"], may: ["core", "rows"] },
  popup: { files: ["popup/"], may: ["core", "rows"] },
  completion: { files: ["suggest", "match", "secret-args", "sources", "aliases"], may: ["core", "rows", "specs", "history"] },
  daemon: { files: ["daemon", "notices", "downloads", "update-mark"], may: ["core", "rows", "specs", "history", "completion", "render", "popup", "updates"] },
  cli: {
    files: ["say", "steps", "screen", "prompt", "menu", "setup", "quick", "shells", "lifecycle", "doctor", "uninstall", "migrate", "changelog", "config-command", "update-command", "specs-command", "specs-test", "history/command", "history/browse"],
    may: ["core", "rows", "specs", "history", "completion", "render", "popup", "updates"],
  },
};

const files = (readdirSync(src, { recursive: true }) as string[]).filter((file) => file.endsWith(".ts") && !file.endsWith(".d.ts") && file !== ENTRY);

function moduleOf(file: string): string | undefined {
  return Object.keys(MODULES).find((name) => MODULES[name]!.files.some((entry) => (entry.endsWith("/") ? file.startsWith(entry) : file === `${entry}.ts`)));
}

function importsOf(file: string): string[] {
  const text = readFileSync(join(src, file), "utf8");
  return [...text.matchAll(/(?:\bfrom |\bimport |\bimport\()"(\.[^"]+)"/g)].flatMap(([, path]) => {
    const target = join(src, dirname(file), path!);
    const found = [`${target}.ts`, join(target, "index.ts")].find((candidate) => existsSync(candidate));
    return found ? [relative(src, found)] : [];
  });
}

test("every engine file belongs to a module", () => {
  expect(files.filter((file) => moduleOf(file) === undefined)).toEqual([]);
});

test("engine files import only the modules docs/design/modules.md allows", () => {
  const broken = files.flatMap((file) => {
    const from = moduleOf(file);
    if (!from) return [];
    return importsOf(file)
      .filter((target) => moduleOf(target) !== from && !MODULES[from]!.may.includes(moduleOf(target) ?? ""))
      .map((target) => `${file} (${from}) imports ${target} (${moduleOf(target) ?? "the entry"})`);
  });
  expect(broken).toEqual([]);
});
