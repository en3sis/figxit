import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SPECS = {
  bun: '{ name: "bun", subcommands: [{ name: "add" }, { name: "build" }, { name: "remove" }, { name: "run" }] }',
  cat: '{ name: "cat", args: { template: "filepaths", isVariadic: true } }',
  cd: '{ name: "cd", args: { template: "folders", suggestions: [{ name: "../", insertValue: "../", priority: 80 }] } }',
  docker: '{ name: "docker", subcommands: [{ name: "run", options: [{ name: "--name", args: { name: "name" } }] }] }',
  git: '{ name: "git", options: [{ name: "--bare" }, { name: "--version" }], subcommands: [{ name: "status" }, { name: "checkout", args: { name: "branch", generators: { script: ["git", "branch", "--format=%(refname:short)"], splitOn: "\\n" } } }] }',
  ls: '{ name: "ls", options: [{ name: "-a" }, { name: "--color" }], args: { template: "filepaths" } }',
  make: '{ name: "make", options: [{ name: "-B" }], args: { name: "target" } }',
  rm: '{ name: "rm", options: [{ name: "-d" }, { name: "-r" }], args: { template: "filepaths", isVariadic: true } }',
  wc: '{ name: "wc", args: { template: "filepaths", isVariadic: true } }',
};

export function writeSpecs(folder: string, specs: Record<string, string> = {}) {
  mkdirSync(folder, { recursive: true });
  chmodSync(folder, 0o755);
  for (const [name, body] of Object.entries({ ...SPECS, ...specs })) writeFileSync(join(folder, `${name}.js`), `export default ${body};\n`, { mode: 0o644 });
}
