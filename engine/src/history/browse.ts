import { setSetting, settings } from "../config";
import { keyName } from "../inline";
import { tilde } from "../paths";
import type { Io } from "../prompt";
import { frame, pad, type Line } from "../screen";
import { ignoreList, literal, matcher } from "./secrets";
import type { Group, Store } from "./store";

export const VIEWS = ["Recent", "Most run", "This folder", "Failed"] as const;
type View = (typeof VIEWS)[number];

type Action = { label: string; note: string; ask: string; run(): string };

interface State {
  view: number;
  search: string;
  at: number;
  open: Group | null;
  action: number;
  asking: boolean;
  said: string;
}

export function oneLine(command: string): string {
  return command.replaceAll("\n", " ¶ ").replace(/[\x00-\x1f\x7f-\x9f]/g, " ");
}

export function ago(ts: number, now = Date.now()): string {
  const minutes = Math.max(0, Math.floor((now - ts) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
  const days = Math.floor(minutes / 1440);
  if (days < 60) return `${days}d ago`;
  return days < 730 ? `${Math.floor(days / 30)}mo ago` : `${Math.floor(days / 365)}y ago`;
}

export function took(ms: number | null): string {
  if (ms === null || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60_000);
  return minutes < 60 ? `${minutes}m ${Math.floor((ms % 60_000) / 1000)}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function short(text: string, width: number): string {
  if (Bun.stringWidth(text) <= width) return text;
  let out = "";
  for (const char of text) {
    if (Bun.stringWidth(out + char) > width - 1) break;
    out += char;
  }
  return `${out}…`;
}

function folderText(path: string, width: number): string {
  const text = tilde(path);
  return Bun.stringWidth(text) <= width ? text : `…${text.slice(1 - width)}`;
}

const right = (text: string, width: number) => " ".repeat(Math.max(0, width - Bun.stringWidth(text))) + text;

const NUMBERS = 8;
const LAST = 10;

export function columns(width: number): { command: number; numbers: boolean; folder: number } {
  const numbers = width >= 60;
  const left = width - LAST - (numbers ? 3 * NUMBERS : 0);
  const folder = width >= 90 ? Math.min(40, Math.floor(left * 0.4)) : 0;
  return { command: left - folder - (folder ? 3 : 0), numbers, folder };
}

export function headings(width: number): string {
  const { command, numbers, folder } = columns(width);
  return `${pad("Command", command)}${numbers ? right("Runs", NUMBERS) + right("Failed", NUMBERS) + right("Took", NUMBERS) : ""}${right("Last run", LAST)}${folder ? "   Folder" : ""}`;
}

export function groupText(group: Group, width: number, name = (text: string) => text, rest = (text: string) => text): string {
  const { command, numbers, folder } = columns(width);
  const text = short(oneLine(group.command), command - 1);
  const facts = `${numbers ? right(group.runs.toLocaleString("en-US"), NUMBERS) + right(group.failed ? group.failed.toLocaleString("en-US") : "", NUMBERS) + right(took(group.duration), NUMBERS) : ""}${right(ago(group.last), LAST)}${folder ? `   ${folderText(group.cwd, folder)}` : ""}`;
  return `${name(text)}${" ".repeat(command - Bun.stringWidth(text))}${rest(facts)}`;
}

export function matching(groups: Group[], search: string): Group[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return groups;
  const phrase = words.join(" ");
  const found = groups.filter((group) => words.every((word) => group.command.toLowerCase().includes(word)));
  const together = (group: Group) => group.command.toLowerCase().includes(phrase);
  return [...found.filter(together), ...found.filter((group) => !together(group))];
}

function loaded(store: Store, view: View, cwd: string): Group[] {
  if (view === "This folder") return store.groups(cwd);
  const groups = store.groups();
  if (view === "Most run") return groups.sort((a, b) => b.runs - a.runs);
  return view === "Failed" ? groups.filter((group) => group.failed > 0) : groups;
}

export function ignorePattern(store: Store, pattern: string): { error: string | null; deleted: number } {
  const list = settings()["history-ignore"].value.split(",").map((part) => part.trim()).filter(Boolean);
  const error = list.includes(pattern) ? null : setSetting("history-ignore", [...list, pattern].join(", "));
  return { error, deleted: error ? 0 : store.forget(ignoreList(pattern)[0]!) };
}

export function runsText(count: number): string {
  return `${count.toLocaleString("en-US")} run${count === 1 ? "" : "s"}`;
}

function actions(store: Store, groups: Group[], group: Group): Action[] {
  const ignore = (label: string, pattern: string): Action => {
    const test = matcher(pattern);
    const runs = groups.reduce((sum, entry) => sum + (test(entry.command) ? entry.runs : 0), 0);
    return {
      label,
      note: `Deletes ${runsText(runs)} and stops recording it`,
      ask: `Delete ${runsText(runs)} and stop recording? Enter again`,
      run: () => {
        const { error, deleted } = ignorePattern(store, pattern);
        return error ? `! ${error}` : `Deleted ${runsText(deleted)} · ${pattern} is never recorded`;
      },
    };
  };
  const exact = literal(group.command);
  const program = /^[\w.+@~/-]+(?=\s|$)/.exec(group.command)?.[0];
  return [
    { label: "Delete", note: `Deletes ${runsText(group.runs)}`, ask: `Delete ${runsText(group.runs)}? Enter again`, run: () => `Deleted ${runsText(store.forget((line) => line === group.command))}` },
    ...(exact ? [ignore("Never record this command", exact)] : []),
    ...(program ? [ignore(`Never record ${short(program, 24)}`, `${program} *`)] : []),
  ];
}

export async function browse(io: Io, store: Store, cwd: string, color: boolean, nerdFont: () => boolean): Promise<number> {
  const state: State = { view: 0, search: "", at: 0, open: null, action: 0, asking: false, said: "" };
  let everything = store.groups();
  let groups = loaded(store, VIEWS[0], cwd);
  let found = groups;
  let choices: Action[] = [];
  const reload = () => {
    everything = store.groups();
    groups = loaded(store, VIEWS[state.view]!, cwd);
    refilter();
  };
  const refilter = () => {
    found = matching(groups, state.search);
    state.at = Math.max(0, Math.min(state.at, found.length - 1));
  };
  const draw = () => {
    const [width, height] = [io.width(), io.height()];
    const { colors, icons, p, title, finish } = frame({ width, height, background: io.background ?? "", color, ink: io.ink }, nerdFont);
    const line = (text: string, band = false): Line => ({ text, band });
    const key = (name: "move" | "enter" | "esc") => keyName(icons, name);
    const lines: Line[] = [];
    let keys: [string, string][];
    if (state.open) {
      const group = state.open;
      lines.push(line(title(["History", "Command"], "")), line(""), line(`  ${p("1", oneLine(group.command))}`), line(""));
      const fact = (name: string, value: string) => lines.push(line(`  ${p(colors.dim, pad(name, 11))}${value}`));
      fact("Runs", `${group.runs.toLocaleString("en-US")}${group.failed ? ` · ${group.failed.toLocaleString("en-US")} failed` : ""}`);
      if (group.duration !== null) fact("Took", `${took(group.duration)}${group.runs > 1 ? " on average" : ""}`);
      const detail = store.detail(group.command);
      for (const [at, folder] of detail.folders.entries()) fact(at === 0 ? "Folders" : "", `${tilde(folder.cwd)} ${p(colors.dim, `· ${folder.runs.toLocaleString("en-US")}`)}`);
      for (const [at, run] of detail.recent.entries()) fact(at === 0 ? "Last runs" : "", [ago(run.ts), run.exit === -1 ? "" : `exit ${run.exit}`, took(run.duration)].filter(Boolean).join(" · "));
      lines.push(line(""));
      for (const [at, choice] of choices.entries()) {
        const here = at === state.action;
        lines.push(line(`${here ? p(colors.accent, "›") : " "} ${p("1", pad(choice.label, 38))}${here && state.asking ? p(colors.accent, choice.ask) : p(colors.dim, choice.note)}`, here));
      }
      keys = [[key("move"), "move"], [key("enter"), state.asking ? "confirm" : "choose"], [key("esc"), state.asking ? "cancel" : "back"]];
      io.write(screen(finish(lines, 3, [], keys)));
      return;
    }
    const tabs = VIEWS.map((name, at) => (at === state.view ? p(`1;${colors.accent}`, name) : p(colors.dim, name))).join("   ");
    lines.push(
      line(title(["History"], state.said || `${found.length.toLocaleString("en-US")} commands · ${runsText(found.reduce((sum, group) => sum + group.runs, 0))}`)),
      line(`  ${tabs}`),
      line(`  ${p(colors.dim, "Search")}  ${state.search}${p(colors.accent, "_")}`),
      line(""),
      line(`  ${p(colors.dim, headings(width - 3))}`),
    );
    const room = Math.max(1, height - lines.length - 2);
    const top = Math.min(Math.max(0, state.at - Math.floor(room / 2)), Math.max(0, found.length - room));
    for (const [index, group] of found.slice(top, top + room).entries()) {
      const here = top + index === state.at;
      lines.push(line(`${here ? p(colors.accent, "›") : " "} ${groupText(group, width - 3, (text) => (here ? p("1", text) : text), (text) => p(colors.dim, text))}`, here));
    }
    if (found.length === 0) lines.push(line(`  ${p(colors.dim, state.search ? "No matches" : "Nothing here")}`));
    keys = [[key("move"), "move"], [key("enter"), "open"], ["tab", "view"], [key("esc"), state.search ? "clear" : "done"]];
    io.write(screen(finish(lines, 5, [], keys)));
  };
  draw();
  for (;;) {
    const { value: key, done } = await io.keys.next();
    if (done) return 0;
    if (key === "interrupt") return 130;
    state.said = "";
    if (state.open) {
      if (key === "cancel" || key === "left") {
        if (state.asking) state.asking = false;
        else state.open = null;
      } else if (key === "up" || key === "down" || key === "tab") {
        state.action = (state.action + (key === "up" ? choices.length - 1 : 1)) % choices.length;
        state.asking = false;
      } else if (key === "enter" && !state.asking) state.asking = true;
      else if (key === "enter") {
        state.said = choices[state.action]!.run();
        state.open = null;
        state.asking = false;
        reload();
      }
      draw();
      continue;
    }
    if (key === "cancel") {
      if (!state.search) return 0;
      state.search = "";
      refilter();
    } else if (key === "up") state.at = found.length ? (state.at + found.length - 1) % found.length : 0;
    else if (key === "down") state.at = found.length ? (state.at + 1) % found.length : 0;
    else if (key === "home") state.at = 0;
    else if (key === "end") state.at = Math.max(0, found.length - 1);
    else if (key === "tab" || key === "right" || key === "left") {
      state.view = (state.view + (key === "left" ? VIEWS.length - 1 : 1)) % VIEWS.length;
      state.at = 0;
      groups = loaded(store, VIEWS[state.view]!, cwd);
      refilter();
    } else if (key === "enter" && found[state.at]) {
      state.open = found[state.at]!;
      state.action = 0;
      choices = actions(store, everything, state.open);
    } else if (key === "backspace" || key === "space" || [...key].length === 1) {
      state.search = key === "backspace" ? [...state.search].slice(0, -1).join("") : state.search + (key === "space" ? " " : key);
      state.at = 0;
      refilter();
    }
    draw();
  }
}

function screen(lines: string[]): string {
  return `\x1b[?2026h\x1b[H${lines.join("\r\n")}\x1b[J\x1b[?2026l`;
}
