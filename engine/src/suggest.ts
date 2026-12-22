import { statSync } from "node:fs";
import { resolve } from "node:path";
import { expandCommandWords, type Aliases } from "./aliases";
import { commandList, settings } from "./config";
import { ICONS, type Icon } from "./brands";
import { installedPrograms } from "./figxit";
import { escapePath, fileCandidates, lookup, pathExists, queryHead, shellPath, type GenContext, type Lookup } from "./generators";
import type { History, TokenStat } from "./history";
import { projectCandidates, repoRoot, type Candidate } from "./sources";
import { argumentIcon, commandIcon, emit, findOption, loadSpec, locate, nodes, toCandidate, type Emitted, type Spec } from "./specs";
import { commandWords, keyword, RESERVED, scan } from "./tokenize";
import { CAUTION, cautious } from "./verbs";

export interface Suggestion {
  items: Candidate[];
  remove: number;
  tokenStart: number;
  lead?: number;
  note?: string;
}

interface Result {
  now: Suggestion | null;
  more: Promise<Suggestion | null> | null;
}

interface Password {
  option: string;
  values?: string;
}

const MAX_ITEMS = 40;
const SUBSTRING = 0.4;
const WORD_START = /[-_./ ]/;
const MAX_TOKEN = 48;
const UNSAFE = /['"`$\\*?<>!{}\[\]]/;
const SHELL = /['"`$\\*?<>!{}\[\];&|()\n]/;
const BARE = /[\s#]/;
const OPTION_VALUE = /^(--?[^\s=]+)=/;
const SECRET =
  /(key|token|secret|passwd|password|pass|pwd|pw|auth|bearer|credential)s?(?![a-z])[\w.-]*[=:]|:\/\/[^\/@\s]+:[^@\s]+@|^-u[^\s:]+:.|^(gh[pousr]_|github_pat_|sk-|xox[abprs]-|AKIA|eyJ)|^[A-Za-z0-9+_=-]{32,}$/i;
const SECRET_FLAG = /^(-[pua]|--?(password|passwd|passphrase|pass|token|secret|key|apikey|api-key|auth|bearer|user))$/i;
const SECRET_ARG = /pass|secret|token/i;
const PASSWORDS: Record<string, Password> = {
  "7z": { option: "-p" },
  mariadb: { option: "-p", values: "DPSehu" },
  "mariadb-admin": { option: "-p", values: "PSchiuw" },
  "mariadb-dump": { option: "-p", values: "DPSThjruw" },
  mysqladmin: { option: "-p", values: "PSchiuw" },
  mysqldump: { option: "-p", values: "DPSThjruw" },
  sshpass: { option: "-p", values: "Pdf" },
  zip: { option: "-P" },
};

function passwordOf(command: string | undefined): Password | undefined {
  return command !== undefined && Object.hasOwn(PASSWORDS, command) ? PASSWORDS[command] : undefined;
}

function takesSecret(path: Spec[], command: string | undefined, option: string): boolean {
  if (passwordOf(command)?.option === option) return true;
  return nodes(findOption(path, option)?.args).some((arg) => SECRET_ARG.test(arg.name ?? ""));
}

function takesValue(path: Spec[], command: string | undefined, letter: string): boolean {
  const option = findOption(path, `-${letter}`);
  if (option) return nodes(option.args).length > 0;
  const values = passwordOf(command)?.values;
  return values === undefined || values.includes(letter);
}

function secretCheck(previous: string | undefined, path: Spec[], command: string | undefined): (token: string) => boolean {
  const letters = new Map<string, "secret" | "value" | "flag">();
  const letterOf = (letter: string) => {
    let kind = letters.get(letter);
    if (kind === undefined) {
      kind = takesSecret(path, command, `-${letter}`) ? "secret" : takesValue(path, command, letter) ? "value" : "flag";
      letters.set(letter, kind);
    }
    return kind;
  };
  const secretEnd = (word: string) => {
    if (!/^-[^-]/.test(word)) return -1;
    for (let i = 1; i < word.length; i++) {
      const kind = letterOf(word[i]!);
      if (kind === "secret") return i + 1;
      if (kind === "value") return -1;
    }
    return -1;
  };
  let afterSecret: boolean | undefined;
  return (token) => {
    if (SECRET.test(token)) return true;
    afterSecret ??=
      previous !== undefined && (SECRET_FLAG.test(previous) || takesSecret(path, command, previous) || secretEnd(previous) === previous.length);
    if (afterSecret) return true;
    const end = secretEnd(token);
    return end > 0 && end < token.length;
  };
}

export function secretLike(token: string, previous?: string, path: Spec[] = [], command?: string): boolean {
  return secretCheck(previous, path, command)(token);
}
const EMPTY: Result = { now: null, more: null };
const FOLDS: Record<string, string> = {
  "\u00b5": "μ", "ß": "ss", "ŉ": "ʼn", "ſ": "s", "\u0345": "ι", "ς": "σ", "ϐ": "β", "ϑ": "θ", "ϕ": "φ", "ϖ": "π", "ϰ": "κ", "ϱ": "ρ", "ϵ": "ε",
  "և": "եւ", "ᲀ": "в", "ᲁ": "д", "ᲂ": "о", "ᲃ": "с", "ᲄ": "т", "ᲅ": "т", "ᲆ": "ъ", "ᲇ": "ѣ", "ᲈ": "ꙋ", "ẚ": "aʾ",
  "ﬀ": "ff", "ﬁ": "fi", "ﬂ": "fl", "ﬃ": "ffi", "ﬄ": "ffl", "ﬅ": "st", "ﬆ": "st", "ﬓ": "մն", "ﬔ": "մե", "ﬕ": "մի", "ﬖ": "վն", "ﬗ": "մխ",
};
const UNFOLDED = new RegExp(`[${Object.keys(FOLDS).join("")}]`, "g");
const DECOMPOSE = /[\u1e9b\u1f80-\u1fff]/;
const ASCII = /^[\x00-\x7f]*$/;

function fold(name: string): string {
  if (ASCII.test(name)) return name.toLowerCase();
  const lower = name.normalize("NFC").toLowerCase();
  return (DECOMPOSE.test(lower) ? lower.normalize("NFD") : lower).replace(UNFOLDED, (c) => FOLDS[c]!).normalize("NFC");
}

export function matchScore(label: string, prefix: string): number {
  if (prefix === "") return 1;
  const name = label.normalize("NFC");
  const typed = prefix.normalize("NFC");
  const a = fold(name);
  const b = fold(typed);
  if (a.startsWith(b)) return name.startsWith(typed) ? 1 : OTHER_CASE;
  const coverage = b.length / a.length;
  const at = a.indexOf(b);
  if (at > 0 && WORD_START.test(a[at - 1]!)) return 0.6 + 0.1 * coverage;
  if (at >= 0) return SUBSTRING + 0.1 * coverage;
  let index = 0;
  for (const c of a) {
    if (c === b[index]) index++;
    if (index === b.length) return 0.15 + 0.1 * coverage;
  }
  return 0;
}

const HOST = "SSH host";

function pathLike(token: string): boolean {
  return token.includes("/") || token.startsWith(".") || token.startsWith("~");
}

function iconFor(label: string, depth: number, command: string | undefined): Icon {
  if (depth === 0) return commandIcon(label) ?? (label === "make" ? ICONS.target : ICONS.command);
  if (label.startsWith("-")) return ICONS.flag;
  if (pathLike(label)) return label.endsWith("/") ? ICONS.folder : ICONS.file;
  return argumentIcon(command);
}


const COMMAND = /^[\w.+-]+$/;
const SHORT_OPTION = /^-[^-]/;
const OTHER_CASE = 0.9;

export function sameCommand(a: string, b: string, path = shellPath()): boolean {
  const [first, second] = [Bun.which(a, { PATH: path ?? "" }), Bun.which(b, { PATH: path ?? "" })];
  if (!first || !second) return false;
  try {
    const [x, y] = [statSync(first, { bigint: true }), statSync(second, { bigint: true })];
    return x.ino === y.ino && x.dev === y.dev;
  } catch {
    return false;
  }
}

function twinOf(merged: Map<string, Candidate>, token: string): Candidate | undefined {
  const lower = token.toLowerCase();
  for (const candidate of merged.values()) {
    if (candidate.label !== token && candidate.label.toLowerCase() === lower && sameCommand(candidate.label, token)) return candidate;
  }
  return undefined;
}

const FIRST_WORDS_MS = 60_000;
const firstSeen = new WeakMap<History, { key: string; at: number; stats: Map<string, TokenStat> }>();

function firstWords(history: History, cwd: string, now: number): Map<string, TokenStat> {
  const key = `${cwd}\0${history.version}`;
  const hit = firstSeen.get(history);
  if (hit && hit.key === key && Math.abs(now - hit.at) < FIRST_WORDS_MS) return hit.stats;
  const stats = history.nextTokens([], cwd, repoRoot(cwd, now), now);
  firstSeen.set(history, { key, at: now, stats });
  return stats;
}

const locals = new Map<string, { at: number; names: Set<string> }>();

function localBranches(cwd: string, now: number): Set<string> {
  const hit = locals.get(cwd);
  if (hit && now - hit.at < 10_000) return hit.names;
  let names = new Set<string>();
  try {
    const out = Bun.spawnSync(["git", "for-each-ref", "--format=%(refname:short)", "refs/heads"], { cwd, stdout: "pipe", stderr: "ignore", timeout: 1000 });
    if (out.exitCode === 0) names = new Set(out.stdout.toString().split("\n").filter(Boolean));
  } catch {}
  if (locals.size > 50) locals.clear();
  locals.set(cwd, { at: now, names });
  return names;
}

export async function suggest(
  buffer: string,
  cursor: number,
  cwd: string,
  history: History,
  now = Date.now(),
  aliases?: Aliases,
  stale = () => false,
  installed?: (command: string) => boolean,
): Promise<Result> {
  const result = await ahead(buffer, cursor, cwd, history, now, aliases, stale, installed);
  const missing = installed ? await uninstalled(buffer, cursor, aliases, installed) : null;
  if (!missing?.typed) return result;
  const mark = (list: Suggestion | null): Suggestion | null => (list ? { ...list, note: `${missing.name} isn't installed. Options come from its spec.` } : list);
  return { now: mark(result.now), more: result.more ? result.more.then(mark) : null };
}

async function ahead(
  buffer: string,
  cursor: number,
  cwd: string,
  history: History,
  now: number,
  aliases: Aliases | undefined,
  stale: () => boolean,
  installed?: (command: string) => boolean,
): Promise<Result> {
  const base = await inside(await complete(buffer, cursor, cwd, history, now, aliases, stale, installed), buffer, cursor, cwd, history, now, aliases, stale, installed);
  const head = buffer.slice(0, cursor);
  if (cursor !== buffer.length || !COMMAND.test(head) || keyword(head) || (installed && !installed(head)) || !(await loadSpec(head))) return base;

  const next = await complete(`${head} `, cursor + 1, cwd, history, now, aliases, stale, installed);
  const join = (list: Suggestion | null): Suggestion | null => {
    const rows = (list?.items ?? [])
      .filter((item) => item.pick && !item.run && !item.label.startsWith("-"))
      .filter((item) => item.icon !== ICONS.folder.icon && item.icon !== ICONS.file.icon)
      .map((item) => ({ ...item, insert: ` ${item.insert ?? `${item.label} `}` }));
    if (rows.length === 0) return null;
    const run: Candidate = { label: head, detail: "Run", score: 0, icon: "sf:return", tint: "3A3A3C", run: true };
    return { items: [run, ...rows].slice(0, MAX_ITEMS), remove: 0, tokenStart: cursor, lead: 1 };
  };
  const first = join(next.now);
  if (first) return { now: first, more: next.more ? next.more.then((list) => join(list) ?? first) : null };
  if (!next.more) return base;
  return {
    now: base.now,
    more: next.more.then(async (list) => join(list) ?? (base.more ? await base.more : base.now)),
  };
}

async function uninstalled(
  buffer: string,
  cursor: number,
  aliases: Aliases | undefined,
  installed: (command: string) => boolean,
): Promise<{ name: string; typed: boolean } | null> {
  const parsed = scan(buffer.slice(0, cursor));
  if (parsed.quoted) return null;
  const typed = commandWords(parsed.segments[parsed.segments.length - 1]!);
  const words = typed.length > 0 ? typed : parsed.prefix ? [parsed.prefix] : [];
  if (words.length === 0) return null;
  const expanded = expandCommandWords(words, aliases);
  const name = (await specOf(expanded[0])) ? expanded[0] : (await specOf(words[0])) ? words[0] : undefined;
  if (!name || keyword(name) || installed(name)) return null;
  return { name, typed: typed.length > 0 };
}

async function inside(
  base: Result,
  buffer: string,
  cursor: number,
  cwd: string,
  history: History,
  now: number,
  aliases?: Aliases,
  stale = () => false,
  installed?: (command: string) => boolean,
): Promise<Result> {
  const named = (list: Suggestion | null): number => {
    if (!list) return -1;
    const token = buffer.slice(list.tokenStart, cursor);
    if (token === "") return -1;
    return list.items.findIndex((item) => item.icon === ICONS.folder.icon && item.insert === `${token}/`);
  };
  let next: Promise<Result> | null = null;
  const merge = async (list: Suggestion | null, wait: boolean): Promise<Suggestion | null> => {
    const at = named(list);
    if (!list || at < 0) return list;
    next ??= complete(`${buffer.slice(0, cursor)}/${buffer.slice(cursor)}`, cursor + 1, cwd, history, now, aliases, stale, installed);
    const found = await next;
    const inner = (wait && found.more ? await found.more : null) ?? found.now;
    if (!inner) return list;
    const rest = list.items.filter((item, index) => index !== at && !item.run);
    const runs = inner.items.filter((item) => item.run);
    const below = inner.items.filter((item) => !item.run);
    return { ...list, items: [...runs, ...rest, ...below].slice(0, MAX_ITEMS) };
  };
  const first = await merge(base.now, false);
  if (base.more) return { now: first, more: base.more.then((list) => merge(list, true)) };
  const pending = next !== null && (await (next as Promise<Result>)).more !== null;
  return { now: first, more: pending ? merge(base.now, true) : null };
}

function specOf(command: string | undefined): Promise<Spec | null> {
  return !command || command.includes("/") ? Promise.resolve(null) : loadSpec(command);
}

async function complete(
  buffer: string,
  cursor: number,
  cwd: string,
  history: History,
  now: number,
  aliases?: Aliases,
  stale = () => false,
  installed?: (command: string) => boolean,
): Promise<Result> {
  const after = buffer[cursor];
  if (after !== undefined && after !== " " && after !== "\n") return EMPTY;

  const parsed = scan(buffer.slice(0, cursor));
  if (parsed.quoted || parsed.comment) return EMPTY;
  const prefix = parsed.prefix;
  const words = commandWords([...parsed.segments[parsed.segments.length - 1]!, prefix]).slice(0, -1);
  const depth = words.length;
  if (depth === 0 && prefix === "") return EMPTY;
  if (UNSAFE.test(prefix)) return EMPTY;

  const expanded = expandCommandWords(words, aliases);
  const expandedSpec = await specOf(expanded[0]);
  const typedSpec = expandedSpec || expanded === words ? null : await specOf(words[0]);
  const effectiveWords = typedSpec ? words : expanded;
  const command = effectiveWords[0];
  const spec = expandedSpec ?? typedSpec;
  const project = projectCandidates(effectiveWords, prefix, cwd);
  const optionWithValue = spec ? OPTION_VALUE.exec(prefix) : null;
  const optionHead = optionWithValue?.[0] ?? "";
  const valuePrefix = prefix.slice(optionHead.length);
  const valueWords = optionWithValue ? [...effectiveWords, optionWithValue[1]!] : effectiveWords;
  let position = spec ? await locate(spec, valueWords, cwd) : null;
  if (optionWithValue) position = position?.optionArg ? { ...position, optionArg: { ...position.optionArg, isOptional: false } } : null;
  const generated = !position?.arg?.debounce && nodes(position?.arg?.generators).some((generator) => !generator.template);
  if (position?.repeated && prefix === "" && !generated) return EMPTY;
  const emitted: Emitted | null = position ? emit(position, valuePrefix) : null;
  const known = depth === 0 && prefix !== "" && !prefix.includes("/") && !keyword(prefix) && (!installed || installed(prefix)) && (await loadSpec(prefix)) !== null;
  const programs = depth === 0 ? await installedPrograms(prefix) : [];
  if (stale()) return EMPTY;
  const stats = depth === 0 ? firstWords(history, cwd, now) : history.nextTokens(words, cwd, repoRoot(cwd, now), now);
  const covered = project.authoritative || spec !== null;
  const brand = argumentIcon(command);
  const takesHost = position !== null && !position.optionArg && /host/i.test(String(position.arg?.name ?? ""));
  const secret = secretCheck(words[depth - 1], position?.path ?? (spec ? [spec] : []), command);

  const files: Candidate[] = [];
  const slots: { found: Lookup; head: string; filtered: boolean }[] = [];
  if (emitted && !project.authoritative) {
    if (emitted.templates.has("filepaths") || emitted.templates.has("folders")) {
      files.push(...fileCandidates(valuePrefix, cwd, !emitted.templates.has("filepaths"), matchScore));
    }
    if (project.candidates.length === 0) {
      const plain = ![...valueWords, valuePrefix].some((word) => SHELL.test(word) || BARE.test(word));
      const ctx: GenContext = { tokens: [...valueWords, valuePrefix], cwd, prefix: valuePrefix, plain };
      for (const generator of emitted.generators) {
        slots.push({ found: lookup(generator, ctx, now), head: queryHead(generator, valuePrefix), filtered: generator.filtered === true });
      }
    }
  }

  const assemble = (dynamic: { item: unknown; head: string; filtered: boolean }[], complete: boolean): Suggestion | null => {
    const merged = new Map<string, Candidate>();
    const add = (candidate: Candidate | null) => {
      if (!candidate) return;
      const twin = merged.get(candidate.label);
      if (!twin || (twin.icon === ICONS.remote.icon && candidate.icon === ICONS.branch.icon)) merged.set(candidate.label, { ...candidate });
    };
    const pick = (candidate: Candidate) => add({ ...candidate, pick: true });
    const pickValue = (candidate: Candidate) => pick(withHead(candidate, optionHead));
    project.candidates.forEach(pick);
    for (const program of programs) pick(toCandidate(program, ICONS.command, "command")!);
    emitted?.statics.forEach(pickValue);
    for (const { item, head, filtered } of dynamic) {
      const candidate = toCandidate(item as never, brand, "suggestion");
      if (!candidate) continue;
      if (candidate.icon === ICONS.remote.icon && localBranches(cwd, now).has(candidate.label)) Object.assign(candidate, ICONS.branch, { detail: "Branch" });
      if (candidate.detail === HOST) Object.assign(candidate, ICONS.host);
      if (filtered) candidate.matched = true;
      if (candidate.icon === ICONS.folder.icon || candidate.icon === ICONS.file.icon) {
        const dotted = candidate.label.startsWith(".") && !candidate.label.startsWith("../");
        const typed = valuePrefix.slice(head.length);
        if (dotted && (!typed.startsWith(".") || typed.length < 2)) continue;
        candidate.score = Math.min(candidate.score, 0.65);
        const text = candidate.insert ?? `${candidate.label} `;
        if (!/[\\'"]/.test(text)) {
          const body = text.endsWith(" ") ? text.slice(0, -1) : text;
          candidate.insert = escapePath(body) + text.slice(body.length);
        }
      } else if (cautious(candidate.label)) {
        candidate.tint = CAUTION;
      }
      if (head !== "") {
        if (candidate.label === "../" && !/^(\.\.\/)+$/.test(head)) continue;
        if (candidate.insert === undefined && UNSAFE.test(candidate.label)) continue;
        candidate.insert = escapePath(head) + (candidate.insert ?? `${candidate.label} `);
        candidate.label = head + candidate.label;
        candidate.aliases = candidate.aliases?.map((name) => head + name);
      }
      pickValue(candidate);
    }
    files.forEach(pickValue);

    const claimed = new Set<string>();
    for (const candidate of merged.values()) {
      const names = candidate.aliases ?? [candidate.label];
      const folder = candidate.icon === ICONS.folder.icon && candidate.label.endsWith("/");
      for (const name of folder ? [...names, candidate.label.slice(0, -1)] : names) {
        const stat = stats.get(name);
        if (!stat || claimed.has(name)) continue;
        claimed.add(name);
        candidate.score += stat.score;
        if (stat.local > 0 || stat.count > 1) candidate.likely = true;
      }
    }

    const hostRow = takesHost ? { ...ICONS.host, detail: [...merged.values()].some((row) => row.detail === HOST) ? HOST : "" } : null;
    const closed = position !== null && !position.optionArg && position.allowSubcommands && nodes(position.node.subcommands).length > 0;
    const strict = (position?.optionArg ?? position?.arg)?.strict === true && (merged.size > 0 || !complete);
    for (const [token, stat] of stats) {
      if (claimed.has(token) || project.authoritative || closed || strict) continue;
      if (covered && stat.local === 0 && !emitted?.templates.has("history")) continue;
      if (token.length > MAX_TOKEN || SHELL.test(token) || BARE.test(token)) continue;
      if (secret(token)) continue;
      if (token.startsWith("-") !== prefix.startsWith("-")) continue;
      if (pathLike(token) && stat.local === 0) continue;
      if (depth === 0 && (stat.count < 2 || RESERVED.has(token) || matchScore(token, prefix) < 0.9)) continue;
      if (depth === 0 && installed && !installed(token) && !aliases?.get(token)) continue;
      if (depth > 0 && stat.local > 0 && emitted && !token.endsWith("/") && statSync(resolve(cwd, token), { throwIfNoEntry: false })?.isDirectory()) {
        const label = `${token}/`;
        const row = merged.get(label);
        if (row) row.score += stat.score;
        else add({ label, detail: "", pick: true, likely: true, score: stat.score, insert: escapePath(label), ...ICONS.folder });
        continue;
      }
      const twin = depth === 0 ? twinOf(merged, token) : undefined;
      if (twin) {
        twin.score += stat.score;
        continue;
      }
      add({
        label: token,
        detail: "",
        pick: depth === 0,
        score: stat.score,
        ...iconFor(token, depth, command),
        ...(hostRow && !token.startsWith("-") ? { ...hostRow, ...(cautious(token) ? { tint: CAUTION } : {}) } : {}),
      });
    }

    let exact: Candidate | undefined;
    const word = prefix.normalize("NFC");
    const folded = fold(prefix);
    if (prefix !== "") {
      for (const candidate of merged.values()) {
        if (candidate.label.normalize("NFC") === word || candidate.aliases?.includes(prefix)) {
          exact = candidate;
          break;
        }
      }
    }
    const here = /(^|\/)\.\.?$/.test(prefix);
    if (!exact && (known || here)) exact = { label: prefix, detail: "", score: 0 };
    if (!exact && prefix.endsWith("/")) {
      for (const candidate of merged.values()) {
        const path = candidate.icon === ICONS.folder.icon || candidate.icon === ICONS.file.icon;
        if (path && candidate.label.startsWith(prefix)) {
          exact = { label: prefix, detail: "", score: 0 };
          break;
        }
      }
    }
    const held = exact?.hold === true;

    let items: Candidate[] = [];
    let prefixed = false;
    const dashes = prefix === "-" || prefix === "--";
    const matches = new Map<Candidate, number>();
    for (const candidate of merged.values()) {
      const kept = candidate === exact && exact.group !== undefined;
      if (candidate === exact && !kept) continue;
      if (depth === 0 && candidate.label !== prefix && fold(candidate.label) === folded) continue;
      if (candidate.insert === undefined && ((candidate.label === prefix && !kept) || UNSAFE.test(candidate.label))) continue;
      const names = [candidate.label, ...(candidate.aliases ?? [])];
      const scores = names.map((name) => matchScore(name, prefix)).filter((score) => score !== OTHER_CASE || !SHORT_OPTION.test(prefix));
      const match = candidate.matched ? 1 : Math.max(0, ...scores);
      if (match === 0 || (depth === 0 && match < 0.9)) continue;
      const item = { ...candidate, score: candidate.score * match };
      if (match >= 0.9) prefixed = true;
      if (match < 0.9 || dashes) item.pick = item.likely = false;
      matches.set(item, match);
      items.push(item);
    }
    const own = [folded, `${folded}/`];
    const sibling = (item: Candidate) => (item.icon === ICONS.folder.icon || item.icon === ICONS.file.icon) && !own.includes(fold(item.label));
    if (!exact && valuePrefix !== "" && items.some(sibling) && pathExists(valuePrefix, cwd)) exact = { label: prefix, detail: "", score: 0 };
    if (prefix !== "") {
      const best = prefixed || exact ? 0.9 : [...matches.values()].some((match) => match >= SUBSTRING) ? SUBSTRING : 0;
      items = items.filter((item) => matches.get(item)! >= best);
    }
    if (items.length === 0 && (!exact || held || here)) return null;

    const filesFirst = emitted !== null && emitted.templates.has("filepaths") && prefersFiles(command, emitted);
    items = rank(items, (item) => matches.get(item)!, depth === 0, filesFirst);
    if (exact && !held)
      items.unshift({
        label: prefix,
        detail: "Run",
        score: 0,
        icon: "sf:return",
        tint: exact.tint === CAUTION ? CAUTION : "3A3A3C",
        run: true,
      });
    return { items: items.slice(0, MAX_ITEMS), remove: cursor - parsed.tokenStart, tokenStart: parsed.tokenStart };
  };

  const tagged = (items: unknown[], slot: { head: string; filtered: boolean }) =>
    items.map((item) => ({ item, head: slot.head, filtered: slot.filtered }));
  const cached = slots.flatMap((slot) => tagged(slot.found.value ?? [], slot));
  const pending = slots.some((slot) => slot.found.refresh);
  return {
    now: assemble(cached, !pending),
    more: pending
      ? Promise.all(
          slots.map(async (slot) => tagged(await (slot.found.refresh ?? slot.found.value ?? []), slot)),
        ).then((lists) => assemble(lists.flat(), true))
      : null,
  };
}

function prefersFiles(command: string | undefined, emitted: Emitted): boolean {
  const all = settings();
  if (command && commandList(all["folders-first"].value).includes(command)) return false;
  if (command && commandList(all["files-first"].value).includes(command)) return true;
  return !emitted.templates.has("folders") && emitted.statics.length === 0 && emitted.generators.length === 0;
}

export function rank(items: Candidate[], matchOf: (item: Candidate) => number, commandNames: boolean, filesFirst = false): Candidate[] {
  const kind = (item: Candidate) => {
    const match = matchOf(item);
    return match >= 1 ? 0 : match >= 0.9 ? 1 : match >= SUBSTRING ? 2 : 3;
  };
  const shorter = (a: Candidate, b: Candidate) => (commandNames ? a.label.length - b.label.length : 0);
  const group = (item: Candidate) => (filesFirst && item.icon !== ICONS.file.icon ? 1 : 0);
  return items.sort((a, b) => kind(a) - kind(b) || group(a) - group(b) || b.score - a.score || shorter(a, b) || a.label.localeCompare(b.label));
}

function withHead(candidate: Candidate, head: string): Candidate {
  if (head === "") return candidate;
  return {
    ...candidate,
    label: head + candidate.label,
    aliases: candidate.aliases?.map((name) => head + name),
    insert: head + (candidate.insert ?? `${candidate.label} `),
  };
}
