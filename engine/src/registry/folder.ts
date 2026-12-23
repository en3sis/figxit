import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileProblem } from "../paths";
import { checkBuilt, checkFile } from "./check";
import type { Built, Edits, Folder, Generated, Source, Tests } from "./format";
import { merge } from "./merge";

export const FILES = ["generated", "edits", "source", "tests"] as const;

export function readJson<T>(path: string): T | undefined {
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch (error) {
    throw new Error(`${path} is not JSON: ${(error as Error).message}`);
  }
}

export function readFolder(dir: string): Folder {
  const generated = readJson<Generated>(join(dir, "generated.json"));
  if (!generated) throw new Error(`${join(dir, "generated.json")} is missing`);
  return {
    generated,
    edits: readJson<Edits>(join(dir, "edits.json")) ?? {},
    source: readJson<Source>(join(dir, "source.json")) ?? { version: {}, read: "manual" },
    tests: readJson<Tests>(join(dir, "tests.json")) ?? { tests: [] },
  };
}

export function folderStamp(dir: string): string | null {
  if (!existsSync(join(dir, "generated.json"))) return null;
  return FILES.map((name) => statSync(join(dir, `${name}.json`), { throwIfNoEntry: false })?.mtimeMs ?? "").join(":");
}

export function readUserFolder(dir: string): Built {
  for (const name of FILES) {
    const file = join(dir, `${name}.json`);
    const problem = existsSync(file) ? fileProblem(file) : null;
    if (problem) throw new Error(problem);
  }
  const { generated, edits, source } = readFolder(dir);
  const shape = [...checkFile("generated", generated), ...checkFile("edits", edits), ...checkFile("source", source)];
  const { spec, problems } = shape.length ? { spec: null, problems: shape } : merge(generated, edits, source);
  if (spec) problems.push(...checkBuilt(spec));
  if (!spec || problems.length) throw new Error(problems[0]);
  return spec;
}
