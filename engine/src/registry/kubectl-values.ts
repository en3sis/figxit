import type { EngineValue, Place, Row } from "./values";

const WITH_VALUE = new Set([
  "-n",
  "--namespace",
  "--context",
  "--cluster",
  "--user",
  "--kubeconfig",
  "-l",
  "--selector",
  "-f",
  "--filename",
  "-k",
  "--kustomize",
  "-o",
  "--output",
  "--field-selector",
  "-c",
  "--container",
  "--sort-by",
  "--request-timeout",
  "--tail",
  "--since",
  "--since-time",
  "--limit-bytes",
]);
const CONNECTION = new Set(["--context", "--kubeconfig", "--cluster", "--user"]);
const SCOPE = new Set([...CONNECTION, "-n", "--namespace", "-l", "--selector"]);
const EVERYWHERE = new Set(["-A", "--all-namespaces"]);
const WORDS_BEFORE: Record<string, number> = { apply: 1, auth: 2, config: 1, create: 1, rollout: 1, set: 1 };
const NEEDS_RUNNING = new Set(["attach", "exec"]);

interface Line {
  command: string;
  words: string[];
  connection: string[];
  scope: string[];
}

function shortValue(word: string, command: string): [flag: string, value: string] | null {
  if (word.length < 3 || !/^-[^-]/.test(word)) return null;
  for (let i = 1; i < word.length; i++) {
    const flag = `-${word[i]}`;
    if (WITH_VALUE.has(flag) && !(flag === "-f" && command === "logs")) return [flag, word.slice(i + 1)];
  }
  return null;
}

export function readKubectl(tokens: string[]): Line {
  const line: Line = { command: "", words: [], connection: [], scope: [] };
  const keep = (flag: string, ...words: string[]) => {
    if (SCOPE.has(flag)) line.scope.push(...words);
    if (CONNECTION.has(flag)) line.connection.push(...words);
  };
  let skip = 0;
  for (let i = 1; i < tokens.length - 1; i++) {
    const word = tokens[i]!;
    const next = i + 1 < tokens.length - 1 ? tokens[i + 1] : undefined;
    if (!word.startsWith("-")) {
      if (!line.command) {
        line.command = word;
        skip = WORDS_BEFORE[word] ?? 0;
      } else if (skip > 0) skip--;
      else if (word) line.words.push(word);
      continue;
    }
    const [flag, value] = word.startsWith("--") ? [word.split("=")[0]!, word.includes("=") ? word : ""] : (shortValue(word, line.command) ?? [word, ""]);
    if (EVERYWHERE.has(word)) line.scope.push(word);
    else if (value) keep(flag, word.startsWith("--") ? word : flag + value);
    else if (WITH_VALUE.has(flag) && !(flag === "-f" && line.command === "logs")) {
      if (next !== undefined) keep(flag, flag, next);
      i++;
    }
  }
  return line;
}

async function ask({ run }: Place, ...args: string[]): Promise<string[]> {
  const { stdout, status } = await run({ command: "kubectl", args });
  return status === 0 ? stdout.split("\n").map((line) => line.trim()).filter(Boolean) : [];
}

const bare = (name: string) => name.slice(name.indexOf("/") + 1);

async function named(type: string, tokens: string[], place: Place, ...filter: string[]): Promise<string[]> {
  return (await ask(place, ...readKubectl(tokens).scope, "get", type, ...filter, "-o", "name")).map(bare);
}

async function types(tokens: string[], place: Place): Promise<Row[]> {
  const typed = tokens.at(-1) ?? "";
  const slash = typed.indexOf("/");
  if (slash > 0) return (await named(typed.slice(0, slash), tokens, place)).map((name) => ({ name: typed.slice(0, slash + 1) + name }));
  return (await ask(place, ...readKubectl(tokens).connection, "api-resources", "-o", "name")).map((name) => ({ name }));
}

async function names(tokens: string[], place: Place): Promise<Row[]> {
  const [type, ...taken] = readKubectl(tokens).words;
  if (!type || type.includes("/")) return [];
  return (await named(type, tokens, place)).filter((name) => !taken.includes(name)).map((name) => ({ name }));
}

async function pods(tokens: string[], place: Place): Promise<Row[]> {
  const typed = tokens.at(-1) ?? "";
  if (typed.includes("/")) return types(tokens, place);
  const filter = NEEDS_RUNNING.has(readKubectl(tokens).command) ? ["--field-selector=status.phase=Running"] : [];
  return (await named("pods", tokens, place, ...filter)).map((name) => ({ name }));
}

async function containers(tokens: string[], place: Place): Promise<Row[]> {
  const { words, scope } = readKubectl(tokens);
  const target = words[0];
  if (!target) return [];
  const pod = target.includes("/") ? target : `pod/${target}`;
  const path = '{range .spec.containers[*]}{.name}{"\\n"}{end}{range .spec.template.spec.containers[*]}{.name}{"\\n"}{end}';
  return (await ask(place, ...scope, "get", pod, "-o", `jsonpath=${path}`)).map((name) => ({ name, description: "Container" }));
}

async function workloads(tokens: string[], place: Place): Promise<Row[]> {
  return (await ask(place, ...readKubectl(tokens).scope, "get", "deployments,daemonsets,statefulsets", "-o", "name")).map((name) => ({ name }));
}

export const KUBECTL_VALUES: Record<string, EngineValue> = {
  "kubectl-types": types,
  "kubectl-names": names,
  "kubectl-pods": pods,
  "kubectl-containers": containers,
  "kubectl-workloads": workloads,
};
