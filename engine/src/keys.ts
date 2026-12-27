export const ACTIONS = ["next", "previous", "insert", "run", "close", "update"] as const;
export type Action = (typeof ACTIONS)[number];
export type KeyTable = Record<Action, string[]>;

export const DEFAULT_KEYS: KeyTable = { next: ["down"], previous: ["up"], insert: ["tab"], run: ["enter"], close: ["escape"], update: ["ctrl-o"] };

const NAMED = ["tab", "shift-tab", "enter", "escape", "up", "down", "left", "right"];
const TAKEN = "cimqsxz";

export function keyName(name: string): boolean {
  if (NAMED.includes(name)) return true;
  const ctrl = /^ctrl-([a-z])$/.exec(name);
  return ctrl !== null && !TAKEN.includes(ctrl[1]!);
}

export function keyList(value: string): string[] {
  return value.split(",").map((name) => name.trim().toLowerCase()).filter(Boolean);
}

export function validKeys(action: Action, value: string): boolean {
  const names = keyList(value);
  return names.length > 0 && names.every(keyName) && new Set(names).size === names.length && (action === "close" || !names.includes("escape"));
}

export const keyProblem = (action: Action) =>
  `keys-${action} must be keys separated by commas: tab, shift-tab, enter, up, down, left, right${action === "close" ? ", escape" : ""}, or ctrl- and a letter other than c, i, m, q, s, x, z`;

export function keyTable(chosen: Partial<Record<Action, string>>): KeyTable {
  const table = {} as KeyTable;
  const claimed = new Set<string>();
  for (const action of ACTIONS) {
    const value = chosen[action];
    table[action] = value === undefined ? [] : keyList(value).filter((name) => !claimed.has(name));
    for (const name of table[action]) claimed.add(name);
  }
  for (const action of ACTIONS) if (chosen[action] === undefined) table[action] = DEFAULT_KEYS[action].filter((name) => !claimed.has(name));
  if (!table.close.includes("escape")) table.close.push("escape");
  return table;
}

export function clash(action: Action, value: string, chosen: Partial<Record<Action, string>>): string | null {
  const names = keyList(value);
  for (const other of ACTIONS) {
    if (other === action || chosen[other] === undefined) continue;
    const shared = keyList(chosen[other]!).find((name) => names.includes(name));
    if (shared) return `${shared} is already in keys-${other}`;
  }
  return null;
}

const ZSH: Record<string, string[]> = {
  tab: ["\\t"],
  "shift-tab": ["\\e[Z"],
  enter: ["\\r"],
  up: ["\\e[A", "\\eOA"],
  down: ["\\e[B", "\\eOB"],
  left: ["\\e[D", "\\eOD"],
  right: ["\\e[C", "\\eOC"],
};

const BASH: Record<string, string[]> = {
  tab: ["\\C-i"],
  "shift-tab": ["\\e[Z"],
  enter: ["\\C-m", "\\C-j"],
  up: ["\\e[A", "\\eOA"],
  down: ["\\e[B", "\\eOB"],
  left: ["\\e[D", "\\eOD"],
  right: ["\\e[C", "\\eOC"],
};

const FISH: Record<string, string[]> = { tab: ["tab", "ctrl-i"], enter: ["enter", "ctrl-m", "ctrl-j"] };

const ROLES: Record<"zsh" | "bash" | "fish", Record<Action, string>> = {
  zsh: { next: "figxit-down", previous: "figxit-up", insert: "figxit-tab", run: "figxit-enter", close: "figxit-close", update: "figxit-update" },
  bash: { next: "move down", previous: "move up", insert: "tab", run: "enter", close: "move esc", update: "offer" },
  fish: { next: "move down", previous: "move up", insert: "tab", run: "enter", close: "move esc", update: "" },
};

function sequences(shell: "zsh" | "bash" | "fish", name: string): string[] {
  const ctrl = /^ctrl-([a-z])$/.exec(name)?.[1];
  if (shell === "fish") return FISH[name] ?? [name];
  if (ctrl) return [shell === "zsh" ? `\\x${(ctrl.charCodeAt(0) - 96).toString(16).padStart(2, "0")}` : `\\C-${ctrl}`];
  return (shell === "zsh" ? ZSH : BASH)[name]!;
}

export function shellKeys(shell: "zsh" | "bash" | "fish", table: KeyTable): string {
  const pairs: [string, string][] = [];
  const lent = ACTIONS.some((action) => table[action].includes("ctrl-j")) ? sequences(shell, "ctrl-j") : [];
  for (const action of ACTIONS) {
    if (!ROLES[shell][action]) continue;
    for (const name of table[action]) {
      if (name === "escape") {
        if (shell === "zsh") pairs.push(["\\e", "figxit-esc"], ["\\e\\e", "figxit-esc-esc"]);
        if (shell === "fish") pairs.push(["escape", "esc"]);
        continue;
      }
      for (const sequence of sequences(shell, name)) if (name !== "enter" || !lent.includes(sequence)) pairs.push([sequence, ROLES[shell][action]]);
    }
  }
  if (shell === "zsh") return `typeset -gA _figxit_keys=(${pairs.map(([key, role]) => `$'${key}' ${role}`).join(" ")})`;
  if (shell === "bash") return `declare -gA _figxit_nav=(${pairs.map(([key, role]) => `['${key}']='${role}'`).join(" ")})`;
  return [`set -g _figxit_keys ${pairs.map(([key]) => key).join(" ")}`, `set -g _figxit_handlers ${pairs.map(([, role]) => `'${role}'`).join(" ")}`].join("\n");
}
