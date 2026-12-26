import { readdirSync, readFileSync } from "node:fs";
import { constants, homedir } from "node:os";
import { join } from "node:path";
import type { EngineValue, Place, Row } from "./values";

const MAX_READ = 1_000_000;
const HASHED = /^\|/;
const NOT_A_HOST = /[*?!]/;
const SHORTEST_PACKAGE = 2;
const MOST_PACKAGES = 500;

function readHome(name: string): string {
  try {
    return readFileSync(join(homedir(), name), "utf8").slice(0, MAX_READ);
  } catch {
    return "";
  }
}

async function lines(run: Place["run"], command: string, ...args: string[]): Promise<string[]> {
  const { stdout, status } = await run({ command, args });
  return status === 0 ? stdout.split("\n").map((line) => line.trim()).filter(Boolean) : [];
}

export function hostsIn(config: string, known: string): string[] {
  const named = [...config.matchAll(/^\s*Host(?:\s+|\s*=\s*)(.+)$/gim)].flatMap(([, names]) => names!.trim().split(/\s+/)).filter((name) => !NOT_A_HOST.test(name));
  const seen = known.split("\n").flatMap((line) => {
    const word = line.trim().replace(/^@\S+\s+/, "").split(/\s+/)[0] ?? "";
    return word === "" || word.startsWith("#") || HASHED.test(word) ? [] : word.split(",").map((name) => name.replace(/^\[(.+)\](?::\d+)?$/, "$1"));
  });
  return [...new Set([...named, ...seen])].filter((name) => !NOT_A_HOST.test(name));
}

async function sshHosts(tokens: string[]): Promise<Row[]> {
  const typed = tokens.at(-1) ?? "";
  const user = typed.slice(0, typed.lastIndexOf("@") + 1);
  return hostsIn(readHome(".ssh/config"), readHome(".ssh/known_hosts")).map((name) => ({ name: user + name, description: "SSH host" }));
}

export function programName(command: string): string {
  return command.startsWith("/") ? command.slice(command.lastIndexOf("/") + 1) : command;
}

async function processes(_tokens: string[], { run }: Place): Promise<Row[]> {
  return (await lines(run, "ps", "-axo", "pid=,comm=")).flatMap((line) => {
    const [, pid, path] = /^(\d+)\s+(.+)$/.exec(line) ?? [];
    return pid ? [{ name: pid, displayName: `${pid} (${programName(path!)})`, description: path }] : [];
  });
}

async function processNames(_tokens: string[], { run }: Place): Promise<Row[]> {
  const names = (await lines(run, "ps", "-axo", "comm=")).map(programName);
  return [...new Set(names)].filter((name) => name && !/^[([-]/.test(name)).map((name) => ({ name, description: "Running process" }));
}

const NUMBERS = Object.entries(constants.signals);

async function signals(): Promise<Row[]> {
  return NUMBERS.map(([name, number]) => ({ name: name.replace(/^SIG/, ""), description: `Signal ${number}` }));
}

async function accounts({ run }: Place, kind: "Users" | "Groups"): Promise<Row[]> {
  const about = kind === "Users" ? "User" : "Group";
  const found =
    process.platform === "darwin"
      ? (await lines(run, "dscl", ".", "-list", `/${kind}`, kind === "Users" ? "UniqueID" : "PrimaryGroupID")).map((line) => line.split(/\s+/))
      : (await lines(run, "getent", kind === "Users" ? "passwd" : "group")).map((line) => [line.split(":")[0], line.split(":")[2]]);
  return found.filter(([name]) => name && !name.startsWith("_")).map(([name, id]) => ({ name: name!, description: `${about} ${id ?? ""}`.trim() }));
}

async function owners(tokens: string[], place: Place): Promise<Row[]> {
  const typed = tokens.at(-1) ?? "";
  const at = typed.indexOf(":");
  if (at < 0) return accounts(place, "Users");
  return (await accounts(place, "Groups")).map((row) => ({ ...row, name: typed.slice(0, at + 1) + row.name }));
}

async function directoryPaths(tokens: string[], { run }: Place): Promise<Row[]> {
  const typed = tokens.at(-1) ?? "";
  const folder = typed.slice(0, typed.lastIndexOf("/") + 1) || "/";
  const source = tokens[1] && !tokens[1].startsWith("-") ? tokens[1] : ".";
  return (await lines(run, "dscl", source, "-list", folder)).map((name) => ({ name: folder + name, description: "Directory record" }));
}

const variableNames = ({ env }: Place) => Object.keys(env ?? {}).sort();

async function variables(_tokens: string[], place: Place): Promise<Row[]> {
  return variableNames(place).map((name) => ({ name, description: "Environment variable" }));
}

async function variableReferences(_tokens: string[], place: Place): Promise<Row[]> {
  return variableNames(place).map((name) => ({ name: `$${name}`, description: "Environment variable" }));
}

async function commands(_tokens: string[], { env }: Place): Promise<Row[]> {
  const names = new Set<string>();
  for (const folder of (env?.PATH ?? "").split(":").filter((folder) => folder.startsWith("/"))) {
    try {
      for (const name of readdirSync(folder)) if (!name.startsWith(".")) names.add(name);
    } catch {}
  }
  return [...names].map((name) => ({ name, description: "Command" }));
}

async function aptPackages(tokens: string[], { run }: Place): Promise<Row[]> {
  const typed = tokens.at(-1) ?? "";
  if (typed.length < SHORTEST_PACKAGE || typed.startsWith("-")) return [];
  return (await lines(run, "apt-cache", "pkgnames", typed)).slice(0, MOST_PACKAGES).map((name) => ({ name, description: "Package" }));
}

async function installedAptPackages(_tokens: string[], { run }: Place): Promise<Row[]> {
  return (await lines(run, "dpkg-query", "--show", "--showformat", "${Package} ${binary:Summary}\n")).map((line) => {
    const at = line.indexOf(" ");
    return at < 0 ? { name: line, description: "Installed package" } : { name: line.slice(0, at), description: line.slice(at + 1) };
  });
}

export const SYSTEM_VALUES: Record<string, EngineValue> = {
  "ssh-hosts": sshHosts,
  processes,
  "process-names": processNames,
  signals,
  users: (_tokens, place) => accounts(place, "Users"),
  groups: (_tokens, place) => accounts(place, "Groups"),
  owners,
  "directory-paths": directoryPaths,
  variables,
  "variable-references": variableReferences,
  commands,
  "apt-packages": aptPackages,
  "apt-installed": installedAptPackages,
};

export const VALUE_TRIGGERS: Record<string, string | { on: "change" }> = { "apt-packages": { on: "change" }, owners: ":", "directory-paths": "/", "ssh-hosts": "@", "kubectl-types": "/", "kubectl-pods": "/" };
