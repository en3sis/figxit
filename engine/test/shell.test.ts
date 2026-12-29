import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Socket } from "bun";
import { parseAliases } from "../src/aliases";
import { QUERY, SHADE } from "../src/bridge";
import { pinnedEnv, SOME_DISPLAY } from "./env";
import { writeSpecs } from "./specs";
import { temp } from "./temp";
import { until } from "./wait";

const root = join(import.meta.dir, "../..");
const work = temp(mkdtempSync("/tmp/fx"));
const ESC = "\x1b";
const ITERM = `${ESC}[4;777;987t${ESC}]1337;ReportCellSize=21.0;8.0;1.0${ESC}\\`;
const ITERM_BOTH = `${ESC}[4;777;987t${ESC}[6;21;8t${ESC}]1337;ReportCellSize=20.5;8.0\x07`;
const PLAIN = `${ESC}[4;600;960t${ESC}[6;20;8t`;
const END = `${ESC}[0n`;
const SCALE = Number(process.env.FX_TIMEOUT_SCALE) || 1;

function body(file: string, name: string): string {
  const found = new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?\\n\\}$`, "m").exec(readFileSync(join(root, file), "utf8"));
  if (!found) throw new Error(`${name} is not in ${file}`);
  return found[0];
}

function result(out: string): { sent: string; left: string } {
  return { sent: /SENT ([^\r\n]*)/.exec(out)?.[1] ?? "", left: /LEFT \[([^\]]*)\]/.exec(out)?.[1] ?? "" };
}

const fish = Bun.which("fish");
const fishJoinsEsc = fish !== null && /version 4\.2\./.test(Bun.spawnSync([fish, "--version"], { env: pinnedEnv(work) }).stdout.toString());
const bash = ["/opt/homebrew/bin/bash", "/usr/local/bin/bash", Bun.which("bash") ?? ""].find((path) => {
  if (!path) return false;
  try {
    return Number(Bun.spawnSync([path, "-c", "echo ${BASH_VERSINFO[0]}"], { env: pinnedEnv(work) }).stdout.toString()) >= 5;
  } catch {
    return false;
  }
});

describe("zsh reply reader", () => {
  const script = join(work, "report.zsh");
  writeFileSync(
    script,
    [
      "zmodload zsh/datetime",
      "stty -echo -icanon",
      "typeset -g _figxit_sep=$'\\x1f' _figxit_asked=${FX_ASKED-7} _figxit_cell= _figxit_typed=",
      "typeset -gi _figxit_reports=${FX_REPORTS:-1} _figxit_seen=${FX_SEEN:-0} _figxit_ends=${FX_ENDS:-1}",
      "typeset -gF _figxit_wait=${FX_WAIT:-1} _figxit_asked_at",
      "COLUMNS=120 LINES=35",
      '_figxit_send() { print -r -- "SENT ${1//$_figxit_sep/|}" }',
      `source ${root}/shell/zsh/cursor.zsh`,
      '_figxit_retype() { print -r -- "RETYPE [$1]" }',
      "print -r -- READY",
      "[[ -n $FX_GATE ]] && { zmodload zsh/zselect; zselect -t 100 -r 0 }",
      "local tail= c",
      "local -F began=$EPOCHREALTIME",
      "if [[ -n $FX_PLAIN ]]; then",
      "  while read -s -k 1 -t 1 c; do tail=${tail[-15,-1]}$c; [[ $tail == *$'\\e[201~' ]] && break; done",
      '  print -r -- "PLAIN $(( EPOCHREALTIME - began ))"',
      "fi",
      "repeat ${FX_RUNS:-1}; do",
      "  [[ -n $_figxit_asked ]] && _figxit_asked_at=$EPOCHREALTIME",
      "  began=$EPOCHREALTIME",
      "  if [[ $FX_MODE == ask ]]; then _figxit_report ask $_figxit_asked; else _figxit_report $FX_MODE; fi",
      '  print -r -- "LEFT [$REPLY] REPORTS $_figxit_reports STATUS $?"',
      '  print -r -- "TOOK $(( EPOCHREALTIME - began ))"',
      "  _figxit_asked=${_figxit_asked:-8}",
      "done",
      "local rest= c",
      "while read -s -k 1 -t 0.3 c; do rest+=$c; done",
      'print -r -- "REST [$rest]"',
      'print -r -- "TYPED [$_figxit_typed] ENDS $_figxit_ends SEEN $_figxit_seen"',
      "",
    ].join("\n"),
  );

  const STATES: Record<string, string> = { "1": "on", "0": "paused", "-1": "off" };
  const AFTER_RUN = Symbol("after run");

  async function read(chunks: (string | number | typeof AFTER_RUN)[], env: Record<string, string> = {}) {
    let out = "";
    let started = performance.now();
    let answered = 0;
    const gated = typeof chunks[0] === "string";
    const proc = Bun.spawn(["zsh", "-f", script], {
      env: { ...process.env, FX_GATE: gated ? "1" : "", ...env },
      terminal: {
        cols: 120,
        rows: 35,
        data: (_terminal, data) => {
          out += Buffer.from(data).toString("latin1");
          if (!answered && out.includes("LEFT [")) answered = performance.now() - started;
        },
      },
    });
    const until = async (what: string, ok: () => boolean) => {
      for (const stop = performance.now() + 10000; !ok(); await Bun.sleep(5)) {
        if (performance.now() < stop) continue;
        proc.kill();
        throw new Error(`no ${what}: ${JSON.stringify(out.slice(-300))}`);
      }
    };
    await until("READY", () => out.includes("READY"));
    if (gated) started = performance.now();
    let runs = 0;
    for (const chunk of chunks) {
      if (chunk === AFTER_RUN) {
        const done = ++runs;
        await until(`run ${done}`, () => out.split("TOOK ").length > done);
      } else if (typeof chunk === "number") await Bun.sleep(chunk);
      else proc.terminal!.write(chunk);
    }
    await proc.exited;
    proc.terminal!.close();
    return {
      sent: [...out.matchAll(/SENT ([^\r\n]*)/g)].map((m) => m[1]),
      left: [...out.matchAll(/LEFT \[([^\]]*)\] REPORTS (-?\d)/g)].map((m) => `${m[1]} ${STATES[m[2]!]}`),
      rest: /REST \[([^\]]*)\]/.exec(out)?.[1],
      typed: /TYPED \[([^\]]*)\]/.exec(out)?.[1],
      ends: /ENDS (\d)/.exec(out)?.[1],
      seen: /SEEN (\d)/.exec(out)?.[1],
      retyped: /RETYPE \[([^\]]*)\]/.exec(out)?.[1],
      plain: Number(/PLAIN ([\d.]+)/.exec(out)?.[1]),
      took: Number(/TOOK ([\d.]+)/.exec(out)?.[1]),
      status: [...out.matchAll(/STATUS (\d+)/g)].map((m) => Number(m[1])),
      marked: out.includes(`${ESC}[5n`),
      answered,
    };
  }

  test("takes the cell size from ReportCellSize and gives back the typed keys", async () => {
    const { sent, left } = await read([`64;1;2c${ITERM}ab${ESC}[25;3R${END}`]);
    expect({ sent, left }).toEqual({ sent: ["C|7|25|3|120|35|21.0|8.0|777|987"], left: ["ab on"] });
  });

  test("prefers ReportCellSize to the 16t reply", async () => {
    const { sent, left } = await read([`64;1;2c${ITERM_BOTH}${ESC}[2;1R${END}`]);
    expect({ sent, left }).toEqual({ sent: ["C|7|2|1|120|35|20.5|8.0|777|987"], left: [" on"] });
  });

  test("reads the 14t and 16t replies of other terminals", async () => {
    const { sent, left } = await read([`62c${PLAIN}z${ESC}[12;34R${END}`]);
    expect({ sent, left }).toEqual({ sent: ["C|7|12|34|120|35|20|8|600|960"], left: ["z on"] });
  });

  test("answers as soon as the cursor position arrives, without waiting for the end marker", async () => {
    const { sent, answered } = await read([`62c${ESC}[5;12R`]);
    expect(sent).toEqual(["C|7|5|12|120|35|"]);
    expect(answered).toBeLessThan(500);
  });

  test("before a command runs, reads the reply up to the end marker", async () => {
    const { sent, rest } = await read([`${ESC}[?62c${ESC}[5;12R${END}x`], { FX_MODE: "drain" });
    expect({ sent, rest }).toEqual({ sent: ["C|7|5|12|120|35|"], rest: "x" });
  });

  test("before a command runs, gives back the keys read before the end marker, and none when the end marker does not come", async () => {
    const handed = await read([`ab${ESC}[?62c${ESC}[5;12R${END}`], { FX_MODE: "drain" });
    const cut = await read([`ab${ESC}[?62c${ESC}[5;12R`], { FX_MODE: "drain", FX_WAIT: "0.2" });
    expect([handed.retyped, cut.retyped]).toEqual(["ab", undefined]);
  });

  test("waits for a cursor position that comes 300 ms after the first reply", async () => {
    const { sent, left } = await read(["62c", 300, `${ESC}[5;12R${END}`]);
    expect({ sent, left }).toEqual({ sent: ["C|7|5|12|120|35|"], left: [" on"] });
  });

  test("pauses reports after a reply that comes too late, and a reply in time turns them back on", async () => {
    const { sent, left } = await read(["62c", AFTER_RUN, `62c${ESC}[5;12R${END}`], { FX_RUNS: "2", FX_SEEN: "1" });
    expect({ sent, left }).toEqual({ sent: ["C|7", "C|8|5|12|120|35|"], left: [" paused", " on"] });
  });

  test("pauses reports until the next prompt when the first reply of a new shell comes too late", async () => {
    const { left } = await read(["62c"], { FX_WAIT: "0.2" });
    expect(left).toEqual([" paused"]);
  });

  test("keeps a lone Esc at the end of a reply cut off by the time limit, and drops a cut-off sequence", async () => {
    const esc = await read([`62cx${ESC}`], { FX_WAIT: "0.2" });
    const cut = await read([`62cx${ESC}[5;1`], { FX_WAIT: "0.2" });
    expect([esc.left, cut.left]).toEqual([[`x${ESC} paused`], ["x paused"]]);
  });

  test("turns reports off when the terminal answers the end marker without a cursor position", async () => {
    const { sent, left } = await read([`62c${END}`]);
    expect({ sent, left }).toEqual({ sent: ["C|7"], left: [" off"] });
  });

  test("pauses reports when keys come with a reply that has no cursor position", async () => {
    const { sent, left } = await read([`62cxy${END}`]);
    expect({ sent, left }).toEqual({ sent: ["C|7"], left: ["xy paused"] });
  });

  test("pauses reports when the terminal does not answer at all", async () => {
    const { left } = await read([], { FX_WAIT: "0.2", FX_MODE: "drain" });
    expect(left).toEqual([" paused"]);
  });

  test("leaves reports alone when a reply comes after the shell stopped asking", async () => {
    const { sent, left, rest } = await read([`62c${ESC}[5;12R${END}`], { FX_REPORTS: "-1", FX_ASKED: "" });
    expect({ sent, left, rest }).toEqual({ sent: [], left: [" off"], rest: END });
  });

  test("drops a stray reply that comes with no query open within 50 ms, and leaves reports alone", async () => {
    const { sent, left, rest, answered } = await read(["62;22c", 200, "x"], { FX_ASKED: "" });
    expect({ sent, left, rest }).toEqual({ sent: [], left: [" on"], rest: "x" });
    expect(answered).toBeLessThan(500);
  });

  test("drops a stray mode report that comes with no query open, and leaves reports alone", async () => {
    const { left } = await read(["2026;2$y"], { FX_ASKED: "" });
    expect(left).toEqual([" on"]);
  });

  test("right after asking, reads the end marker that follows the cursor position", async () => {
    const { sent, left, rest } = await read([`${ESC}[?62c${ESC}[5;12R`, 100, `${END}x`], { FX_MODE: "ask" });
    expect({ sent, left, rest }).toEqual({ sent: ["C|7|5|12|120|35|"], left: [" on"], rest: "x" });
  });

  test("right after asking, gives back the letters typed before and inside the reply, and keeps the keys from the first control key until the end marker comes", async () => {
    const { sent, left, rest, typed } = await read([`c${ESC}[?62c${PLAIN}d\te${ESC}[5;12R${END}`], { FX_MODE: "ask" });
    expect({ sent, left, rest, typed }).toEqual({ sent: ["C|7|5|12|120|35|20|8|600|960"], left: ["cd on"], rest: END, typed: "\te" });
  });

  test("right after asking, keeps a lone Esc typed before or inside the reply", async () => {
    const { sent, rest, typed } = await read([`${ESC}${ESC}[?62c${ESC}${ESC}[5;12R${END}`], { FX_MODE: "ask" });
    expect({ sent, rest, typed }).toEqual({ sent: ["C|7|5|12|120|35|"], rest: END, typed: `${ESC}${ESC}` });
  });

  test("right after asking, a key typed inside the cursor position pauses reports instead of turning them off", async () => {
    const { sent, left, typed } = await read([`${ESC}[?62c${ESC}[5;1x2R${END}`], { FX_MODE: "ask" });
    expect({ sent, left, typed }).toEqual({ sent: ["C|7"], left: [" paused"], typed: `${ESC}[5;1x2R` });
  });

  test("right after asking, holds keys typed just before the end marker and asks for a new marker", async () => {
    const { left, rest, typed, marked } = await read([`${ESC}[?62c${ESC}[5;12R`, 50, "x\t", 50, `${END}`], { FX_MODE: "ask" });
    expect({ left, rest, typed, marked }).toEqual({ left: ["x on"], rest: "", typed: "\t", marked: true });
  });

  test("right after asking, stops at the time limit when keys were typed, and gives the keys back to type into the line", async () => {
    const { sent, left, rest, typed, answered } = await read(["ab", 400, `${ESC}[?62c${ESC}[5;12R${END}`], { FX_MODE: "ask", FX_WAIT: "0.2", FX_SEEN: "1" });
    expect({ sent, left, rest, typed }).toEqual({ sent: ["C|7"], left: ["ab paused"], rest: `${ESC}[?62c${ESC}[5;12R${END}`, typed: "" });
    expect(answered).toBeLessThan(550);
  });

  test("right after asking, gives back the keys typed before the time limit up to the first control key, and holds the rest", async () => {
    const { left, typed } = await read([`ab\tc${ESC}[Dd`], { FX_MODE: "ask", FX_WAIT: "0.2", FX_SEEN: "1" });
    expect({ left, typed }).toEqual({ left: ["ab paused"], typed: `\tc${ESC}[Dd` });
  });

  test("right after asking, holds a paste that is still coming in at the time limit whole", async () => {
    const paste = `${ESC}[200~${"echo one; ".repeat(89)}${ESC}[201~`;
    const { left, rest, typed } = await read([`ab${paste.slice(0, 456)}`, 400, paste.slice(456)], { FX_MODE: "ask", FX_WAIT: "0.2", FX_SEEN: "1" });
    expect({ left, rest, typed }).toEqual({ left: ["ab paused"], rest: "", typed: paste });
  });

  test("right after asking, reads a paste that pauses across the time limit to its end", async () => {
    const { left, rest, typed } = await read(["ab", `${ESC}[200~one`, 400, ` two${ESC}[201~`], { FX_MODE: "ask", FX_WAIT: "0.2", FX_SEEN: "1" });
    expect({ left, rest, typed }).toEqual({ left: ["ab paused"], rest: "", typed: `${ESC}[200~one two${ESC}[201~` });
  });

  test("right after asking, reads a paste typed after the cursor position that pauses across the time limit to its end", async () => {
    const { left, rest, typed, ends } = await read([`${ESC}[?62c${ESC}[5;12R`, 50, `${ESC}[200~one`, 300, ` two${ESC}[201~`, 50, END], { FX_MODE: "ask", FX_WAIT: "0.2" });
    expect({ left, rest, typed, ends }).toEqual({ left: [" on"], rest: END, typed: `${ESC}[200~one two${ESC}[201~`, ends: "0" });
  });

  test("right after asking, reads a reply that pauses across the time limit to its end, and stops waiting in place", async () => {
    const { sent, left, rest, typed, seen } = await read([`${ESC}[?62c`, 400, `${ESC}[5;12R${END}`], { FX_MODE: "ask", FX_WAIT: "0.2", FX_SEEN: "1" });
    expect({ sent, left, rest, typed, seen }).toEqual({ sent: ["C|7|5|12|120|35|"], left: [" on"], rest: END, typed: "", seen: "0" });
  });

  test("right after asking, a 20 KB paste that runs past the time limit is read in less than four times what a plain read loop takes, plus 1 s", async () => {
    const paste = `${ESC}[200~${"echo one\n".repeat(2250)}${ESC}[201~`;
    const { typed, plain, took } = await read([paste + paste], { FX_MODE: "ask", FX_WAIT: "0.2", FX_SEEN: "1", FX_PLAIN: "1" });
    expect(typed?.replaceAll("\r", "")).toBe(paste);
    expect(took).toBeLessThan(plain * 4 + 1);
  }, 300000);

  test("right after asking, two Ctrl-C end the wait for a paste that does not end", async () => {
    const { status, answered } = await read([`${ESC}[200~one`, 300, "\x03", 100, "\x03"], { FX_MODE: "ask", FX_WAIT: "0.2", FX_SEEN: "1" });
    expect(status).toEqual([1]);
    expect(answered).toBeLessThan(2000);
  });

  test("right after asking, stops at the time limit when nothing comes", async () => {
    const { sent, left, rest, typed } = await read([400, `${ESC}[?62c${ESC}[5;12R${END}`], { FX_MODE: "ask", FX_WAIT: "0.2", FX_SEEN: "1" });
    expect({ sent, left, rest, typed }).toEqual({ sent: ["C|7"], left: [" paused"], rest: `${ESC}[?62c${ESC}[5;12R${END}`, typed: "" });
  });

  test("right after asking, stops waiting for the end marker at the time limit and holds the keys typed after the cursor position", async () => {
    const { left, rest, typed, marked, ends } = await read([`${ESC}[?62c${ESC}[5;12R`, 50, "x\t", 350, END], { FX_MODE: "ask", FX_WAIT: "0.2" });
    expect({ left, rest, typed, marked, ends }).toEqual({ left: ["x on"], rest: END, typed: "\t", marked: false, ends: "0" });
  });

  test("right after asking, holds keys and asks for a new end marker when the reply has no position", async () => {
    const { sent, left, typed, marked } = await read([`x\ty${ESC}[?62c${END}`], { FX_MODE: "ask" });
    expect({ sent, left, typed, marked }).toEqual({ sent: ["C|7"], left: ["x paused"], typed: "\ty", marked: true });
  });

  test("right after asking, Ctrl-C still reads a late reply and reports the interrupt", async () => {
    const { sent, left, rest, status } = await read([50, "\x03", 700, `${ESC}[?62c${ESC}[5;12R${END}`], { FX_MODE: "ask", FX_WAIT: "0.5", FX_SEEN: "1" });
    expect({ sent, left, rest, status }).toEqual({ sent: ["C|7|5|12|120|35|"], left: [" on"], rest: END, status: [1] });
  });

  test("right after asking, a second Ctrl-C ends the wait after the time limit", async () => {
    const { sent, left, status, answered } = await read([50, "\x03", 600, "\x03"], { FX_MODE: "ask", FX_WAIT: "0.5", FX_SEEN: "1" });
    expect({ sent, left, status }).toEqual({ sent: ["C|7"], left: [" on"], status: [1] });
    expect(answered).toBeGreaterThan(1150);
    expect(answered).toBeLessThan(2600);
  });

  test("stops waiting for end markers after a reply without one", async () => {
    const { sent, ends } = await read([`${ESC}[?62c${ESC}[5;12R`, AFTER_RUN, `${ESC}[?62c${ESC}[5;12R`], { FX_MODE: "ask", FX_WAIT: "0.3", FX_RUNS: "2" });
    expect({ sent, ends }).toEqual({ sent: ["C|7|5|12|120|35|", "C|8|5|12|120|35|"], ends: "0" });
  });
});

describe("focus reports", () => {
  let dir = "";
  let proj = "";
  let many = "";
  let zdot = "";
  let bashrc = "";
  let engineSock = "";
  let helperSock = "";
  const ON = `${ESC}[?1004h`;
  const OFF = `${ESC}[?1004l`;
  const F12 = `${ESC}[24~`;
  const F10 = `${ESC}[21~`;
  const F9 = `${ESC}[20~`;
  const ANSWERS: Record<string, string> = { c: `${ESC}[?62;22c`, "14t": `${ESC}[4;600;960t`, "16t": `${ESC}[6;20;8t`, "6n": `${ESC}[5;12R`, "5n": END };
  const helper: { cmd: string; id?: number; items?: { label: string }[] }[] = [];
  let daemon: ReturnType<typeof Bun.spawn> | undefined;
  let listener: ReturnType<typeof Bun.listen> | undefined;
  let link: Socket<unknown> | undefined;

  async function serve() {
    daemon?.kill();
    rmSync(engineSock, { force: true });
    const env: Record<string, string | undefined> = {
      ...pinnedEnv(dir),
      FIGXIT_SOCK: engineSock,
      FIGXIT_HELPER_SOCK: helperSock,
      FIGXIT_USER_SPECS: join(dir, "specs"),
    };
    daemon = Bun.spawn([process.execPath, join(root, "engine/src/main.ts"), "daemon"], { env, stdout: "ignore", stderr: "ignore" });
    for (const stop = performance.now() + 15000; !existsSync(engineSock) && performance.now() < stop; ) await Bun.sleep(10);
  }

  beforeAll(async () => {
    dir = mkdtempSync("/tmp/fx");
    proj = join(dir, "proj");
    many = join(dir, "many");
    zdot = join(dir, "zdot");
    bashrc = join(dir, "bashrc");
    engineSock = join(dir, "e.sock");
    helperSock = join(dir, "h.sock");
    mkdirSync(proj);
    mkdirSync(zdot);
    writeSpecs(join(dir, "specs"));
    for (const name of ["alpha/one", "alpha/two", "beta"]) mkdirSync(join(proj, name), { recursive: true });
    mkdirSync(many);
    for (let i = 1; i <= 120; i++) writeFileSync(join(many, `file${String(i).padStart(3, "0")}`), "");
    writeFileSync(join(dir, "inputrc"), "set show-all-if-ambiguous on\n");
    writeFileSync(join(dir, "stopped"), "");
    writeFileSync(join(dir, "editor"), "#!/bin/sh\nprintf '<editor>' >/dev/tty\n: >\"$1\"\n", { mode: 0o755 });
    for (const name of ["slowzsh", "slowbash", "slowfish"]) {
      writeFileSync(
        join(dir, "specs", `${name}.js`),
        [
          'import { existsSync, writeFileSync } from "node:fs";',
          `const wait = async () => { writeFileSync("${dir}/${name}.started", ""); while (!existsSync("${dir}/${name}.release")) await Bun.sleep(10); writeFileSync("${dir}/${name}.done", ""); return [{ name: "one" }, { name: "two" }]; };`,
          `export default { name: "${name}", args: { name: "item", generators: { custom: wait } } };`,
          "",
        ].join("\n"),
      );
    }
    writeFileSync(
      join(zdot, ".zshrc"),
      [
        "PS1='> '",
        "[[ -n $FX_VI ]] && bindkey -v && bindkey -M viins '^R' history-incremental-search-backward",
        "[[ -n $FX_HISTORY ]] && print -s -- $FX_HISTORY",
        "[[ -n $FX_SLOW ]] && precmd() { sleep 0.05 }",
        '[[ -n $FX_PRECMD ]] && precmd() { print -n -- "<precmd$?>" }',
        "[[ -n $FX_EDIT ]] && autoload -Uz edit-command-line && zle -N edit-command-line && bindkey '^X^E' edit-command-line",
        "if [[ -n $FX_MENU ]]; then zmodload zsh/complist; autoload -U compinit; compinit -u -D; zstyle ':completion:*' menu select; fi",
        'if [[ -n $FX_SUDO ]]; then KEYTIMEOUT=30; _fx_sudo() { LBUFFER="sudo $LBUFFER" }; zle -N _fx_sudo; bindkey "\\e\\e" _fx_sudo; fi',
        `source ${root}/shell/zsh/figxit.zsh`,
        body("shell/zsh/connect.zsh", "_figxit_send").replace("_figxit_send()", "_fx_send()"),
        'if [[ -n $FX_SENT ]]; then _figxit_send() { [[ $1 == E* ]] && print -r -- E >> $FX_SENT; [[ $1 == N* ]] && print -r -- "${1//$_figxit_sep/|}" >> $FX_SENT.hides; _fx_send "$@" }; fi',
        "[[ -n $FX_BREAK ]] && bindkey -M isearch '\\e' send-break",
        '_fx_state() { print -r -- "STATE visible=$_figxit_visible [$BUFFER] $CURSOR" >> $FX_OUT }',
        '_fx_keymap() { print -r -- "STATE $KEYMAP [$BUFFER]" >> $FX_OUT }',
        '_fx_owed() { [[ $_figxit_last == "$CURSOR$_figxit_sep$BUFFER" ]] && print -r -- "STATE sent" >> $FX_OUT || print -r -- "STATE owed" >> $FX_OUT }',
        "zle -N _fx_state",
        "zle -N _fx_keymap",
        "zle -N _fx_owed",
        "bindkey -M emacs '^[[24~' _fx_state",
        "bindkey -M viins '^[[24~' _fx_state",
        "bindkey -M vicmd '^[[24~' _fx_state",
        "for _fx_map in emacs viins vicmd; do bindkey -M $_fx_map '^[[23~' _fx_keymap '^[[21~' _fx_owed; done",
        "",
      ].join("\n"),
    );
    writeFileSync(
      bashrc,
      [
        "PS1='> '",
        `HISTFILE=${dir}/history`,
        `source ${root}/shell/bash/figxit.bash`,
        body("shell/bash/connect.bash", "_figxit_send").replace("_figxit_send()", "_fx_send()"),
        'if [[ -n $FX_SENT ]]; then _figxit_send() { [[ $1 == E* ]] && echo E >> "$FX_SENT"; [[ $1 == N* ]] && echo "${1//$_figxit_sep/|}" >> "$FX_SENT.hides"; _fx_send "$@"; }; fi',
        '[[ -n $FX_HISTORY ]] && history -s "$FX_HISTORY"',
        '[[ $FX_PS0 == rc ]] && PS0=',
        "[[ $FX_PS0 == text ]] && PS0='[ps0]'",
        "[[ $FX_PS0 == prompt ]] && PROMPT_COMMAND+=$'\\nPS0='",
        "[[ -n $FX_SLOW ]] && PS1='$(sleep 0.05)> '",
        `_fx_state() { _figxit_drain; printf 'STATE visible=%s [%s] %s\\n' "$_figxit_visible" "$READLINE_LINE" "$READLINE_POINT" >> "$FX_OUT"; }`,
        `bind -x '"\\e[24~": _fx_state'`,
        '_fx_owed() { [[ $_figxit_last == "$READLINE_POINT$_figxit_sep$READLINE_LINE" ]] && echo "STATE sent" >> "$FX_OUT" || echo "STATE owed" >> "$FX_OUT"; }',
        `bind -x '"\\e[21~": _fx_owed'`,
        '_fx_pending() { read -t 0 -u "$_figxit_in" && echo "STATE pending" >> "$FX_OUT" || echo "STATE none" >> "$FX_OUT"; }',
        `bind -x '"\\e[20~": _fx_pending'`,
        "",
      ].join("\n"),
    );
    mkdirSync(join(dir, "config/fish"), { recursive: true });
    writeFileSync(
      join(dir, "config/fish/config.fish"),
      [
        "set -g fish_greeting",
        "set -g fish_autosuggestion_enabled 0",
        "function fish_prompt; test -n \"$FX_SLOW\"; and sleep 0.05; echo -n '> '; end",
        'test -n "$FX_HISTORY"; and history append -- $FX_HISTORY',
        `source ${root}/shell/fish/figxit.fish`,
        'if test -n "$FX_SENT"; functions -c _figxit_send _fx_send; function _figxit_send; string match -q "E*" -- $argv[1]; and echo E >>$FX_SENT; string match -q "N*" -- $argv[1]; and string replace -a -- $_figxit_sep "|" $argv[1] >>$FX_SENT.hides; _fx_send $argv; end; end',
        'function _fx_state; set -l visible 0; _figxit_visible; and set visible 1; echo "STATE visible=$visible ["(commandline)"] "(commandline -C) >>$FX_OUT; end',
        "bind f12 _fx_state",
        'function _fx_owed; if test "$_figxit_last" = (commandline -C)"$_figxit_sep$(commandline)"; echo "STATE sent" >>$FX_OUT; else; echo "STATE owed" >>$FX_OUT; end; end',
        "bind f10 _fx_owed",
        "",
      ].join("\n"),
    );
    let pending = "";
    listener = Bun.listen({
      unix: helperSock,
      socket: {
        open(socket) {
          link = socket;
          pending = "";
        },
        data(socket, chunk) {
          pending += Buffer.from(chunk).toString();
          for (let newline: number; (newline = pending.indexOf("\n")) >= 0; pending = pending.slice(newline + 1)) {
            const message = JSON.parse(pending.slice(0, newline));
            helper.push(message);
            if (message.cmd === "show") socket.write(`${JSON.stringify({ event: "shown", id: message.id })}\n`);
          }
        },
      },
    });
    await serve();
  }, 20000);

  beforeEach(async () => {
    try {
      (await Bun.connect({ unix: engineSock, socket: { data() {} } })).end();
    } catch {
      await serve();
    }
  }, 20000);

  afterAll(async () => {
    daemon?.kill();
    listener?.stop(true);
    await daemon?.exited;
    rmSync(dir, { recursive: true, force: true });
  });

  const labels = (message: { items?: { label: string }[] } | undefined) => message?.items?.map((item) => item.label).join(" ");

  async function until<T>(what: string, find: () => T | undefined, ms = 10000): Promise<T> {
    for (const stop = performance.now() + ms; ; await Bun.sleep(10)) {
      const found = find();
      if (found !== undefined) return found;
      if (performance.now() > stop) throw new Error(`no ${what}: ${JSON.stringify(helper.slice(-6).map((message) => `${message.cmd} ${labels(message) ?? ""}`))}`);
    }
  }

  const after = (from: number, cmd: string, list?: string) => until(`${cmd} ${list ?? ""}`, () => helper.slice(from).find((message) => message.cmd === cmd && (list === undefined || labels(message) === list)));
  const shows = (from: number) => [...new Set(helper.slice(from).filter((message) => message.cmd === "show").map(labels))];
  const hidden = () => link?.write(`${JSON.stringify({ event: "hidden", id: helper.findLast((message) => message.cmd === "show")?.id })}\n`);

  async function start(shell: string, env: Record<string, string> = {}, options: { inject?: boolean; enable?: string; cwd?: string } = {}) {
    const log = join(dir, `state-${Math.random().toString(36).slice(2)}`);
    writeFileSync(log, "");
    writeFileSync(`${log}.sent`, "");
    writeFileSync(`${log}.sent.hides`, "");
    let out = "";
    let scanned = 0;
    let inject = options.inject ?? false;
    const command = shell === "bash" ? [bash!, "--noprofile", "--rcfile", bashrc, "-i"] : shell === "fish" ? [fish!, "-i"] : ["zsh", "-d", "-i"];
    const proc = Bun.spawn(command, {
      cwd: options.cwd ?? proj,
      env: {
        PATH: "/usr/bin:/bin",
        HOME: dir,
        ZDOTDIR: zdot,
        XDG_CONFIG_HOME: join(dir, "config"),
        XDG_DATA_HOME: join(dir, "data"),
        INPUTRC: "/dev/null",
        FIGXIT_UI: "popup", FIGXIT_BASE_URL: "http://127.0.0.1:9", FIGXIT_EARLIER_APP: "/nonexistent", ...SOME_DISPLAY, FIGXIT_SOCK: engineSock,
        FIGXIT_BRIDGE: `${process.execPath} ${join(root, "engine/src/main.ts")} bridge`,
        TERM: shell === "fish" ? "xterm" : "xterm-256color",
        LANG: "en_US.UTF-8",
        FX_OUT: log,
        FX_SENT: `${log}.sent`,
        ...env,
      },
      terminal: {
        cols: 120,
        rows: 35,
        data(terminal, data) {
          out += Buffer.from(data).toString("latin1");
          let answer = "";
          let end = scanned;
          for (const query of out.slice(scanned).matchAll(/\x1b\[0?(c|14t|16t|6n|5n|\?1004h)/g)) {
            if (query[1] === "?1004h") answer += options.enable ?? "";
            else answer += ANSWERS[query[1]!];
            if (inject && query[1] === "c") {
              answer += `${ESC}[O`;
              inject = false;
            }
            end = scanned + query.index! + query[0].length;
          }
          scanned = end;
          if (answer) terminal.write(answer);
        },
      },
    });
    const states = () => readFileSync(log, "utf8").split("\n").filter(Boolean);
    const edits = () => readFileSync(`${log}.sent`, "utf8").split("\n").filter(Boolean).length;
    const hides = () => readFileSync(`${log}.sent.hides`, "utf8").split("\n").filter(Boolean);
    const reports = () => out.lastIndexOf(ON) > out.lastIndexOf(OFF);
    const z = {
      out: () => out,
      edits,
      hides,
      reports,
      type: (keys: string) => proc.terminal!.write(keys),
      blur: () => reports() && proc.terminal!.write(`${ESC}[O`) > 0,
      async focus() {
        if (!reports()) return false;
        const mark = out.length;
        proc.terminal!.write(`${ESC}[I`);
        if (shell === "bash") await until("redraw", () => (out.length > mark ? true : undefined));
        return true;
      },
      async answered() {
        await until("color question", () => (out.includes(`${ESC}]11;?`) ? true : undefined));
        await Bun.sleep(100);
      },
      async returnClosed(expected: string) {
        const before = edits();
        expect(await z.focus()).toBe(true);
        await z.settle(expected);
        expect({ last: await z.state(F10), edits: edits() - before }).toEqual({ last: "sent", edits: 0 });
      },
      async state(key = F12, ms = 10000) {
        const before = states().length;
        z.type(key);
        return (await until("state", () => states()[before], ms)).replace(/^STATE /, "");
      },
      async settle(expected: string, key = F12) {
        let state = await z.state(key);
        for (const stop = performance.now() + 3000; state !== expected && performance.now() < stop; ) state = await z.state(key);
        expect(state).toBe(expected);
      },
      close() {
        proc.kill(9);
        proc.terminal!.close();
      },
    };
    await until("prompt", () => (out.includes("> ") ? true : undefined));
    return z;
  }

  for (const shell of ["zsh", "bash", "fish"]) {
    const skip = (shell === "bash" && !bash) || (shell === "fish" && !fish);
    const product = shell === "fish" ? "(math 6 \\* 7)" : "$((6*7))";

    test.skipIf(skip)(
      `${shell}: switching to another tab closes the popup, and coming back shows it again`,
      async () => {
        const z = await start(shell);
        try {
          let from = helper.length;
          z.type("cd ");
          await after(from, "show", "../ alpha/ beta/");
          if (shell === "bash") await z.settle("pending", F9);
          else await z.settle("visible=1 [cd ] 3");

          from = helper.length;
          const hides = z.hides().length;
          expect(z.blur()).toBe(true);
          await after(from, "hide");
          expect(z.hides().slice(hides)).toEqual(["N|blur"]);
          await z.settle("visible=0 [cd ] 3");

          from = helper.length;
          await z.focus();
          await after(from, "show", "../ alpha/ beta/");
          await z.settle("visible=1 [cd ] 3");
        } finally {
          z.close();
        }
      },
      30000,
    );

    test.skipIf(skip)(
      `${shell}: a popup closed with Esc stays closed when its tab comes back, also after a return the terminal did not report`,
      async () => {
        const z = await start(shell);
        try {
          let from = helper.length;
          z.type("cd ");
          await after(from, "show", "../ alpha/ beta/");
          await z.settle("visible=1 [cd ] 3");
          from = helper.length;
          z.type(ESC);
          await after(from, "hide");
          from = helper.length;
          expect(z.blur()).toBe(true);
          await z.returnClosed("visible=0 [cd ] 3");
          z.type("a");
          await after(from, "show", "alpha/");
          expect(shows(from)).toEqual(["alpha/"]);

          from = helper.length;
          expect(z.blur()).toBe(true);
          await after(from, "hide");
          z.type("\x15cd b");
          await after(from, "show", "beta/");
          await z.settle("visible=1 [cd b] 4");
          from = helper.length;
          z.type(ESC);
          await after(from, "hide");
          from = helper.length;
          await z.returnClosed("visible=0 [cd b] 4");
          z.type("\x15cd a");
          await after(from, "show", "alpha/");
          if (shell === "fish") expect(shows(from)).not.toContain("beta/");
          else expect(shows(from)).toEqual(["alpha/"]);

          await z.settle("visible=1 [cd a] 4");
          from = helper.length;
          expect(z.blur()).toBe(true);
          await after(from, "hide");
          await z.settle("visible=0 [cd a] 4");
          z.type(ESC);
          await Bun.sleep(300);
          from = helper.length;
          expect(z.blur()).toBe(true);
          await z.returnClosed("visible=0 [cd a] 4");
          z.type("\x15cd b");
          await after(from, "show", "beta/");
          if (shell === "fish") expect(shows(from)).not.toContain("alpha/");
          else expect(shows(from)).toEqual(["beta/"]);
        } finally {
          z.close();
        }
      },
      30000,
    );

    test.skipIf(skip || (shell === "fish" && fishJoinsEsc))(
      `${shell}: Esc right before a tab switch closes the popup and keeps the line, and the popup stays closed when the tab comes back`,
      async () => {
        const z = await start(shell);
        try {
          let from = helper.length;
          z.type("cd ");
          await after(from, "show", "../ alpha/ beta/");
          await z.settle("visible=1 [cd ] 3");
          from = helper.length;
          z.type(`${ESC}${ESC}[O`);
          await after(from, "hide");
          from = helper.length;
          await z.settle("visible=0 [cd ] 3");
          await z.returnClosed("visible=0 [cd ] 3");
          z.type("a");
          await after(from, "show", "alpha/");
          expect(shows(from)).toEqual(["alpha/"]);
        } finally {
          z.close();
        }
      },
      30000,
    );

    test.skipIf(skip)(
      `${shell}: a popup closed with Ctrl-L stays closed when its tab comes back, and the next key opens it again`,
      async () => {
        const z = await start(shell);
        const queries = () => z.out().split(`${ESC}[6n`).length - 1;
        try {
          let from = helper.length;
          z.type("cd ");
          await after(from, "show", "../ alpha/ beta/");
          await z.settle("visible=1 [cd ] 3");
          from = helper.length;
          z.type("\x0c");
          await after(from, "hide");
          from = helper.length;
          const edits = z.edits();
          const asked = queries();
          const hides = z.hides().length;
          expect(z.blur()).toBe(true);
          await until("blur", () => (z.hides().length > hides ? true : undefined));
          expect(await z.focus()).toBe(true);
          await Bun.sleep(300);
          z.type("a");
          await after(from, "show", "alpha/");
          expect({ shows: shows(from), edits: z.edits() - edits, asked: queries() > asked }).toEqual({ shows: ["alpha/"], edits: 1, asked: true });
          from = helper.length;
          z.type("\x7f");
          await after(from, "show", "../ alpha/ beta/");
          await z.settle("visible=1 [cd ] 3");
          from = helper.length;
          expect(z.blur()).toBe(true);
          await after(from, "hide");
          from = helper.length;
          expect(await z.focus()).toBe(true);
          await after(from, "show", "../ alpha/ beta/");
        } finally {
          z.close();
        }
      },
      30000,
    );

    test.skipIf(skip || shell !== "bash")(
      `${shell}: focus reports are off during a Ctrl-R search, so a tab switch cannot end it, and on again once the line is edited`,
      async () => {
        const z = await start(shell, { FX_HISTORY: "echo needle-42" });
        try {
          let sent = z.edits();
          z.type("e");
          await until("edit", () => (z.edits() > sent ? true : undefined));
          await until("reports on", () => (z.reports() ? true : undefined));
          let mark = z.out().length;
          z.type("\x12need");
          await until("search", () => (z.out().slice(mark).includes("reverse-i-search") ? true : undefined));
          expect(z.reports()).toBe(false);
          z.blur();
          await z.focus();
          z.type("le-4\x07");
          sent = z.edits();
          z.type("x");
          await until("edit", () => (z.edits() > sent ? true : undefined));
          await until("reports on", () => (z.reports() ? true : undefined));
          expect(await z.state()).toMatch(/ \[ex\] 2$/);
          mark = z.out().length;
          z.type("\x15\x12needle");
          await until("search", () => (z.out().slice(mark).includes("reverse-i-search") ? true : undefined));
          z.blur();
          await z.focus();
          z.type("\r");
          await until("command output", () => (z.out().slice(mark).includes("needle-42\r\n") ? true : undefined));
          expect(z.out().slice(mark)).not.toMatch(/\[[IO]/);
        } finally {
          z.close();
        }
      },
      30000,
    );

    for (const reader of [
      { name: "M-? lists the completions", line: "cd ", key: `${ESC}?`, leave: "", list: "../ alpha/ beta/" },
      { name: "Ctrl-V waits for a key", line: "echo ", key: "\x16", leave: "x" },
    ]) {
      test.skipIf(skip || shell !== "bash")(
        `${shell}: focus reports are off while ${reader.name}, and on again once the line is edited`,
        async () => {
          const z = await start(shell);
          try {
            const from = helper.length;
            let sent = z.edits();
            z.type(reader.line);
            await until("edit", () => (z.edits() > sent ? true : undefined));
            await until("reports on", () => (z.reports() ? true : undefined));
            if (reader.list) await after(from, "show", reader.list);
            z.type(reader.key);
            await until("reports off", () => (z.reports() ? undefined : true));
            sent = z.edits();
            z.type(`${reader.leave}a`);
            await until("edit", () => (z.edits() > sent ? true : undefined));
            await until("reports on", () => (z.reports() ? true : undefined));
          } finally {
            z.close();
          }
        },
        30000,
      );
    }

    test.skipIf(skip)(
      `${shell}: a result still pending at the switch is dropped and not shown on return`,
      async () => {
        const z = await start(shell);
        try {
          const from = helper.length;
          z.type(`slow${shell} `);
          if (shell === "fish") await z.state();
          await until("generator", () => (existsSync(join(dir, `slow${shell}.started`)) ? true : undefined));
          expect(z.blur()).toBe(true);
          await z.focus();
          await z.state();
          writeFileSync(join(dir, `slow${shell}.release`), "");
          await until("generator end", () => (existsSync(join(dir, `slow${shell}.done`)) ? true : undefined));
          z.type("\x15cd ");
          await after(from, "show", "../ alpha/ beta/");
          expect(shows(from)).toEqual(["../ alpha/ beta/"]);
        } finally {
          z.close();
        }
      },
      30000,
    );

    test.skipIf(skip)(
      `${shell}: turns focus reports off before a command runs, and on again for the next line`,
      async () => {
        const z = await start(shell);
        try {
          let from = helper.length;
          z.type(`echo start-${product}; cd `);
          await after(from, "show", "../ alpha/ beta/");
          await z.state();
          const on = z.reports();
          const mark = z.out().length;
          z.type("\r");
          await until("command output", () => (z.out().indexOf("start-42", mark) >= 0 ? true : undefined));
          const off = z.out().indexOf(OFF, mark);
          expect({ on, off: off >= 0 && off < z.out().indexOf("start-42", mark) }).toEqual({ on: true, off: true });
          from = helper.length;
          z.type("cd ");
          await after(from, "show");
          await until("reports on", () => (z.reports() ? true : undefined));
        } finally {
          z.close();
        }
      },
      30000,
    );

    test.skipIf(skip)(
      `${shell}: only the shell whose tab comes back shows its popup again, also after another tab showed and closed one`,
      async () => {
        const a = await start(shell);
        let b: Awaited<ReturnType<typeof start>> | undefined;
        try {
          let from = helper.length;
          a.type("cd ");
          await after(from, "show", "../ alpha/ beta/");
          await a.settle("visible=1 [cd ] 3");
          from = helper.length;
          expect(a.blur()).toBe(true);
          await after(from, "hide");

          b = await start(shell, {}, { cwd: join(proj, "alpha") });
          from = helper.length;
          await b.focus();
          b.type("cd ");
          await after(from, "show", "../ one/ two/");
          await b.settle("visible=1 [cd ] 3");
          b.type(ESC);
          await after(from, "hide");
          expect(b.blur()).toBe(true);

          from = helper.length;
          await a.focus();
          await after(from, "show", "../ alpha/ beta/");
          await a.settle("visible=1 [cd ] 3");

          from = helper.length;
          await b.returnClosed("visible=0 [cd ] 3");
          b.type("t");
          await after(from, "show", "two/");
          expect(shows(from)).not.toContain("../ one/ two/");
        } finally {
          a.close();
          b?.close();
        }
      },
      30000,
    );

    for (const [name, env, on] of [
      ["Zed", { TERM_PROGRAM: "zed" }, true],
      ["Terminal.app", { TERM_PROGRAM: "Apple_Terminal" }, true],
      ["iTerm2", { TERM_PROGRAM: "iTerm.app" }, true],
      ["Ghostty", { TERM_PROGRAM: "ghostty" }, true],
      ["WezTerm", { TERM_PROGRAM: "WezTerm" }, true],
      ["VS Code", { TERM_PROGRAM: "vscode" }, true],
      ["Warp", { TERM_PROGRAM: "WarpTerminal" }, true],
      ["kitty", { KITTY_WINDOW_ID: "1" }, true],
      ["Alacritty", { ALACRITTY_WINDOW_ID: "1" }, true],
      ["a dumb terminal", { TERM: "dumb" }, false],
      ["GNU screen", { STY: "1.ttys000.host" }, false],
    ] as [string, Record<string, string>, boolean][]) {
      test.skipIf(skip)(
        `${shell}: ${on ? "turns focus reports on" : "leaves focus reports off"} while a line is edited in ${name}`,
        async () => {
          const z = await start(shell, env);
          try {
            const sent = z.edits();
            z.type(`echo ready-${product}`);
            await until("edit", () => (z.edits() > sent ? true : undefined));
            z.type("\r");
            await until("command output", () => (z.out().includes("ready-42") ? true : undefined));
            expect(z.out().includes(ON)).toBe(on);
          } finally {
            z.close();
          }
        },
        30000,
      );
    }

    test.skipIf(skip)(
      `${shell}: a terminal that answers when focus reports turn on never gets its answer echoed on the screen, also with a slow prompt`,
      async () => {
        const got: Record<string, { on: boolean; echoed: boolean }> = {};
        for (const answer of ["I", "O"]) {
          const z = await start(shell, { FX_SLOW: "1" }, { enable: `${ESC}[${answer}` });
          try {
            for (let i = 0; i < 4; i++) {
              const sent = z.edits();
              z.type(`echo ready${i}-${product}`);
              await until("typed line", () => (z.out().includes(`ready${i}-`) ? true : undefined));
              await until("edit", () => (z.edits() > sent ? true : undefined));
              await until("reports on", () => (z.reports() ? true : undefined));
              if (i < 3) {
                z.type("\r");
                await until("command output", () => (z.out().includes(`ready${i}-42`) ? true : undefined));
              }
            }
            got[answer] = { on: z.out().includes(ON), echoed: /\^\[\[[IO]/.test(z.out()) };
          } finally {
            z.close();
          }
        }
        expect(got).toEqual({ I: { on: true, echoed: false }, O: { on: true, echoed: false } });
      },
      30000,
    );

    test.skipIf(skip || shell === "bash")(
      `${shell}: a terminal that reports focus out when reports turn on still shows the first popup of the line`,
      async () => {
        const z = await start(shell, {}, { enable: `${ESC}[O` });
        try {
          await until("reports on", () => (z.reports() ? true : undefined));
          const from = helper.length;
          z.type("cd ");
          await after(from, "show", "../ alpha/ beta/");
          await z.settle("visible=1 [cd ] 3");
        } finally {
          z.close();
        }
      },
      30000,
    );

    test.skipIf(skip || (shell === "fish" && fishJoinsEsc))(
      `${shell}: a popup the helper hid before the switch was reported comes back on return, unless Esc closed it`,
      async () => {
        const z = await start(shell);
        try {
          let from = helper.length;
          z.type("cd ");
          await after(from, "show", "../ alpha/ beta/");
          await z.settle("visible=1 [cd ] 3");
          z.type("a");
          await after(from, "show", "alpha/");
          await z.settle("visible=1 [cd a] 4");
          hidden();
          await z.settle("visible=0 [cd a] 4");
          from = helper.length;
          expect(z.blur()).toBe(true);
          await z.focus();
          await after(from, "show", "alpha/");
          await z.settle("visible=1 [cd a] 4");

          z.type("\x15cd ");
          await after(from, "show", "../ alpha/ beta/");
          await z.settle("visible=1 [cd ] 3");
          hidden();
          await z.settle("visible=0 [cd ] 3");
          from = helper.length;
          z.type(ESC);
          expect(z.blur()).toBe(true);
          await z.returnClosed("visible=0 [cd ] 3");
          z.type("b");
          await after(from, "show", "beta/");
          expect(shows(from)).toEqual(["beta/"]);
        } finally {
          z.close();
        }
      },
      30000,
    );

    test.skipIf(skip)(
      `${shell}: a line recalled with Up after its popup closed gets no popup when its tab comes back`,
      async () => {
        const z = await start(shell, { FX_HISTORY: "cd b" });
        try {
          let from = helper.length;
          z.type("cd ");
          await after(from, "show", "../ alpha/ beta/");
          z.type("x");
          await after(from, "hide");
          await z.settle("visible=0 [cd x] 4");
          z.type(shell === "fish" ? `\x15${ESC}[A` : `${ESC}[A`);
          await z.settle("visible=0 [cd b] 4");
          from = helper.length;
          expect(z.blur()).toBe(true);
          await z.returnClosed("visible=0 [cd b] 4");
          z.type("\x15cd a");
          await after(from, "show", "alpha/");
          if (shell === "fish") expect(shows(from)).not.toContain("beta/");
          else expect(shows(from)).toEqual(["alpha/"]);
        } finally {
          z.close();
        }
      },
      30000,
    );

    test.skipIf(skip)(
      `${shell}: a line recalled with Up after a return the terminal did not report gets no popup when its tab comes back`,
      async () => {
        const z = await start(shell, { FX_HISTORY: "cd b" });
        try {
          let from = helper.length;
          z.type("cd ");
          await after(from, "show", "../ alpha/ beta/");
          await z.settle("visible=1 [cd ] 3");
          from = helper.length;
          expect(z.blur()).toBe(true);
          await after(from, "hide");
          await z.settle("visible=0 [cd ] 3");
          z.type(`${ESC}[A`);
          await z.settle("visible=0 [cd b] 4");
          from = helper.length;
          expect(z.blur()).toBe(true);
          await z.returnClosed("visible=0 [cd b] 4");
          z.type("\x15cd a");
          await after(from, "show", "alpha/");
          if (shell === "fish") expect(shows(from)).not.toContain("beta/");
          else expect(shows(from)).toEqual(["alpha/"]);
        } finally {
          z.close();
        }
      },
      30000,
    );

    test.skipIf(skip)(
      `${shell}: Ctrl-D on an empty line turns focus reports off before the shell exits`,
      async () => {
        const z = await start(shell);
        try {
          z.type("x");
          await until("reports on", () => (z.reports() ? true : undefined));
          z.type("\x7f\x04");
          await until("reports off", () => (z.reports() ? undefined : true));
        } finally {
          z.close();
        }
      },
      30000,
    );

    test.skipIf(skip)(
      `${shell}: without the engine's socket, focus reports stay off`,
      async () => {
        const z = await start(shell, { FIGXIT_UI: "popup", FIGXIT_BASE_URL: "http://127.0.0.1:9", FIGXIT_EARLIER_APP: "/nonexistent", ...SOME_DISPLAY, FIGXIT_SOCK: join(dir, "none.sock") });
        try {
          z.type(`echo ready-${product}`);
          await until("typed line", () => (z.out().includes("ready-") ? true : undefined));
          z.type("\r");
          await until("command output", () => (z.out().includes("ready-42") ? true : undefined));
          expect(z.out().includes(ON)).toBe(false);
        } finally {
          z.close();
        }
      },
      30000,
    );

    test.skipIf(skip)(
      `${shell}: a shell that runs one command with -c and exits writes nothing to the terminal`,
      async () => {
        const command = shell === "bash" ? [bash!, "--noprofile", "--rcfile", bashrc, "-i", "-c", "echo done"] : shell === "fish" ? [fish!, "-i", "-c", "echo done"] : ["zsh", "-d", "-i", "-c", "echo done"];
        const env = { PATH: "/usr/bin:/bin", HOME: dir, ZDOTDIR: zdot, XDG_CONFIG_HOME: join(dir, "config"), XDG_DATA_HOME: join(dir, "data"), FIGXIT_UI: "popup", FIGXIT_BASE_URL: "http://127.0.0.1:9", FIGXIT_EARLIER_APP: "/nonexistent", ...SOME_DISPLAY, FIGXIT_SOCK: engineSock, TERM: "xterm-256color", LANG: "en_US.UTF-8" };
        const run = Bun.spawn(command, { cwd: proj, env, stdin: "ignore", stdout: "pipe", stderr: "pipe", detached: true });
        await run.exited;
        const err = await new Response(run.stderr).text();
        expect({ out: await new Response(run.stdout).text(), tty: err.includes("/dev/tty") }).toEqual({ out: "done\n", tty: false });
      },
      30000,
    );

    test.skipIf(skip)(
      `${shell}: an interactive shell without a terminal prints no error about /dev/tty`,
      async () => {
        const command = shell === "bash" ? [bash!, "--noprofile", "--rcfile", bashrc, "-i"] : shell === "fish" ? [fish!, "-i"] : ["zsh", "-d", "-i"];
        const env = {
          PATH: "/usr/bin:/bin",
          HOME: dir,
          ZDOTDIR: zdot,
          XDG_CONFIG_HOME: join(dir, "config"),
          XDG_DATA_HOME: join(dir, "data"),
          FIGXIT_UI: "popup", FIGXIT_BASE_URL: "http://127.0.0.1:9", FIGXIT_EARLIER_APP: "/nonexistent", ...SOME_DISPLAY, FIGXIT_SOCK: engineSock,
          FIGXIT_BRIDGE: `${process.execPath} ${join(root, "engine/src/main.ts")} bridge`,
          TERM: "xterm-256color",
          LANG: "en_US.UTF-8",
        };
        const run = Bun.spawn(command, { cwd: proj, env, stdin: "pipe", stdout: "pipe", stderr: "pipe", detached: true });
        run.stdin.write("echo one\necho two\nexit\n");
        run.stdin.end();
        await run.exited;
        const err = await new Response(run.stderr).text();
        expect({ out: (await new Response(run.stdout).text()).match(/one|two/g), tty: err.includes("/dev/tty") }).toEqual({ out: ["one", "two"], tty: false });
      },
      30000,
    );
  }

  for (const shell of ["zsh", "bash"]) {
    const skip = shell === "bash" && !bash;
    const precmd: Record<string, string> = shell === "bash" ? { PROMPT_COMMAND: `printf '<precmd%s>' "$?"` } : { FX_PRECMD: "1" };

    test.skipIf(skip)(
      `${shell}: Ctrl-C turns focus reports off before the prompt commands run, and they still see the exit status`,
      async () => {
        const z = await start(shell, precmd);
        try {
          z.type("x");
          await until("reports on", () => (z.reports() ? true : undefined));
          const mark = z.out().length;
          z.type("\x03");
          await until("prompt command", () => (z.out().indexOf("<precmd", mark) >= 0 ? true : undefined));
          const after = z.out().slice(mark);
          expect(after.indexOf(OFF)).toBeGreaterThanOrEqual(0);
          expect(after.indexOf(OFF)).toBeLessThan(after.indexOf("<precmd"));
          z.type("false\r");
          await until("exit status", () => (z.out().indexOf("<precmd1>", mark) >= 0 ? true : undefined));
        } finally {
          z.close();
        }
      },
      30000,
    );

    test.skipIf(skip)(
      `${shell}: the editor that Ctrl-X Ctrl-E starts runs with focus reports off`,
      async () => {
        const z = await start(shell, { EDITOR: join(dir, "editor"), FX_EDIT: "1" });
        try {
          z.type("echo hi");
          await until("reports on", () => (z.reports() ? true : undefined));
          const mark = z.out().length;
          z.type("\x18\x05");
          await until("editor", () => (z.out().indexOf("<editor>", mark) >= 0 ? true : undefined));
          const before = z.out().slice(0, z.out().indexOf("<editor>", mark));
          expect(before.lastIndexOf(OFF)).toBeGreaterThan(before.lastIndexOf(ON));
          z.type("x");
          await until("reports on again", () => (z.reports() ? true : undefined));
        } finally {
          z.close();
        }
      },
      30000,
    );
  }

  for (const shell of ["zsh", "bash"]) {
    test.skipIf(shell === "bash" && !bash)(
      `${shell}: a switch while Tab asks whether to list every completion types nothing into the line and rings no bell`,
      async () => {
        const z = await start(shell, { INPUTRC: join(dir, "inputrc") }, { cwd: many });
        try {
          let from = helper.length;
          z.type("ls file");
          await after(from, "show");
          await z.settle("visible=1 [ls file] 7");
          hidden();
          await z.settle("visible=0 [ls file] 7");
          await z.answered();
          z.type("\t");
          await until("question", () => (/do you wish to see all|Display all/.test(z.out()) ? true : undefined));
          const mark = z.out().length;
          const on = z.reports();
          if (on) z.type(`${ESC}[O${ESC}[I`);
          z.type("n");
          expect({ on, state: await z.state(), bell: z.out().slice(mark).includes("\x07") }).toEqual({ on: false, state: "visible=0 [ls file] 7", bell: false });

          from = helper.length;
          z.type("1");
          await after(from, "show");
          await z.settle("visible=1 [ls file1] 8");
          from = helper.length;
          expect(z.blur()).toBe(true);
          await after(from, "hide");
        } finally {
          z.close();
        }
      },
      30000,
    );
  }

  test.skipIf(!bash)(
    "bash: a Tab that bash completes itself closes a popup left open by an edit Figxit did not see",
    async () => {
      const z = await start("bash");
      try {
        const from = helper.length;
        z.type("cd a");
        await after(from, "show", "alpha/");
        await z.settle("visible=1 [cd a] 4");
        z.type("\x14\t");
        await after(from, "hide");
        await z.settle("visible=0 [cda ] 4");
      } finally {
        z.close();
      }
    },
    30000,
  );

  test.skipIf(!bash)(
    "bash: Enter turns focus reports off before the command runs, and a PS0 from the rc file prints unchanged before the first command",
    async () => {
      const z = await start("bash", { FX_PS0: "text" });
      try {
        const from = helper.length;
        z.type("echo start-$((6*7)); cd ");
        await after(from, "show", "../ alpha/ beta/");
        const mark = z.out().length;
        z.type("\r");
        const at = await until("command output", () => (z.out().indexOf("start-42", mark) >= 0 ? z.out().indexOf("start-42", mark) : undefined));
        expect({
          on: z.out().lastIndexOf(ON, mark) >= 0,
          off: z.out().lastIndexOf(ON, at) < z.out().lastIndexOf(OFF, at),
          ps0: z.out().slice(mark, at).includes(`[ps0]${OFF}`),
        }).toEqual({ on: true, off: true, ps0: true });
      } finally {
        z.close();
      }
    },
    30000,
  );

  test.skipIf(!bash)(
    "bash: focus reports stay off for a line whose PS0 a later prompt command cleared, so its command never reads them",
    async () => {
      const z = await start("bash", { FX_PS0: "prompt" });
      try {
        const from = helper.length;
        z.type("echo start-$((6*7)); cd ");
        await after(from, "show", "../ alpha/ beta/");
        z.type("\x0f");
        await until("command output", () => (z.out().includes("start-42") ? true : undefined));
        expect(z.out().includes(ON)).toBe(false);
      } finally {
        z.close();
      }
    },
    30000,
  );

  for (const [ps0, by] of [["rc", "a later rc line"]] as [string, string][]) {
    test.skipIf(!bash)(
      `bash: a command started with Ctrl-O after ${by} set PS0 never reads focus reports, and the next line turns them on again`,
      async () => {
        const z = await start("bash", { FX_PS0: ps0 });
        try {
          const from = helper.length;
          z.type("echo start-$((6*7)); cd ");
          await after(from, "show", "../ alpha/ beta/");
          const mark = z.out().length;
          z.type("\x0f");
          const at = await until("command output", () => (z.out().indexOf("start-42", mark) >= 0 ? z.out().indexOf("start-42", mark) : undefined));
          expect(z.out().lastIndexOf(ON, at) <= z.out().lastIndexOf(OFF, at)).toBe(true);
          await until("next prompt", () => (z.out().indexOf("> ", at) >= 0 ? true : undefined));
          const next = helper.length;
          z.type("\x15cd ");
          await after(next, "show");
          await until("reports on", () => (z.reports() ? true : undefined));
        } finally {
          z.close();
        }
      },
      30000,
    );
  }

  test.skipIf(!bash)(
    "bash: with the popup closed, Esc then a key is its Meta key however long the wait, and a letter without a Meta key is typed (bash 5.0 only once the terminal answered the color question)",
    async () => {
      const cases: [string, Record<string, string>, (string | number)[], string][] = [
        ["Esc, b", {}, ["echo one two", ESC, 300, "b", "X"], "visible=0 [echo one Xtwo] 10"],
        ["Esc, 1 s, b", {}, ["echo one two", ESC, 1000, "b", "X"], "visible=0 [echo one Xtwo] 10"],
        ["Esc, .", { FX_HISTORY: "echo alpha beta" }, ["echo one ", ESC, 300, "."], "visible=0 [echo one beta] 13"],
        ["Esc, e", {}, [ESC, 300, "e", "cho"], "visible=0 [echo] 4"],
        ["Esc and e in one write", {}, [`${ESC}e`, "cho"], "visible=0 [echo] 4"],
      ];
      const bash50 = Bun.spawnSync([bash!, "-c", "echo $BASH_VERSION"]).stdout.toString().startsWith("5.0.");
      const got: Record<string, string> = {};
      for (const [name, env, keys] of cases) {
        const z = await start("bash", env);
        try {
          if (bash50) await z.answered();
          for (const key of keys) {
            if (typeof key === "number") await Bun.sleep(key);
            else z.type(key);
          }
          got[name] = await z.state();
        } finally {
          z.close();
        }
      }
      expect(got).toEqual(Object.fromEntries(cases.map(([name, , , expected]) => [name, expected])));
    },
    60000,
  );

  test.skipIf(!bash)(
    "bash: with the popup closed, an arrow key, a paste or a focus report after Esc is not typed into the line, and Esc still closes an open popup",
    async () => {
      const cases: [string, Record<string, string>, (string | number)[], string][] = [
        ["Esc, Up", { FX_HISTORY: "echo hist" }, ["echo x", ESC, 300, `${ESC}[A`], "visible=0 [echo hist] 9"],
        ["Esc, paste", {}, ["echo ", ESC, 300, `${ESC}[200~a\tb${ESC}[201~`], "visible=0 [echo a\tb] 8"],
        ["Esc, focus out and in", {}, ["echo x", ESC, 300, `${ESC}[O`, `${ESC}[I`, "y"], "visible=0 [echo xy] 7"],
      ];
      const got: Record<string, string> = {};
      for (const [name, env, keys] of cases) {
        const z = await start("bash", env);
        try {
          for (const key of keys) {
            if (typeof key === "number") await Bun.sleep(key);
            else z.type(key);
          }
          got[name] = await z.state();
        } finally {
          z.close();
        }
      }
      const z = await start("bash");
      try {
        const from = helper.length;
        z.type("cd ");
        await after(from, "show", "../ alpha/ beta/");
        await z.settle("visible=1 [cd ] 3");
        z.type(ESC);
        await after(from, "hide");
        await Bun.sleep(300);
        z.type("b");
        got.open = await z.state();
      } finally {
        z.close();
      }
      expect(got).toEqual({ ...Object.fromEntries(cases.map(([name, , , expected]) => [name, expected])), open: "visible=0 [cd b] 4" });
    },
    60000,
  );

  test(
    "zsh: Ctrl-C while the popup shows closes it, and focus reports are on again at the next prompt",
    async () => {
      const z = await start("zsh");
      try {
        let from = helper.length;
        z.type("cd ");
        await after(from, "show", "../ alpha/ beta/");
        await z.state();
        from = helper.length;
        const sent = z.edits();
        z.type("\x03");
        await after(from, "hide");
        from = helper.length;
        await z.settle("visible=0 [] 0");
        await until("edit of the new line", () => (z.edits() > sent ? true : undefined));
        await until("reports on", () => (z.reports() ? true : undefined));
        await z.returnClosed("visible=0 [] 0");
        z.type("cd a");
        await after(from, "show", "alpha/");
        expect(shows(from)).toEqual(["alpha/"]);
      } finally {
        z.close();
      }
    },
    30000,
  );

  test(
    "zsh: a shell that first reaches the engine partway through a line closes its popup on a switch",
    async () => {
      const late = join(dir, "late.sock");
      const z = await start("zsh", { FIGXIT_UI: "popup", FIGXIT_BASE_URL: "http://127.0.0.1:9", FIGXIT_EARLIER_APP: "/nonexistent", ...SOME_DISPLAY, FIGXIT_SOCK: late });
      try {
        Bun.spawnSync(["ln", "-s", engineSock, late]);
        await Bun.sleep(3100);
        expect(z.reports()).toBe(false);
        let from = helper.length;
        z.type("cd ");
        await after(from, "show", "../ alpha/ beta/");
        await z.settle("visible=1 [cd ] 3");
        from = helper.length;
        expect(z.blur()).toBe(true);
        await after(from, "hide");
        await z.settle("visible=0 [cd ] 3");
        await z.focus();
        await after(from, "show", "../ alpha/ beta/");
        await z.settle("visible=1 [cd ] 3");
      } finally {
        z.close();
      }
    },
    30000,
  );

  test(
    "zsh: with Esc Esc bound and a KEYTIMEOUT of 30, Esc followed by a tab switch stays an Esc",
    async () => {
      const z = await start("zsh", { FX_SUDO: "1" });
      try {
        let from = helper.length;
        z.type("cd ");
        await after(from, "show", "../ alpha/ beta/");
        await z.settle("visible=1 [cd ] 3");
        z.type(`${ESC}${ESC}[O`);
        await z.settle("visible=0 [cd ] 3");
        from = helper.length;
        await z.returnClosed("visible=0 [cd ] 3");
        z.type("a");
        await after(from, "show", "alpha/");
        expect(shows(from)).toEqual(["alpha/"]);
        await z.settle("visible=1 [cd a] 4");
      } finally {
        z.close();
      }
    },
    30000,
  );

  test(
    "zsh: a focus report inside a cursor reply is not typed into the line",
    async () => {
      const z = await start("zsh", {}, { inject: true });
      try {
        const from = helper.length;
        z.type("cd ");
        await until("cursor query", () => (z.out().includes(`${ESC}[6n`) ? true : undefined));
        expect((await z.state()).replace(/^visible=\d /, "")).toBe("[cd ] 3");
        await until("hidden popup", () => {
          const cmds = helper.slice(from).map((message) => message.cmd);
          return cmds.lastIndexOf("hide") >= cmds.lastIndexOf("show") ? true : undefined;
        });
      } finally {
        z.close();
      }
    },
    30000,
  );

  test(
    "zsh: with complist loaded, a focus report keeps menu selection open",
    async () => {
      const z = await start("zsh", { FX_MENU: "1" });
      try {
        let from = helper.length;
        z.type("cd ");
        await after(from, "show", "../ alpha/ beta/");
        await z.settle("visible=1 [cd ] 3");
        from = helper.length;
        z.type(ESC);
        await after(from, "hide");
        z.type("\t\t");
        await until("menu", () => (z.out().includes(`${ESC}[7malpha/`) ? true : undefined));
        z.type(`${ESC}[O`);
        z.type(`${ESC}[I\t\r`);
        await z.settle("visible=0 [cd beta/] 8");
      } finally {
        z.close();
      }
    },
    30000,
  );

  test(
    "zsh: a focus report rings no bell and changes nothing in any keymap",
    async () => {
      const O = `${ESC}[O`;
      const cases: [string, Record<string, string>, string[], string][] = [
        ["emacs", {}, ["abc", O, "d"], "[abcd] 4"],
        ["viins", { FX_VI: "1" }, ["abc", O, "d"], "[abcd] 4"],
        ["vicmd", { FX_VI: "1" }, ["abc def", ESC, O, "0"], "[abc def] 0"],
        ["viopp", { FX_VI: "1" }, ["abc def", ESC, "0d", O, "w"], "[def] 0"],
        ["visual", { FX_VI: "1" }, ["abc def", ESC, "0v", O, "ed"], "[ def] 0"],
        ["isearch", { FX_HISTORY: "echo hello" }, ["\x12hel", O, "l"], "[echo hello] 5"],
        ["command", {}, ["abc def", `${ESC}xbeginning-of-li`, O, "ne\r"], "[abc def] 0"],
      ];
      const got: Record<string, string> = {};
      for (const [name, env, keys] of cases) {
        const z = await start("zsh", env);
        try {
          await z.state();
          let mark = 0;
          for (const key of keys) {
            if (key === O) mark = z.out().length;
            z.type(key);
            if (key === ESC) await Bun.sleep(300);
          }
          const state = await z.state();
          got[name] = `${z.out().slice(mark).includes("\x07") ? "bell " : ""}${state.replace(/^visible=\d /, "")}`;
        } finally {
          z.close();
        }
      }
      expect(got).toEqual(Object.fromEntries(cases.map(([name, , , expected]) => [name, expected])));
    },
    60000,
  );
});

describe("the popup flag", () => {
  test("zsh: a show from the engine sets the popup flag, also while a cursor report reads them, and a new line and a command clear it", () => {
    const script = [
      "typeset -g _figxit_sep=$'\\x1f' _figxit_asked= _figxit_next= _figxit_from=",
      "typeset -gi _figxit_visible=0",
      body("shell/zsh/connect.zsh", "_figxit_apply"),
      body("shell/zsh/cursor.zsh", "_figxit_queued"),
      body("shell/zsh/hooks.zsh", "_figxit_line_init"),
      body("shell/zsh/hooks.zsh", "_figxit_preexec"),
      "_figxit_connect() { return 1 }",
      "_figxit_send() { return 0 }",
      '_figxit_apply "S${_figxit_sep}1"; print -r -- "S1 $_figxit_visible"',
      '_figxit_apply "S${_figxit_sep}0"; print -r -- "S0 $_figxit_visible"',
      'exec {_figxit_from}<<<"S${_figxit_sep}1"$\'\\n\'"Q${_figxit_sep}9"',
      '_figxit_queued; print -r -- "queued $_figxit_visible $_figxit_next"',
      'exec {_figxit_from}<<<"S${_figxit_sep}0"',
      '_figxit_queued; print -r -- "queued $_figxit_visible"',
      '_figxit_asked= _figxit_visible=1; _figxit_line_init; print -r -- "line $_figxit_visible"',
      '_figxit_visible=1; _figxit_preexec; print -r -- "command $_figxit_visible"',
      "",
    ].join("\n");
    const out = Bun.spawnSync(["zsh", "-f", "-c", script]).stdout.toString().trim().split("\n");
    expect(out).toEqual(["S1 1", "S0 0", "queued 1 9", "queued 0", "line 0", "command 0"]);
  });

  test.skipIf(!bash)("bash: a show from the engine sets the popup flag, and the prompt clears it", () => {
    const script = [
      "_figxit_sep=$'\\x1f' _figxit_bound=' emacs' _figxit_visible=0",
      body("shell/bash/connect.bash", "_figxit_apply"),
      body("shell/bash/hooks.bash", "_figxit_prompt"),
      "_figxit_open() { return 1; }",
      '_figxit_apply "S${_figxit_sep}1"; echo "S1 $_figxit_visible"',
      '_figxit_apply "S${_figxit_sep}0"; echo "S0 $_figxit_visible"',
      '_figxit_visible=1; _figxit_prompt; echo "prompt $_figxit_visible"',
      "",
    ].join("\n");
    const out = Bun.spawnSync([bash!, "--norc", "--noprofile", "-c", script]).stdout.toString().trim().split("\n");
    expect(out).toEqual(["S1 1", "S0 0", "prompt 0"]);
  });
});

describe("zsh cursor query", () => {
  const dir = join(work, "query");
  const fifo = join(dir, "engine");
  const other = join(dir, "other");
  const rc = join(dir, "rc.zsh");
  const figxit = readFileSync(join(root, "shell/zsh/figxit.zsh"), "utf8");
  const recv = body("shell/zsh/connect.zsh", "_figxit_recv");
  mkdirSync(dir);
  for (const name of ["a1", "a2", "a3"]) writeFileSync(join(dir, name), "");
  Bun.spawnSync(["mkfifo", fifo]);
  Bun.spawnSync(["mkfifo", other]);
  writeFileSync(
    rc,
    [
      "PS1='> '",
      "zmodload zsh/complist zsh/datetime",
      "autoload -Uz compinit && compinit -D -u",
      "zstyle ':completion:*' menu select",
      "bindkey -e",
      "typeset -g _figxit_sep=$'\\x1f' _figxit_asked= _figxit_size= _figxit_cell= _figxit_typed=",
      "typeset -gF _figxit_asked_at=0 _figxit_wait=${FX_WAIT:-5}",
      "typeset -gi _figxit_reports=1 _figxit_seen=0 _figxit_ends=0 _figxit_visible=0 _figxit_held=0 _figxit_depth=0 _figxit_timed=1",
      "typeset -gA _figxit_wrapped",
      "typeset -g _figxit_last= _figxit_fd= _figxit_sock=$PWD/none.sock",
      `typeset -g FIGXIT_HOME=${root}`,
      body("shell/zsh/figxit.zsh", "figxit"),
      `source ${root}/shell/zsh/connect.zsh`,
      `source ${root}/shell/zsh/cursor.zsh`,
      `source ${root}/shell/zsh/hooks.zsh`,
      `source ${root}/shell/zsh/keys.zsh`,
      "_figxit_connect() { return 0 }",
      "_figxit_bind() { }",
      "_figxit_lone() { }",
      "if [[ -n $FX_KEYS ]]; then",
      `  source ${root}/shell/zsh/bind.zsh`,
      /^typeset -gA _figxit_keys=\([\s\S]*?^\)$/m.exec(figxit)![0],
      "  _fx_esc() { print -r -- ESC >> $FX_OUT }",
      '  _fx_sudo() { if [[ $BUFFER == "sudo "* ]]; then LBUFFER=${LBUFFER#sudo }; else LBUFFER="sudo $LBUFFER"; fi }',
      "  zle -N _fx_esc",
      "  zle -N _fx_sudo",
      "  bindkey '\\e' _fx_esc",
      "  bindkey '\\e\\e' _fx_sudo",
      "  KEYTIMEOUT=100",
      "fi",
      '_figxit_send() { [[ $1 == C* ]] && print -r -- "SENT ${1//$_figxit_sep/|}" >> $FX_OUT }',
      'preexec() { print -r -- "RAN $1" >> $FX_OUT }',
      '_fx_line() { print -r -- "LINE [$BUFFER] REPORTS $_figxit_reports" >> $FX_OUT }',
      ...figxit.match(/^zle -N .*$/gm)!,
      "zle -N _figxit_redraw",
      "zle -N _fx_line",
      "bindkey '^[[?' figxit-report",
      "bindkey '^[[0n' figxit-report-end",
      /^ *bindkey -M isearch .*$/m.exec(readFileSync(join(root, "shell/zsh/bind.zsh"), "utf8"))![0].trim(),
      "bindkey '^[[24~' _fx_line",
      "zle -N zle-line-init _figxit_line_init",
      "zle -N zle-line-pre-redraw _figxit_redraw",
      "autoload -Uz add-zle-hook-widget",
      ...(figxit.match(/^_figxit_hook isearch-.*$/gm) ?? []),
      "precmd_functions+=(_figxit_precmd)",
      `exec {fd}<>${fifo}`,
      /zle -F .*_figxit_recv$/m.exec(readFileSync(join(root, "shell/zsh/connect.zsh"), "utf8"))![0].trim().replace("$_figxit_fd", "$fd"),
      `exec {other}<>${other}`,
      '_fx_other() { local line; IFS= read -r -t 0 -u $1 line; print -r -- "OTHER [$line]" >> $FX_OUT }',
      "_fx_busy() { sleep 0.5 }",
      "zle -N _fx_other",
      "zle -N _fx_busy",
      "zle -F -w $other _fx_other",
      "bindkey '^[[23~' _fx_busy",
      "print -r -- READY >> $FX_OUT",
      "",
    ].join("\n"),
  );

  const reply = (query: string) =>
    `${ESC}[?62;22c${query.includes(`${ESC}[14t`) ? PLAIN : ""}${ESC}[5;12R${END}`;

  async function start(env: Record<string, string> = {}) {
    const out = join(dir, `out-${Math.random().toString(36).slice(2)}`);
    writeFileSync(out, "");
    let screen = "";
    const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("FIGXIT_")));
    const proc = Bun.spawn(["zsh", "-f", "-i"], {
      cwd: dir,
      env: { ...clean, PATH: `${dirname(process.execPath)}:${process.env.PATH}`, ...env, FX_OUT: out },
      terminal: {
        cols: 120,
        rows: 35,
        data: (_terminal, data) => {
          screen += Buffer.from(data).toString("latin1");
        },
      },
    });
    const lines = () => readFileSync(out, "utf8").split("\n").filter(Boolean);
    const until = async (what: string, ok: () => boolean, ms = 10000) => {
      for (const stop = performance.now() + ms; !ok(); await Bun.sleep(10)) {
        if (performance.now() > stop) throw new Error(`no ${what}: ${JSON.stringify(lines())} ${JSON.stringify(screen.slice(-300))}`);
      }
    };
    const queries = () => screen.split(`${ESC}[6n`).length - 1;
    const marks = () => screen.split(`${ESC}[5n`).length - 1;
    const prompts = () => screen.split("> ").length - 1;
    const z = {
      lines,
      until,
      queries,
      marks,
      prompts,
      screen: () => screen,
      type: (keys: string) => proc.terminal!.write(keys),
      async typed(text: string) {
        const from = screen.length;
        z.type(text);
        await until(`echo of ${text}`, () => screen.slice(from).includes(text));
      },
      engine: (...lines: string[]) => appendFileSync(fifo, lines.map((line) => `${line}\n`).join("")),
      other: (line: string) => appendFileSync(other, `${line}\n`),
      async query(seq: number, answer?: (string | number)[]) {
        const asked = queries();
        z.engine(`Q\x1f${seq}`);
        await until(`query ${seq}`, () => queries() > asked);
        for (const chunk of answer ?? [reply(screen.slice(screen.lastIndexOf(`${ESC}[c`)))]) {
          if (typeof chunk === "number") await Bun.sleep(chunk);
          else z.type(chunk);
        }
        await until(`answer to ${seq}`, () => lines().some((line) => line.startsWith(`SENT C|${seq}`)));
      },
      sent: () => lines().filter((line) => line.startsWith("SENT ")),
      async line() {
        const count = lines().length;
        z.type(`${ESC}[24~`);
        await until("line", () => lines().slice(count).some((line) => line.startsWith("LINE ")));
        return lines().slice(count).filter((line) => !line.startsWith("SENT "));
      },
      async close() {
        proc.kill(9);
        await proc.exited;
        proc.terminal!.close();
      },
    };
    z.type(`source ${rc}\r`);
    try {
      await until("prompt", () => lines().includes("READY"), 10000 * SCALE);
    } catch (error) {
      await z.close();
      throw error;
    }
    return z;
  }

  test(
    "a reply read inside zsh's completion menu leaves the menu open",
    async () => {
      const z = await start();
      try {
        await z.typed("wc a");
        await z.query(7);
        z.type("\t");
        await z.until("list", () => z.screen().includes("a3"));
        z.type("\t");
        await z.until("menu", () => z.screen().includes(`${ESC}[7ma1`));
        await z.query(8);
        z.type("\r");
        expect(await z.line()).toEqual(["LINE [wc a1 ] REPORTS 1"]);
        expect(z.lines().filter((line) => line.startsWith("SENT "))).toEqual(["SENT C|7|5|12|120|35|20|8|600|960", "SENT C|8|5|12|120|35|20|8|600|960"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "keys typed while zsh waits for the reply come back in order",
    async () => {
      const z = await start();
      try {
        await z.typed("wc ");
        await z.query(7, ["ab", 50, `${ESC}[?62;22c${PLAIN}`, "c", `${ESC}[5;12R${END}`, 100, "d"]);
        await z.until("echo", () => z.screen().includes("abcd"));
        await z.query(8, ["ef", 50, `${ESC}[?62;22c`, "g", `${ESC}[5;12R`, 50, END, 100, "h"]);
        expect(await z.line()).toEqual(["LINE [wc abcdefgh] REPORTS 1"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "keys with spaces typed during the reply come back whole with shwordsplit set",
    async () => {
      const z = await start();
      try {
        z.type("setopt shwordsplit\r");
        await z.typed("wc ");
        await z.query(7, [`${ESC}[?62;22c${PLAIN}`, "a b", `${ESC}[5;12R${END}`]);
        expect(await z.line()).toEqual(["LINE [wc a b] REPORTS 1"]);
        await z.query(8, [" c d", 50, reply("")]);
        expect(await z.line()).toEqual(["LINE [wc a b c d] REPORTS 1"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "keys held for the end marker stay held when the engine handler redraws",
    async () => {
      const z = await start();
      try {
        z.type(`functions[_fx_recv]=$functions[_figxit_recv]; _figxit_recv() { _fx_recv "$@"; ${/_figxit_stalled \)\) && (.*)$/m.exec(recv)![1]} }\r`);
        await z.typed("wc ");
        await z.query(7);
        expect(await z.line()).toEqual(["LINE [wc ] REPORTS 1"]);
        await z.query(8, ["a\x01", 50, `${ESC}[?62;22c${ESC}[5;12R`, 100, END]);
        await Bun.sleep(100);
        expect({ line: await z.line(), ran: z.lines().filter((line) => line.startsWith("RAN wc")) }).toEqual({ line: ["LINE [wc a] REPORTS 1"], ran: [] });
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "keys typed between the cursor position and the end marker come back in order",
    async () => {
      const z = await start();
      try {
        await z.typed("wc ");
        await z.query(7);
        const marks = () => z.screen().split(`${ESC}[5n`).length;
        const before = marks();
        await z.query(8, [`${ESC}[?62;22c${ESC}[5;12R`, 50, "\x01", 50, END]);
        await z.until("new end marker query", () => marks() > before + 1);
        z.type(END);
        await Bun.sleep(100);
        z.type("b");
        expect(await z.line()).toEqual(["LINE [bwc ] REPORTS 1"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "while typed keys wait for the end marker, a new query gets no position",
    async () => {
      const z = await start();
      try {
        await z.typed("wc ");
        await z.query(7);
        await z.query(8, ["\x01", 50, `${ESC}[?62;22c${ESC}[5;12R`]);
        z.engine("Q\x1f9");
        await z.until("answer to 9", () => z.lines().includes("SENT C|9"));
        z.type(END);
        await Bun.sleep(100);
        z.type("b");
        expect({ queries: z.queries(), line: await z.line() }).toEqual({ queries: 2, line: ["LINE [bwc ] REPORTS 1"] });
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "a query that comes during the read is answered by the same reply",
    async () => {
      const z = await start();
      try {
        await z.query(6);
        z.engine("Q\x1f7", "Q\x1f8");
        await z.until("query", () => z.queries() > 1);
        await Bun.sleep(300);
        z.type(reply(""));
        await z.until("answer", () => z.lines().length > 2);
        await z.line();
        expect({ queries: z.queries(), sent: z.lines().filter((line) => line.startsWith("SENT ")) }).toEqual({
          queries: 2,
          sent: ["SENT C|6|5|12|120|35|20|8|600|960", "SENT C|8|5|12|120|35|20|8|600|960"],
        });
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "another plugin's fd handler runs once when its data comes with a query",
    async () => {
      const z = await start();
      try {
        await z.query(6);
        z.type(`${ESC}[23~`);
        await Bun.sleep(150);
        z.other("suggestion");
        z.engine("Q\x1f7");
        await z.until("query", () => z.queries() > 1);
        z.type(reply(""));
        await z.until("answer", () => z.sent().length > 1);
        await z.line();
        expect(z.lines().filter((line) => line.startsWith("OTHER "))).toEqual(["OTHER [suggestion]"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "keys typed while zsh waits for a reply that comes after the time limit come back in order",
    async () => {
      const z = await start({ FX_WAIT: "0.3" });
      try {
        await z.typed("echo one");
        await z.query(6);
        await z.query(7, [50, "x", 400, `${ESC}[D`, 100, reply("")]);
        z.type("y");
        expect(await z.line()).toEqual(["LINE [echo oneyx] REPORTS 0"]);
        expect(z.sent()).toEqual(["SENT C|6|5|12|120|35|20|8|600|960", "SENT C|7"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "Enter typed while zsh waits for a slow reply runs the whole line",
    async () => {
      const z = await start({ FX_WAIT: "0.3" });
      try {
        await z.typed("wc ");
        await z.query(6);
        await z.query(7, ["ab", 800, "\r", 600, reply("")]);
        await z.until("command", () => z.lines().some((line) => line.startsWith("RAN ")));
        expect(z.lines().filter((line) => line.startsWith("RAN "))).toEqual(["RAN wc ab"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "Ctrl-C while zsh waits for the reply ends the line, and the reply stays off the next one",
    async () => {
      const z = await start({ FX_WAIT: "0.3" });
      try {
        await z.typed("wc ");
        await z.query(6);
        const prompts = z.prompts();
        const marks = z.marks();
        await z.query(7, ["\x03", 500, reply("")]);
        let marked = false;
        await z.until("new prompt", () => {
          if (!marked && z.marks() > marks + 1) {
            marked = true;
            z.type(END);
          }
          return z.prompts() > prompts;
        });
        await z.typed("xy");
        expect(await z.line()).toEqual(["LINE [xy] REPORTS 1"]);
        expect(z.sent()).toEqual(["SENT C|6|5|12|120|35|20|8|600|960", "SENT C|7|5|12|120|35|20|8|600|960"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "reply and Ctrl-C arrive together: the first Ctrl-C gives a prompt",
    async () => {
      const z = await start();
      try {
        await z.typed("wc ");
        await z.query(6);
        await z.line();
        const prompts = z.prompts();
        let marks = z.marks();
        z.engine("Q\x1f7");
        await z.until("query 7", () => z.marks() > marks);
        marks = z.marks();
        z.type(`${reply("")}\x03`);
        await z.until(
          "new prompt",
          () => {
            for (; marks < z.marks(); marks++) z.type(END);
            return z.prompts() > prompts;
          },
          3000,
        );
        await z.typed("xy");
        expect(await z.line()).toEqual(["LINE [xy] REPORTS 1"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "two Ctrl-C before a slow reply keep the reply off the next line",
    async () => {
      const z = await start();
      try {
        await z.typed("wc ");
        await z.query(6);
        await z.line();
        const prompts = z.prompts();
        let marks = z.marks();
        z.engine("Q\x1f7");
        await z.until("query 7", () => z.marks() > marks);
        marks = z.marks();
        z.type("\x03");
        await Bun.sleep(50);
        z.type("\x03");
        await Bun.sleep(100);
        z.type(reply(""));
        await z.until(
          "new prompt",
          () => {
            for (; marks < z.marks(); marks++) z.type(END);
            return z.prompts() > prompts;
          },
          3000,
        );
        await z.typed("xy");
        expect(await z.line()).toEqual(["LINE [xy] REPORTS 1"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "when the terminal stops answering, the wait ends at the time limit with the typed keys in the line, and the next prompt asks again",
    async () => {
      const z = await start({ FX_WAIT: "0.5" });
      try {
        await z.typed("wc ");
        await z.query(6);
        await z.line();
        z.engine("Q\x1f7");
        await z.until("query 7", () => z.queries() > 1);
        const from = z.screen().length;
        const asked = performance.now();
        z.type("ab");
        await z.until("echo of ab", () => z.screen().slice(from).includes("ab"), 3000);
        expect(performance.now() - asked).toBeLessThan(1500);
        z.type("c");
        expect(await z.line()).toEqual(["LINE [wc abc] REPORTS 0"]);
        expect(z.sent()).toEqual(["SENT C|6|5|12|120|35|20|8|600|960", "SENT C|7"]);
        const prompts = z.prompts();
        z.type("\x03");
        await z.until("new prompt", () => z.prompts() > prompts);
        await z.typed("x");
        await z.query(8);
        expect(await z.line()).toEqual(["LINE [x] REPORTS 1"]);
        expect(z.sent().at(-1)).toBe("SENT C|8|5|12|120|35|20|8|600|960");
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "letters typed before, inside and after a reply that comes in parts reach the line in order",
    async () => {
      const z = await start();
      try {
        await z.typed("wc ");
        await z.query(6);
        await z.query(7, ["a", 40, `${ESC}[?62;22c`, 40, "b", 40, `${ESC}[5;12R`, 40, "c", 40, END, 40, "d"]);
        expect(await z.line()).toEqual(["LINE [wc abcd] REPORTS 1"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "letters typed between the cursor position and the end marker reach the engine with the line, before the next key",
    async () => {
      const z = await start();
      try {
        z.type('_figxit_send() { print -r -- "SENT ${1//$_figxit_sep/|}" >> $FX_OUT }\r');
        await z.until("send", () => z.lines().some((line) => line.startsWith("RAN _figxit_send")));
        await z.typed("wc x");
        await z.query(6);
        await z.line();
        await z.query(7, [`${ESC}[?62;22c${ESC}[5;12R`, 30, "ab", 30, END]);
        z.other("after");
        await z.until("other handler", () => z.lines().includes("OTHER [after]"));
        expect(z.sent().filter((line) => line.startsWith("SENT E|")).at(-1)?.split("|")[3]).toBe("wc xab");
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "letters typed during a reply still go through a widget that wraps self-insert, such as url-quote-magic",
    async () => {
      const z = await start();
      try {
        z.type("autoload -Uz url-quote-magic; zle -N self-insert url-quote-magic\r");
        await z.until("self-insert", () => z.lines().some((line) => line.startsWith("RAN autoload")));
        await z.typed("curl http://x/");
        await z.query(6);
        await z.query(7, ["a?b", 40, reply("")]);
        expect(await z.line()).toEqual(["LINE [curl http://x/a\\?b] REPORTS 1"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "letters typed during a reply in overwrite mode replace the letters under the cursor",
    async () => {
      const z = await start();
      try {
        z.type("bindkey '^[[26~' overwrite-mode\r");
        await z.until("bindkey", () => z.lines().some((line) => line.startsWith("RAN bindkey")));
        await z.typed("wc abc");
        z.type(`\x02\x02\x02${ESC}[26~`);
        expect(await z.line()).toEqual(["LINE [wc abc] REPORTS 1"]);
        await z.query(6);
        await z.query(7, ["X", 40, reply("")]);
        z.type("Y");
        expect(await z.line()).toEqual(["LINE [wc XYc] REPORTS 1"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "a printable key with its own binding, typed while the terminal does not answer, still runs its binding",
    async () => {
      const z = await start({ FX_KEYS: "1", FX_WAIT: "0.5" });
      try {
        z.type("_fx_q() { print -r -- Q >> $FX_OUT }; zle -N _fx_q; bindkey q _fx_q\r");
        await z.until("bindkey", () => z.lines().some((line) => line.startsWith("RAN _fx_q")));
        await z.typed("wc ");
        await z.query(6);
        z.engine("Q\x1f7");
        await z.until("query 7", () => z.queries() > 1);
        z.type("xq");
        await z.until("answer to 7", () => z.sent().includes("SENT C|7"));
        await z.typed("z");
        await z.until("binding", () => z.lines().includes("Q"));
        expect(await z.line()).toEqual(["LINE [wc xz] REPORTS 0"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "letters typed while the terminal does not answer still go through a widget that wraps self-insert, such as url-quote-magic",
    async () => {
      const z = await start({ FX_WAIT: "0.5" });
      try {
        z.type("autoload -Uz url-quote-magic; zle -N self-insert url-quote-magic\r");
        await z.until("self-insert", () => z.lines().some((line) => line.startsWith("RAN autoload")));
        await z.typed("curl http://x/");
        await z.query(6);
        z.engine("Q\x1f7");
        await z.until("query 7", () => z.queries() > 1);
        z.type("a?b");
        await z.until("answer to 7", () => z.sent().includes("SENT C|7"));
        z.type(reply(""));
        expect(await z.line()).toEqual(["LINE [curl http://x/a\\?b] REPORTS 0"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "letters typed while the terminal does not answer reach the engine and the line-pre-redraw hooks with the line when zsh stops waiting, before the next key",
    async () => {
      const z = await start({ FX_WAIT: "0.5" });
      try {
        z.type('_figxit_send() { print -r -- "SENT ${1//$_figxit_sep/|}" >> $FX_OUT }; _fx_hook() { print -r -- "HOOK [$BUFFER]" >> $FX_OUT; _figxit_redraw }; zle -N zle-line-pre-redraw _fx_hook\r');
        await z.until("send", () => z.lines().some((line) => line.startsWith("RAN _figxit_send")));
        await z.typed("wc ");
        await z.query(6);
        await z.line();
        z.engine("Q\x1f7");
        await z.until("query 7", () => z.queries() > 1);
        z.type("ab");
        await z.until("answer to 7", () => z.sent().includes("SENT C|7"));
        z.other("after");
        await z.until("other handler", () => z.lines().includes("OTHER [after]"));
        expect(z.sent().filter((line) => line.startsWith("SENT E|")).at(-1)?.split("|")[3]).toBe("wc ab");
        expect(z.lines().filter((line) => line.startsWith("HOOK ")).at(-1)).toBe("HOOK [wc ab]");
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "letters typed while the terminal does not answer, in overwrite mode, replace the letters under the cursor",
    async () => {
      const z = await start({ FX_WAIT: "0.5" });
      try {
        z.type("bindkey '^[[26~' overwrite-mode\r");
        await z.until("bindkey", () => z.lines().some((line) => line.startsWith("RAN bindkey")));
        await z.typed("wc abc");
        z.type(`\x02\x02\x02${ESC}[26~`);
        expect(await z.line()).toEqual(["LINE [wc abc] REPORTS 1"]);
        await z.query(6);
        z.engine("Q\x1f7");
        await z.until("query 7", () => z.queries() > 1);
        z.type("XY");
        await z.until("answer to 7", () => z.sent().includes("SENT C|7"));
        z.type(reply(""));
        expect(await z.line()).toEqual(["LINE [wc XYc] REPORTS 0"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "a reply that comes after Enter to a query zsh stopped waiting for in place stays out of the command, and is not echoed",
    async () => {
      const z = await start({ FX_WAIT: "1" });
      try {
        z.type("preexec_functions+=(_figxit_preexec)\r");
        await z.until("hook", () => z.lines().some((line) => line.startsWith("RAN preexec_functions")));
        await z.typed('read -r line; print -r -- "GOT [$line]" >> $FX_OUT');
        await z.query(6);
        await z.line();
        z.engine("Q\x1f7");
        await z.until("answer to 7", () => z.sent().includes("SENT C|7"));
        const from = z.screen().length;
        z.type("\r");
        await z.until("preexec", () => z.lines().some((line) => line.startsWith("RAN read")));
        await Bun.sleep(300);
        z.type(reply(""));
        await Bun.sleep(100);
        z.type("def\r");
        await z.until("read", () => z.lines().some((line) => line.startsWith("GOT ")));
        expect(z.lines().filter((line) => line.startsWith("GOT "))).toEqual(["GOT [def]"]);
        expect(z.screen().slice(from)).not.toContain("62;22c");
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "a reply that comes after Enter to a query zsh gave up on before it was answered stays out of the command, and is not echoed",
    async () => {
      const z = await start({ FX_WAIT: "1" });
      try {
        z.type("preexec_functions+=(_figxit_preexec)\r");
        await z.until("hook", () => z.lines().some((line) => line.startsWith("RAN preexec_functions")));
        await z.typed('read -r line; print -r -- "GOT [$line]" >> $FX_OUT');
        z.engine("Q\x1f6");
        await z.until("query 6", () => z.queries() > 0);
        await Bun.sleep(1100);
        z.engine("Q\x1f7");
        await z.until("answer to 7", () => z.sent().includes("SENT C|7"));
        const from = z.screen().length;
        z.type("\r");
        await z.until("preexec", () => z.lines().some((line) => line.startsWith("RAN read")));
        await Bun.sleep(300);
        z.type(reply(z.screen()));
        await Bun.sleep(100);
        z.type("def\r");
        await z.until("read", () => z.lines().some((line) => line.startsWith("GOT ")));
        expect(z.lines().filter((line) => line.startsWith("GOT "))).toEqual(["GOT [def]"]);
        expect(z.sent()).toEqual(["SENT C|7"]);
        expect(z.screen().slice(from)).not.toContain("62;22c");
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "after Enter waited for a reply that did not come, the next command gets the keys typed right after its Enter",
    async () => {
      const z = await start({ FX_WAIT: "0.5" });
      try {
        z.type("preexec_functions+=(_figxit_preexec)\r");
        await z.until("hook", () => z.lines().some((line) => line.startsWith("RAN preexec_functions")));
        await z.typed("true");
        z.engine("Q\x1f6");
        await z.until("query 6", () => z.queries() > 0);
        const prompts = z.prompts();
        z.type("\r");
        await z.until("next prompt", () => z.prompts() > prompts);
        await z.typed('read -r line; print -r -- "GOT [$line]" >> $FX_OUT');
        z.type("\r");
        await z.until("preexec", () => z.lines().some((line) => line.startsWith("RAN read")));
        z.type("abc\r");
        await z.until("read", () => z.lines().some((line) => line.startsWith("GOT ")));
        expect(z.lines().filter((line) => line.startsWith("GOT "))).toEqual(["GOT [abc]"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "keys still held when the line ends do not reach the next line",
    async () => {
      const z = await start();
      try {
        await z.typed("wc ");
        await z.query(7);
        const prompts = z.prompts();
        await z.query(8, ["a", 50, `${ESC}[?62;22c${ESC}[5;12R`]);
        z.type("\x03");
        await z.until("new prompt", () => z.prompts() > prompts);
        await z.typed("x");
        z.type(END);
        await Bun.sleep(100);
        expect(await z.line()).toEqual(["LINE [x] REPORTS 1"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "a reply that comes after the time limit is dropped, and the shell asks again at the next prompt without waiting for the reply",
    async () => {
      const z = await start({ FX_WAIT: "0.5" });
      try {
        await z.typed("wc ");
        await z.query(6);
        await z.query(7, [100, "ab", 600, reply("")]);
        expect(await z.line()).toEqual(["LINE [wc ab] REPORTS 0"]);
        z.engine("Q\x1f8");
        await z.until("answer to 8", () => z.sent().includes("SENT C|8"));
        expect({ queries: z.queries(), sent: z.sent() }).toEqual({ queries: 2, sent: ["SENT C|6|5|12|120|35|20|8|600|960", "SENT C|7", "SENT C|8"] });
        await z.line();
        const prompts = z.prompts();
        z.type("\x03");
        await z.until("new prompt", () => z.prompts() > prompts);
        await z.typed("x");
        z.engine("Q\x1f9");
        await z.until("query 9", () => z.queries() > 2);
        await z.typed("y");
        z.type(reply(""));
        await z.until("answer to 9", () => z.sent().some((line) => line.startsWith("SENT C|9|")));
        expect(await z.line()).toEqual(["LINE [xy] REPORTS 1"]);
        expect(z.sent().at(-1)).toBe("SENT C|9|5|12|120|35|20|8|600|960");
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "a reply in parts that comes after the time limit is dropped whole, and none of it is typed into the line",
    async () => {
      const z = await start({ FX_WAIT: "0.5" });
      try {
        await z.typed("wc ");
        await z.query(6);
        await z.query(7, [100, "ab", 700, `${ESC}[?62;22c`, 25, `${ESC}[4;600;960t`, 25, `${ESC}[6;20;8t`, 25, `${ESC}[5;12R`, 25, END]);
        expect(await z.line()).toEqual(["LINE [wc ab] REPORTS 0"]);
        expect(z.sent()).toEqual(["SENT C|6|5|12|120|35|20|8|600|960", "SENT C|7"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "a reply that pauses across the time limit is read to its end, none of it is typed into the line, and the next query does not wait in place",
    async () => {
      const z = await start({ FX_WAIT: "0.5" });
      try {
        await z.typed("wc ");
        await z.query(6);
        await z.query(7, ["ab", `${ESC}[?62;22c`, 700, `${ESC}[5;12R${END}`]);
        expect(await z.line()).toEqual(["LINE [wc ab] REPORTS 1"]);
        z.engine("Q\x1f8");
        await z.until("query 8", () => z.queries() > 2);
        await z.typed("c");
        z.type(reply(""));
        await z.until("answer to 8", () => z.sent().some((line) => line.startsWith("SENT C|8|")));
        expect(await z.line()).toEqual(["LINE [wc abc] REPORTS 1"]);
        expect(z.sent()).toEqual(["SENT C|6|5|12|120|35|20|8|600|960", "SENT C|7|5|12|120|35|20|8|600|960", "SENT C|8|5|12|120|35|20|8|600|960"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "a paste that is still coming in at the time limit is read whole, and a newline in it does not run the line",
    async () => {
      const z = await start({ FX_WAIT: "0.5" });
      try {
        await z.typed("wc ");
        await z.query(6);
        z.engine("Q\x1f7");
        await z.until("query 7", () => z.queries() > 1);
        await Bun.sleep(300);
        z.type(`${ESC}[200~echo one`);
        await Bun.sleep(300);
        z.type(`\recho two${ESC}[201~`);
        await z.until("answer to 7", () => z.sent().includes("SENT C|7"));
        await Bun.sleep(300);
        z.type(reply(""));
        expect(await z.line()).toEqual(["LINE [wc echo one", "echo two] REPORTS 0"]);
        expect(z.lines().filter((line) => line.startsWith("RAN "))).toEqual([]);
        expect(z.sent()).toEqual(["SENT C|6|5|12|120|35|20|8|600|960", "SENT C|7"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "a query that comes while the first reply of a shell is on its way is asked again once that reply is in",
    async () => {
      const z = await start();
      try {
        await z.typed("git ch");
        z.engine("Q\x1f6");
        await z.until("query 6", () => z.queries() > 0);
        z.engine("Q\x1f7", "Q\x1f8");
        await Bun.sleep(200);
        z.type(`${ESC}[?62;22c${PLAIN}${ESC}[5;10R${END}`);
        await z.until("query 8", () => z.queries() > 1, 3000);
        z.type(`${ESC}[?62;22c${ESC}[5;12R${END}`);
        await z.until("answer to 8", () => z.sent().some((line) => line.startsWith("SENT C|8")));
        expect({ queries: z.queries(), sent: z.sent() }).toEqual({
          queries: 2,
          sent: ["SENT C|6|5|10|120|35|20|8|600|960", "SENT C|8|5|12|120|35|20|8|600|960"],
        });
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "in a shell whose replies come without an end marker, a late reply to a query zsh gave up on is not sent as the answer to the next query",
    async () => {
      const z = await start({ FX_WAIT: "0.5" });
      try {
        await z.typed("wc ");
        await z.query(6, [`${ESC}[?62;22c${PLAIN}${ESC}[5;12R`]);
        z.engine("Q\x1f7");
        await z.until("query 7", () => z.queries() > 1);
        await Bun.sleep(700);
        z.engine("Q\x1f8");
        await z.until("answer to 8", () => z.sent().some((line) => line.startsWith("SENT C|8")));
        z.type(`${ESC}[?62;22c${ESC}[5;12R${END}`);
        await z.typed("x");
        expect(await z.line()).toEqual(["LINE [wc x] REPORTS 0"]);
        expect({ queries: z.queries(), sent: z.sent() }).toEqual({ queries: 2, sent: ["SENT C|6|5|12|120|35|20|8|600|960", "SENT C|8"] });
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "a terminal reply that reaches the prompt with no query open is dropped at once, and the next query still gets a position",
    async () => {
      const z = await start();
      try {
        z.type(`${ESC}[?62;22c`);
        const typed = performance.now();
        await z.typed("x");
        expect(performance.now() - typed).toBeLessThan(1000);
        z.type(`${ESC}[?2026;2$y`);
        await z.typed("y");
        expect(await z.line()).toEqual(["LINE [xy] REPORTS 1"]);
        await z.query(6);
        expect(z.sent()).toEqual(["SENT C|6|5|12|120|35|20|8|600|960"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "in vi mode, an Esc right before the first reply of a shell goes to command mode, and the reply is still read",
    async () => {
      const z = await start({ FX_KEYS: "1" });
      try {
        z.type("bindkey -v; bindkey -M viins '^[[24~' _fx_line; bindkey -M vicmd '^[[24~' _fx_line\r");
        await z.until("bindkey", () => z.lines().some((line) => line.startsWith("RAN bindkey")));
        await z.typed("echo hello");
        await z.query(6, [ESC, 20, reply("")]);
        expect(await z.line()).toEqual(["LINE [echo hello] REPORTS 1"]);
        z.type("A");
        expect(await z.line()).toEqual(["LINE [echo hello] REPORTS 1"]);
        await z.query(7);
        expect(await z.line()).toEqual(["LINE [echo hello] REPORTS 1"]);
        expect(z.sent()).toEqual(["SENT C|6|5|12|120|35|", "SENT C|7|5|12|120|35|"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  async function reading(z: Awaited<ReturnType<typeof start>>, command: string) {
    z.type("preexec_functions+=(_figxit_preexec)\r");
    await z.until("hook", () => z.lines().some((line) => line.startsWith("RAN preexec_functions")));
    await z.typed(command);
    z.engine("Q\x1f6");
    await z.until("query 6", () => z.queries() > 0);
    return z.screen().length;
  }

  test(
    "keys typed between Enter and a late reply reach the command in order and stay out of process arguments, and the reply neither reaches it nor is echoed",
    async () => {
      const z = await start({ FX_WAIT: "1" });
      try {
        z.type('functions[_fx_figxit]=$functions[figxit]; figxit() { print -r -- "ARGS [$*]" >> $FX_OUT; _fx_figxit "$@" }\r');
        await z.until("figxit", () => z.lines().some((line) => line.startsWith("RAN functions")));
        const from = await reading(z, 'print -r -- READING >> $FX_OUT; read -r line; print -r -- "GOT [$line]" >> $FX_OUT');
        z.type("\r");
        await z.until("preexec", () => z.lines().some((line) => line.startsWith("RAN print -r -- READING")));
        await Bun.sleep(300);
        z.type("abc");
        await Bun.sleep(100);
        z.type(reply(z.screen()));
        await z.until("command", () => z.lines().includes("READING"));
        z.type("def\r");
        await z.until("read", () => z.lines().some((line) => line.startsWith("GOT ")));
        expect(z.lines().filter((line) => line.startsWith("GOT "))).toEqual(["GOT [abcdef]"]);
        expect(z.lines().filter((line) => line.startsWith("ARGS "))).toEqual(["ARGS [retype]"]);
        expect(z.sent()).toEqual(["SENT C|6|5|12|120|35|20|8|600|960"]);
        expect(z.screen().slice(from)).not.toContain("62;22c");
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "keys typed between Enter and a late reply are dropped when newer keys already wait, so the command gets only the newer ones",
    async () => {
      const z = await start({ FX_WAIT: "0.5" });
      try {
        await reading(z, 'print -r -- READING >> $FX_OUT; read -r line; print -r -- "GOT [$line]" >> $FX_OUT');
        z.type("\r");
        await Bun.sleep(50);
        z.type("abc");
        await Bun.sleep(100);
        z.type(`${reply(z.screen())}xyz`);
        await z.until("command", () => z.lines().includes("READING"));
        z.type("\r");
        await z.until("read", () => z.lines().some((line) => line.startsWith("GOT ")));
        expect(z.lines().filter((line) => line.startsWith("GOT "))).toEqual(["GOT [xyz]"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "with a frozen tty (ttyctl -f), keys typed between Enter and a late reply are dropped when newer keys already wait",
    async () => {
      const z = await start({ FX_WAIT: "0.5" });
      try {
        z.type("ttyctl -f\r");
        await z.until("ttyctl", () => z.lines().includes("RAN ttyctl -f"));
        await reading(z, 'print -r -- READING >> $FX_OUT; read -r line; print -r -- "GOT [$line]" >> $FX_OUT');
        z.type("\r");
        await Bun.sleep(50);
        z.type("abc");
        await Bun.sleep(100);
        z.type(`${reply(z.screen())}xyz`);
        await z.until("command", () => z.lines().includes("READING"));
        z.type("\r");
        await z.until("read", () => z.lines().some((line) => line.startsWith("GOT ")));
        expect(z.lines().filter((line) => line.startsWith("GOT "))).toEqual(["GOT [xyz]"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "a paste between Enter and a late reply reaches the next line as a paste and runs nothing",
    async () => {
      const z = await start({ FX_WAIT: "0.5" });
      try {
        await reading(z, "true");
        const prompts = z.prompts();
        z.type("\r");
        await Bun.sleep(50);
        z.type(`${ESC}[200~echo one\recho two${ESC}[201~`);
        await Bun.sleep(100);
        z.type(reply(z.screen()));
        await z.until("next prompt", () => z.prompts() > prompts);
        expect(await z.line()).toEqual(["LINE [echo one", "echo two] REPORTS 1"]);
        expect(z.lines().filter((line) => line.startsWith("RAN "))).toEqual(["RAN preexec_functions+=(_figxit_preexec)", "RAN true"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "Ctrl-C right after zsh writes the query, before it reads, still ends the line with the reply kept off the next one",
    async () => {
      const z = await start();
      try {
        z.type(`zmodload zsh/zselect; print() { builtin print "$@"; [[ $* == *$'\\e[6n'* ]] && zselect -t 50 }\r`);
        await z.until("print", () => z.lines().some((line) => line.startsWith("RAN zmodload")));
        await z.typed("wc ");
        await z.query(6);
        const prompts = z.prompts();
        let marks = z.marks();
        z.engine("Q\x1f7");
        await z.until("query 7", () => z.queries() > 1);
        z.type("\x03");
        await Bun.sleep(200);
        z.type(reply(""));
        await z.until("new prompt", () => {
          for (; marks < z.marks(); marks++) z.type(END);
          return z.prompts() > prompts;
        });
        await z.typed("xy");
        expect(await z.line()).toEqual(["LINE [xy] REPORTS 1"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "two Ctrl-C while the terminal does not answer end the line at once, and the next key is not lost",
    async () => {
      const z = await start({ FX_WAIT: "0.5" });
      try {
        await z.typed("wc ");
        await z.query(6);
        await z.line();
        const prompts = z.prompts();
        z.engine("Q\x1f7");
        await z.until("query 7", () => z.queries() > 1);
        z.type("\x03");
        await Bun.sleep(100);
        z.type("\x03");
        await z.until("new prompt", () => z.prompts() > prompts);
        await z.typed("xy");
        expect(await z.line()).toEqual(["LINE [xy] REPORTS 1"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "a query that comes during a paste asks nothing, and the paste reaches the line whole",
    async () => {
      const z = await start();
      try {
        await z.typed("wc ");
        z.type(`${ESC}[200~one`);
        await Bun.sleep(200);
        z.engine("Q\x1f6");
        await z.until("answer or query", () => z.sent().includes("SENT C|6") || z.queries() > 0);
        if (z.queries() > 0) z.type(reply(z.screen()));
        z.type(` two${ESC}[201~`);
        expect(await z.line()).toEqual(["LINE [wc one two] REPORTS 1"]);
        expect({ queries: z.queries(), sent: z.sent() }).toEqual({ queries: 0, sent: ["SENT C|6"] });
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "a query that comes during a paste while zsh reads replies in place takes no bytes from the paste",
    async () => {
      const z = await start();
      try {
        await z.typed("wc ");
        await z.query(6);
        z.type(`${ESC}[200~one`);
        await Bun.sleep(200);
        z.engine("Q\x1f7");
        await z.until("answer or query", () => z.sent().some((line) => line.startsWith("SENT C|7")) || z.queries() > 1);
        z.type(` two${ESC}[201~`);
        await Bun.sleep(100);
        if (z.queries() > 1) z.type(reply(""));
        expect(await z.line()).toEqual(["LINE [wc one two] REPORTS 1"]);
        expect({ queries: z.queries(), sent: z.sent() }).toEqual({ queries: 1, sent: ["SENT C|6|5|12|120|35|20|8|600|960", "SENT C|7"] });
      } finally {
        await z.close();
      }
    },
    30000,
  );

  async function search(z: Awaited<ReturnType<typeof start>>, keys: string, ran = [": wcfoob", ": wcfoo", ": wcfxx"]) {
    for (const line of ran) {
      z.type(`${line}\r`);
      await z.until(line, () => z.lines().includes(`RAN ${line}`));
    }
    await z.line();
    const from = z.screen().length;
    z.type(keys);
    await z.until("search", () => z.screen().slice(from).includes("i-search:"));
  }

  async function typeDuringQuery(z: Awaited<ReturnType<typeof start>>, seq: number, key: string, wait: number) {
    const asked = z.queries();
    z.engine(`Q\x1f${seq}`);
    await z.until(`answer or query ${seq}`, () => z.sent().some((line) => line.startsWith(`SENT C|${seq}`)) || z.queries() > asked);
    z.type(key);
    if (z.queries() === asked) return;
    await Bun.sleep(wait);
    z.type(reply(z.screen().slice(z.screen().lastIndexOf(`${ESC}[c`))));
  }

  async function lateQuery(z: Awaited<ReturnType<typeof start>>, seq: number, typed = "", answered = true) {
    for (const line of [": wcfoob", ": wcfoo", ": wcfxx"]) {
      z.type(`${line}\r`);
      await z.until(line, () => z.lines().includes(`RAN ${line}`));
    }
    await z.line();
    const asked = z.queries();
    z.engine(`Q\x1f${seq}`);
    await z.until(`query ${seq}`, () => z.queries() > asked);
    const query = z.screen().slice(z.screen().lastIndexOf(`${ESC}[c`));
    z.type(typed);
    if (answered) await z.until(`answer to ${seq}`, () => z.sent().includes(`SENT C|${seq}`));
    else await Bun.sleep(700);
    return query;
  }

  test(
    "a reply that comes after zsh stopped waiting for it, during a Ctrl-R search, leaves the search open",
    async () => {
      const z = await start({ FX_WAIT: "0.5" });
      try {
        await z.query(6);
        const query = await lateQuery(z, 7);
        const from = z.screen().length;
        z.type("\x12wcf");
        await z.until("search", () => z.screen().slice(from).includes("i-search:"));
        z.type(reply(query));
        await Bun.sleep(200);
        z.type("oob");
        expect(await z.line()).toEqual(["LINE [: wcfoob] REPORTS 0"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "a Ctrl-R typed while zsh waits for a reply that comes after the wait starts a search that the reply leaves open",
    async () => {
      const z = await start({ FX_WAIT: "0.5" });
      try {
        await z.query(6);
        const query = await lateQuery(z, 7, "\x12");
        const from = z.screen().length;
        z.type(reply(query));
        await z.until("search", () => z.screen().slice(from).includes("i-search:"));
        await Bun.sleep(200);
        z.type("wcfoob");
        expect(await z.line()).toEqual(["LINE [: wcfoob] REPORTS 0"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "a Ctrl-R search typed while zsh waits for a reply, then letters typed after the wait, all reach the search in order before the late reply",
    async () => {
      const z = await start({ FX_WAIT: "0.5" });
      try {
        await z.query(6);
        const query = await lateQuery(z, 7, "\x12wcf", false);
        z.type("oo");
        await Bun.sleep(300);
        z.type(reply(query));
        await Bun.sleep(200);
        z.type("b");
        expect(await z.line()).toEqual(["LINE [: wcfoob] REPORTS 1"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "in a Ctrl-R search with a match, a query asks nothing, and letters typed then go into the search",
    async () => {
      const z = await start({ FX_WAIT: "0.5" });
      try {
        await z.query(6);
        await search(z, "\x12wcf");
        await typeDuringQuery(z, 7, "o", 40);
        await typeDuringQuery(z, 8, "o", 700);
        z.type("b");
        expect(await z.line()).toEqual(["LINE [: wcfoob] REPORTS 1"]);
        expect({ queries: z.queries(), sent: z.sent() }).toEqual({ queries: 1, sent: ["SENT C|6|5|12|120|35|20|8|600|960", "SENT C|7", "SENT C|8"] });
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "in a Ctrl-R search for a missing string, a query asks nothing, letters typed then go into the search, and the next query after it gets a position",
    async () => {
      const z = await start({ FX_WAIT: "0.5" });
      try {
        await z.query(6);
        await search(z, "echo start\x12zq");
        await typeDuringQuery(z, 7, "x", 40);
        await typeDuringQuery(z, 8, "y", 700);
        z.type("\x07");
        expect(await z.line()).toEqual(["LINE [echo start] REPORTS 1"]);
        await z.query(9);
        expect({ queries: z.queries(), sent: z.sent() }).toEqual({
          queries: 2,
          sent: ["SENT C|6|5|12|120|35|20|8|600|960", "SENT C|7", "SENT C|8", "SENT C|9|5|12|120|35|20|8|600|960"],
        });
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "after Ctrl-C ends a Ctrl-R search, the next query on the same line gets a position",
    async () => {
      const z = await start({ FX_WAIT: "0.5" });
      try {
        await z.query(6);
        await search(z, "echo kept\x12wcf");
        z.engine("Q\x1f7");
        await z.until("answer to 7", () => z.sent().includes("SENT C|7"));
        const from = z.screen().length;
        z.type("\x03");
        await z.until("line after Ctrl-C", () => z.screen().slice(from).includes("kept"));
        await z.query(8);
        expect(await z.line()).toEqual(["LINE [echo kept] REPORTS 1"]);
        expect({ queries: z.queries(), sent: z.sent() }).toEqual({
          queries: 2,
          sent: ["SENT C|6|5|12|120|35|20|8|600|960", "SENT C|7", "SENT C|8|5|12|120|35|20|8|600|960"],
        });
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "in a Ctrl-R search after the engine stalled, two queries in a row ask nothing",
    async () => {
      const z = await start({ FX_WAIT: "0.5" });
      try {
        await z.query(6);
        z.type("_figxit_stalled=1\r");
        await z.until("stalled", () => z.lines().includes("RAN _figxit_stalled=1"));
        await search(z, "\x12wcf");
        const asked = z.queries();
        z.engine("Q\x1f7", "Q\x1f8");
        await z.until("answer or query 8", () => z.sent().some((line) => line.startsWith("SENT C|8")) || z.queries() > asked);
        z.type("oob");
        expect(await z.line()).toEqual(["LINE [: wcfoob] REPORTS 1"]);
        expect({ queries: z.queries(), sent: z.sent() }).toEqual({ queries: 1, sent: ["SENT C|6|5|12|120|35|20|8|600|960", "SENT C|7", "SENT C|8"] });
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "in a Ctrl-R search in a new shell, a query asks nothing, so no reply ends the search, and the next query after it gets a position",
    async () => {
      const z = await start({ FX_WAIT: "0.5" });
      try {
        await search(z, "\x12wcf");
        await typeDuringQuery(z, 6, "o", 40);
        z.type("ob");
        expect(await z.line()).toEqual(["LINE [: wcfoob] REPORTS 1"]);
        await z.query(7);
        expect({ queries: z.queries(), sent: z.sent() }).toEqual({ queries: 1, sent: ["SENT C|6", "SENT C|7|5|12|120|35|20|8|600|960"] });
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "in forward and pattern history searches, a query asks nothing, and letters typed then go into the search",
    async () => {
      const z = await start({ FX_WAIT: "0.5" });
      try {
        z.type("bindkey '^Xs' history-incremental-search-forward; bindkey '^Xp' history-incremental-pattern-search-backward; bindkey '^Xq' history-incremental-pattern-search-forward\r");
        await z.until("bindkey", () => z.lines().some((line) => line.startsWith("RAN bindkey")));
        await z.query(6);
        await search(z, "echo start\x18swc");
        await typeDuringQuery(z, 7, "f", 40);
        z.type("\x07");
        await search(z, "\x18pwc*x", []);
        await typeDuringQuery(z, 8, "x", 40);
        z.type("\x07");
        await search(z, "\x18qwc", []);
        await typeDuringQuery(z, 9, "f", 40);
        z.type("\x07");
        expect(await z.line()).toEqual(["LINE [echo start] REPORTS 1"]);
        expect({ queries: z.queries(), sent: z.sent() }).toEqual({ queries: 1, sent: ["SENT C|6|5|12|120|35|20|8|600|960", "SENT C|7", "SENT C|8", "SENT C|9"] });
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "an engine message between two Up presses does not restart up-line-or-beginning-search",
    async () => {
      const z = await start({ FX_KEYS: "1" });
      try {
        z.type("autoload -Uz up-line-or-beginning-search; zle -N up-line-or-beginning-search; bindkey '^[[A' up-line-or-beginning-search\r");
        await z.until("bindkey", () => z.lines().some((line) => line.startsWith("RAN autoload")));
        for (const word of ["a", "b", "c"]) {
          z.type(`: git ${word}\r`);
          await z.until(`: git ${word}`, () => z.lines().includes(`RAN : git ${word}`));
        }
        await z.typed(": git");
        z.type(`${ESC}[A`);
        await Bun.sleep(300);
        z.type(`${ESC}[A`);
        await Bun.sleep(300);
        z.engine("S\x1f0", "Q\x1f9");
        await z.until("query 9", () => z.queries() > 0);
        z.type(`${ESC}[A`);
        expect(await z.line()).toEqual(["LINE [: git a] REPORTS 1"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test("the engine handler passes -f nolast to zle from zsh 5.9 on, also with SH_GLOB or KSH_GLOB set", () => {
    const run = Bun.spawnSync([
      "zsh",
      "-f",
      "-c",
      [
        "_figxit_sep=$'\\x1f'",
        'zle() { print -r -- "$version $option: $*" }',
        recv,
        "for version in 5.8 5.8.1 5.9 5.9.2; do",
        "  for option in noshglob shglob kshglob; do",
        "    (ZSH_VERSION=$version; setopt $option; _figxit_recv 0 <<< $'Q\\x1f7')",
        "  done",
        "done",
      ].join("\n"),
    ]);
    const flags = { "5.8": "", "5.8.1": "", "5.9": "-f nolast ", "5.9.2": "-f nolast " };
    expect({ calls: run.stdout.toString().split("\n").filter(Boolean), errors: run.stderr.toString() }).toEqual({
      calls: Object.entries(flags).flatMap(([version, flag]) => ["noshglob", "shglob", "kshglob"].map((option) => `${version} ${option}: _figxit_ask ${flag}-- 7`)),
      errors: "",
    });
  });

  async function tellAll(z: Awaited<ReturnType<typeof start>>, tab: string) {
    z.type(`bindkey '^I' ${tab}; _figxit_send() { print -r -- "SENT \${1//$_figxit_sep/|}" >> $FX_OUT }\r`);
    await z.until("bindkey", () => z.lines().some((line) => line.startsWith("RAN bindkey")));
    return () =>
      z
        .sent()
        .filter((line) => /^SENT [EN]/.test(line))
        .map((line) => (line.startsWith("SENT E") ? line.split("|")[3] : "hide"))
        .filter((line) => line !== "");
  }

  test(
    "the popup stays hidden while zsh's menu from Tab is open, until a key is typed",
    async () => {
      const z = await start();
      try {
        const told = await tellAll(z, "figxit-tab");
        await z.typed("wc a");
        await z.query(7);
        z.type("\t");
        await z.until("list", () => z.screen().includes("a3"));
        z.type("\t");
        await z.until("menu", () => z.screen().includes(`${ESC}[7ma1`));
        await z.query(8);
        z.type(`${ESC}[C`);
        await z.until("next entry", () => z.screen().includes(`${ESC}[7ma2`));
        z.type("\r");
        expect(await z.line()).toEqual(["LINE [wc a2 ] REPORTS 1"]);
        z.type("x");
        expect(await z.line()).toEqual(["LINE [wc a2 x] REPORTS 1"]);
        await z.until("E for x", () => told().at(-1) === "wc a2 x");
        expect(told()).toEqual(["wc a", "hide", "wc a2 x"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "the popup stays hidden while Tab bound to menu-complete cycles, until a key is typed",
    async () => {
      const z = await start();
      try {
        z.type("zstyle -d ':completion:*' menu\r");
        const told = await tellAll(z, "menu-complete");
        await z.typed("wc a");
        z.type("\t");
        await z.until("first entry", () => z.screen().includes("wc a1"));
        z.type("\t");
        await z.until("second entry", () => z.screen().includes("a2"));
        expect(await z.line()).toEqual(["LINE [wc a2] REPORTS 1"]);
        z.type("x");
        expect(await z.line()).toEqual(["LINE [wc a2x] REPORTS 1"]);
        await z.until("E for x", () => told().at(-1) === "wc a2x");
        expect(told().slice(told().indexOf("hide"))).toEqual(["hide", "wc a2x"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "a terminal that never answers leaves typed keys alone, and reports pause until the next prompt",
    async () => {
      const z = await start({ FX_WAIT: "0.5" });
      try {
        await z.typed("wc ");
        z.engine("Q\x1f7");
        await z.until("query", () => z.queries() > 0);
        await z.typed("ab");
        await Bun.sleep(600);
        z.engine("Q\x1f8");
        await z.until("answer", () => z.lines().includes("SENT C|8"));
        expect({ queries: z.queries(), line: await z.line() }).toEqual({ queries: 1, line: ["LINE [wc ab] REPORTS 0"] });
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "with Esc Esc bound, an Esc typed right before the first reply of a shell stays an Esc",
    async () => {
      const z = await start({ FX_KEYS: "1" });
      try {
        await z.typed("wc ");
        await z.query(6, [ESC, 50, reply("")]);
        await z.until("Esc", () => z.lines().includes("ESC"));
        expect(await z.line()).toEqual(["LINE [wc ] REPORTS 1"]);
        expect(z.sent()).toEqual(["SENT C|6|5|12|120|35|"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "with Esc Esc bound, an Esc typed right before a first reply that comes in two parts stays an Esc",
    async () => {
      const z = await start({ FX_KEYS: "1" });
      try {
        await z.typed("wc ");
        await z.query(6, [ESC, 10, ESC, 30, reply("").slice(1)]);
        await z.until("Esc", () => z.lines().includes("ESC"));
        expect(await z.line()).toEqual(["LINE [wc ] REPORTS 1"]);
        expect(z.sent()).toEqual(["SENT C|6|5|12|120|35|"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "Esc Esc with the first reply of a shell between the two presses runs the Esc Esc binding",
    async () => {
      const z = await start({ FX_KEYS: "1" });
      try {
        await z.typed("wc ");
        await z.query(6, [ESC, 50, reply(""), 50, ESC]);
        await Bun.sleep(200);
        expect(await z.line()).toEqual(["LINE [sudo wc ] REPORTS 1"]);
        expect(z.lines().includes("ESC")).toBe(false);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "with Esc Esc bound, an Esc typed between the cursor position and the end marker stays an Esc behind the held keys",
    async () => {
      const z = await start({ FX_KEYS: "1" });
      try {
        await z.typed("wc ");
        await z.query(6);
        await z.query(7, ["a", 30, `${ESC}[?62;22c${ESC}[5;12R`, 30, ESC, 30, END]);
        await z.until("Esc", () => z.lines().includes("ESC"));
        expect(await z.line()).toEqual(["LINE [wc a] REPORTS 1"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "Esc Esc still runs its binding without a reply, and right before one",
    async () => {
      const z = await start({ FX_KEYS: "1" });
      try {
        await z.typed("wc ");
        z.type(`${ESC}${ESC}`);
        await Bun.sleep(200);
        expect(await z.line()).toEqual(["LINE [sudo wc ] REPORTS 1"]);
        await z.query(6, [`${ESC}${ESC}${reply("")}`]);
        await Bun.sleep(200);
        expect(await z.line()).toEqual(["LINE [wc ] REPORTS 1"]);
        expect({ sent: z.sent(), escs: z.lines().includes("ESC") }).toEqual({ sent: ["SENT C|6|5|12|120|35|"], escs: false });
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "with shwordsplit set, a space typed right after Esc Esc stays a space",
    async () => {
      const z = await start({ FX_KEYS: "1" });
      try {
        z.type("setopt shwordsplit\r");
        await z.until("setopt", () => z.lines().some((line) => line.startsWith("RAN setopt")));
        await z.typed("wc");
        z.type(`${ESC}${ESC} x`);
        await Bun.sleep(200);
        expect(await z.line()).toEqual(["LINE [sudo wc x] REPORTS 1"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "an Esc Esc string bound with bindkey -s still runs",
    async () => {
      const z = await start({ FX_KEYS: "1" });
      try {
        z.type("bindkey -s '\\e\\e' '^Asudo ^E'\r");
        await z.until("bindkey", () => z.lines().some((line) => line.startsWith("RAN bindkey")));
        await z.typed("wc ");
        z.type(`${ESC}${ESC}`);
        await Bun.sleep(200);
        expect(await z.line()).toEqual(["LINE [sudo wc ] REPORTS 1"]);
        expect(z.lines().includes("ESC")).toBe(false);
      } finally {
        await z.close();
      }
    },
    30000,
  );
});

describe("aliases defined before Figxit", () => {
  const SEP = "\x1f";
  const dir = join(work, "al");
  const GLOBAL = "alias -g A='| awk' D='| diff -' G='| grep' L='| less' N='| cat' S='| sort' U='| uniq' V='| vim -' X='| xargs'";
  const KILL = "alias kill='kill -9'";
  const COMMANDS = "alias kill='kill -9' bun='bun --bun' read='read -e'";
  const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dir, TERM: "xterm", LANG: "en_US.UTF-8" };
  const bridge = join(dir, "bridge");
  const old = ["/bin/bash"].find((path) => {
    try {
      return Bun.spawnSync([path, "-c", "echo ${BASH_VERSINFO[0]}"]).stdout.toString().trim() === "3";
    } catch {
      return false;
    }
  });
  mkdirSync(join(dir, "aliases"), { recursive: true });
  writeFileSync(bridge, '#!/bin/sh\nexec cat >>"$FX_LOG"\n', { mode: 0o755 });
  let runs = 0;

  async function until(what: string, ok: () => boolean, context: () => string) {
    for (const stop = performance.now() + 10000; !ok(); await Bun.sleep(10)) {
      if (performance.now() > stop) throw new Error(`no ${what}: ${context()}`);
    }
  }

  function load(command: string[], aliases: string, source: string, dump: string, check: string) {
    const script = [aliases, source, source, dump, "echo --", check, ""].join("\n");
    const run = Bun.spawnSync([...command, script], { cwd: dir, env: { ...env, FIGXIT_UI: "popup", FIGXIT_BASE_URL: "http://127.0.0.1:9", FIGXIT_EARLIER_APP: "/nonexistent", ...SOME_DISPLAY, FIGXIT_SOCK: join(dir, "none.sock") } });
    const [functions, after] = run.stdout.toString().split("--\n");
    return { functions, after, errors: run.stderr.toString().replace(/^bash: (cannot set terminal process group|no job control in this shell).*\n/gm, "") };
  }

  const loadZsh = (aliases: string) =>
    load(
      ["zsh", "-f", "-i", "-c"],
      `setopt warn_create_global\n${aliases}`,
      `() { source ${root}/shell/zsh/figxit.zsh }`,
      "functions -m 'figxit*' '_figxit*'",
      "[[ -o aliases ]] && echo on; alias L kill bun",
    );
  const loadBash = (shell: string, aliases: string) =>
    load(
      [shell, "--norc", "--noprofile", "-i", "-c"],
      aliases,
      `source ${root}/shell/bash/figxit.bash`,
      "declare -f",
      "shopt -q expand_aliases && echo on; alias -p",
    );

  function terminal(command: string[], extra: Record<string, string>) {
    let screen = "";
    const proc = Bun.spawn(command, {
      cwd: dir,
      env: { ...env, ...extra },
      terminal: { cols: 120, rows: 35, data: (_terminal, data) => (screen += Buffer.from(data).toString("latin1")) },
    });
    return {
      screen: () => screen,
      type: (keys: string) => proc.terminal!.write(keys),
      async close() {
        proc.kill(9);
        await proc.exited;
        proc.terminal!.close();
      },
    };
  }

  async function zsh(aliases: string) {
    const run = ++runs;
    const sock = join(dir, `e${run}.sock`);
    const zdot = join(dir, `z${run}`);
    mkdirSync(zdot);
    writeFileSync(join(zdot, ".zshrc"), `PS1='> '\n${aliases}\nsource ${root}/shell/zsh/figxit.zsh\n`);
    let client: Socket | undefined;
    let received = "";
    const server = Bun.listen({
      unix: sock,
      socket: {
        open(socket) {
          client = socket;
        },
        data(_socket, chunk) {
          received += Buffer.from(chunk).toString("latin1");
        },
      },
    });
    const term = terminal(["zsh", "-d", "-i"], { ZDOTDIR: zdot, FIGXIT_UI: "popup", FIGXIT_BASE_URL: "http://127.0.0.1:9", FIGXIT_EARLIER_APP: "/nonexistent", ...SOME_DISPLAY, FIGXIT_SOCK: sock });
    const z = {
      ...term,
      sent: () => received.split("\n").slice(0, -1).map((line) => line.split(SEP)),
      kinds: () => z.sent().map((f) => (f[0] === "E" ? `E ${f[3]}` : f[0]!)),
      engine: (line: string) => client!.write(`${line}\n`),
      count: (text: string) => term.screen().split(text).length - 1,
      until: (what: string, ok: () => boolean) => until(what, ok, () => `${JSON.stringify(z.kinds())} ${JSON.stringify(term.screen().slice(-300))}`),
      async close() {
        await term.close();
        server.stop(true);
      },
    };
    return z;
  }

  test("zsh: loaded from a function, Figxit prints nothing, its functions are the same as without the aliases, and the aliases stay on", () => {
    const clean = loadZsh("");
    const aliased = loadZsh(`${GLOBAL}\n${COMMANDS}`);
    expect(aliased.errors).toBe("");
    expect(aliased.functions).toBe(clean.functions!);
    expect(aliased.after).toBe("on\nL='| less'\nkill='kill -9'\nbun='bun --bun'\n");
  });

  test(
    "zsh: with global aliases L, A, S, X, G, D, N, U and V, the engine gets every message, and Enter and Up work",
    async () => {
      const z = await zsh(`${GLOBAL}\n${KILL}`);
      try {
        await z.until("line start", () => z.kinds().includes("L"));
        z.engine(`S${SEP}0`);
        z.type("echo alive-$((6*7))");
        await z.until("line", () => z.kinds().at(-1) === "E echo alive-$((6*7))");
        z.type("\r");
        await z.until("command", () => z.count("alive-42") === 1 && z.kinds().at(-1) === "L");
        z.type(`${ESC}[A`);
        await z.until("recall", () => z.kinds().at(-1) === "N");
        z.type("\r");
        await z.until("second command", () => z.count("alive-42") === 2 && z.kinds().at(-1) === "L");
        expect(z.kinds().filter((kind) => !kind.startsWith("E "))).toEqual(["H", "U", "U", "V", "L", "X", "G", "D", "L", "N", "X", "G", "D", "L"]);
        expect(z.screen()).not.toMatch(/parse error|no such shell function|command not found/i);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  const ctrlCWhileZshWaits = async (rc: string) => {
    const z = await zsh(rc);
    try {
      await z.until("line start", () => z.kinds().includes("L"));
      z.engine(`Q${SEP}1`);
      await z.until("query 1", () => z.count(`${ESC}[6n`) === 1);
      z.type(`${ESC}[?62;22c${PLAIN}${ESC}[5;12R${END}`);
      await z.until("answer to 1", () => z.kinds().includes("C"));
      z.engine(`Q${SEP}2`);
      await z.until("query 2", () => z.count(`${ESC}[6n`) === 2);
      const prompts = z.count("> ");
      let marks = z.count(`${ESC}[5n`);
      z.type("\x03");
      await z.until("new prompt", () => {
        for (; marks < z.count(`${ESC}[5n`); marks++) z.type(END);
        return z.count("> ") > prompts && z.kinds().filter((kind) => kind === "L").length === 2;
      });
      z.type("echo alive-$((6*7))\r");
      await z.until("command", () => z.count("alive-42") === 1);
      expect(z.screen()).not.toContain("illegal pid");
    } finally {
      await z.close();
    }
  };

  for (const [name, kill] of [
    ["an alias", KILL],
    ["a function", 'kill() { builtin kill -9 "$@"; }'],
  ]) {
    test(
      `zsh: with kill -9 as ${name}, Ctrl-C while zsh waits for a reply ends the line and the shell keeps running`,
      () => ctrlCWhileZshWaits(kill!),
      30000,
    );

    test.skipIf(!bash)(
      `bash: with kill -9 as ${name}, the shell starts and the engine gets the hello and the line`,
      async () => {
        const run = ++runs;
        const rc = join(dir, `rc${run}.bash`);
        const log = join(dir, `bridge${run}.log`);
        writeFileSync(rc, `PS1='> '\n${kill}\nsource ${root}/shell/bash/figxit.bash\n`);
        writeFileSync(log, "");
        const b = terminal([bash!, "--noprofile", "--rcfile", rc, "-i"], { FIGXIT_UI: "popup", FIGXIT_BASE_URL: "http://127.0.0.1:9", FIGXIT_EARLIER_APP: "/nonexistent", ...SOME_DISPLAY, FIGXIT_SOCK: join(dir, "b", "e.sock"), FIGXIT_BRIDGE: bridge, FX_LOG: log });
        const kinds = () => readFileSync(log, "utf8").split("\n").slice(0, -1).map((line) => line.split(SEP)[0]);
        try {
          await until("line start", () => kinds().includes("L"), () => `${JSON.stringify(kinds())} ${JSON.stringify(b.screen().slice(-300))}`);
          b.type("echo alive-$((6*7))\r");
          await until("command", () => b.screen().includes("alive-42"), () => JSON.stringify(b.screen().slice(-300)));
          expect(kinds().slice(0, 3)).toEqual(["H", "V", "L"]);
        } finally {
          await b.close();
        }
      },
      30000,
    );
  }

  test(
    "zsh: with print -r as an alias, Ctrl-C while zsh waits for a reply ends the line and the shell keeps running",
    () => ctrlCWhileZshWaits("alias print='print -r'"),
    30000,
  );

  test.skipIf(!bash)("bash: Figxit's functions are the same as without the aliases, and a second load keeps the aliases on", () => {
    const clean = loadBash(bash!, "");
    const aliased = loadBash(bash!, COMMANDS);
    expect(aliased.errors).toBe("");
    expect(aliased.functions).toBe(clean.functions!);
    expect(aliased.after).toBe("on\nalias bun='bun --bun'\nalias kill='kill -9'\nalias read='read -e'\n");
  });

  test.skipIf(!old)("bash 3.2: the file still loads with its version notice, figxit is the same as without the aliases, and the aliases stay on", () => {
    const clean = loadBash(old!, "");
    const aliased = loadBash(old!, COMMANDS);
    expect(aliased.errors).toMatch(/^(figxit: bash 3\.[^\n]* is too old, 5 or later is needed\. Run figxit status\n){2}$/);
    expect(aliased.functions).toBe(clean.functions!);
    expect(aliased.after).toBe("on\nalias bun='bun --bun'\nalias kill='kill -9'\nalias read='read -e'\n");
  });
});

describe("zsh widgets that Figxit wraps", () => {
  const SEP = "\x1f";
  let dir = "";
  let zdot = "";
  let engines = 0;

  beforeAll(() => {
    dir = mkdtempSync("/tmp/fx");
    zdot = join(dir, "zdot");
    mkdirSync(zdot);
    writeFileSync(
      join(zdot, ".zshrc"),
      [
        "PS1='> '",
        "[[ -n $FX_VI ]] && bindkey -v && bindkey -M viins '^R' history-incremental-search-backward",
        "for _fx_entry in ${(s:|:)FX_HISTORY}; do print -s -- $_fx_entry; done",
        "autoload -Uz add-zle-hook-widget history-search-end replace-string",
        "zle -N replace-string",
        "bindkey '^Xr' replace-string",
        'if [[ -n $FX_SUDO ]]; then KEYTIMEOUT=30; _fx_sudo() { LBUFFER="sudo $LBUFFER" }; zle -N _fx_sudo; bindkey "\\e\\e" _fx_sudo; fi',
        "[[ -n $FX_KT ]] && KEYTIMEOUT=$FX_KT",
        'if [[ -n $FX_UP ]]; then _fx_up() { BUFFER=MY-UP }; zle -N _fx_up; bindkey -M emacs "^[[A" _fx_up; fi',
        "if [[ -n $FX_TAB ]]; then _fx_tab() { LBUFFER+=Z }; zle -N _fx_tab; bindkey '^I' _fx_tab; fi",
        "_fx_search() {",
        "  zle -N history-beginning-search-backward-end history-search-end",
        "  zle -N history-beginning-search-forward-end history-search-end",
        "  bindkey '^[[A' history-beginning-search-backward-end '^[[B' history-beginning-search-forward-end",
        "}",
        "_fx_suggest() {",
        '  local want="echo alpha-beta-gamma"',
        "  zle .self-insert",
        "  POSTDISPLAY=",
        '  [[ $want == "$BUFFER"?* ]] && POSTDISPLAY=${want#$BUFFER}',
        "}",
        "_fx_clear() { POSTDISPLAY=; zle _fx_orig_$1 }",
        '_fx_modify() { local p=$POSTDISPLAY b=$BUFFER; POSTDISPLAY=; zle _fx_orig_$1; [[ $BUFFER == "$b" ]] && POSTDISPLAY=$p }',
        "_fx_wrap() {",
        "  local widget=$(bindkey '^M') action=modify",
        "  widget=${widget##* }",
        "  [[ $widgets[$widget] == user:_fx_wrapped_* ]] && return",
        "  [[ $widget == accept-line ]] && action=clear",
        "  zle -A $widget _fx_orig_$(( ++_fx_wraps ))",
        '  functions[_fx_wrapped_$_fx_wraps]="_fx_$action $_fx_wraps"',
        "  zle -N $widget _fx_wrapped_$_fx_wraps",
        "}",
        '_fx_finish() { print -r -- "FINISH [$POSTDISPLAY]" >> $FX_OUT }',
        "if [[ -n $FX_SUGGEST ]]; then zle -N self-insert _fx_suggest; zle -N _fx_finish; add-zle-hook-widget line-finish _fx_finish; fi",
        "if [[ -n $FX_REDEFINE ]]; then _fx_accept() { print -r -- ACCEPT >> $FX_OUT; zle .accept-line }; _fx_redefine() { zle -N accept-line _fx_accept }; precmd_functions+=(_fx_redefine); fi",
        'if [[ -n $FX_BYNAME ]]; then _fx_byname() { (( ++_fx_prompts == 2 )) || return 0; _fx_prev=${${widgets[accept-line]#user:}:#builtin}; zle -N accept-line _fx_named }; _fx_named() { print -r -- NAMED >> $FX_OUT; if [[ -n $_fx_prev ]]; then $_fx_prev "$@"; else zle .accept-line; fi }; precmd_functions+=(_fx_byname); fi',
        "[[ $FX_SUGGEST == before ]] && precmd_functions+=(_fx_wrap)",
        "[[ $FX_SEARCH == before ]] && _fx_search",
        `source ${root}/shell/zsh/figxit.zsh`,
        "_figxit_shaded=1",
        "[[ $FX_SUGGEST == after ]] && precmd_functions+=(_fx_wrap)",
        "[[ $FX_SEARCH == after ]] && _fx_search",
        "[[ -n $FX_BREAK ]] && bindkey -M isearch '\\e' send-break",
        '_fx_state() { print -r -- "STATE $KEYMAP $_figxit_visible [$BUFFER]" >> $FX_OUT }',
        "zle -N _fx_state",
        "for _fx_map in emacs viins vicmd; do bindkey -M $_fx_map '^[[24~' _fx_state; done",
        `_fx_esc() { print -r -- "ESC $KEYTIMEOUT \${$(bindkey -M main '^[')##* }" >> $FX_OUT }`,
        "zle -N _fx_esc",
        "for _fx_map in emacs viins vicmd; do bindkey -M $_fx_map '^[[20~' _fx_esc; done",
        "",
      ].join("\n"),
    );
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  async function until<T>(what: string, find: () => T | undefined, ms = 10000): Promise<T> {
    for (const stop = performance.now() + ms; ; await Bun.sleep(10)) {
      const found = find();
      if (found !== undefined) return found;
      if (performance.now() > stop) throw new Error(`no ${what}`);
    }
  }

  async function start(env: Record<string, string> = {}) {
    const sock = join(dir, `e${++engines}.sock`);
    const log = join(dir, `out${engines}`);
    writeFileSync(log, "");
    let client: Socket | undefined;
    let received = "";
    let read = 0;
    let line = "";
    let out = "";
    let gone = false;
    const server = Bun.listen({
      unix: sock,
      socket: {
        open(socket) {
          client = socket;
        },
        close() {
          gone = true;
        },
        data(socket, chunk) {
          received += Buffer.from(chunk).toString();
          for (let end: number; (end = received.indexOf("\n", read)) >= 0; read = end + 1) {
            const f = received.slice(read, end).split(SEP);
            if (f[0] === "E") {
              line = f[3] ?? "";
              if (line.endsWith("cd al")) socket.write(`S${SEP}1\n`);
            } else if (f[0] === "A" || f[0] === "R") {
              socket.write(line === "cd al" ? `A${SEP}${f.at(-1)}${SEP}2${SEP}alpha/${f[0] === "R" ? `${SEP}1` : ""}\nS${SEP}0\n` : `A${SEP}${f.at(-1)}${SEP}-1${SEP}\n`);
            } else if (f[0] === "N" || f[0] === "X" || f[0] === "L" || (f[0] === "K" && f[1] === "esc")) {
              socket.write(`S${SEP}0\n`);
            }
          }
        },
      },
    });
    const proc = Bun.spawn(["zsh", "-d", "-i"], {
      cwd: dir,
      env: { PATH: "/usr/bin:/bin", HOME: dir, ZDOTDIR: zdot, FIGXIT_UI: "popup", FIGXIT_BASE_URL: "http://127.0.0.1:9", FIGXIT_EARLIER_APP: "/nonexistent", ...SOME_DISPLAY, FIGXIT_SOCK: sock, TERM: "xterm-256color", LANG: "en_US.UTF-8", FX_OUT: log, ...env },
      terminal: { cols: 120, rows: 35, data: (_terminal, data) => (out += Buffer.from(data).toString("latin1")) },
    });
    const output = () => readFileSync(log, "utf8").split("\n").filter(Boolean);
    const states = () => output().filter((entry) => entry.startsWith("STATE "));
    const z = {
      out: () => out,
      output,
      reports: () => out.lastIndexOf(`${ESC}[?1004h`) > out.lastIndexOf(`${ESC}[?1004l`),
      lines: () => received.split("\n").slice(0, -1),
      prompts: () => z.lines().filter((entry) => entry === "L").length,
      gone: () => gone,
      engine: (message: string) => client!.write(`${message}\n`),
      stop: () => server.stop(true),
      type: (keys: string) => proc.terminal!.write(keys),
      async run(command: string) {
        const prompts = z.prompts();
        z.type(`${command}\r`);
        await until("prompt", () => (z.prompts() > prompts ? true : undefined));
      },
      async state(ms = 10000) {
        const before = states().length;
        z.type(`${ESC}[24~`);
        return (await until("state", () => states()[before], ms)).replace(/^STATE /, "");
      },
      async settle(expected: string) {
        let state = await z.state();
        for (const stop = performance.now() + 3000; state !== expected && performance.now() < stop; ) state = await z.state();
        expect(state).toBe(expected);
      },
      close() {
        proc.kill(9);
        proc.terminal!.close();
        server.stop(true);
      },
    };
    await until("prompt", () => (z.prompts() > 0 ? true : undefined));
    return z;
  }

  async function press(z: Awaited<ReturnType<typeof start>>, keys: (string | number)[]) {
    for (const key of keys) {
      if (typeof key === "number") await Bun.sleep(key);
      else z.type(key);
      if (key === ESC) await Bun.sleep(300);
    }
  }

  test(
    "Up and Down bound to history-search-end widgets find the entries that start with the line, with Figxit sourced before or after them",
    async () => {
      const got: Record<string, string[]> = {};
      for (const order of ["before", "after"]) {
        const z = await start({ FX_SEARCH: order, FX_HISTORY: "echo needle one|echo needle two|echo needle three|echo other" });
        try {
          z.type(`echo ne${ESC}[A`);
          const first = await z.state();
          z.type(`${ESC}[B${ESC}[A${ESC}[A${ESC}[A${ESC}[B`);
          got[order] = [first, await z.state(), z.out().includes("No such widget") ? "error" : "no error"];
        } finally {
          z.close();
        }
      }
      const found = ["main 0 [echo needle three]", "main 0 [echo needle two]", "no error"];
      expect(got).toEqual({ before: found, after: found });
    },
    30000,
  );

  test(
    "a plugin that wraps the widget on Enter at every prompt, like zsh-autosuggestions, leaves no suggestion on the accepted line and stops wrapping",
    async () => {
      const got: Record<string, { finish: string; wraps: boolean }> = {};
      for (const order of ["before", "after"]) {
        const z = await start({ FX_SUGGEST: order });
        try {
          await z.run("");
          z.type("echo al");
          expect(await z.state()).toBe("main 0 [echo al]");
          const finished = z.output().filter((entry) => entry.startsWith("FINISH ")).length;
          await z.run("");
          const finish = z.output().filter((entry) => entry.startsWith("FINISH "))[finished]!;
          await z.run("print -r -- WRAPS $_fx_wraps >> $FX_OUT");
          await z.run("");
          await z.run("print -r -- WRAPS $_fx_wraps >> $FX_OUT");
          const wraps = z.output().filter((entry) => entry.startsWith("WRAPS "));
          got[order] = { finish, wraps: wraps.length === 2 && wraps[0] === wraps[1] };
        } finally {
          z.close();
        }
      }
      expect(got).toEqual({ before: { finish: "FINISH []", wraps: true }, after: { finish: "FINISH []", wraps: true } });
    },
    30000,
  );

  test(
    "a hook that defines the widget on Enter again at every prompt leaves one wrapper, and Enter still runs the hook's widget",
    async () => {
      const z = await start({ FX_REDEFINE: "1" });
      try {
        const count = "print -r -- WRAPS ${#${(M)${(k)widgets}:#.figxit-*-accept-line}} ${#${(M)${(k)functions}:#_figxit_*_accept-line}} >> $FX_OUT";
        await z.run(count);
        for (let i = 0; i < 3; i++) await z.run("");
        await z.run(count);
        const wraps = z.output().filter((entry) => entry.startsWith("WRAPS "));
        const accepted = z.output().filter((entry) => entry === "ACCEPT").length;
        expect({ wraps, accepted }).toEqual({ wraps: [wraps[0]!, wraps[0]!], accepted: 5 });
      } finally {
        z.close();
      }
    },
    30000,
  );

  test(
    "a widget on Enter that a hook defines after the first prompt, calling the widget it replaced by its function name, runs at every Enter",
    async () => {
      const z = await start({ FX_BYNAME: "1" });
      try {
        for (let i = 0; i < 3; i++) await z.run("");
        expect(z.output().filter((entry) => entry === "NAMED").length).toBe(2);
      } finally {
        z.close();
      }
    },
    30000,
  );

  test(
    "vi mode: the / search box closes with Enter and with Esc, r then Esc changes nothing, and Esc finishes : and Ctrl-R",
    async () => {
      const cases: [string, string[], string][] = [
        ["/ then Enter", ["echo x", ESC, "/needle", "\r"], "vicmd 0 [echo needle-42]"],
        ["/ then Esc", ["echo x", ESC, "/needle", ESC], "vicmd 0 [echo needle-42]"],
        ["r then Esc", ["echo abcdef", ESC, "0r", ESC], "vicmd 0 [echo abcdef]"],
        [": then Esc", ["echo abc def", ESC, ":backward-kill-line", ESC], "vicmd 0 [f]"],
        ["Ctrl-R search then Esc", ["\x12needle", ESC, "x"], "main 0 [echo xneedle-42]"],
      ];
      const got: Record<string, string> = {};
      for (const [name, keys] of cases) {
        const z = await start({ FX_VI: "1", FX_HISTORY: "echo needle-42" });
        try {
          await press(z, keys);
          got[name] = await z.state(3000).catch(() => "still reading");
        } finally {
          z.close();
        }
      }
      expect(got).toEqual(Object.fromEntries(cases.map(([name, , expected]) => [name, expected])));
    },
    60000,
  );

  test(
    "a keymap switched away from and back to at the prompt keeps its own Esc, also in : and Ctrl-R, and its own Up",
    async () => {
      const cases: [string, Record<string, string>, string[], string[], string][] = [
        ["emacs, vi, emacs: Esc then b", {}, ["bindkey -v", "bindkey -e"], ["echo a", ESC, "b", "X"], "main 0 [echo Xa]"],
        ["vi, emacs, vi: Esc then x", { FX_VI: "1" }, ["bindkey -e", "bindkey -v"], ["echo abc", ESC, "x"], "vicmd 0 [echo ab]"],
        ["vi, emacs, vi: : then Esc", { FX_VI: "1" }, ["bindkey -e", "bindkey -v"], ["echo abc def", ESC, ":backward-kill-line", ESC], "vicmd 0 [f]"],
        ["vi, emacs, vi: Ctrl-R then Esc", { FX_VI: "1", FX_HISTORY: "echo needle-42" }, ["bindkey -e", "bindkey -v"], ["\x12needle", ESC, "x"], "main 0 [echo xneedle-42]"],
        ["emacs, vi, emacs: Ctrl-R then Esc, then b", { FX_HISTORY: "echo one two" }, ["bindkey -v", "bindkey -e"], ["\x12one", ESC, "b"], "main 0 [echo one two]"],
        ["emacs, vi, emacs: Up bound in emacs only", { FX_UP: "1" }, ["bindkey -v", "bindkey -e"], [`${ESC}[A`], "main 0 [MY-UP]"],
      ];
      const got: Record<string, string> = {};
      for (const [name, env, commands, keys] of cases) {
        const z = await start(env);
        try {
          for (const command of commands) await z.run(command);
          await press(z, keys);
          got[name] = await z.state();
        } finally {
          z.close();
        }
      }
      expect(got).toEqual(Object.fromEntries(cases.map(([name, , , , expected]) => [name, expected])));
    },
    60000,
  );

  test(
    "Esc in a Ctrl-R search still waits for a Meta key in emacs mode, also after vi mode, and an Esc the user bound there is kept",
    async () => {
      const cases: [string, Record<string, string>, string[], string[], string][] = [
        ["emacs: Esc, then b", {}, [], ["\x12one", ESC, "b"], "main 0 [echo one two]"],
        ["vi, then emacs: Esc, then b", { FX_VI: "1" }, ["bindkey -e"], ["\x12one", ESC, "b"], "main 0 [echo one two]"],
        ["vi, then emacs as Figxit is sourced again: Esc, then b", { FX_VI: "1" }, [`source ${root}/shell/zsh/figxit.zsh; bindkey -e`], ["\x12one", ESC, "b"], "main 0 [echo one two]"],
        ["emacs, then vi: Esc, then x", {}, ["bindkey -v; bindkey -M viins '^R' history-incremental-search-backward"], ["\x12one", ESC, "x"], "main 0 [echo xone two]"],
        ["emacs: the user's Esc", { FX_BREAK: "1" }, [], ["xyz", "\x12one", ESC], "main 0 [xyz]"],
        ["vi: the user's Esc", { FX_VI: "1", FX_BREAK: "1" }, [], ["xyz", "\x12one", ESC], "main 0 [xyz]"],
      ];
      const got: Record<string, string> = {};
      for (const [name, env, commands, keys] of cases) {
        const z = await start({ FX_HISTORY: "echo one two", ...env });
        try {
          for (const command of commands) await z.run(command);
          await press(z, keys);
          got[name] = await z.state();
        } finally {
          z.close();
        }
      }
      expect(got).toEqual(Object.fromEntries(cases.map(([name, , , , expected]) => [name, expected])));
    },
    60000,
  );

  test(
    "emacs mode with the popup closed: Esc then a key is its Meta key however long the wait, also with the user's KEYTIMEOUT",
    async () => {
      const cases: [string, Record<string, string>, (string | number)[], string][] = [
        ["Esc, b", {}, ["echo one two", ESC, "b", "X"], "main 0 [echo one Xtwo]"],
        ["Esc, 1 s, b", {}, ["echo one two", ESC, 700, "b", "X"], "main 0 [echo one Xtwo]"],
        ["Esc, Backspace", {}, ["echo one two", ESC, "\x7f"], "main 0 [echo one ]"],
        ["Esc, .", { FX_HISTORY: "beta" }, ["echo one ", ESC, "."], "main 0 [echo one beta]"],
        ["KEYTIMEOUT 41: Esc, 1 s, b", { FX_KT: "41" }, ["echo one two", ESC, 700, "b", "X"], "main 0 [echo one Xtwo]"],
      ];
      const got: Record<string, string> = {};
      for (const [name, env, keys] of cases) {
        const z = await start(env);
        try {
          const mark = z.out().length;
          await press(z, keys);
          const state = await z.state();
          got[name] = `${z.out().slice(mark).includes("\x07") ? "bell " : ""}${state}`;
        } finally {
          z.close();
        }
      }
      expect(got).toEqual(Object.fromEntries(cases.map(([name, , , expected]) => [name, expected])));
    },
    60000,
  );

  test(
    "emacs mode binds Esc only while the popup is open, vi mode keeps its own Esc, and KEYTIMEOUT stays as Figxit or the user set it",
    async () => {
      const cases: [string, Record<string, string>, string, string[]][] = [
        ["emacs", {}, "main", ["5 undefined-key", "5 figxit-esc", "5 undefined-key"]],
        ["vi", { FX_VI: "1" }, "vicmd", ["5 vi-cmd-mode", "5 vi-cmd-mode", "5 vi-cmd-mode"]],
        ["emacs, KEYTIMEOUT 30", { FX_KT: "30" }, "main", ["30 undefined-key", "30 figxit-esc", "30 undefined-key"]],
      ];
      const got: Record<string, string[]> = {};
      for (const [name, env, closed, expected] of cases) {
        const z = await start(env);
        try {
          const esc = async (want: string) => {
            for (const stop = performance.now() + 3000; ; ) {
              const before = z.output().filter((entry) => entry.startsWith("ESC ")).length;
              z.type(`${ESC}[20~`);
              const found = (await until("Esc binding", () => z.output().filter((entry) => entry.startsWith("ESC "))[before])).slice(4);
              if (found === want || performance.now() > stop) return found;
            }
          };
          const seen = [await esc(expected[0]!)];
          z.type("cd al");
          await z.settle("main 1 [cd al]");
          seen.push(await esc(expected[1]!));
          z.type(ESC);
          await z.settle(`${closed} 0 [cd al]`);
          seen.push(await esc(expected[2]!));
          got[name] = seen;
        } finally {
          z.close();
        }
      }
      expect(got).toEqual(Object.fromEntries(cases.map(([name, , , expected]) => [name, expected])));
    },
    60000,
  );

  test(
    "emacs mode with the popup open: Esc on its own or Esc Esc closes it, and the key after it is typed",
    async () => {
      const got: Record<string, string> = {};
      for (const [name, keys] of [["Esc", ESC], ["Esc Esc", `${ESC}${ESC}`]] as const) {
        const z = await start();
        try {
          z.type("cd al");
          await z.settle("main 1 [cd al]");
          const from = z.lines().length;
          const mark = z.out().length;
          z.type(keys);
          await until("K esc", () => (z.lines().slice(from).includes(`K${SEP}esc`) ? true : undefined), 3000);
          await Bun.sleep(300);
          z.type("b");
          const state = await z.state();
          got[name] = `${z.out().slice(mark).includes("\x07") ? "bell " : ""}${state}`;
        } finally {
          z.close();
        }
      }
      expect(got).toEqual({ Esc: "main 0 [cd alb]", "Esc Esc": "bell main 0 [cd alb]" });
    },
    60000,
  );

  test(
    "emacs mode: Esc then a key is its Meta key again when the engine goes away while the popup is open",
    async () => {
      const z = await start();
      try {
        z.type("cd al");
        await z.settle("main 1 [cd al]");
        z.stop();
        await z.settle("main 0 [cd al]");
        await press(z, [" x", ESC, "b", "X"]);
        expect(await z.state()).toBe("main 0 [cd al Xx]");
      } finally {
        z.close();
      }
    },
    30000,
  );

  test(
    "emacs mode: an Esc binding made at the prompt stays, also while the engine is away",
    async () => {
      const got: Record<string, string> = {};
      for (const name of ["engine running", "engine away"]) {
        const z = await start();
        try {
          await z.state();
          if (name === "engine away") z.stop();
          z.type("bindkey '\\e' _fx_state; print -r -- RAN >> $FX_OUT\r");
          await until("command", () => (z.output().includes("RAN") ? true : undefined));
          z.type(`${ESC}[20~`);
          got[name] = await until("Esc binding", () => z.output().find((entry) => entry.startsWith("ESC ")));
        } finally {
          z.close();
        }
      }
      expect(got).toEqual({ "engine running": "ESC 5 _fx_state", "engine away": "ESC 5 _fx_state" });
    },
    30000,
  );

  test(
    "emacs mode with the popup closed: an arrow key, a paste or a focus report after Esc is not typed into the line, also with Esc Esc bound",
    async () => {
      const cases: [string, Record<string, string>, string[], string][] = [
        ["Esc, Up", { FX_HISTORY: "echo hist" }, ["echo x", ESC, `${ESC}[A`], "main 0 [echo hist]"],
        ["Esc, paste", {}, ["echo ", ESC, `${ESC}[200~a\tb${ESC}[201~`], "main 0 [echo a\tb]"],
        ["Esc, focus out and in", {}, ["echo x", ESC, `${ESC}[O`, `${ESC}[I`, "y"], "main 0 [echo xy]"],
        ["Esc Esc bound: Esc and Up in one write", { FX_SUDO: "1", FX_HISTORY: "echo hist" }, ["echo x", `${ESC}${ESC}[A`], "main 0 [echo hist]"],
        ["Esc Esc bound: Esc and a paste in one write", { FX_SUDO: "1" }, ["echo ", `${ESC}${ESC}[200~a\tb${ESC}[201~`], "main 0 [echo a\tb]"],
      ];
      const got: Record<string, string> = {};
      for (const [name, env, keys] of cases) {
        const z = await start(env);
        try {
          const mark = z.out().length;
          await press(z, keys);
          const state = await z.state();
          got[name] = `${z.out().slice(mark).includes("\x07") ? "bell " : ""}${state}`;
        } finally {
          z.close();
        }
      }
      expect(got).toEqual(Object.fromEntries(cases.map(([name, , , expected]) => [name, expected])));
    },
    60000,
  );

  test(
    "with the popup open, Up, Down, Esc, Tab and Enter still go to it while Ctrl-P and Ctrl-J do not, and Esc also leaves vi insert mode, after Esc Esc too",
    async () => {
      const sent = (z: Awaited<ReturnType<typeof start>>, from: number) => z.lines().slice(from).filter((entry) => /^[AKR]/.test(entry));
      const z = await start();
      try {
        z.type("ls x");
        await z.state();
        const from = z.lines().length;
        z.engine(`S${SEP}1`);
        await z.settle("main 1 [ls x]");
        z.type(`${ESC}[A${ESC}[B`);
        await z.settle("main 1 [ls x]");
        z.type(ESC);
        await z.settle("main 0 [ls x]");
        z.engine(`S${SEP}1`);
        await z.settle("main 1 [ls x]");
        z.type("\t");
        await z.settle("main 0 [ls x]");
        z.type("x\x7f");
        await z.state();
        z.engine(`S${SEP}1`);
        await z.settle("main 1 [ls x]");
        const prompts = z.prompts();
        z.type("\r");
        await until("prompt", () => (z.prompts() > prompts ? true : undefined));
        expect(sent(z, from)).toEqual([`K${SEP}up`, `K${SEP}down`, `K${SEP}esc`, `A${SEP}1`, `R${SEP}1${SEP}2`]);
        z.type("ls y");
        await z.state();
        const later = z.lines().length;
        z.engine(`S${SEP}1`);
        await z.settle("main 1 [ls y]");
        z.type("\x10");
        await z.settle("main 1 [ls x]");
        const next = z.prompts();
        z.type("\n");
        await until("prompt", () => (z.prompts() > next ? true : undefined));
        expect(sent(z, later)).toEqual([]);
      } finally {
        z.close();
      }
      for (const [env, keys] of [[{ FX_VI: "1" }, [ESC]], [{ FX_VI: "1", FX_SUDO: "1" }, [`${ESC}${ESC}[O`]]] as const) {
        const vi = await start(env);
        try {
          vi.type("ls x");
          await vi.state();
          const from = vi.lines().length;
          vi.engine(`S${SEP}1`);
          await vi.settle("main 1 [ls x]");
          await press(vi, [...keys]);
          await vi.settle("vicmd 0 [ls x]");
          expect([...new Set(sent(vi, from))]).toEqual([`K${SEP}esc`]);
        } finally {
          vi.close();
        }
      }
    },
    60000,
  );

  test(
    "after Tab bound to a widget of any name, the popup stays hidden until a key is typed",
    async () => {
      const z = await start({ FX_TAB: "1" });
      try {
        z.type("ls x");
        await z.state();
        const from = z.lines().length;
        z.type("\t");
        expect(await z.state()).toBe("main 0 [ls xZ]");
        z.type("y");
        expect(await z.state()).toBe("main 0 [ls xZy]");
        const edits = () => z.lines().slice(from).filter((entry) => entry.startsWith(`E${SEP}`)).map((entry) => entry.split(SEP)[3]);
        await until("line after the key", () => (edits().length > 0 ? true : undefined));
        expect(edits()).toEqual(["ls xZy"]);
      } finally {
        z.close();
      }
    },
    30000,
  );

  test(
    "a row that Tab inserts goes to the engine as the new line at once, and focus reports stay on",
    async () => {
      const z = await start();
      try {
        z.type("cd al");
        await z.settle("main 1 [cd al]");
        const from = z.lines().length;
        z.type("\t");
        const line = await until("line after Tab", () => z.lines().slice(from).find((entry) => entry !== `A${SEP}1`));
        expect({ line: line.split(SEP).filter((_, i) => i !== 1 && i !== 2), reports: z.reports() }).toEqual({ line: ["E", "cd alpha/", "120 35"], reports: true });
      } finally {
        z.close();
      }
    },
    30000,
  );

  test(
    "vared, a select reply, a continuation line and a heredoc line are not completed, and Enter keeps what was typed",
    async () => {
      const cases: [string, string, string[], string][] = [
        ["vared", 't=; print -r -- READY >> $FX_OUT; vared t; print -r -- "GOT [$t]" >> $FX_OUT; print -r -- DONE >> $FX_OUT', [], "GOT [cd al]"],
        ["select", 'print -r -- READY >> $FX_OUT; select t in one; do print -r -- "GOT [$REPLY]" >> $FX_OUT; break; done; print -r -- DONE >> $FX_OUT', [], "GOT [cd al]"],
        ["quote", 'print -r -- "GOT [', [']" >> $FX_OUT; print -r -- DONE >> $FX_OUT'], "GOT [|cd al|]"],
        ["heredoc", "cat >> $FX_OUT <<'EOF'; print -r -- DONE >> $FX_OUT", ["EOF"], "cd al"],
      ];
      const got: Record<string, string> = {};
      for (const [name, command, rest] of cases) {
        const z = await start();
        try {
          const from = z.lines().length;
          z.type(`${command}\r`);
          if (command.includes("READY")) await until("READY", () => (z.output().includes("READY") ? true : undefined));
          z.type("cd al");
          await z.state();
          z.type("\r");
          for (const line of rest) z.type(`${line}\r`);
          await until("DONE", () => (z.output().includes("DONE") ? true : undefined));
          const completed = z.lines().slice(from).some((entry) => entry.split(SEP)[0] === "E" && entry.split(SEP)[3] === "cd al");
          got[name] = `${z.output().filter((entry) => !/^(STATE|READY|DONE)/.test(entry)).join("|")}${completed ? " (completed)" : ""}`;
        } finally {
          z.close();
        }
      }
      expect(got).toEqual(Object.fromEntries(cases.map(([name, , , expected]) => [name, expected])));
    },
    60000,
  );

  test(
    "the replace-string minibuffer is not completed, gets no focus reports, and Enter finishes it with what was typed",
    async () => {
      const z = await start();
      try {
        z.type("echo cd al and cd al");
        await z.settle("main 1 [echo cd al and cd al]");
        await until("focus reports", () => (z.reports() ? true : undefined));
        const from = z.lines().length;
        z.type("\x18rcd al");
        await z.state();
        await until("focus reports off", () => (z.reports() ? undefined : true));
        z.type("\rX");
        await z.state();
        z.type("\r");
        const state = await z.state();
        await until("focus reports again", () => (z.reports() ? true : undefined));
        const completed = z.lines().slice(from).some((entry) => entry.split(SEP)[0] === "E" && entry.split(SEP)[3] === "cd al");
        expect({ state, completed }).toEqual({ state: "main 0 [echo X and X]", completed: false });
      } finally {
        z.close();
      }
    },
    30000,
  );

  test(
    "a popup open when Enter starts a continuation line closes",
    async () => {
      const z = await start();
      try {
        z.type('print -r -- "cd al');
        await z.settle('main 1 [print -r -- "cd al]');
        const from = z.lines().length;
        z.type("\r");
        await until("hide", () => (z.lines().slice(from).some((entry) => entry === "X" || entry === "L") ? true : undefined));
      } finally {
        z.close();
      }
    },
    30000,
  );

  test(
    "each command tells the engine once that it ran, also a command that goes on over a continuation line and an exit",
    async () => {
      const z = await start();
      try {
        const xs = (from: number) => z.lines().slice(from).filter((entry) => entry === "X").length;
        const got: Record<string, number> = {};
        let from = z.lines().length;
        await z.run("echo one");
        got.command = xs(from);
        from = z.lines().length;
        z.type('echo "a');
        await z.state();
        z.type("\r");
        await z.run('b"');
        got.continued = xs(from);
        from = z.lines().length;
        z.type("exit\r");
        await until("exit", () => (z.gone() ? true : undefined));
        got.exit = xs(from);
        expect(got).toEqual({ command: 1, continued: 1, exit: 1 });
      } finally {
        z.close();
      }
    },
    30000,
  );
});

describe("zsh with an engine that stops reading", () => {
  const SEP = "\x1f";
  const zdot = join(work, "zdot");
  mkdirSync(zdot);
  writeFileSync(join(zdot, ".zshrc"), `PS1='> '\nsource ${root}/shell/zsh/figxit.zsh\n`);
  writeFileSync(join(work, "stallmarker-file"), "");
  let engines = 0;


  async function start(paused: boolean) {
    let client: Socket | undefined;
    let connections = 0;
    let received = "";
    let out = "";
    const sock = join(work, `engine${++engines}.sock`);
    const server = Bun.listen({
      unix: sock,
      socket: {
        open(socket) {
          client = socket;
          connections++;
          if (paused) socket.pause();
        },
        data(_socket, chunk) {
          received += Buffer.from(chunk).toString("latin1");
        },
      },
    });
    const proc = Bun.spawn(["zsh", "-d", "-i"], {
      cwd: work,
      env: { PATH: "/usr/bin:/bin", HOME: work, ZDOTDIR: zdot, FIGXIT_UI: "popup", FIGXIT_BASE_URL: "http://127.0.0.1:9", FIGXIT_EARLIER_APP: "/nonexistent", ...SOME_DISPLAY, FIGXIT_SOCK: sock, TERM: "xterm", LANG: "en_US.UTF-8" },
      terminal: {
        cols: 120,
        rows: 35,
        data(terminal, data) {
          const text = Buffer.from(data).toString("latin1");
          out += text;
          if (text.includes(`${ESC}[6n`)) terminal.write(`${ESC}[?62;22c${text.includes(`${ESC}[14t`) ? PLAIN : ""}${ESC}[5;12R${text.includes(`${ESC}[5n`) ? END : ""}`);
        },
      },
    });
    const shell = {
      out: () => out.replace(/\x1b\[\?1004[hl]/g, ""),
      received: () => received,
      lines: () => received.split("\n").slice(0, -1),
      connections: () => connections,
      engine: () => client!,
      write: (keys: string) => proc.terminal!.write(keys),
      async type(keys: string) {
        let echoed = 0;
        for (const key of keys) {
          const before = out.length;
          proc.terminal!.write(key);
          if (!(await until(() => out.length > before, 3000))) break;
          echoed++;
        }
        return echoed;
      },
      async fill() {
        const line = `: ${"abcdefghijklmnopqrstuvwxyz0123456789".repeat(4)}`;
        expect(await shell.type(line)).toBe(line.length);
        shell.write("\x15");
      },
      async resume() {
        client!.resume();
        expect(await until(() => received.length > 0)).toBe(true);
        await Bun.sleep(300);
      },
      stop() {
        proc.kill(9);
        proc.terminal!.close();
        server.stop(true);
      },
    };
    if (!(await until(() => out.includes("> ") && client !== undefined))) shell.stop();
    return shell;
  }

  test("sends the line again when the socket filled up on its last key", () => {
    const script = join(work, "redraw.zsh");
    writeFileSync(
      script,
      [
        "typeset -g _figxit_sep=$'\\x1f' _figxit_fd=9 _figxit_last=",
        "typeset -gi _figxit_stalled=0 _figxit_visible=1 full=1",
        "COLUMNS=120 LINES=35 PWD=/p BUFFER='make b' CURSOR=6 CONTEXT=start",
        '_figxit_send() { (( full )) && { _figxit_stalled=1 _figxit_visible=0; return 1 }; print -r -- "SENT ${1//$_figxit_sep/|}" }',
        body("shell/zsh/hooks.zsh", "_figxit_editing"),
        body("shell/zsh/hooks.zsh", "_figxit_redraw"),
        "_figxit_redraw; _figxit_redraw",
        'print -r -- "VISIBLE $_figxit_visible"',
        "full=0",
        "_figxit_redraw; _figxit_redraw",
        "",
      ].join("\n"),
    );
    const out = Bun.spawnSync(["zsh", "-f", script]).stdout.toString().trim().split("\n");
    expect(out).toEqual(["VISIBLE 0", "SENT L", "SENT E|6|/p|make b|120 35"]);
  });

  test("sends lines of up to 2047 bytes, and a hide in place of longer ones", () => {
    const script = join(work, "long.zsh");
    writeFileSync(
      script,
      [
        "typeset -g _figxit_sep=$'\\x1f' _figxit_fd=9 _figxit_last=",
        "typeset -gi _figxit_stalled=0 _figxit_visible=0",
        "COLUMNS=120 LINES=35 PWD=/p CONTEXT=start",
        '_figxit_send() { () { setopt localoptions nomultibyte; print -r -- "SENT ${1[1]} ${#1}" } $1 }',
        body("shell/zsh/hooks.zsh", "_figxit_editing"),
        body("shell/zsh/hooks.zsh", "_figxit_redraw"),
        "BUFFER=${(l:2030::x:)} CURSOR=2030 _figxit_redraw",
        "BUFFER=${(l:2031::x:)} CURSOR=2031 _figxit_redraw",
        "BUFFER=${(l:600::é:)} CURSOR=600 _figxit_redraw",
        "BUFFER=${(l:700::日:)} CURSOR=700 _figxit_redraw",
        "",
      ].join("\n"),
    );
    const out = Bun.spawnSync(["zsh", "-f", script], { env: { ...process.env, LC_ALL: "en_US.UTF-8" } });
    expect(out.stdout.toString().trim().split("\n")).toEqual(["SENT E 2047", "SENT N 1", "SENT E 1216", "SENT N 1"]);
  });

  test("keeps a full socket open, but closes a socket that something else closed", () => {
    const script = join(work, "send.zsh");
    writeFileSync(
      script,
      [
        "zmodload zsh/net/socket zsh/zselect",
        "typeset -g _figxit_fd=",
        "typeset -gi _figxit_stalled=0 _figxit_visible=1 sent=0",
        "_figxit_lone() { }",
        body("shell/zsh/connect.zsh", "_figxit_close"),
        body("shell/zsh/connect.zsh", "_figxit_send"),
        "zsocket -l $1 && listener=$REPLY && zsocket $1 && _figxit_fd=$REPLY && zsocket -a $listener || exit 1",
        "while _figxit_send ${(l:80::x:)}; do (( sent++ )); done",
        'print -r -- "FULL $(( sent > 50 )) ${_figxit_fd:+open} $_figxit_stalled $_figxit_visible"',
        "_figxit_stalled=0 _figxit_visible=1 fd=$_figxit_fd",
        "exec {fd}>&-",
        "_figxit_send x",
        'print -r -- "CLOSED $? ${_figxit_fd:-none} $_figxit_stalled $_figxit_visible"',
        "",
      ].join("\n"),
    );
    const out = Bun.spawnSync(["zsh", "-f", script, join(work, "send.sock")], { timeout: 5000 }).stdout.toString().trim().split("\n");
    expect(out).toEqual(["FULL 1 open 1 0", "CLOSED 1 none 0 0"]);
  }, 15000);

  test("keeps typing past 8 KB, gives the keys to zsh, and sends the current line once the engine reads again", async () => {
    const shell = await start(true);
    try {
      await shell.fill();
      shell.engine().write(`S${SEP}1\n`);
      await shell.type("ls stallmark");
      shell.write("\t");
      expect(await until(() => shell.out().includes("stallmarker-file"))).toBe(true);

      shell.write("\x15");
      await shell.type("echo done-$((6*7))");
      shell.write("\r");
      expect(await until(() => shell.out().includes("done-42"))).toBe(true);
      await shell.fill();
      shell.engine().write(`S${SEP}1\n`);
      await Bun.sleep(200);
      shell.write("\x1b[A");
      await Bun.sleep(200);
      shell.write("\r");
      expect(await until(() => shell.out().split("done-42").length === 3)).toBe(true);
      await shell.fill();
      await shell.type("echo pending");

      await shell.resume();
      expect(shell.connections()).toBe(3);
      expect(shell.received()).not.toContain("done");
      shell.engine().write(`S${SEP}0\n`);
      expect(await until(() => /\nL\nE\x1f12\x1f[^\x1f\n]*\x1fecho pending\x1f120 35\n$/.test(shell.received()))).toBe(true);
      await shell.type("x");
      expect(await until(() => /\nE\x1f13\x1f[^\x1f\n]*\x1fecho pendingx\x1f120 35\n$/.test(shell.received()))).toBe(true);
      expect(shell.lines().filter((l) => !/^([HLXNUV]|E(\x1f[^\x1f]*){4})(\x1f|$)/.test(l))).toEqual([]);
    } finally {
      shell.stop();
    }
  }, 60000);

  test("sends the new-prompt notice before its first cursor answer once the engine reads again", async () => {
    const shell = await start(true);
    try {
      shell.engine().write(`Q${SEP}1\n`);
      expect(await until(() => shell.out().includes(`${ESC}[6n`))).toBe(true);
      await shell.fill();
      expect(await shell.type("x")).toBe(1);
      await shell.resume();
      const from = shell.received().length;
      shell.engine().write(`Q${SEP}2\n`);
      expect(await until(() => shell.received().includes(`C${SEP}2${SEP}`, from))).toBe(true);
      expect(shell.received().slice(from)).toMatch(/^L\nE\x1f1\x1f[^\n]*\x1fx\x1f120 35\nC\x1f2\x1f5\x1f12\x1f/);
    } finally {
      shell.stop();
    }
  }, 60000);

  test("keeps Esc then a key as its Meta key when the engine showed the popup and then stopped reading", async () => {
    const shell = await start(true);
    try {
      await shell.fill();
      shell.engine().write(`S${SEP}1\n`);
      await Bun.sleep(200);
      await shell.type("echo one x");
      shell.write("\x1b");
      await Bun.sleep(300);
      shell.write("b$((6*7))\r");
      await until(() => /one (42x|xb42)/.test(shell.out()));
      expect(/one (42x|xb42)/.exec(shell.out())?.[0]).toBe("one 42x");
    } finally {
      shell.stop();
    }
  }, 60000);

  test("keeps the popup closed for a line recalled from history while the engine was not reading", async () => {
    const shell = await start(true);
    try {
      await shell.type("echo recall-$((6*7))");
      shell.write("\r");
      expect(await until(() => shell.out().includes("recall-42"))).toBe(true);
      await shell.fill();
      shell.write("\x1b[A");
      await Bun.sleep(200);

      await shell.resume();
      shell.write("\x05");
      expect(await until(() => shell.received().endsWith("\nL\n"))).toBe(true);
      await Bun.sleep(300);
      expect(shell.received().endsWith("\nL\n")).toBe(true);
      await shell.type("x");
      expect(await until(() => /\nE\x1f21\x1f[^\x1f\n]*\x1fecho recall-\$\(\(6\*7\)\)x\x1f120 35\n$/.test(shell.received()))).toBe(true);
    } finally {
      shell.stop();
    }
  }, 60000);

  test("sends a hide instead of a line longer than the 2 KB a writable socket has room for", async () => {
    const shell = await start(false);
    try {
      const last = () => shell.lines().at(-1) ?? "";
      shell.write(`: ${"x".repeat(3000)}`);
      expect(await until(() => last() === "N")).toBe(true);
      shell.write("\x15");
      expect(await until(() => /^E\x1f0\x1f[^\x1f]*\x1f\x1f120 35$/.test(last()))).toBe(true);
      shell.write(`: ${"日".repeat(700)}`);
      expect(await until(() => last() === "N")).toBe(true);
      expect(shell.lines().filter((l) => l.length >= 2048).map((l) => l.length)).toEqual([]);
    } finally {
      shell.stop();
    }
  }, 60000);

  test("reconnects when a command closes the socket", async () => {
    const shell = await start(false);
    try {
      shell.write('eval "exec $_figxit_fd>&-"; echo closed-$((6*7))\r');
      expect(await until(() => shell.out().includes("closed-42"))).toBe(true);
      await shell.type("echo after");
      expect(await until(() => shell.connections() === 2)).toBe(true);
      expect(await until(() => shell.received().endsWith(`${SEP}echo after${SEP}120 35\n`))).toBe(true);
      expect(shell.out().split("bad file descriptor").length - 1).toBe(1);
    } finally {
      shell.stop();
    }
  }, 60000);
});

describe("zsh with the engine", () => {
  const dir = join(work, "live");
  const zdot = join(dir, "zdot");
  mkdirSync(zdot, { recursive: true });
  writeFileSync(join(zdot, ".zshrc"), `PS1='> '\nsource ${root}/shell/zsh/figxit.zsh\n`);
  for (const name of [`s${"x".repeat(200)}`, "deploy.txt", "dev.txt"]) writeFileSync(join(dir, name), "");
  writeFileSync(join(dir, "Makefile"), "deploy:\n\t@echo DEPLOY-$$((6*7))\n");

  async function start(helping = true) {
    const state = mkdtempSync(join(work, "e-"));
    writeFileSync(join(state, "stopped"), "");
    const sent: any[] = [];
    let pending = "";
    const helper = helping
      ? Bun.listen({
          unix: join(state, "h.sock"),
          socket: {
            data(socket, chunk) {
              pending += Buffer.from(chunk).toString();
              for (let newline: number; (newline = pending.indexOf("\n")) >= 0; pending = pending.slice(newline + 1)) {
                const message = JSON.parse(pending.slice(0, newline));
                sent.push(message);
                if (message.cmd === "show") socket.write(`${JSON.stringify({ event: "shown", id: message.id })}\n`);
              }
            },
          },
        })
      : null;
    const sock = join(state, "e.sock");
    writeSpecs(join(state, "user-specs"));
    const env = { ...pinnedEnv(state), FIGXIT_UI: "popup", FIGXIT_BASE_URL: "http://127.0.0.1:9", FIGXIT_EARLIER_APP: "/nonexistent", ...SOME_DISPLAY, FIGXIT_SOCK: sock, FIGXIT_HELPER_SOCK: join(state, "h.sock") };
    const daemon = Bun.spawn([process.execPath, join(root, "engine/src/main.ts"), "daemon"], { env, stdout: "ignore", stderr: "ignore" });
    let screen = "";
    const until = async (what: string, ok: () => boolean, ms = 10000) => {
      for (const stop = performance.now() + ms; !ok(); await Bun.sleep(10)) {
        if (performance.now() > stop) throw new Error(`no ${what}: ${JSON.stringify(sent.slice(-3))} ${JSON.stringify(screen.slice(-300))}`);
      }
    };
    await until("engine socket", () => readdirSync(state).includes("e.sock"));
    const proc = Bun.spawn(["zsh", "-d", "-i"], {
      cwd: dir,
      env: { PATH: "/usr/bin:/bin", HOME: dir, ZDOTDIR: zdot, FIGXIT_UI: "popup", FIGXIT_BASE_URL: "http://127.0.0.1:9", FIGXIT_EARLIER_APP: "/nonexistent", ...SOME_DISPLAY, FIGXIT_SOCK: sock, TERM: "xterm", LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8" },
      terminal: {
        cols: 120,
        rows: 35,
        data(terminal, data) {
          const text = Buffer.from(data).toString("latin1");
          screen += text;
          if (text.includes(`${ESC}[6n`)) terminal.write(`${ESC}[?62;22c${text.includes(`${ESC}[14t`) ? PLAIN : ""}${ESC}[5;12R${text.includes(`${ESC}[5n`) ? END : ""}`);
        },
      },
    });
    const z = {
      daemon,
      sent,
      until,
      shows: () => sent.filter((message) => message.cmd === "show"),
      shells: () => readFileSync(join(state, "shells"), "utf8").trim(),
      queries: () => screen.split(`${ESC}[6n`).length - 1,
      prompts: () => screen.split("> ").length - 1,
      screen: () => screen,
      write: (keys: string) => proc.terminal!.write(keys),
      async type(text: string) {
        for (const key of text) {
          const from = screen.length;
          proc.terminal!.write(key);
          await until(`echo of ${key}`, () => screen.length > from);
        }
      },
      async stop() {
        process.kill(daemon.pid, "SIGCONT");
        daemon.kill();
        proc.kill(9);
        await proc.exited;
        proc.terminal!.close();
        helper?.stop(true);
      },
    };
    await until("prompt", () => z.prompts() > 0);
    return z;
  }

  test("a command started while the engine was not reading: no popup shows when the engine reads again", async () => {
    const z = await start();
    try {
      await z.type("cat s");
      await z.until("popup for cat s", () => z.shows().some((message) => message.items.every((item: any) => item.label.startsWith("s"))));
      process.kill(z.daemon.pid, "SIGSTOP");
      await z.type("x".repeat(95));
      z.write("\x15");
      await z.type("echo running-$((6*7)); cat");
      z.write("\r");
      await z.until("command", () => z.screen().includes("running-42"));
      const from = z.sent.length;
      process.kill(z.daemon.pid, "SIGCONT");
      await z.until("message after the pause", () => z.sent.length > from);
      expect(z.sent[from]?.cmd).toBe("hide");
      await z.until("closed connection", () => z.shells() === "0");
      z.write("\x04");
      const prompts = z.prompts();
      await z.until("next prompt", () => z.prompts() > prompts);
      const before = z.sent.length;
      await z.type("cat s");
      await z.until("next popup", () => z.sent.slice(before).some((message) => message.cmd === "show"));
      expect(z.sent.slice(from, before).filter((message) => message.cmd === "show")).toEqual([]);
    } finally {
      await z.stop();
    }
  }, 60000);

  test("zsh's own list for Tab while the engine was not reading: no popup shows when the engine reads again", async () => {
    const z = await start();
    try {
      await z.type("cat s");
      await z.until("popup for cat s", () => z.shows().some((message) => message.items.every((item: any) => item.label.startsWith("s"))));
      process.kill(z.daemon.pid, "SIGSTOP");
      await z.type("x".repeat(95));
      z.write("\x15");
      await z.type("cat de");
      const from = z.sent.length;
      const listed = z.screen().length;
      z.write("\t");
      await z.until("zsh's list", () => z.screen().slice(listed).includes("dev.txt"));
      process.kill(z.daemon.pid, "SIGCONT");
      await z.until("message after the pause", () => z.sent.length > from);
      expect(z.sent[from]?.cmd).toBe("hide");
      const before = z.sent.length;
      z.write("\x15");
      await z.type("cat s");
      await z.until("next popup", () => z.sent.slice(before).some((message) => message.cmd === "show"));
      expect(z.sent.slice(from, before).filter((message) => message.cmd === "show")).toEqual([]);
    } finally {
      await z.stop();
    }
  }, 60000);

  test("Ctrl-L in the middle of a word: the next key asks the terminal where the cursor is", async () => {
    const z = await start();
    try {
      await z.type("ls de");
      await z.until("popup", () => z.shows().at(-1)?.items.length === 2);
      const asked = z.queries();
      const prompts = z.prompts();
      z.write("\x0c");
      await z.until("cleared screen", () => z.prompts() > prompts);
      await z.type("p");
      await z.until("popup for ls dep", () => z.shows().at(-1)?.items.length === 1);
      expect(z.queries()).toBe(asked + 1);
    } finally {
      await z.stop();
    }
  }, 60000);

  test("Enter with no helper to show the popup: zsh runs the line as typed", async () => {
    const z = await start(false);
    try {
      await z.type("make dep");
      await Bun.sleep(500);
      z.write("\r");
      await z.until("make's answer", () => /No rule to make target|DEPLOY-42/.test(z.screen()));
      expect(z.screen()).toContain("No rule to make target");
      expect(z.screen()).not.toContain("DEPLOY-42");
    } finally {
      await z.stop();
    }
  }, 60000);
});

describe("zsh launching the engine", () => {
  const shim = join(work, "launch-bin");
  const zdot = join(work, "launch-zdot");
  mkdirSync(shim);
  mkdirSync(zdot);
  const launched = join(work, "fake/bin/figxit-engine");
  mkdirSync(dirname(launched), { recursive: true });
  writeFileSync(launched, '#!/bin/sh\necho "start $*" >> "$OPEN_LOG"\nsleep 5\necho end >> "$OPEN_LOG"\n', { mode: 0o755 });
  writeFileSync(join(zdot, ".zshrc"), `PS1='> '\nsource ${root}/shell/zsh/figxit.zsh\n`);
  let runs = 0;


  async function launches(steps: (state: string) => string[], expected: number, prepare: (state: string) => void = () => {}, folder = "") {
    const state = join(work, `launch${++runs}`);
    const log = join(work, `launch${runs}.log`);
    const script = join(work, `launch${runs}.zsh`);
    mkdirSync(state);
    prepare(state);
    writeFileSync(
      script,
      [
        `typeset -g _figxit_sock=${join(state, folder, "engine.sock")} _figxit_fd= FIGXIT_ROOT=${state}/fake`,
        "typeset -gi _figxit_retry=0 _figxit_relaunch=0 _figxit_delay=3 up=0",
        body("shell/zsh/connect.zsh", "_figxit_launch"),
        "zsocket() { (( up )) && REPLY=7 }",
        "zle() { : }",
        "_figxit_send() { : }",
        `function ${state}/fake/bin/figxit-engine { [[ $1 == start ]] && print -r -- $EPOCHSECONDS >> ${log} }`,
        body("shell/zsh/connect.zsh", "_figxit_start"),
        body("shell/zsh/connect.zsh", "_figxit_connect"),
        ...steps(state),
        "",
      ].join("\n"),
    );
    Bun.spawnSync(["zsh", "-f", script]);
    const times = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map(Number).sort((a, b) => a - b) : []);
    await until(() => times().length >= expected, 3000);
    return times();
  }

  test("launches the app at most once in 3, 6, 12 s and so on up to 5 minutes, and again at once after a connection", async () => {
    const times = await launches(
      () => ["for EPOCHSECONDS in {0..1900}; do _figxit_connect; done", "up=1 EPOCHSECONDS=1902 _figxit_connect", "up=0 _figxit_fd=", "for EPOCHSECONDS in {1903..1910}; do _figxit_connect; done"],
      15,
    );
    expect(times).toEqual([0, 3, 9, 21, 45, 93, 189, 381, 681, 981, 1281, 1581, 1881, 1903, 1906]);
  });

  test("does not launch the app while the stopped flag exists or the state folder or a folder above it can't be searched", async () => {
    const steps = (undo: string) => ["for EPOCHSECONDS in {0..10}; do _figxit_connect; done", undo, "EPOCHSECONDS=12 _figxit_connect"];
    const stopped = await launches((state) => steps(`rm ${state}/stopped`), 1, (state) => writeFileSync(join(state, "stopped"), ""));
    expect(stopped).toEqual([12]);
    const hidden = await launches((state) => steps(`chmod 700 ${state}`), 1, (state) => chmodSync(state, 0));
    expect(hidden).toEqual([12]);
    const above = await launches(
      (state) => steps(`chmod 700 ${state}`),
      1,
      (state) => {
        mkdirSync(join(state, "figxit"));
        chmodSync(state, 0);
      },
      "figxit",
    );
    expect(above).toEqual([12]);
  });

  async function open(sock: string) {
    const log = join(work, `open${++runs}.log`);
    let out = "";
    const proc = Bun.spawn(["zsh", "-d", "-i"], {
      cwd: work,
      env: { PATH: `${shim}:/usr/bin:/bin`, HOME: work, ZDOTDIR: zdot, FIGXIT_UI: "popup", FIGXIT_BASE_URL: "http://127.0.0.1:9", FIGXIT_EARLIER_APP: "/nonexistent", ...SOME_DISPLAY, FIGXIT_SOCK: sock, FIGXIT_ROOT: join(work, "fake"), OPEN_LOG: log, TERM: "xterm", LANG: "en_US.UTF-8" },
      terminal: { cols: 120, rows: 35, data: (_terminal, data) => (out += Buffer.from(data).toString("latin1")) },
    });
    return {
      log: () => (existsSync(log) ? readFileSync(log, "utf8") : ""),
      out: () => out,
      write: (keys: string) => proc.terminal!.write(keys),
      stop() {
        proc.kill(9);
        proc.terminal!.close();
      },
    };
  }

  test("launches the app in the background, so the prompt and typed keys do not wait for open", async () => {
    const shell = await open(join(work, "none.sock"));
    try {
      expect(await until(() => shell.log().startsWith("start start"))).toBe(true);
      expect(await until(() => shell.out().includes("> "))).toBe(true);
      shell.write("echo up-$((6*7))\r");
      expect(await until(() => shell.out().includes("up-42"))).toBe(true);
      expect(shell.log()).not.toContain("end");
    } finally {
      shell.stop();
    }
  }, 30000);

  test("does not connect or launch the app with a socket path over 103 bytes", async () => {
    const shell = await open(`/tmp/${"x".repeat(98)}/e.sock`);
    try {
      expect(await until(() => shell.out().includes("> "))).toBe(true);
      shell.write("echo long-$((6*7))\r");
      expect(await until(() => shell.out().includes("long-42"))).toBe(true);
      shell.write("echo long-$((6*8))\r");
      expect(await until(() => shell.out().includes("long-48"))).toBe(true);
      expect(shell.log()).toBe("");
    } finally {
      shell.stop();
    }
  }, 30000);
});

describe("a socket path over 103 bytes", () => {
  const home = join(work, "long-home");
  mkdirSync(home);

  for (const [name, shell, flag, off] of [
    ["zsh", "zsh", "-f", "(( $+functions[_figxit_connect] )) || echo off"],
    ["bash", bash, "--norc", "declare -F _figxit_open >/dev/null || echo off"],
    ["fish", fish, "--no-config", "functions -q _figxit_open; or echo off"],
  ] as const) {
    test.skipIf(!shell)(`${name} prints one line and stays off, and counts the path in bytes`, () => {
      const run = (sock: string) => {
        const result = Bun.spawnSync([shell!, flag, "-i", "-c", `source ${root}/shell/${name}/figxit.${name}; ${off}`], {
          env: { PATH: "/usr/bin:/bin", HOME: home, LANG: "en_US.UTF-8", FIGXIT_UI: "popup", FIGXIT_BASE_URL: "http://127.0.0.1:9", FIGXIT_EARLIER_APP: "/nonexistent", ...SOME_DISPLAY, FIGXIT_SOCK: sock },
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        });
        return { out: result.stdout.toString(), lines: result.stderr.toString().split("\n").filter((line) => line.startsWith("figxit:")) };
      };
      for (const sock of [`/tmp/${"x".repeat(98)}/e.sock`, `/tmp/${"é".repeat(49)}/e.sock`]) {
        expect(run(sock)).toEqual({ out: "off\n", lines: ["figxit: socket path is 110 bytes, limit 103. Set a shorter FIGXIT_SOCK"] });
      }
      expect(run(`/tmp/${"x".repeat(91)}/e.sock`)).toEqual({ out: "", lines: [] });
    }, 20000);
  }
});

describe("bash and fish with the engine", () => {
  const ANSWERS: Record<string, string> = { c: `${ESC}[?62;22c`, "0c": `${ESC}[?62;22c`, "14t": `${ESC}[4;600;960t`, "16t": `${ESC}[6;20;8t` };
  const dir = join(work, "bridged");
  mkdirSync(dir, { recursive: true });
  for (const name of ["deploy.txt", "dev.txt"]) writeFileSync(join(dir, name), "");
  writeFileSync(join(dir, "rc.bash"), `PS1='> '\nunset HISTFILE\nsource ${root}/shell/bash/figxit.bash\n[[ $FX_MODE == vi ]] && set -o vi\n`);
  writeFileSync(join(dir, "inputrc"), 'set keymap vi-insert\n"\\C-l": clear-screen\n');
  writeFileSync(join(dir, "rc.fish"), `function fish_prompt; echo -n '> '; end\nset -g fish_autosuggestion_enabled 0\nsource ${root}/shell/fish/figxit.fish\n`);

  async function start(mode: string) {
    const state = mkdtempSync("/tmp/fx");
    writeFileSync(join(state, "stopped"), "");
    const sent: any[] = [];
    let pending = "";
    const helper = Bun.listen({
      unix: join(state, "h.sock"),
      socket: {
        data(_socket, chunk) {
          pending += Buffer.from(chunk).toString();
          for (let newline: number; (newline = pending.indexOf("\n")) >= 0; pending = pending.slice(newline + 1)) sent.push(JSON.parse(pending.slice(0, newline)));
        },
      },
    });
    const sock = join(state, "e.sock");
    writeSpecs(join(state, "user-specs"));
    const daemon = Bun.spawn([process.execPath, join(root, "engine/src/main.ts"), "daemon"], { env: { ...pinnedEnv(state), FIGXIT_UI: "popup", FIGXIT_BASE_URL: "http://127.0.0.1:9", FIGXIT_EARLIER_APP: "/nonexistent", ...SOME_DISPLAY, FIGXIT_SOCK: sock, FIGXIT_HELPER_SOCK: join(state, "h.sock") }, stdout: "ignore", stderr: "ignore" });
    let screen = "";
    let scanned = 0;
    let row = 30;
    const until = async (what: string, ok: () => boolean, ms = 10000) => {
      for (const stop = performance.now() + ms; !ok(); await Bun.sleep(10)) {
        if (performance.now() > stop) throw new Error(`no ${what}: ${JSON.stringify(sent.slice(-3))} ${JSON.stringify(screen.slice(-300))}`);
      }
    };
    await until("engine socket", () => readdirSync(state).includes("e.sock"));
    const proc = Bun.spawn(mode === "fish" ? [fish!, "--no-config", "-i", "-C", `source ${join(dir, "rc.fish")}`] : [bash!, "--noprofile", "--rcfile", join(dir, "rc.bash"), "-i"], {
      cwd: dir,
      env: {
        PATH: "/usr/bin:/bin",
        HOME: state,
        XDG_CONFIG_HOME: state,
        XDG_DATA_HOME: state,
        TERM: "xterm",
        LANG: "en_US.UTF-8",
        LC_ALL: "en_US.UTF-8",
        INPUTRC: join(dir, "inputrc"),
        FX_MODE: mode,
        FIGXIT_UI: "popup", FIGXIT_BASE_URL: "http://127.0.0.1:9", FIGXIT_EARLIER_APP: "/nonexistent", ...SOME_DISPLAY, FIGXIT_SOCK: sock,
        FIGXIT_BRIDGE: `${process.execPath} ${join(root, "engine/src/main.ts")} bridge`,
      },
      terminal: {
        cols: 120,
        rows: 35,
        data(terminal, data) {
          screen += Buffer.from(data).toString("latin1");
          if (screen.includes(`${ESC}[2J`)) row = 1;
          let answer = "";
          let end = scanned;
          for (const query of screen.slice(scanned).matchAll(/\x1b\[(0?c|14t|16t|6n)/g)) {
            answer += ANSWERS[query[1]!] ?? `${ESC}[${row};12R`;
            end = scanned + query.index! + query[0].length;
          }
          scanned = end;
          if (answer) terminal.write(answer);
        },
      },
    });
    const t = {
      until,
      shows: () => sent.filter((message) => message.cmd === "show"),
      screen: () => screen,
      type: (keys: string) => proc.terminal!.write(keys),
      async stop() {
        daemon.kill();
        proc.kill(9);
        await Promise.all([proc.exited, daemon.exited]);
        proc.terminal!.close();
        helper.stop(true);
        await until("bridge exit", () => !existsSync(join(state, `shell-${proc.pid}`)));
        rmSync(state, { recursive: true, force: true });
      },
    };
    try {
      await until("shell connected", () => readdirSync(state).includes("shells") && readFileSync(join(state, "shells"), "utf8").trim() === "1");
    } catch (error) {
      await t.stop();
      throw error;
    }
    return t;
  }

  for (const [name, mode, found] of [
    ["bash", "emacs", bash],
    ["bash in vi mode", "vi", bash],
    ["fish", "fish", fish],
  ]) {
    test.skipIf(!found)(`${name}, Ctrl-L in the middle of a word: the popup moves up with the line`, async () => {
      const t = await start(mode!);
      try {
        t.type("ls de");
        await t.until("popup", () => t.shows().at(-1)?.items.length === 2);
        expect(t.shows().at(-1).grid.row).toBe(29);
        const from = t.screen().length;
        t.type("\x0c");
        await t.until("cleared screen", () => t.screen().slice(from).includes(`${ESC}[2J`));
        t.type("p");
        await t.until("popup for ls dep", () => t.shows().at(-1)?.items.length === 1);
        expect(t.shows().at(-1).grid.row).toBe(0);
      } finally {
        await t.stop();
      }
    }, 30000);
  }
});

describe.skipIf(!bash)("bash reply reader", () => {
  const script = join(work, "read.bash");
  writeFileSync(
    script,
    [
      "_figxit_sep=$'\\x1f' _figxit_cell=",
      "COLUMNS=120 LINES=35",
      '_figxit_send() { printf \'SENT %s\\n\' "${1//$_figxit_sep/|}"; }',
      body("shell/bash/cursor.bash", "_figxit_read"),
      "_figxit_read",
      'printf \'LEFT [%s]\\n\' "$REPLY"',
      "",
    ].join("\n"),
  );

  function read(reply: string) {
    return result(Bun.spawnSync([bash!, script], { env: pinnedEnv(work), stdin: Buffer.from(reply, "latin1"), stderr: "ignore" }).stdout.toString());
  }

  test("reads past the R in the ReportCellSize reply", () => {
    expect(read(`${ESC}[?64;1;2c${ITERM}ab${ESC}[25;3R`)).toEqual({ sent: "c|25|3|120|35|21.0|8.0|777|987", left: "ab" });
  });

  test("prefers ReportCellSize to the 16t reply", () => {
    expect(read(`${ESC}[?64;1;2c${ITERM_BOTH}${ESC}[2;1R`)).toEqual({ sent: "c|2|1|120|35|20.5|8.0|777|987", left: "" });
  });

  test("keeps a typed R that comes before the cursor reply", () => {
    expect(read(`${ESC}[?62c${PLAIN}zR${ESC}[12;34R`)).toEqual({ sent: "c|12|34|120|35|20|8|600|960", left: "zR" });
  });

  test("sends no position without a cursor reply", () => {
    expect(read(`${ESC}[?62cxy`)).toEqual({ sent: "c", left: "xy" });
  });

  test("reads up to the end marker and keeps the keys typed between the cursor reply and the marker", () => {
    expect(read(`${ESC}[?62c${PLAIN}${ESC}[12;34Rab${END}`)).toEqual({ sent: "c|12|34|120|35|20|8|600|960", left: "ab" });
  });

  test("says so when the end marker comes without a cursor reply", () => {
    expect(read(`${ESC}[?62c${END}`)).toEqual({ sent: "c|end", left: "" });
  });

  test("keeps the keys typed before the reply, a leading c among them", () => {
    expect(read(`cd${ESC}[?62c${PLAIN}${ESC}[12;34Re${END}`)).toEqual({ sent: "c|12|34|120|35|20|8|600|960", left: "cde" });
  });
});

describe.skipIf(!bash)("bash with the bridge", () => {
  type Plan = (reply: { da1: string; cell: string; cpr: string; end: string }) => (string | number)[];
  const SEP = "\x1f";
  const AT = "5|12|120|35|20|8|600|960";
  const last = QUERY.endsWith(`${ESC}[5n`) ? `${ESC}[5n` : `${ESC}[6n`;
  const got = (b: { lines: () => string[] }) => b.lines().filter((line) => line.startsWith("GOT "));
  const rc = join(work, "bridge.bash");
  writeFileSync(
    rc,
    [
      "PS1='> '",
      "_fx_line() { local l=${READLINE_LINE//$'\\r'/'\\r'}; printf 'LINE [%s]\\n' \"${l//$'\\n'/'\\n'}\" >>\"$FX_OUT\"; }",
      "bind -x '\"\\e[24~\": _fx_line'",
      'eval "$FX_SETUP"',
      `source ${root}/shell/bash/figxit.bash`,
      "_figxit_shaded=1",
      "",
    ].join("\n"),
  );

  async function start(setup = "") {
    const dir = mkdtempSync("/tmp/fx-");
    const sock = join(dir, "e.sock");
    const out = join(dir, "out");
    writeFileSync(out, "");
    writeFileSync(join(dir, "stopped"), "");
    const fromBridge: string[] = [];
    let client: Socket | undefined;
    let rest = "";
    const server = Bun.listen({
      unix: sock,
      socket: {
        open: (socket) => void (client = socket),
        data(_socket, chunk) {
          const parts = (rest + chunk.toString("latin1")).split("\n");
          rest = parts.pop()!;
          fromBridge.push(...parts);
        },
      },
    });
    let screen = "";
    let answered = 0;
    let queries = 0;
    const plans: Plan[] = [];
    const late: Promise<void>[] = [];
    const proc = Bun.spawn([bash!, "--rcfile", rc, "--noprofile", "-i"], {
      cwd: dir,
      env: {
        PATH: "/usr/bin:/bin",
        HOME: dir,
        TERM: "xterm-256color",
        LANG: "en_US.UTF-8",
        INPUTRC: "/dev/null",
        FIGXIT_UI: "popup", FIGXIT_BASE_URL: "http://127.0.0.1:9", FIGXIT_EARLIER_APP: "/nonexistent", ...SOME_DISPLAY, FIGXIT_SOCK: sock,
        FIGXIT_HELPER_SOCK: join(dir, "h.sock"),
        FIGXIT_BRIDGE: `${process.execPath} ${join(root, "engine/src/main.ts")} bridge`,
        FX_OUT: out,
        FX_SETUP: setup,
      },
      terminal: {
        cols: 120,
        rows: 35,
        data: (_terminal, data) => {
          screen += Buffer.from(data).toString("latin1");
          for (let end: number; (end = screen.indexOf(last, answered)) >= 0; ) {
            const asked = screen.slice(screen.lastIndexOf(`${ESC}[c`, end), end + last.length);
            const color = screen.slice(0, end + last.length).endsWith(SHADE);
            answered = end + last.length;
            if (color) continue;
            const plan = plans[queries++] ?? ((reply) => [reply.da1 + reply.cell + reply.cpr + reply.end]);
            const chunks = plan({ da1: `${ESC}[?62;22c`, cell: asked.includes(`${ESC}[14t`) ? PLAIN : "", cpr: `${ESC}[5;12R`, end: asked.includes(`${ESC}[5n`) ? END : "" });
            late.push(
              (async () => {
                for (const chunk of chunks) {
                  if (typeof chunk === "number") await Bun.sleep(chunk);
                  else proc.terminal!.write(chunk);
                }
              })(),
            );
          }
        },
      },
    });
    const lines = () => readFileSync(out, "utf8").split("\n").filter(Boolean);
    const until = async (what: string, ok: () => boolean, ms = 10000) => {
      for (const stop = performance.now() + ms; !ok(); await Bun.sleep(10)) {
        if (performance.now() > stop) throw new Error(`no ${what}: ${JSON.stringify(fromBridge.slice(-6))} ${JSON.stringify(screen.slice(-300))}`);
      }
    };
    const b = {
      lines,
      until,
      screen: () => screen,
      prompts: () => fromBridge.filter((line) => line === "L").length,
      received: () => fromBridge.map((line) => line.replaceAll(SEP, "|")),
      sent: () => b.received().filter((line) => line.startsWith("C|")),
      type: (keys: string) => proc.terminal!.write(keys),
      toShell: (line: string) => client!.write(`${line}\n`),
      async typed(text: string) {
        const from = screen.length;
        b.type(text);
        await until(`echo of ${text}`, () => screen.slice(from).includes(text));
        await until(`edit with ${text}`, () => fromBridge.findLast((line) => line.startsWith("E"))?.includes(text) ?? false);
      },
      async query(seq: number, plan?: Plan) {
        const asked = queries;
        if (plan) plans[asked] = plan;
        b.toShell(`Q${SEP}${seq}`);
        await until(`query ${seq}`, () => queries > asked);
      },
      answer: (seq: number) => until(`answer to ${seq}`, () => b.sent().some((line) => line === `C|${seq}` || line.startsWith(`C|${seq}|`))),
      replied: () => Promise.all(late),
      async line() {
        const count = lines().length;
        b.type(`${ESC}[24~`);
        await until("line", () => lines().slice(count).some((line) => line.startsWith("LINE ")));
        return lines().slice(count).find((line) => line.startsWith("LINE "));
      },
      async close() {
        await Promise.all(late);
        proc.kill(9);
        await proc.exited;
        proc.terminal!.close();
        server.stop(true);
        rmSync(dir, { recursive: true, force: true });
      },
    };
    await until("bridge", () => b.prompts() > 0).catch(async (error) => {
      await b.close();
      throw error;
    });
    return b;
  }

  test(
    "a reply that comes after the bridge stopped waiting types nothing, and the next prompt asks again",
    async () => {
      const b = await start();
      try {
        await b.typed("echo a");
        await b.query(1, (reply) => [1300, reply.da1 + reply.cell + reply.cpr + reply.end]);
        await b.answer(1);
        await b.replied();
        expect(await b.line()).toBe("LINE [echo a]");
        b.type("\r");
        await b.until("prompt", () => b.prompts() === 2);
        await b.typed("echo b");
        await b.query(2);
        await b.answer(2);
        expect(b.sent()).toEqual(["C|1", `C|2|${AT}`]);
      } finally {
        await b.close();
      }
    },
    30000,
  );

  test(
    "a cursor position that comes 250 ms after the rest of the reply is read, not typed",
    async () => {
      const b = await start();
      try {
        await b.typed("echo a");
        await b.query(1, (reply) => [reply.da1 + reply.cell, 250, reply.cpr + reply.end]);
        await b.answer(1);
        await b.replied();
        expect(await b.line()).toBe("LINE [echo a]");
        expect(b.sent()).toEqual([`C|1|${AT}`]);
      } finally {
        await b.close();
      }
    },
    30000,
  );

  test(
    "an end marker that comes 250 ms after the cursor position types nothing",
    async () => {
      const b = await start();
      try {
        await b.typed("echo a");
        await b.query(1, (reply) => [reply.da1 + reply.cell + reply.cpr, 250, reply.end]);
        await b.answer(1);
        await b.replied();
        expect(await b.line()).toBe("LINE [echo a]");
        expect(b.sent()).toEqual([`C|1|${AT}`]);
      } finally {
        await b.close();
      }
    },
    30000,
  );

  test(
    "Ctrl-C while the rest of a reply is on its way leaves the next line clean, and the next prompt asks again (bash 5.0 cancels the line only at the next key, which is lost)",
    async () => {
      const bash50 = Bun.spawnSync([bash!, "-c", "echo $BASH_VERSION"]).stdout.toString().startsWith("5.0.");
      const b = await start();
      try {
        await b.typed("echo a");
        await b.query(1, (reply) => [reply.da1 + reply.cell, 50, "\x03", 50, reply.cpr + reply.end]);
        await b.replied();
        if (bash50) {
          await b.answer(1);
          b.type("z");
        }
        await b.until("prompt", () => b.prompts() === 2);
        await b.answer(1);
        await b.typed("xy");
        expect(await b.line()).toBe("LINE [xy]");
        await b.query(2);
        await b.answer(2);
        expect(b.sent().at(-1)).toBe(`C|2|${AT}`);
      } finally {
        await b.close();
      }
    },
    30000,
  );

  test(
    "a command that reads the terminal right after Enter does not get a reply that comes 300 ms late",
    async () => {
      const b = await start();
      try {
        await b.typed(`read -rsp 'PW? ' pw; echo "PW [$pw]" >>"$FX_OUT"`);
        await b.query(1, (reply) => [300, reply.da1 + reply.cell + reply.cpr + reply.end]);
        b.type("\r");
        await b.replied();
        await b.until("password prompt", () => b.screen().includes("PW? "));
        b.type("secret\r");
        await b.until("password", () => b.lines().some((line) => line.startsWith("PW ")));
        expect(b.lines().filter((line) => line.startsWith("PW "))).toEqual(["PW [secret]"]);
      } finally {
        await b.close();
      }
    },
    30000,
  );

  test(
    "a reply that comes after Enter stopped waiting is not taken for the answer at the next prompt",
    async () => {
      const b = await start();
      try {
        await b.typed("echo a");
        await b.query(1, (reply) => [900, reply.da1 + reply.cell + `${ESC}[9;9R` + reply.end]);
        b.type("\r");
        await b.until("prompt", () => b.prompts() === 2);
        await b.typed("x");
        await b.query(2, (reply) => [600, reply.da1 + reply.cell + reply.cpr + reply.end]);
        await b.answer(2);
        expect(b.sent()).toEqual(["C|1", `C|2|${AT}`]);
      } finally {
        await b.close();
      }
    },
    30000,
  );

  test(
    "keys typed after Enter, before and inside a late reply, reach the command in order, and the reply does not",
    async () => {
      const b = await start();
      try {
        await b.typed(`read -r v; echo "GOT [$v]" >>"$FX_OUT"`);
        await b.query(1, (reply) => [100, "ab", 200, reply.da1 + reply.cell + "c" + reply.cpr + "d\r" + reply.end]);
        b.type("\r");
        await b.until("command", () => got(b).length > 0);
        expect(got(b)).toEqual(["GOT [abcd]"]);
      } finally {
        await b.close();
      }
    },
    30000,
  );

  test(
    "a paste typed after Enter and before a late reply reaches the next prompt as a paste",
    async () => {
      const b = await start();
      try {
        await b.typed("true");
        await b.query(1, (reply) => [300, reply.da1 + reply.cell + reply.cpr + reply.end]);
        b.type("\r");
        b.type(`${ESC}[200~p\rq${ESC}[201~`);
        await b.until("prompt", () => b.prompts() === 2);
        expect(await b.line()).toBe("LINE [p\\nq]");
        expect(b.prompts()).toBe(2);
      } finally {
        await b.close();
      }
    },
    30000,
  );

  test(
    "a paste over 1 KB typed after Enter and before a late reply is dropped whole, with no bell",
    async () => {
      const b = await start();
      try {
        await b.typed("true");
        await b.query(1, (reply) => [300, reply.da1 + reply.cell + reply.cpr + reply.end]);
        const from = b.screen().length;
        b.type("\r");
        b.type(`${ESC}[200~${"x".repeat(2000)}${ESC}[201~`);
        await b.until("prompt", () => b.prompts() === 2);
        expect(await b.line()).toBe("LINE []");
        expect(b.screen().slice(from)).not.toContain("\x07");
      } finally {
        await b.close();
      }
    },
    30000,
  );

  test(
    "keys typed after Enter are dropped when newer keys already wait, so they never come after them",
    async () => {
      const b = await start();
      try {
        await b.typed(`read -r v; echo "GOT [$v]" >>"$FX_OUT"`);
        await b.query(1, (reply) => [100, "ab", 200, reply.da1 + reply.cell + reply.cpr + reply.end + "zz\r"]);
        b.type("\r");
        await b.until("command", () => got(b).length > 0);
        await b.until("prompt", () => b.prompts() === 2);
        expect(await b.line()).toBe("LINE []");
        expect(got(b)).toEqual(["GOT [zz]"]);
      } finally {
        await b.close();
      }
    },
    30000,
  );

  test(
    "with a stopped bridge, Enter waits 0.1 s and then drops the keys typed after it, so they never come after newer keys",
    async () => {
      const b = await start();
      try {
        await b.typed(`echo "PID [$_figxit_pid]" >>"$FX_OUT"`);
        b.type("\r");
        await b.until("prompt", () => b.prompts() === 2);
        const pid = Number(/^PID \[(\d+)\]$/.exec(b.lines().find((line) => line.startsWith("PID ")) ?? "")?.[1]);
        expect(pid).toBeGreaterThan(0);
        await b.typed(`read -r v; echo "GOT [$v]" >>"$FX_OUT"`);
        await b.query(1, (reply) => [100, "ab", 200, reply.da1 + reply.cell + reply.cpr + reply.end]);
        const enters = b.received().filter((line) => line === "X").length;
        b.type("\r");
        await b.until("Enter", () => b.received().filter((line) => line === "X").length > enters);
        await Bun.sleep(30);
        process.kill(pid, "SIGSTOP");
        try {
          await b.replied();
          const replied = performance.now();
          b.type("zz\r");
          await b.until("command", () => got(b).length > 0);
          expect(performance.now() - replied).toBeGreaterThan(90);
        } finally {
          process.kill(pid, "SIGCONT");
        }
        await b.until("prompt", () => b.prompts() === 3);
        expect(await b.line()).toBe("LINE []");
        expect(got(b)).toEqual(["GOT [zz]"]);
      } finally {
        await b.close();
      }
    },
    30000,
  );

  test(
    "an Esc typed 10 ms before a reply stays an Esc, and the reply is read",
    async () => {
      const b = await start();
      try {
        await b.typed("echo h");
        b.toShell(`S${SEP}1`);
        await b.query(1, (reply) => [ESC, 10, reply.da1 + reply.cell + reply.cpr + reply.end]);
        await b.answer(1);
        expect(await b.line()).toBe("LINE [echo h]");
        expect(b.received().filter((line) => line.startsWith("C|") || line.startsWith("K|"))).toEqual(["K|esc", `C|1|${AT}`]);
      } finally {
        await b.close();
      }
    },
    30000,
  );

  test(
    "an Esc typed right before a late end marker stays an Esc, and the marker types nothing",
    async () => {
      const b = await start();
      try {
        await b.typed("echo h");
        b.toShell(`S${SEP}1`);
        await b.query(1, (reply) => [reply.da1 + reply.cell + reply.cpr, 200, ESC, 10, reply.end]);
        await b.answer(1);
        await b.replied();
        expect(await b.line()).toBe("LINE [echo h]");
        await b.until("Esc", () => b.received().includes("K|esc"));
        expect(b.received().filter((line) => line.startsWith("C|") || line.startsWith("K|"))).toEqual([`C|1|${AT}`, "K|esc"]);
      } finally {
        await b.close();
      }
    },
    30000,
  );

  test(
    "a command bound to Esc Esc with bind -x still runs",
    async () => {
      const b = await start(`_fx_sudo() { READLINE_LINE="sudo $READLINE_LINE"; READLINE_POINT=\${#READLINE_LINE}; }; bind -x '"\\e\\e": _fx_sudo'`);
      try {
        await b.typed("echo a");
        b.type(ESC);
        await Bun.sleep(10);
        b.type(ESC);
        expect(await b.line()).toBe("LINE [sudo echo a]");
      } finally {
        await b.close();
      }
    },
    30000,
  );

  test(
    "keys typed inside a reply come back in order, whether the reply comes in one piece or in three",
    async () => {
      const b = await start();
      try {
        await b.typed("echo a");
        await b.query(1, (reply) => [reply.da1 + "xRé" + reply.cell + reply.cpr + reply.end]);
        await b.answer(1);
        expect(await b.line()).toBe("LINE [echo axRé]");
        await b.query(2, (reply) => [reply.da1, 10, "yz", 10, reply.cell + reply.cpr + reply.end]);
        await b.answer(2);
        expect(await b.line()).toBe("LINE [echo axRéyz]");
      } finally {
        await b.close();
      }
    },
    30000,
  );

  test(
    "keys typed right after a reply come after the keys typed inside it",
    async () => {
      const b = await start();
      try {
        await b.typed("echo a");
        await b.query(1, (reply) => [reply.da1 + "xy" + reply.cell + reply.cpr + reply.end + "zw"]);
        await b.answer(1);
        expect(await b.line()).toBe("LINE [echo axyzw]");
      } finally {
        await b.close();
      }
    },
    30000,
  );

  test(
    "a paste typed inside a reply stays a paste, and its line break does not run the line",
    async () => {
      const b = await start();
      try {
        await b.typed("echo a");
        await b.query(1, (reply) => [reply.da1 + `${ESC}[200~b\rc${ESC}[201~` + reply.cell + reply.cpr + reply.end]);
        await b.answer(1);
        expect(await b.line()).toBe("LINE [echo ab\\nc]");
        expect(b.prompts()).toBe(1);
      } finally {
        await b.close();
      }
    },
    30000,
  );

  test(
    "a reply nobody asked for types nothing, and a key typed 300 ms later still arrives",
    async () => {
      const b = await start();
      try {
        await b.typed("echo a");
        b.type(`${ESC}[?2026;2$y`);
        await Bun.sleep(300);
        b.type("b");
        expect(await b.line()).toBe("LINE [echo ab]");
      } finally {
        await b.close();
      }
    },
    30000,
  );

  test(
    "with stty tostop, the bridge keeps asking the terminal and the shell keeps reading keys",
    async () => {
      const b = await start("stty tostop");
      try {
        await b.typed("echo a");
        await b.query(1);
        await b.answer(1);
        await b.typed(` ${"b".repeat(107)}`);
        await b.query(2);
        await b.answer(2);
        expect(b.sent()).toEqual([`C|1|${AT}`, `C|2|${AT}`]);
      } finally {
        await b.close();
      }
    },
    30000,
  );
});

describe.skipIf(!bash)("bash readline commands", () => {
  const ANSWERS: Record<string, string> = { c: `${ESC}[?62;22c`, "14t": `${ESC}[4;600;960t`, "16t": `${ESC}[6;20;8t`, "6n": `${ESC}[5;12R` };
  const engines = new Map<Socket<unknown>, { lines: string[]; visible: boolean; pending: string; decoder: TextDecoder; line: string; row?: { line: string; text: string } }>();
  let dir = "";
  let server: ReturnType<typeof Bun.listen> | undefined;

  beforeAll(() => {
    dir = mkdtempSync("/tmp/fx");
    writeFileSync(join(dir, "stopped"), "");
    mkdirSync(join(dir, "many"));
    for (let i = 0; i < 150; i++) writeFileSync(join(dir, "many", `f${String(i).padStart(3, "0")}`), "");
    mkdirSync(join(dir, "long"));
    for (let i = 0; i < 90; i++) writeFileSync(join(dir, "long", `l${String(i).padStart(2, "0")}${"x".repeat(70)}`), "");
    writeFileSync(join(dir, "showall"), "set show-all-if-ambiguous on\n");
    writeFileSync(join(dir, "pager"), "set show-all-if-ambiguous on\nset completion-query-items 0\n");
    writeFileSync(join(dir, "editor"), ["#!/bin/sh", 'printf "EDIT\\n" >> "$FX_OUT"', 'while [ ! -e "$FX_RELEASE" ]; do sleep 0.01; done', 'printf "fx edited\\n" > "$1"', ""].join("\n"), { mode: 0o755 });
    mkdirSync(join(dir, "three"));
    for (const name of ["alpha", "beta", "delta"]) writeFileSync(join(dir, "three", name), "");
    writeFileSync(join(dir, "kills"), '"\\C-h": backward-kill-word\nset keymap vi-insert\n"\\C-h": backward-kill-word\n"\\C-b": yank-pop\n');
    writeFileSync(join(dir, "menu"), "TAB: menu-complete\nset keymap vi-insert\nTAB: menu-complete\n");
    writeFileSync(join(dir, "clear"), 'set keymap vi-insert\n"\\C-l": clear-screen\n');
    writeFileSync(join(dir, "ownclear"), `for m in emacs vi-insert; do bind -m $m -x '"\\C-l": _vt ctrl-l'; done\n`);
    writeFileSync(
      join(dir, "bindx"),
      [
        "for m in emacs vi-insert; do",
        `  bind -m $m -x '"\\C-i": _vt tab "it'\\''s" "a\\\\b" "x\\"y"'`,
        `  bind -m $m -x '"\\e[A": _vt up "a\\\\b" '\\''sq x'\\'''`,
        `  bind -m $m -x '"\\C-j": _vt ctrlj "x\\"y"'`,
        "done",
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(dir, "atuin"),
      [
        "for m in emacs vi-insert; do",
        `  bind -m $m '"\\C-x\\C-_A0\\a": ""'`,
        `  bind -m $m -x '"\\C-x\\C-_A4\\a": _vt atuin'`,
        `  bind -m $m '"\\e[A": "\\C-x\\C-_A4\\a\\C-x\\C-_A0\\a"'`,
        "done",
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(dir, "bashrc"),
      [
        "PS1='> '",
        "unset HISTFILE",
        `source ${root}/shell/bash/figxit.bash`,
        "_figxit_shaded=1",
        "[[ $FX_MODE == vi ]] && set -o vi",
        "[[ -n $FX_NOVARS ]] && shopt -u promptvars",
        'history -r "$FX_HISTORY"',
        `fx() { printf 'RAN %s\\n' "$*" >> "$FX_OUT"; }`,
        `slow() { printf 'STARTED\\n' >> "$FX_OUT"; while [[ ! -e $FX_RELEASE ]]; do sleep 0.01; done; printf 'DONE %s\\n' "$*" >> "$FX_OUT"; }`,
        `_fx_state() { _figxit_drain; printf 'STATE %s [%s] %s\\n' "$_figxit_visible" "$READLINE_LINE" "$READLINE_POINT" >> "$FX_OUT"; }`,
        `_vt() { printf 'VT'; printf ' <%s>' "$@"; printf '\\n'; } >> "$FX_OUT"`,
        `bind -m emacs -x '"\\e[24~": _fx_state'`,
        `bind -m vi-insert -x '"\\e[24~": _fx_state'`,
        '[[ -n $FX_RC ]] && source "$FX_RC"',
        "",
      ].join("\n"),
    );
    server = Bun.listen({
      unix: join(dir, "e.sock"),
      socket: {
        open(socket) {
          engines.set(socket, { lines: [], visible: false, pending: "", decoder: new TextDecoder(), line: "" });
        },
        data(socket, chunk) {
          const engine = engines.get(socket)!;
          engine.pending += engine.decoder.decode(chunk, { stream: true });
          for (let newline: number; (newline = engine.pending.indexOf("\n")) >= 0; ) {
            const line = engine.pending.slice(0, newline);
            engine.pending = engine.pending.slice(newline + 1);
            engine.lines.push(line);
            if (line[0] === "E") engine.line = line.split("\x1f")[3]!;
            const f = line.split("\x1f");
            if (engine.row && (f[0] === "A" || f[0] === "R")) {
              const id = f[0] === "A" ? f[1] : f[2];
              socket.write(engine.row.line === engine.line ? `A\x1f${id}\x1f0\x1f${engine.row.text}\n` : `A\x1f${id}\x1f-1\x1f\n`);
            }
            if (engine.visible && (line === "N" || line === "X" || line === "L" || line === "K\x1fesc")) {
              engine.visible = false;
              socket.write("S\x1f0\n");
            }
          }
        },
      },
    });
  });

  afterAll(() => {
    server?.stop(true);
    rmSync(dir, { recursive: true, force: true });
  });

  type Mark = { engine: number; out: number; queries: number };

  async function start(options: { cwd?: string; inputrc?: string; history?: string[]; env?: Record<string, string> } = {}) {
    const id = Math.random().toString(36).slice(2);
    const log = join(dir, `out-${id}`);
    const history = join(dir, `history-${id}`);
    const release = join(dir, `release-${id}`);
    writeFileSync(log, "");
    writeFileSync(history, (options.history ?? []).map((line) => `${line}\n`).join(""));
    let out = "";
    let scanned = 0;
    let queries = 0;
    const proc = Bun.spawn([bash!, "--noprofile", "--rcfile", join(dir, "bashrc"), "-i"], {
      cwd: join(dir, options.cwd ?? ""),
      env: {
        PATH: "/usr/bin:/bin",
        HOME: dir,
        LC_ALL: "en_US.UTF-8",
        TERM: "xterm-256color",
        INPUTRC: options.inputrc ? join(dir, options.inputrc) : "/dev/null",
        FIGXIT_UI: "popup", FIGXIT_BASE_URL: "http://127.0.0.1:9", FIGXIT_EARLIER_APP: "/nonexistent", ...SOME_DISPLAY, FIGXIT_SOCK: join(dir, "e.sock"),
        FIGXIT_BRIDGE: `${process.execPath} ${join(root, "engine/src/main.ts")} bridge`,
        VISUAL: join(dir, "editor"),
        FX_OUT: log,
        FX_HISTORY: history,
        FX_RELEASE: release,
        ...options.env,
      },
      terminal: {
        cols: 120,
        rows: 35,
        data(terminal, data) {
          out += Buffer.from(data).toString("latin1");
          let answer = "";
          let end = scanned;
          for (const query of out.slice(scanned).matchAll(/\x1b\[(c|14t|16t|6n)/g)) {
            answer += ANSWERS[query[1]!];
            if (query[1] === "6n") queries++;
            end = scanned + query.index! + query[0].length;
          }
          scanned = end;
          if (answer) terminal.write(answer);
        },
      },
    });
    const lines = () => readFileSync(log, "utf8").split("\n").filter(Boolean);
    let engine: { lines: string[]; visible: boolean; line: string; row?: { line: string; text: string } } | undefined;
    let socket: Socket<unknown> | undefined;
    async function until<T>(what: string, find: () => T | undefined | false, ms = 10000): Promise<T> {
      for (const stop = performance.now() + ms; ; await Bun.sleep(10)) {
        const found = find();
        if (found !== undefined && found !== false) return found;
        if (performance.now() > stop) throw new Error(`no ${what}: ${JSON.stringify(engine?.lines.slice(-8))} ${JSON.stringify(lines().slice(-4))} ${JSON.stringify(out.slice(-200))}`);
      }
    }
    const since = (mark: Mark) => engine!.lines.slice(mark.engine);
    const edits = (mark: Mark) => since(mark).filter((line) => line[0] === "E").map((line) => line.split("\x1f")[3]);
    const z = {
      out: () => out,
      lines,
      until,
      since,
      edits,
      type: (keys: string) => proc.terminal!.write(keys),
      mark: (): Mark => ({ engine: engine!.lines.length, out: out.length, queries }),
      bells: (mark: Mark) => out.slice(mark.out).split("\x07").length - 1,
      queries: (mark: Mark) => queries - mark.queries,
      ran: () => lines().filter((line) => line.startsWith("RAN ")).map((line) => line.slice(4)),
      moves: (mark: Mark) => since(mark).filter((line) => line[0] === "K"),
      stale(mark: Mark) {
        const lines = since(mark);
        const sent = lines.findIndex((line) => line[0] === "E");
        return lines.slice(0, sent < 0 ? undefined : sent).filter((line) => line[0] === "A" || line[0] === "R" || line === "K\x1fup" || line === "K\x1fdown");
      },
      got: (mark: Mark, line: string, ms?: number) => until(line, () => since(mark).includes(line), ms),
      edit: (mark: Mark, text: string) => until(`E ${text}`, () => edits(mark).includes(text)),
      show() {
        engine!.visible = true;
        socket!.write("S\x1f1\n");
      },
      offer(text: string) {
        engine!.row = { line: engine!.line, text };
        z.show();
      },
      ask: (seq: number) => socket!.write(`Q\x1f${seq}\n`),
      release: () => writeFileSync(release, ""),
      async state() {
        const before = lines().length;
        z.type(`${ESC}[24~`);
        return (await until("state", () => lines().slice(before).find((line) => line.startsWith("STATE ")))).slice(6);
      },
      async settle(expected: string) {
        let state = await z.state();
        for (const stop = performance.now() + 3000; state !== expected && performance.now() < stop; ) state = await z.state();
        expect(state).toBe(expected);
      },
      async close() {
        proc.kill(9);
        await proc.exited;
        proc.terminal!.close();
      },
    };
    try {
      [socket, engine] = await until("engine", () => [...engines].find(([, found]) => found.lines[0]?.startsWith(`H\x1f${proc.pid}\x1f`) && found.lines.includes("L")));
    } catch (error) {
      await z.close();
      throw error;
    }
    return z;
  }

  for (const mode of ["emacs", "vi"]) {
    test(
      `Ctrl-R in ${mode} mode: a second Ctrl-R, Backspace, Ctrl-H, Ctrl-W and Ctrl-Y work on the search, and Enter runs the match`,
      async () => {
        const z = await start({ history: ["fx twice-1", "fx twice-2", "fx needle-42", "fx other-7"], env: { FX_MODE: mode } });
        try {
          for (const keys of ["\x12twice\x12", "\x12needlx\x7fe", "\x12needlx\x08e", "\x12needle\x17", "zz\x15\x12needle\x19"]) {
            await z.state();
            const mark = z.mark();
            z.type(`${keys}\r`);
            await z.got(mark, "L");
          }
          expect(z.ran()).toEqual(["twice-1", "needle-42", "needle-42", "needle-42", "needle-42"]);
        } finally {
          await z.close();
        }
      },
      30000,
    );
  }

  test(
    "after a Ctrl-R search, Backspace sends the line again",
    async () => {
      const z = await start({ history: ["fx needle-42"] });
      try {
        await z.state();
        let mark = z.mark();
        z.type("\x12needle\x07ab");
        await z.edit(mark, "ab");
        mark = z.mark();
        z.type("\x7f");
        await z.edit(mark, "a");
      } finally {
        await z.close();
      }
    },
    30000,
  );

  for (const [name, keys] of [
    ["Ctrl-R", "\x12needle-4"],
    ["M-<", `${ESC}<`],
  ]) {
    test(
      `${name} closes the popup, and Down afterwards moves in history`,
      async () => {
        const z = await start({ history: ["fx needle-42", "fx after-needle"] });
        try {
          let mark = z.mark();
          z.type("zz");
          await z.edit(mark, "zz");
          z.show();
          await z.settle("1 [zz] 2");
          mark = z.mark();
          z.type(keys!);
          await z.got(mark, "N");
          const moved = z.mark();
          z.type(`${ESC}[B`);
          await z.got(moved, "N");
          expect(await z.state()).toBe("0 [fx after-needle] 15");
          expect(z.moves(mark)).toEqual([]);
        } finally {
          await z.close();
        }
      },
      30000,
    );
  }

  for (const [name, mode, key, inputrc] of [
    ["Ctrl-L in emacs mode", "emacs", "\x0c"],
    ["Ctrl-L in vi insert mode", "vi", "\x0c", "clear"],
    ["Meta-Ctrl-L", "emacs", `${ESC}\x0c`],
  ]) {
    test(
      `${name} clears the screen and closes the popup, and the next key sends the line again`,
      async () => {
        const z = await start({ inputrc, env: { FX_MODE: mode! } });
        try {
          let mark = z.mark();
          z.type("fx de");
          await z.edit(mark, "fx de");
          z.show();
          await z.settle("1 [fx de] 5");
          mark = z.mark();
          z.type(key!);
          await z.got(mark, "N");
          await z.until("cleared screen", () => z.out().slice(mark.out).includes(`${ESC}[2J`));
          await z.settle("0 [fx de] 5");
          mark = z.mark();
          z.type(`${ESC}[C`);
          await z.edit(mark, "fx de");
        } finally {
          await z.close();
        }
      },
      30000,
    );
  }

  for (const mode of ["emacs", "vi"]) {
    test(
      `a user bind -x command on Ctrl-L in ${mode} mode runs as before and leaves the popup open`,
      async () => {
        const z = await start({ env: { FX_MODE: mode, FX_RC: join(dir, "ownclear") } });
        try {
          let mark = z.mark();
          z.type("fx de");
          await z.edit(mark, "fx de");
          z.show();
          await z.settle("1 [fx de] 5");
          mark = z.mark();
          z.type("\x0c");
          await z.until("Ctrl-L command", () => z.lines().includes("VT <ctrl-l>"));
          z.type("p");
          await z.edit(mark, "fx dep");
          expect(z.since(mark)).not.toContain("N");
          expect(await z.state()).toBe("1 [fx dep] 6");
        } finally {
          await z.close();
        }
      },
      30000,
    );
  }

  for (const reader of [
    { name: "Tab's y/n prompt", cwd: "many", inputrc: "showall", line: "echo f", key: "\t", shows: "Display all 150 possibilities", leave: "n" },
    { name: "Tab's --More-- pager", cwd: "long", inputrc: "pager", line: "echo l", key: "\t", shows: "--More--", leave: "q" },
    { name: "M-?'s y/n prompt", cwd: "many", line: "echo f", key: `${ESC}?`, shows: "Display all 150 possibilities", leave: "n" },
    { name: "a Ctrl-R search", line: "fx ", key: "\x12needle", shows: "reverse-i-search", leave: "\x07" },
    { name: "Ctrl-V", line: "fx abc", key: "\x16", leave: "x" },
  ]) {
    test(
      `a late cursor question during ${reader.name} writes nothing to the terminal, and later questions still get a position`,
      async () => {
        const z = await start({ cwd: reader.cwd, inputrc: reader.inputrc, history: ["fx needle-42"] });
        try {
          let mark = z.mark();
          z.type(reader.line);
          await z.edit(mark, reader.line);
          mark = z.mark();
          z.type(reader.key);
          if (reader.shows) await z.until(reader.shows, () => z.out().slice(mark.out).includes(reader.shows));
          await z.got(mark, "N");
          mark = z.mark();
          z.ask(7);
          await z.until("C 7", () => z.since(mark).some((line) => line.startsWith("C\x1f7")));
          expect({ answers: z.since(mark).filter((line) => line[0] === "C"), queries: z.queries(mark), bells: z.bells(mark) }).toEqual({ answers: ["C\x1f7"], queries: 0, bells: 0 });
          z.type(reader.leave);
          mark = z.mark();
          z.type("z");
          await z.until("E after the reader", () => z.edits(mark).length > 0);
          z.ask(8);
          expect(await z.until("C 8", () => z.since(mark).find((line) => line.startsWith("C\x1f8")))).toStartWith("C\x1f8\x1f5\x1f12\x1f");
        } finally {
          await z.close();
        }
      },
      30000,
    );
  }

  test(
    "Ctrl-X Ctrl-E closes the popup before the editor opens, and Up afterwards recalls history",
    async () => {
      const z = await start();
      try {
        let mark = z.mark();
        z.type("fx one");
        await z.edit(mark, "fx one");
        z.show();
        await z.settle("1 [fx one] 6");
        mark = z.mark();
        z.type("\x18\x05");
        await z.until("editor", () => z.lines().includes("EDIT"));
        await z.got(mark, "X", 3000);
        z.release();
        await z.until("edited command", () => z.ran().includes("edited"));
        z.type(`${ESC}[A`);
        expect(await z.state()).toBe("0 [fx edited] 9");
        expect(z.moves(mark)).toEqual([]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "Ctrl-O closes the popup while its command runs and still runs it, also after PS0 was set again",
    async () => {
      const z = await start();
      try {
        let mark = z.mark();
        z.type("PS0=\r");
        await z.got(mark, "L");
        mark = z.mark();
        z.type("slow 1");
        await z.edit(mark, "slow 1");
        z.show();
        await z.settle("1 [slow 1] 6");
        mark = z.mark();
        z.type("\x0f");
        await z.until("command", () => z.lines().includes("STARTED"));
        await z.got(mark, "X", 3000);
        expect(z.since(mark)).not.toContain("L");
        z.release();
        await z.until("end of command", () => z.lines().includes("DONE 1"));
        await z.got(mark, "L");
      } finally {
        await z.close();
      }
    },
    30000,
  );

  for (const run of [
    { name: "Enter", lines: [["fx 1", "\r"]], ran: "1", sent: ["X", "L"] },
    { name: "Enter in vi insert mode", mode: "vi", lines: [["fx 1", "\r"]], ran: "1", sent: ["X", "L"] },
    { name: "Enter in vi command mode", mode: "vi", lines: [["fx 1", `${ESC}\r`]], ran: "1", sent: ["X", "L"] },
    { name: "Ctrl-O", lines: [["fx 1", "\x0f"]], ran: "1", sent: ["X", "L"] },
    { name: "Enter on a continuation line", lines: [["fx 1 \\", "\r"], ["2", "\r"]], ran: "1 2", sent: ["X", "X", "L"] },
    { name: "Ctrl-O on a continuation line", lines: [["fx 1 \\", "\r"], ["2", "\x0f"]], ran: "1 2", sent: ["X", "X", "L"] },
    { name: "Ctrl-X Ctrl-E", lines: [["fx 1", "\x18\x05"]], editor: true, ran: "edited", sent: ["X"] },
  ]) {
    test(
      `${run.name} tells the engine once for each line it ends`,
      async () => {
        const z = await start({ env: { FX_MODE: run.mode ?? "emacs" } });
        try {
          const mark = z.mark();
          for (const [text, end] of run.lines) {
            const typed = z.mark();
            z.type(text!);
            await z.edit(typed, text!);
            z.type(end!);
          }
          if (run.editor) {
            await z.until("editor", () => z.lines().includes("EDIT"));
            z.release();
          }
          await z.until("command", () => z.ran().includes(run.ran));
          const after = z.mark();
          z.type("z");
          await z.until("next edit", () => z.edits(after).length > 0);
          expect(z.since(mark).filter((line) => ["X", "L"].includes(line))).toEqual(run.sent);
        } finally {
          await z.close();
        }
      },
      30000,
    );
  }

  test(
    "with promptvars off, commands print nothing extra, also when it is turned off at the prompt",
    async () => {
      const z = await start({ env: { FX_NOVARS: "1" } });
      try {
        for (const command of ["fx 1", "shopt -s promptvars", "fx 2", "shopt -u promptvars", "fx 3"]) {
          const mark = z.mark();
          z.type(`${command}\r`);
          await z.got(mark, "L");
        }
        expect(z.ran()).toEqual(["1", "2", "3"]);
        expect(z.out()).not.toContain("_figxit");
      } finally {
        await z.close();
      }
    },
    30000,
  );

  for (const mode of ["emacs", "vi"]) {
    test(
      `a non-ASCII character in ${mode} mode sends the line with it`,
      async () => {
        const z = await start({ env: { FX_MODE: mode } });
        try {
          let mark = z.mark();
          z.type("cd ");
          await z.edit(mark, "cd ");
          mark = z.mark();
          let line = "cd ";
          for (const char of ["é", "日", "🎉"]) {
            line += char;
            z.type(char);
            await z.edit(mark, line);
          }
          expect(z.edits(mark)).toEqual(["cd é", "cd é日", "cd é日🎉"]);
        } finally {
          await z.close();
        }
      },
      30000,
    );
  }

  test(
    "a bracketed paste closes the popup and keeps the pasted text, and Up then recalls history",
    async () => {
      const z = await start({ history: ["fx hist"] });
      try {
        let mark = z.mark();
        z.type("cd ");
        await z.edit(mark, "cd ");
        z.show();
        await z.settle("1 [cd ] 3");
        mark = z.mark();
        z.type(`${ESC}[200~zz 'q"é${ESC}[201~`);
        await z.got(mark, "N");
        expect(await z.state()).toBe(`0 [cd zz 'q"é] 10`);
        z.type(`${ESC}[A`);
        expect(await z.state()).toBe("0 [fx hist] 7");
        expect(z.moves(mark)).toEqual([]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "Up after a line change that sent nothing recalls history",
    async () => {
      const z = await start({ history: ["fx hist"] });
      try {
        let mark = z.mark();
        z.type("fx ab");
        await z.edit(mark, "fx ab");
        z.show();
        await z.settle("1 [fx ab] 5");
        mark = z.mark();
        z.type("\x14");
        expect(await z.state()).toBe("1 [fx ba] 5");
        z.type(`${ESC}[A`);
        expect(await z.state()).toBe("0 [fx hist] 7");
        expect(z.moves(mark)).toEqual([]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  for (const [name, key, inputrc] of [
    ["Ctrl-W", "\x17", undefined],
    ["Ctrl-H as backward-kill-word", "\x08", "kills"],
  ] as const) {
    test(
      `${name} twice in emacs mode kills both words as one text, which Ctrl-Y puts back`,
      async () => {
        const z = await start({ inputrc });
        try {
          const mark = z.mark();
          z.type(`fx one two three${key}${key}\x19\r`);
          await z.got(mark, "L");
          expect(z.ran()).toEqual(["one two three"]);
        } finally {
          await z.close();
        }
      },
      30000,
    );
  }

  for (const [name, mode, pop, inputrc] of [
    ["M-y twice after Ctrl-Y in emacs mode", "emacs", `${ESC}y`, undefined],
    ["Ctrl-B as yank-pop twice after Ctrl-Y in vi insert mode", "vi", "\x02", "kills"],
  ] as const) {
    test(
      `${name} goes back through the kills one at a time`,
      async () => {
        const z = await start({ inputrc, env: { FX_MODE: mode } });
        try {
          const mark = z.mark();
          z.type(`fx aa bb cc\x17${ESC}[D${ESC}[C\x17${ESC}[D${ESC}[C\x17\x19${pop}${pop}\r`);
          await z.got(mark, "L");
          expect(z.ran()).toEqual(["cc"]);
        } finally {
          await z.close();
        }
      },
      30000,
    );
  }

  for (const mode of ["emacs", "vi"]) {
    test(
      `Tab and Enter right after Ctrl-W or Ctrl-Y in ${mode} mode never take a row made for the line before`,
      async () => {
        const z = await start({ cwd: "three", env: { FX_MODE: mode } });
        try {
          for (const [line, edit, before, key, after] of [
            ["fx a de", "\x17", "fx a ", "\t", "fx a "],
            ["fx a de", "\x17", "fx a ", "\r", undefined],
            ["fx ", "\x19", "fx de", "\t", "fx delta "],
          ] as const) {
            let mark = z.mark();
            z.type(line);
            await z.edit(mark, line);
            z.offer("ROW");
            await z.settle(`1 [${line}] ${line.length}`);
            mark = z.mark();
            z.type(edit);
            expect(await z.state()).toBe(`1 [${before}] ${before.length}`);
            z.type(key);
            if (after !== undefined) {
              expect(await z.state()).toBe(`0 [${after}] ${after.length}`);
              z.type("\r");
            }
            await z.got(mark, "L");
            expect(z.stale(mark)).toEqual([]);
          }
          expect(z.ran()).toEqual(["a", "a", "delta"]);
        } finally {
          await z.close();
        }
      },
      30000,
    );

    test(
      `Up and Down right after Ctrl-W in ${mode} mode move in history, not in the popup's rows for the line before`,
      async () => {
        const z = await start({ history: ["fx hist"], env: { FX_MODE: mode } });
        try {
          for (const [key, after] of [
            [`${ESC}[A`, "fx hist"],
            [`${ESC}[B`, "fx a "],
          ] as const) {
            let mark = z.mark();
            z.type("fx a de");
            await z.edit(mark, "fx a de");
            z.offer("ROW");
            await z.settle("1 [fx a de] 7");
            mark = z.mark();
            z.type("\x17");
            expect(await z.state()).toBe("1 [fx a ] 5");
            z.type(key);
            expect(await z.state()).toBe(`0 [${after}] ${after.length}`);
            z.type("\r");
            await z.got(mark, "L");
            expect(z.stale(mark)).toEqual([]);
          }
          expect(z.ran()).toEqual(["hist", "a"]);
        } finally {
          await z.close();
        }
      },
      30000,
    );
  }

  test(
    "after Ctrl-U, the same line typed again in one burst is sent again",
    async () => {
      const z = await start();
      try {
        let mark = z.mark();
        z.type("fx ab");
        await z.edit(mark, "fx ab");
        z.show();
        await z.settle("1 [fx ab] 5");
        z.type("\x15");
        expect(await z.state()).toBe("1 [] 0");
        mark = z.mark();
        z.type("fx ab");
        await z.edit(mark, "fx ab");
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "Down and Enter typed in one burst insert the popup's row",
    async () => {
      const z = await start();
      try {
        let mark = z.mark();
        z.type("fx a de");
        await z.edit(mark, "fx a de");
        z.offer("ROW");
        await z.settle("1 [fx a de] 7");
        mark = z.mark();
        z.type(`${ESC}[B\r`);
        expect(await z.state()).toBe("1 [fx a deROW] 10");
        expect(z.since(mark).filter((line) => line[0] !== "E")).toEqual(["K\x1fdown", "R\x1f1\x1f1"]);
        expect(z.ran()).toEqual([]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "Up typed twice in one burst moves twice in the popup",
    async () => {
      const z = await start({ history: ["fx hist"] });
      try {
        let mark = z.mark();
        z.type("fx a de");
        await z.edit(mark, "fx a de");
        z.show();
        await z.settle("1 [fx a de] 7");
        mark = z.mark();
        z.type(`${ESC}[A${ESC}[A`);
        expect(await z.state()).toBe("1 [fx a de] 7");
        await z.until("two moves", () => z.since(mark).length >= 2);
        expect(z.since(mark)).toEqual(["K\x1fup", "K\x1fup"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  for (const mode of ["emacs", "vi"]) {
    test(
      `a second Tab in ${mode} mode lists the completions`,
      async () => {
        const z = await start({ env: { FX_MODE: mode } });
        try {
          let mark = z.mark();
          z.type("fx three/");
          await z.edit(mark, "fx three/");
          mark = z.mark();
          z.type("\t");
          await z.got(mark, "N");
          z.type("\t");
          await z.until("list", () => /alpha\s+beta\s+delta/.test(z.out().slice(mark.out)));
        } finally {
          await z.close();
        }
      },
      30000,
    );

    test(
      `with menu-complete on Tab in ${mode} mode, each Tab moves to the next completion`,
      async () => {
        const z = await start({ inputrc: "menu", env: { FX_MODE: mode } });
        try {
          const mark = z.mark();
          z.type("fx three/");
          await z.edit(mark, "fx three/");
          z.type("\t\t\t");
          expect(await z.state()).toBe("0 [fx three/delta ] 15");
        } finally {
          await z.close();
        }
      },
      30000,
    );
  }

  test(
    "Ctrl-N and Ctrl-P in vi insert mode move through the completions",
    async () => {
      const z = await start({ env: { FX_MODE: "vi" } });
      try {
        const mark = z.mark();
        z.type("fx three/");
        await z.edit(mark, "fx three/");
        z.type("\x0e\x0e\x0e\x10");
        expect(await z.state()).toBe("0 [fx three/beta ] 14");
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "with menu-complete on Tab in vi mode, Ctrl-N after Tab moves to the next completion",
    async () => {
      const z = await start({ inputrc: "menu", env: { FX_MODE: "vi" } });
      try {
        const mark = z.mark();
        z.type("fx three/");
        await z.edit(mark, "fx three/");
        z.type("\t\x0e");
        expect(await z.state()).toBe("0 [fx three/beta ] 14");
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "Ctrl-N in vi insert mode closes the popup, also after the next key",
    async () => {
      const z = await start({ env: { FX_MODE: "vi" } });
      try {
        let mark = z.mark();
        z.type("fx three/");
        await z.edit(mark, "fx three/");
        z.show();
        await z.settle("1 [fx three/] 9");
        mark = z.mark();
        z.type("\x0e");
        await z.got(mark, "N");
        expect(await z.state()).toBe("0 [fx three/alpha ] 15");
        mark = z.mark();
        z.type("b");
        await z.edit(mark, "fx three/alpha b");
        z.show();
        await z.settle("1 [fx three/alpha b] 16");
        mark = z.mark();
        z.type("\x0e");
        await z.got(mark, "N");
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "after a Tab that the popup did not take, a paste keeps its Tab, and after a search and the next key Tab goes to the popup again",
    async () => {
      const z = await start();
      try {
        let mark = z.mark();
        z.type("fx three/");
        await z.edit(mark, "fx three/");
        mark = z.mark();
        z.type("\t");
        await z.got(mark, "N");
        z.type(`${ESC}[200~a\tb${ESC}[201~`);
        expect(await z.state()).toBe("0 [fx three/a\tb] 12");
        mark = z.mark();
        z.type("\x12zzz\x07\x05");
        await z.edit(mark, "fx three/a\tb");
        z.show();
        await z.settle("1 [fx three/a\tb] 12");
        mark = z.mark();
        z.type("\t");
        await z.got(mark, "A\x1f1");
      } finally {
        await z.close();
      }
    },
    30000,
  );

  for (const [name, mode, enter] of [
    ["emacs mode", "emacs", "\r"],
    ["vi insert mode", "vi", "\r"],
    ["vi command mode", "vi", `${ESC}\r`],
  ]) {
    test(
      `$_ holds the last argument of the previous command, with Enter in ${name}`,
      async () => {
        const z = await start({ env: { FX_MODE: mode! } });
        try {
          for (const line of ["fx foo bar", 'fx "$_"']) {
            const mark = z.mark();
            z.type(`${line}${enter}`);
            await z.got(mark, "L");
          }
          expect(z.ran()).toEqual(["foo bar", "bar"]);
        } finally {
          await z.close();
        }
      },
      30000,
    );
  }

  test(
    "$_ holds the last argument of the previous command after Ctrl-N in vi insert mode",
    async () => {
      const z = await start({ env: { FX_MODE: "vi" } });
      try {
        for (const line of ["fx foo bar", 'fx "$_" three/\x0e']) {
          const mark = z.mark();
          z.type(`${line}\r`);
          await z.got(mark, "L");
        }
        expect(z.ran()).toEqual(["foo bar", "bar three/alpha"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "$_ holds the last argument of the previous command after an Esc right before a terminal reply",
    async () => {
      const z = await start({ env: { FX_MODE: "emacs" } });
      try {
        let mark = z.mark();
        z.type("fx foo bar\r");
        await z.got(mark, "L");
        mark = z.mark();
        z.type(`fx "$_"${ESC}${ESC}[?62;22c`);
        await z.edit(mark, 'fx "$_"');
        z.type("\r");
        await z.got(mark, "L");
        expect(z.ran()).toEqual(["foo bar", "bar"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  for (const mode of ["emacs", "vi"]) {
    test(
      `$_ holds the last argument of the previous command after focus reports in ${mode} mode`,
      async () => {
        const z = await start({ env: { FX_MODE: mode } });
        try {
          for (const line of ["fx foo bar", `fx "$_"${ESC}[O${ESC}[I`]) {
            const mark = z.mark();
            z.type(`${line}\r`);
            await z.got(mark, "L");
          }
          expect(z.ran()).toEqual(["foo bar", "bar"]);
        } finally {
          await z.close();
        }
      },
      30000,
    );
  }

  for (const mode of ["emacs", "vi"]) {
    test(
      `user bind -x commands on Tab, Up and Ctrl-J in ${mode} mode get their arguments unchanged`,
      async () => {
        const z = await start({ env: { FX_MODE: mode, FX_RC: join(dir, "bindx") } });
        const commands = () => z.lines().filter((line) => line.startsWith("VT "));
        try {
          z.type("\t");
          await z.until("Tab command", () => commands().length === 1);
          z.type(`${ESC}[A`);
          await z.until("Up command", () => commands().length === 2);
          z.type("\n");
          await z.until("Ctrl-J command", () => commands().length === 3);
          expect(commands()).toEqual([`VT <tab> <it's> <a\\b> <x"y>`, "VT <up> <a\\b> <sq x>", `VT <ctrlj> <x"y>`]);
          expect(z.out()).not.toContain("unexpected EOF");
        } finally {
          await z.close();
        }
      },
      30000,
    );

    test(
      `an Up macro that runs another tool's bind -x command moves in the popup in ${mode} mode, and runs the tool when the popup is closed`,
      async () => {
        const z = await start({ env: { FX_MODE: mode, FX_RC: join(dir, "atuin") } });
        const runs = () => z.lines().filter((line) => line === "VT <atuin>").length;
        try {
          z.type(`${ESC}[A`);
          await z.until("tool", () => runs() === 1);
          let mark = z.mark();
          z.type("zz");
          await z.edit(mark, "zz");
          z.show();
          await z.settle("1 [zz] 2");
          mark = z.mark();
          z.type(`${ESC}[A`);
          await z.got(mark, "K\x1fup");
          expect(runs()).toBe(1);
        } finally {
          await z.close();
        }
      },
      30000,
    );
  }
});

describe("Tab and Enter", () => {
  const SEP = "\x1f";
  const dir = join(work, "keys");
  const zdot = join(dir, "zdot");
  const stub = join(dir, "bridge.bash");
  mkdirSync(zdot, { recursive: true });
  writeFileSync(join(dir, "bun-file"), "");
  writeFileSync(
    join(zdot, ".zshrc"),
    [
      "PS1='> '",
      'mk() { print -r -- "RAN mk $*" >> $FX_OUT }',
      `source ${root}/shell/zsh/figxit.zsh`,
      "_figxit_shaded=1",
      "functions[_fx_apply]=$functions[_figxit_apply]",
      '_figxit_apply() { _fx_apply "$@"; print -r -- "FLAG $_figxit_visible" >> $FX_OUT }',
      '_fx_line() { print -r -- "LINE [$BUFFER]" >> $FX_OUT }',
      "zle -N _fx_line",
      "bindkey '^[[24~' _fx_line",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(dir, "rc.bash"),
    [
      "PS1='> '",
      "unset HISTFILE",
      'mk() { echo "RAN mk $*" >> "$FX_OUT"; }',
      `source ${root}/shell/bash/figxit.bash`,
      "_figxit_shaded=1",
      '_fx_line() { echo "LINE [$READLINE_LINE]" >> "$FX_OUT"; }',
      "bind -x '\"\\e[24~\": _fx_line'",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(dir, "rc.fish"),
    [
      "set -g fish_greeting",
      "set -g fish_autosuggestion_enabled 0",
      "function fish_prompt; echo -n '> '; end",
      'function mk; echo "RAN mk $argv" >> $FX_OUT; end',
      `source ${root}/shell/fish/figxit.fish`,
      'function _fx_line; echo "LINE ["(commandline)"]" >> $FX_OUT; end',
      "bind f12 _fx_line",
      "",
    ].join("\n"),
  );
  writeFileSync(
    stub,
    [
      "while IFS= read -r line; do",
      "  case $line in",
      "    E$'\\x1f'*) [[ -n $FX_HIDDEN ]] || printf 'S\\x1f1\\n' ;;",
      "    A$'\\x1f'* | R$'\\x1f'*) printf '%s\\n' \"$line\" >> \"$FX_LOG\"; printf 'A\\x1f%s%s\\n' \"${line##*$'\\x1f'}\" \"${FX_REPLY#A}\"; continue ;;",
      "    X) printf 'Z\\x1f0\\n' ;;",
      "  esac",
      '  printf \'%s\\n\' "$line" >> "$FX_LOG"',
      "done",
      "",
    ].join("\n"),
  );
  let runs = 0;

  async function press(shell: "zsh" | "bash" | "fish", keys: string, reply: string, visible: boolean) {
    const out = join(dir, `out-${++runs}`);
    const log = join(dir, `log-${runs}`);
    const sock = join(dir, `${runs}.sock`);
    writeFileSync(out, "");
    writeFileSync(log, "");
    let received = "";
    let edited = "";
    let flags = 0;
    const server =
      shell === "bash"
        ? null
        : Bun.listen({
            unix: sock,
            socket: {
              data(socket, chunk) {
                const from = received.split("\n").length - 1;
                received += Buffer.from(chunk).toString("latin1");
                for (const line of received.split("\n").slice(from, -1)) {
                  if (line.startsWith(`E${SEP}`)) edited = line.split(SEP)[3] ?? "";
                  if (line.startsWith(`E${SEP}`) && visible) {
                    socket.write(`S${SEP}1\n`);
                    flags++;
                  }
                  const f = line.split(SEP);
                  if (f[0] === "A" || f[0] === "R") socket.write(`A${SEP}${f.at(-1)}${(edited === "mk bu" ? reply : `A${SEP}-1${SEP}`).slice(1)}\n`);
                }
              },
            },
          });
    let screen = "";
    const terminal: Bun.TerminalOptions = {
      cols: 120,
      rows: 35,
      data: (term, data) => {
        const text = Buffer.from(data).toString("latin1");
        screen += text;
        if (text.includes(`${ESC}[0c`)) term.write(`${ESC}[?62;22c`);
      },
    };
    const env = { HOME: dir, TERM: "xterm", LANG: "en_US.UTF-8", FIGXIT_UI: "popup", FIGXIT_BASE_URL: "http://127.0.0.1:9", FIGXIT_EARLIER_APP: "/nonexistent", ...SOME_DISPLAY, FIGXIT_SOCK: sock, FX_OUT: out };
    const proc =
      shell === "zsh"
        ? Bun.spawn(["zsh", "-d", "-i"], { cwd: dir, env: { ...env, PATH: process.env.PATH, ZDOTDIR: zdot }, terminal })
        : shell === "fish"
          ? Bun.spawn([fish!, "--no-config", "-C", `source ${join(dir, "rc.fish")}`, "-i"], {
              cwd: dir,
              env: { ...env, PATH: "/usr/bin:/bin", TMUX: "/tmp/none,1,0", TMUX_PANE: "%1", FIGXIT_BRIDGE: `${process.execPath} run ${root}/engine/src/main.ts bridge` },
              terminal,
            })
          : Bun.spawn([bash!, "--noprofile", "--rcfile", join(dir, "rc.bash"), "-i"], {
              cwd: dir,
              env: { ...env, PATH: "/usr/bin:/bin", INPUTRC: "/dev/null", FIGXIT_BRIDGE: `${bash} ${stub}`, FX_LOG: log, FX_REPLY: reply, FX_HIDDEN: visible ? "" : "1" },
              terminal,
            });
    const sent = () => (server ? received : readFileSync(log, "utf8")).split("\n").slice(0, -1);
    const logged = () => readFileSync(out, "utf8").split("\n").filter(Boolean);
    const state = () => {
      try {
        return readFileSync(join(dir, `shell-${proc.pid}`, "state"), "utf8");
      } catch {
        return "";
      }
    };
    const until = async (what: string, ok: () => boolean) => {
      for (const stop = performance.now() + 10000 * SCALE; !ok(); await Bun.sleep(10)) {
        if (performance.now() > stop) throw new Error(`no ${what}: ${JSON.stringify(sent())} ${JSON.stringify(logged())} ${JSON.stringify(screen.slice(-300))}`);
      }
    };
    try {
      await until("prompt", () => sent().some((line) => line === "L" || line.startsWith(`L${SEP}`)));
      proc.terminal!.write("mk bu");
      await until("E for mk bu", () => sent().some((line) => line.split(SEP)[3] === "mk bu"));
      if (shell === "fish") await until("popup state", () => flags === 0 || state() === "1\n");
      else await until("S lines read", () => logged().filter((line) => line.startsWith("FLAG ")).length >= flags);
      const mark = sent().length;
      proc.terminal!.write(`${keys}${ESC}[24~`);
      await until("line", () => logged().some((line) => line.startsWith("LINE ")));
      return {
        requests: sent()
          .slice(mark)
          .filter((line) => line.startsWith(`A${SEP}`) || line.startsWith(`R${SEP}`))
          .map((line) => line.replaceAll(SEP, "|")),
        line: logged().find((line) => line.startsWith("LINE "))!.slice(6, -1),
        ran: logged().filter((line) => line.startsWith("RAN ")).map((line) => line.slice(4)),
      };
    } finally {
      proc.kill(9);
      await proc.exited;
      proc.terminal!.close();
      server?.stop(true);
    }
  }

  type Case = [string, string, string, boolean, { requests: string[]; line: string; ran: string[] }];
  const cases: Case[] = [
    ["Tab inserts the row the engine sends", "\t", `A${SEP}2${SEP}build `, true, { requests: ["A|1"], line: "mk build ", ran: [] }],
    ["Enter inserts the row and runs the line when the engine sends the run flag", "\r", `A${SEP}2${SEP}build ${SEP}1`, true, { requests: ["R|1|1"], line: "", ran: ["mk build"] }],
    ["Enter inserts the row and keeps the line without the run flag", "\r", `A${SEP}2${SEP}build `, true, { requests: ["R|1|1"], line: "mk build ", ran: [] }],
    ["Tab falls back to the shell's completion when the engine refuses", "\t", `A${SEP}-1${SEP}`, true, { requests: ["A|1"], line: "mk bun-file ", ran: [] }],
    ["Enter runs the line as typed when the engine refuses", "\r", `A${SEP}-1${SEP}`, true, { requests: ["R|1|1"], line: "", ran: ["mk bu"] }],
    ["Tab falls back to the shell's completion without asking while the popup is hidden", "\t", `A${SEP}2${SEP}build `, false, { requests: [], line: "mk bun-file ", ran: [] }],
  ];
  const typedAhead: Case = ["a key typed right before Tab makes Tab fall back without asking", "x\t", `A${SEP}2${SEP}build `, true, { requests: [], line: "mk bux", ran: [] }];

  for (const [name, keys, reply, visible, outcome] of [...cases, typedAhead]) {
    test(`zsh: ${name}`, async () => {
      expect(await press("zsh", keys, reply, visible)).toEqual(outcome);
    }, 30000);

    test.skipIf(!bash)(`bash: ${name}`, async () => {
      expect(await press("bash", keys, reply, visible)).toEqual(outcome);
    }, 30000);
  }

  for (const [name, keys, reply, visible, outcome] of cases) {
    test.skipIf(!fish)(`fish: ${name}`, async () => {
      expect(await press("fish", keys, reply, visible)).toEqual(outcome);
    }, 30000);
  }

  test.skipIf(!fish)("fish: a key typed right before Tab reaches the engine before Tab, and the engine refuses that Tab", async () => {
    expect(await press("fish", "x\t", `A${SEP}2${SEP}build `, true)).toEqual({ requests: ["A|1"], line: "mk bux", ran: [] });
  }, 30000);
});

describe.skipIf(!fish)("fish cursor query", () => {
  const SEP = "\x1f";
  const dir = join(work, "fish-query");
  const files = join(dir, "files");
  const rc = join(dir, "rc.fish");
  mkdirSync(files, { recursive: true });
  writeFileSync(join(files, "a.txt"), "");
  writeFileSync(
    rc,
    [
      "function fish_prompt; echo -n '> '; end",
      "set -g fish_autosuggestion_enabled 0",
      `source ${root}/shell/fish/figxit.fish`,
      "function _figxit_bind; end",
      "set -g _figxit_orig_tab complete",
      "set -g _figxit_orig_enter execute",
      "if not set -q FIGXIT_BRIDGE",
      "set -g _figxit_pid $fish_pid",
      "set -g _figxit_dir $FX_DIR",
      "function _figxit_send",
      "    test -e $FX_DIR/gone; and return 1",
      "    set -l f (string split -- $_figxit_sep $argv[1])",
      "    switch $f[1]",
      "        case E",
      '            echo "E $f[2] $f[4]" >>$FX_OUT',
      "        case d",
      "            echo $f[1] >>$FX_OUT",
      "        case p",
      "            echo p >>$FX_OUT",
      "            echo $f[6] >$FX_DIR/cursor",
      "            functions -q _figxit_interrupt; or echo p >>$FX_DIR/unguarded",
      "            test -e $FX_DIR/mute; and return 0",
      "            set -l next (command cat $FX_DIR/next)",
      "            printf '%s\\n' $next[2..] >$FX_DIR/next",
      '            echo "$f[2]$_figxit_sep$next[1]" >$_figxit_dir/reply',
      "        case a",
      "            echo a >>$FX_OUT",
      "            echo $f[2]$_figxit_sep(command cat $FX_DIR/answer) >$_figxit_dir/reply",
      "    end",
      "end",
      "end",
      "function _fx_in --on-event fish_focus_in; echo 'focus in' >>$FX_OUT; end",
      "function _fx_out --on-event fish_focus_out; echo 'focus out' >>$FX_OUT; end",
      'function _fx_ran --on-event fish_preexec; echo "RAN "(string replace -a \\n "|" -- $argv[1]) >>$FX_OUT; end',
      "function _fx_line",
      "    commandline >$FX_DIR/line",
      "    echo LINE (commandline -C) >>$FX_OUT",
      "end",
      "bind '' self-insert _figxit_hook",
      "bind space self-insert expand-abbr _figxit_hook",
      "bind \\; self-insert expand-abbr _figxit_hook",
      "abbr -a gco git checkout",
      "function _fx_spin; echo SPIN >>$FX_OUT; while true; end; end",
      "bind f11 _fx_spin",
      "bind f12 _fx_line",
      "echo READY >>$FX_OUT",
      "",
    ].join("\n"),
  );

  async function start(options: { bridge?: boolean } = {}) {
    const home = mkdtempSync(join(dir, "s-"));
    const out = join(home, "out");
    writeFileSync(out, "");
    writeFileSync(join(home, "next"), "");
    writeFileSync(join(home, "state"), "0\n");
    const env: Record<string, string> = { PATH: "/usr/bin:/bin", HOME: home, XDG_CONFIG_HOME: home, XDG_DATA_HOME: home, TERM: "xterm", LANG: "en_US.UTF-8", FX_DIR: home, FX_OUT: out };
    if (options.bridge) {
      writeFileSync(join(home, "stopped"), "");
      env.FIGXIT_UI = "popup";
    env.FIGXIT_BASE_URL = "http://127.0.0.1:9";
    env.FIGXIT_EARLIER_APP = "/nonexistent";
    Object.assign(env, SOME_DISPLAY);
      env.FIGXIT_SOCK = join(home, "e.sock");
      env.FIGXIT_HELPER_SOCK = join(home, "h.sock");
      env.FIGXIT_BRIDGE = `${process.execPath} ${root}/engine/src/main.ts bridge`;
    }
    const answers: Record<string, string> = { "5n": `${ESC}[0n`, "14t": `${ESC}[4;480;800t`, "16t": `${ESC}[6;20;10t`, "6n": `${ESC}[3;5R` };
    let screen = "";
    let asked = 0;
    let paste = "";
    let interrupt = false;
    let play: ((write: (text: string) => void, bracketed: () => boolean) => Promise<void>) | null = null;
    let playing = Promise.resolve();
    let hold = false;
    let held = -1;
    const bracketed = (end: number) => screen.lastIndexOf(`${ESC}[?2004h`, end) > screen.lastIndexOf(`${ESC}[?2004l`, end);
    const proc = Bun.spawn([fish!, "--no-config", "-i", "-C", `source ${rc}`], {
      cwd: files,
      env,
      terminal: {
        cols: 120,
        rows: 35,
        data: (terminal, data) => {
          const text = Buffer.from(data).toString("latin1");
          screen += text;
          if (!options.bridge) {
            if (/\x1b\[0?c/.test(text)) terminal.write(`${ESC}[?62c`);
            return;
          }
          for (let found: RegExpExecArray | null; (found = /\x1b\[(0?c|5n|14t|16t|6n)/.exec(screen.slice(asked))); ) {
            asked += found.index + found[0].length;
            if (play && found[1] === "5n") continue;
            if (play && found[1] === "6n") {
              playing = play((text) => void terminal.write(text), () => bracketed(screen.length));
              play = null;
              continue;
            }
            if (hold && /c$/.test(found[1]!)) {
              hold = false;
              setTimeout(() => {
                held = screen.length;
                terminal.write(`${ESC}[?62c`);
              }, 300);
              continue;
            }
            if (found[1] === "6n" && paste) {
              terminal.write(bracketed(asked) ? `${ESC}[200~${paste}${ESC}[201~` : paste);
              paste = "";
            }
            if (found[1] === "6n" && interrupt) {
              interrupt = false;
              terminal.write("\x03");
              continue;
            }
            terminal.write(answers[found[1]!] ?? `${ESC}[?62c`);
          }
        },
      },
    });
    const lines = () => readFileSync(out, "utf8").split("\n").filter(Boolean);
    const until = async (what: string, ok: () => boolean, ms = 10000) => {
      for (const stop = performance.now() + ms; !ok(); await Bun.sleep(10)) {
        if (performance.now() > stop) throw new Error(`no ${what}: ${JSON.stringify(lines())} ${JSON.stringify(screen.slice(-300))}`);
      }
    };
    const f = {
      until,
      type: (keys: string) => proc.terminal!.write(keys),
      replies: (...replies: string[][]) => writeFileSync(join(home, "next"), replies.map((reply) => `${reply.join(SEP)}\n`).join("")),
      mute: () => writeFileSync(join(home, "mute"), ""),
      gone: (gone: boolean) => (gone ? writeFileSync(join(home, "gone"), "") : rmSync(join(home, "gone"))),
      paste: (text: string) => void (paste = text),
      pasteNow: (text: string) => void proc.terminal!.write(bracketed(screen.length) ? `${ESC}[200~${text}${ESC}[201~` : text),
      interrupt: () => void (interrupt = true),
      play: (run: typeof play) => void (play = run),
      async played() {
        await until("the lookup", () => play === null);
        await playing;
      },
      hold: () => void (hold = true),
      held: () => held,
      cursor: () => readFileSync(join(home, "cursor"), "utf8").trim(),
      guarded: () => !existsSync(join(home, "unguarded")),
      reply: () => readFileSync(join(home, `shell-${proc.pid}`, "reply"), "utf8"),
      folder: () => join(home, `shell-${proc.pid}`),
      hangup: () => proc.terminal!.close(),
      async drain() {
        const mark = `${ESC}]2;drained ${screen.length}${ESC}\\`;
        appendFileSync(`/dev/${Bun.spawnSync(["ps", "-o", "tty=", "-p", String(proc.pid)]).stdout.toString().trim()}`, mark);
        await until("drain", () => screen.includes(mark));
      },
      async kill() {
        const pids = Bun.spawnSync(["pgrep", "-f", `bridge --dir ${home}/shell-`]).stdout.toString().split("\n").filter(Boolean);
        for (const pid of pids) process.kill(Number(pid), "SIGKILL");
        await until("bridge exit", () => pids.every((pid) => /^(Z|$)/.test(Bun.spawnSync(["ps", "-o", "stat=", "-p", pid]).stdout.toString().trim())));
      },
      modes: (from = 0) => [...screen.slice(from).matchAll(/\x1b\[\?2004([hl])/g)].map(([, mode]) => mode),
      show(answer: string) {
        writeFileSync(join(home, "answer"), answer);
        writeFileSync(join(home, "state"), "1\n");
      },
      sent: () => lines().filter((line) => line !== "READY" && !line.startsWith("LINE ")),
      screen: () => screen,
      async line() {
        const count = lines().length;
        const found = () => lines().slice(count).find((line) => line.startsWith("LINE "));
        f.type(`${ESC}[24~`);
        await until("line", () => found() !== undefined);
        return { line: readFileSync(join(home, "line"), "utf8").slice(0, -1), cursor: Number(found()!.slice(5)) };
      },
      async close() {
        proc.kill(9);
        await proc.exited;
        proc.terminal!.close();
      },
    };
    await until("prompt", () => lines().includes("READY") && screen.includes("> ") && (!options.bridge || existsSync(join(home, `shell-${proc.pid}`, "state"))));
    return f;
  }

  test(
    "arrows and letters typed during the query land where they were typed, and the engine gets the line once",
    async () => {
      const f = await start();
      try {
        f.replies(["", "left", "y", "right", "z", ""]);
        f.type("x");
        expect(await f.line()).toEqual({ line: "yxz", cursor: 3 });
        expect(f.sent()).toEqual(["p", "E 3 yxz"]);
      } finally {
        await f.close();
      }
    },
    30000,
  );

  test(
    "Backspace typed during the query removes the letter before fish sends the line",
    async () => {
      const f = await start();
      try {
        f.type("ls de");
        await f.line();
        const before = f.sent().length;
        f.replies(["", "backspace"]);
        f.type("p");
        expect(await f.line()).toEqual({ line: "ls de", cursor: 5 });
        expect(f.sent().slice(before)).toEqual(["p"]);
      } finally {
        await f.close();
      }
    },
    30000,
  );

  test(
    "Tab typed during the query completes the word, and the letter after it follows",
    async () => {
      const f = await start();
      try {
        f.type("cat a");
        await f.line();
        const before = f.sent().length;
        f.replies(["", "tab", "x", ""]);
        f.type(".");
        expect(await f.line()).toEqual({ line: "cat a.txt x", cursor: 11 });
        expect(f.sent().slice(before)).toEqual(["p", "E 6 cat a.", "E 11 cat a.txt x"]);
      } finally {
        await f.close();
      }
    },
    30000,
  );

  test(
    "Tab typed during the query accepts the row, and a letter typed before the next query comes before one typed during it",
    async () => {
      const f = await start();
      try {
        f.type("make de");
        await f.line();
        const before = f.sent().length;
        f.show(`3${SEP}deploy `);
        f.replies(["", "tab", "x", ""], ["y", ""]);
        f.type("p");
        expect(await f.line()).toEqual({ line: "make deploy xy", cursor: 14 });
        expect(f.sent().slice(before)).toEqual(["p", "E 8 make dep", "a", "p", "E 14 make deploy xy"]);
      } finally {
        await f.close();
      }
    },
    30000,
  );

  test(
    "a space or semicolon typed during the query expands an abbreviation, as it does when typed after it",
    async () => {
      const f = await start();
      try {
        f.type("gco x;gc");
        expect(await f.line()).toEqual({ line: "git checkout x;gc", cursor: 17 });
        f.replies([";gco y", ""]);
        f.type("o");
        expect(await f.line()).toEqual({ line: "git checkout x;git checkout;git checkout y", cursor: 42 });
        expect(f.cursor()).toBe("18");
      } finally {
        await f.close();
      }
    },
    30000,
  );

  test(
    "a focus change during the query reaches fish after the engine has the line",
    async () => {
      const f = await start();
      try {
        f.replies(["", "focus-in", "y", "focus-out"]);
        f.type("x");
        expect(await f.line()).toEqual({ line: "xy", cursor: 2 });
        expect(f.sent()).toEqual(["p", "E 1 x", "focus in", "E 2 xy", "focus out"]);
      } finally {
        await f.close();
      }
    },
    30000,
  );

  test(
    "Enter typed during the query runs the line typed before it, without the keys after it",
    async () => {
      const f = await start();
      try {
        f.type("echo on");
        await f.line();
        f.replies(["", "enter", "echo two", "enter"]);
        f.type("e");
        await f.until("command", () => f.sent().some((line) => line.startsWith("RAN ")));
        expect(await f.line()).toEqual({ line: "", cursor: 0 });
        expect(f.sent().filter((line) => line.startsWith("RAN "))).toEqual(["RAN echo one"]);
      } finally {
        await f.close();
      }
    },
    30000,
  );

  test(
    "a paste during the query goes in as text, and its lines do not run",
    async () => {
      const f = await start();
      try {
        f.replies(["", "paste", "cho one\recho two\r", ""]);
        f.type("e");
        expect(await f.line()).toEqual({ line: "echo one\necho two\n", cursor: 18 });
        expect(f.sent().filter((line) => line.startsWith("RAN "))).toEqual([]);
      } finally {
        await f.close();
      }
    },
    30000,
  );

  test(
    "a paste during the query and then Enter run the line once",
    async () => {
      const f = await start();
      try {
        f.replies(["", "paste", "cho one\recho two", "", "", "enter"]);
        f.type("e");
        await f.until("command", () => f.sent().some((line) => line.startsWith("RAN ")));
        expect(await f.line()).toEqual({ line: "", cursor: 0 });
        expect(f.sent().filter((line) => line.startsWith("RAN "))).toEqual(["RAN echo one|echo two"]);
      } finally {
        await f.close();
      }
    },
    30000,
  );

  test(
    "a paste during the lookup goes in as one paste and runs nothing, and bracketed paste stays on after the key",
    async () => {
      const f = await start({ bridge: true });
      try {
        const from = f.screen().length;
        f.paste("cho one\recho two\r");
        f.type("e");
        await f.until("bracketed paste back on", () => f.modes(from).length >= 3);
        expect(f.modes(from)).toEqual(["l", "h", "h"]);
        expect(await f.line()).toEqual({ line: "echo one\necho two\n", cursor: 18 });
        expect(f.sent()).toEqual([]);
      } finally {
        await f.close();
      }
    },
    30000,
  );

  test(
    "Ctrl-C during the lookup leaves bracketed paste on, so a paste after it goes in as one paste and runs nothing",
    async () => {
      const f = await start({ bridge: true });
      try {
        f.type("a");
        expect(await f.line()).toEqual({ line: "a", cursor: 1 });
        const from = f.screen().length;
        const reply = f.reply();
        f.interrupt();
        f.type("b");
        await f.until("the end of the lookup", () => f.reply() !== reply);
        await f.drain();
        expect(f.modes(from).at(-1)).toBe("h");
        f.pasteNow("echo pasted\recho two\r");
        expect(await f.line()).toEqual({ line: "abecho pasted\necho two\n", cursor: 23 });
        expect(f.sent()).toEqual([]);
      } finally {
        await f.close();
      }
    },
    30000,
  );

  test(
    "Ctrl-C during the lookup makes fish wait for the bridge, so a reply that comes after it and a paste after that go in whole, and Ctrl-C still stops fish script later",
    async () => {
      const f = await start({ bridge: true });
      try {
        f.type("a");
        expect(await f.line()).toEqual({ line: "a", cursor: 1 });
        f.play(async (write, bracketed) => {
          write(`\x03${ESC}`);
          await Bun.sleep(30);
          write(`[0n${ESC}[3;`);
          await Bun.sleep(2);
          write("5R");
          await Bun.sleep(15);
          write(bracketed() ? `${ESC}[200~echo one\recho two\r${ESC}[201~` : "echo one\recho two\r");
        });
        f.type("b");
        await f.played();
        expect(await f.line()).toEqual({ line: "abecho one\necho two\n", cursor: 20 });
        expect(f.sent()).toEqual([]);
        f.type(`${ESC}[23~`);
        await f.until("the loop", () => f.sent().includes("SPIN"));
        f.type("\x03");
        expect(await f.line()).toEqual({ line: "abecho one\necho two\n", cursor: 20 });
      } finally {
        await f.close();
      }
    },
    30000,
  );

  test(
    "a paste during the lookup that lasts longer than fish would wait goes in as one paste and runs nothing",
    async () => {
      const f = await start({ bridge: true });
      try {
        const lines = Array.from({ length: 30 }, (_, at) => `echo ${at}`);
        f.play(async (write) => {
          write(`${ESC}[0n${ESC}[200~`);
          for (const text of lines) {
            write(`${text}\r`);
            await Bun.sleep(100);
          }
          write(`${ESC}[201~${ESC}[3;5R`);
        });
        const reply = f.reply();
        f.type("x");
        await f.played();
        await f.until("the end of the lookup", () => /^\d/.test(f.reply()) && f.reply() !== reply);
        const text = `x${lines.join("\n")}\n`;
        expect(await f.line()).toEqual({ line: text, cursor: text.length });
        expect(f.sent()).toEqual([]);
      } finally {
        await f.close();
      }
    },
    30000,
  );

  test(
    "a key typed while fish waits for the answers to its own prompt queries starts the lookup only after fish has them",
    async () => {
      const f = await start({ bridge: true });
      try {
        f.hold();
        const from = f.screen().length;
        f.type("\rx");
        expect(await f.line()).toEqual({ line: "x", cursor: 1 });
        expect(f.held()).toBeGreaterThan(from);
        expect(f.screen().slice(from, f.held()).split(`${ESC}[6n`).length).toBe(2);
        expect(f.screen().slice(f.held())).toContain(`${ESC}[6n`);
      } finally {
        await f.close();
      }
    },
    30000,
  );

  test(
    "gives up on a lookup without a reply after a second or more on the clock, not after a count of loop turns",
    async () => {
      const f = await start();
      try {
        f.mute();
        f.type("x");
        await f.until("query", () => f.sent().includes("p"));
        const asked = performance.now();
        await f.until("give-up", () => f.sent().includes("d"), 20000);
        expect(performance.now() - asked).toBeGreaterThan(1000);
        f.type("y");
        expect(await f.line()).toEqual({ line: "xy", cursor: 2 });
        expect(f.sent()).toEqual(["p", "d"]);
      } finally {
        await f.close();
      }
    },
    30000,
  );

  test(
    "a key after the bridge died still goes into the line",
    async () => {
      const f = await start({ bridge: true });
      try {
        f.type("l");
        expect(await f.line()).toEqual({ line: "l", cursor: 1 });
        await f.kill();
        f.type("s");
        expect(await f.line()).toEqual({ line: "ls", cursor: 2 });
      } finally {
        await f.close();
      }
    },
    30000,
  );

  test(
    "closing the terminal removes the bridge's folder",
    async () => {
      const f = await start({ bridge: true });
      try {
        f.type("a");
        expect(await f.line()).toEqual({ line: "a", cursor: 1 });
        f.hangup();
        await f.until("the folder removed", () => !existsSync(f.folder()));
      } finally {
        await f.close();
      }
    },
    30000,
  );

  test(
    "fish catches Ctrl-C from before it asks for the cursor until the key is done, also when it cannot reach the bridge",
    async () => {
      const f = await start();
      try {
        f.type("x");
        expect(await f.line()).toEqual({ line: "x", cursor: 1 });
        expect(f.guarded()).toBe(true);
        f.gone(true);
        f.type("y");
        expect(await f.line()).toEqual({ line: "xy", cursor: 2 });
        f.type(`${ESC}[23~`);
        await f.until("the loop", () => f.sent().includes("SPIN"));
        f.type("\x03");
        expect(await f.line()).toEqual({ line: "xy", cursor: 2 });
      } finally {
        await f.close();
      }
    },
    30000,
  );

  test(
    "a key does not wait for the bridge when fish cannot reach its folder",
    async () => {
      const f = await start();
      try {
        f.gone(true);
        f.type("x");
        expect(await f.line()).toEqual({ line: "x", cursor: 1 });
        f.gone(false);
        f.type("y");
        expect(await f.line()).toEqual({ line: "xy", cursor: 2 });
        expect(f.sent()).toEqual(["p", "E 2 xy"]);
      } finally {
        await f.close();
      }
    },
    30000,
  );

  test(
    "a prompt prints no warning when the bridge's seen file is missing",
    async () => {
      const f = await start();
      try {
        f.type("echo one\r");
        await f.until("command", () => f.sent().some((line) => line.startsWith("RAN ")));
        await f.line();
        expect(f.screen()).not.toContain("warning");
      } finally {
        await f.close();
      }
    },
    30000,
  );

  test("tells the bridge which request it stopped waiting for, and reads no clock for an answered one", () => {
    const home = mkdtempSync(join(dir, "w-"));
    writeFileSync(join(home, "reply"), `6${SEP}late\n`);
    const run = Bun.spawnSync([
      fish!,
      "--no-config",
      "-c",
      [
        `set -g _figxit_sep \\x1f; set -g _figxit_dir ${home}; set -g _figxit_lost 0; set -g _figxit_reply`,
        "function _figxit_send; string replace -a -- $_figxit_sep '|' $argv[1]; end",
        readFileSync(join(root, "shell/fish/connect.fish"), "utf8").match(/^function _figxit_wait\n[\s\S]*?\nend$/m)![0],
        "set -g clock 0; function date; set clock (math $clock + 1); command date $argv; end",
        "set -g _figxit_id 6; _figxit_wait 1; echo $status $_figxit_lost $clock",
        "set -g _figxit_id 7; _figxit_wait 1; echo $status $_figxit_lost",
      ].join("\n"),
    ]);
    expect(run.stdout.toString().split("\n").filter(Boolean)).toEqual(["0 0 0", "d|7", "1 1"]);
  }, 30000);

  test(
    "stops waiting as soon as the bridge is gone, before its time is up",
    () => {
      const run = Bun.spawnSync(
        [
          fish!,
          "--no-config",
          "-c",
          [
            `set -g _figxit_sep \\x1f; set -g _figxit_dir ${mkdtempSync(join(dir, "g-"))}; set -g _figxit_pid ${Bun.spawnSync(["true"]).pid}; set -g _figxit_lost 0; set -g _figxit_id 7; set -g _figxit_reply`,
            "function _figxit_send; end",
            readFileSync(join(root, "shell/fish/connect.fish"), "utf8").match(/^function _figxit_wait\n[\s\S]*?\nend$/m)![0],
            "function date; echo 1; end",
            "_figxit_wait 1500; echo $status $_figxit_lost",
          ].join("\n"),
        ],
        { timeout: 20000 },
      );
      expect(run.stdout.toString().trim()).toBe("1 1");
    },
    30000,
  );

  test(
    "keeps waiting while the bridge sends new notes, but not for a note that stays the same",
    () => {
      const home = mkdtempSync(join(dir, "n-"));
      const wait = (notes: number) =>
        Bun.spawnSync([
          fish!,
          "--no-config",
          "-c",
          [
            `set -g _figxit_sep \\x1f; set -g _figxit_dir ${home}; set -g _figxit_pid ${process.pid}; set -g _figxit_lost 0; set -g _figxit_id 7; set -g _figxit_reply`,
            "function _figxit_send; end",
            readFileSync(join(root, "shell/fish/connect.fish"), "utf8").match(/^function _figxit_wait\n[\s\S]*?\nend$/m)![0],
            'echo "+7$_figxit_sep"0 >$_figxit_dir/reply',
            "set -g clock 0",
            "function date",
            "    set clock (math $clock + 1)",
            `    test $clock -le ${notes}; and echo "+7$_figxit_sep$clock" >$_figxit_dir/reply`,
            '    test $clock -eq 4; and echo "7$_figxit_sep"done >$_figxit_dir/reply',
            "    echo $clock",
            "end",
            "_figxit_wait 1500; echo $status $_figxit_reply[2]",
          ].join("\n"),
        ])
          .stdout.toString()
          .trim();
      expect(wait(3)).toBe("0 done");
      expect(wait(0)).toBe("1");
    },
    60000,
  );

  test("prints no warning on a key when the bridge's folder is gone", () => {
    const run = Bun.spawnSync([
      fish!,
      "--no-config",
      "-c",
      [
        `set -g _figxit_sep \\x1f; set -g _figxit_dir ${join(dir, "gone")}; set -g _figxit_pid 1; set -g _figxit_lost 0; set -g _figxit_id 7; set -g _figxit_reply`,
        readFileSync(join(root, "shell/fish/connect.fish"), "utf8"),
        "_figxit_send x; echo send $status",
        "_figxit_visible; echo visible $status",
        "_figxit_wait 1; echo wait $status $_figxit_lost",
      ].join("\n"),
    ]);
    expect(run.stderr.toString()).toBe("");
    expect(run.stdout.toString().split("\n").filter(Boolean)).toEqual(["send 1", "visible 1", "wait 1 1"]);
  }, 30000);
});

describe.skipIf(!bash)("bash numeric arguments", () => {
  const dir = join(work, "numeric");
  const rc = join(dir, "rc.bash");
  const vi = join(dir, "vi.inputrc");
  const up = join(dir, "up.bash");
  mkdirSync(dir);
  writeFileSync(
    rc,
    [
      "PS1='> '",
      "unset HISTFILE",
      "bind 'set enable-bracketed-paste on'",
      `source ${root}/shell/bash/figxit.bash`,
      "_figxit_shaded=1",
      "_figxit_open() { _figxit_out=1; }",
      '_figxit_send() { printf \'%s\\n\' "$1" >> "$FX_OUT"; }',
      "[[ $FX_MODE == vi ]] && set -o vi",
      "for n in 1 2 3 4; do history -s \"fx h$n\"; done",
      "_fx_show() { _figxit_visible=1; }",
      "bind -m emacs -x '\"\\e[23~\": _fx_show'",
      "_fx_state() { printf 'STATE [%s] %s\\n' \"${READLINE_LINE//$'\\n'/\\\\n}\" \"$READLINE_POINT\" >> \"$FX_OUT\"; }",
      "bind -m emacs -x '\"\\e[24~\": _fx_state'",
      "bind -m vi-insert -x '\"\\e[24~\": _fx_state'",
      '[[ -n $FX_RC ]] && source "$FX_RC"',
      "",
    ].join("\n"),
  );
  writeFileSync(up, ["_fx_up() { printf 'UP <%s>\\n' \"${READLINE_ARGUMENT-}\" >> \"$FX_OUT\"; }", "bind -m emacs -x '\"\\eOA\": _fx_up'", ""].join("\n"));
  writeFileSync(vi, ["set keymap vi-insert", '"\\e2": digit-argument', '"\\e3": digit-argument', '"\\C-b": backward-char', '"\\ed": kill-word', ""].join("\n"));

  async function start(mode = "emacs", extra = "") {
    const out = join(dir, `out-${Math.random().toString(36).slice(2)}`);
    writeFileSync(out, "");
    let screen = "";
    const proc = Bun.spawn([bash!, "--noprofile", "--rcfile", rc, "-i"], {
      cwd: dir,
      env: {
        PATH: "/usr/bin:/bin",
        HOME: dir,
        LC_ALL: "en_US.UTF-8",
        TERM: "xterm-256color",
        INPUTRC: mode === "vi" ? vi : "/dev/null",
        FIGXIT_UI: "popup", FIGXIT_BASE_URL: "http://127.0.0.1:9", FIGXIT_EARLIER_APP: "/nonexistent", ...SOME_DISPLAY, FIGXIT_SOCK: join(dir, "e.sock"),
        FX_MODE: mode,
        FX_OUT: out,
        FX_RC: extra,
      },
      terminal: {
        cols: 120,
        rows: 35,
        data: (_terminal, data) => {
          screen += Buffer.from(data).toString("latin1");
        },
      },
    });
    const lines = () => readFileSync(out, "utf8").split("\n").filter(Boolean);
    const until = async (what: string, ok: () => boolean, ms = 10000) => {
      for (const stop = performance.now() + ms; !ok(); await Bun.sleep(10)) {
        if (performance.now() > stop) throw new Error(`no ${what}: ${JSON.stringify(lines())} ${JSON.stringify(screen.slice(-300))}`);
      }
    };
    const edits = (from: number) =>
      lines()
        .slice(from)
        .filter((line) => line.startsWith("E\x1f"))
        .map((line) => `${line.split("\x1f")[3]} ${line.split("\x1f")[1]}`);
    const b = {
      lines,
      async keys(keys: string[]) {
        for (const key of keys) {
          proc.terminal!.write(key);
          await Bun.sleep(100);
        }
      },
      async edit(keys: string[]) {
        const from = lines().length;
        await b.keys(keys);
        await until(`line after ${JSON.stringify(keys)}`, () => edits(from).length > 0);
        return edits(from)[0];
      },
      async state() {
        const from = lines().length;
        proc.terminal!.write(`${ESC}[24~`);
        await until("state", () => lines().slice(from).some((line) => line.startsWith("STATE ")));
        return lines().slice(from).find((line) => line.startsWith("STATE "))!.slice(6);
      },
      async close() {
        proc.kill(9);
        await proc.exited;
        proc.terminal!.close();
      },
    };
    await until("prompt", () => lines().includes("L"));
    return b;
  }

  for (const mode of ["emacs", "vi"]) {
    test(
      `${mode} mode: M-3 Ctrl-B moves three characters and sends the line`,
      async () => {
        const b = await start(mode);
        try {
          expect(await b.edit(["abcdef"])).toBe("abcdef 6");
          expect(await b.edit([`${ESC}3`, "\x02"])).toBe("abcdef 3");
          expect(await b.state()).toBe("[abcdef] 3");
        } finally {
          await b.close();
        }
      },
      30000,
    );

    test(
      `${mode} mode: M-3 Backspace deletes three characters and sends the line`,
      async () => {
        const b = await start(mode);
        try {
          expect(await b.edit(["abcdef"])).toBe("abcdef 6");
          expect(await b.edit([`${ESC}3`, "\x7f"])).toBe("abc 3");
          expect(await b.state()).toBe("[abc] 3");
        } finally {
          await b.close();
        }
      },
      30000,
    );

    test(
      `${mode} mode: M-2 M-d deletes two words and sends the line`,
      async () => {
        const b = await start(mode);
        try {
          expect(await b.edit(["one two three"])).toBe("one two three 13");
          expect(await b.edit([`${ESC}[H`])).toBe("one two three 0");
          await b.keys([`${ESC}2`, `${ESC}d`]);
          expect(await b.state()).toBe("[ three] 0");
        } finally {
          await b.close();
        }
      },
      30000,
    );
  }

  test(
    "digits and M-digits typed after M-1 add to the argument, and M-- turns the key around",
    async () => {
      const b = await start();
      try {
        expect(await b.edit(["abcdefghijklmnopqrst"])).toBe("abcdefghijklmnopqrst 20");
        expect(await b.edit([`${ESC}1`, "2", "\x02"])).toBe("abcdefghijklmnopqrst 8");
        expect(await b.edit([`${ESC}-`, "\x02"])).toBe("abcdefghijklmnopqrst 9");
        expect(await b.edit([`${ESC}1`, `${ESC}1`, "\x06"])).toBe("abcdefghijklmnopqrst 20");
      } finally {
        await b.close();
      }
    },
    30000,
  );

  test(
    "M-3 a types three letters",
    async () => {
      const b = await start();
      try {
        expect(await b.edit([`${ESC}3`, "a"])).toBe("aaa 3");
      } finally {
        await b.close();
      }
    },
    30000,
  );

  test(
    "M-3 Up goes three commands back, and with the popup open it moves the popup once",
    async () => {
      const b = await start();
      try {
        await b.keys([`${ESC}3`, `${ESC}[A`]);
        expect(await b.state()).toBe("[fx h2] 5");
        await b.keys([`${ESC}[23~`]);
        const from = b.lines().length;
        expect(await b.edit([`${ESC}3`, `${ESC}[A`, "\x02"])).toBe("fx h2 4");
        expect(b.lines().slice(from).filter((line) => line[0] === "K")).toEqual(["K\x1fup"]);
      } finally {
        await b.close();
      }
    },
    30000,
  );

  test(
    "a bind -x command of the user's own on Up runs after M-3, and gets the count from bash 5.2 on",
    async () => {
      const minor = Number(Bun.spawnSync([bash!, "-c", "echo ${BASH_VERSINFO[1]}"]).stdout.toString());
      const b = await start("emacs", up);
      try {
        await b.keys([`${ESC}3`, `${ESC}OA`]);
        expect(await b.state()).toBe("[] 0");
        expect(b.lines().filter((line) => line.startsWith("UP "))).toEqual([minor >= 2 ? "UP <3>" : "UP <>"]);
      } finally {
        await b.close();
      }
    },
    30000,
  );

  test(
    "M-3 Ctrl-D, a key Figxit does not wrap, still deletes three characters",
    async () => {
      const b = await start();
      try {
        expect(await b.edit(["abcdef"])).toBe("abcdef 6");
        expect(await b.edit(["\x01"])).toBe("abcdef 0");
        await b.keys([`${ESC}3`, "\x04"]);
        expect(await b.state()).toBe("[def] 0");
      } finally {
        await b.close();
      }
    },
    30000,
  );

  test(
    "a bracketed paste after M-3 stays text",
    async () => {
      const b = await start();
      try {
        expect(await b.edit(["ab"])).toBe("ab 2");
        await b.keys([`${ESC}3`, `${ESC}[200~x\ry\x02\tz${ESC}[201~`]);
        expect(await b.state()).toBe("[abx\\ny\x02\tz] 8");
      } finally {
        await b.close();
      }
    },
    30000,
  );
});

const ALIASES = new Map([
  ["k", "kubectl"],
  ["ll", "ls -la"],
  ["q", "echo 'hi'"],
]);

function aliasRun(command: string[], script: (sock: string) => string[], folder = true) {
  const dir = mkdtempSync(join(work, "aliases-"));
  if (folder) mkdirSync(join(dir, "aliases"));
  const run = Bun.spawnSync([...command, script(join(dir, "e.sock")).join("\n")], { env: pinnedEnv(dir) });
  const files = folder ? readdirSync(join(dir, "aliases")) : [];
  return {
    sent: run.stdout.toString().split("\n").filter(Boolean),
    errors: run.stderr.toString(),
    aliases: files.length === 1 ? parseAliases(readFileSync(join(dir, "aliases", files[0]!), "utf8")) : null,
  };
}

const zshAliases = (aliases: string, calls: string, fails = 0) => (sock: string) => [
  `_figxit_fd=1 _figxit_sock=${sock} _figxit_alias_state= fails=${fails}`,
  '_figxit_send() { (( fails-- > 0 )) && return 1; print -r -- "$1" }',
  `unalias -m '*'; ${aliases}`,
  body("shell/zsh/connect.zsh", "_figxit_aliases"),
  calls,
];

describe("zsh alias list", () => {
  test("writes the aliases to the shell's alias file, and tells the engine only when one changes", () => {
    const got = aliasRun(
      ["zsh", "-f", "-c"],
      zshAliases(`alias k=kubectl ll='ls -l' q="echo 'hi'" bad=$'a\\nb'`, "_figxit_aliases; _figxit_aliases; alias ll='ls -la'; _figxit_aliases"),
    );
    expect(got.sent).toEqual(["U", "U"]);
    expect(got.aliases).toEqual(ALIASES);
  });

  test("tells the engine again at the next prompt when a send fails", () => {
    const got = aliasRun(["zsh", "-f", "-c"], zshAliases("alias k=kubectl", "_figxit_aliases; _figxit_aliases; _figxit_aliases", 1));
    expect(got.sent).toEqual(["U"]);
  });

  test("prints no error before the engine has made the alias folder", () => {
    const got = aliasRun(["zsh", "-f", "-c"], zshAliases("alias k=kubectl", "_figxit_aliases"), false);
    expect({ sent: got.sent, errors: got.errors }).toEqual({ sent: [], errors: "" });
  });
});

describe("a late reply to Tab or Enter", () => {
  const SEP = "\x1f";
  const dir = join(work, "late");
  const project = join(dir, "project");
  mkdirSync(project, { recursive: true });
  for (const name of ["foobar.txt", "xyz.txt"]) writeFileSync(join(project, name), "");
  writeFileSync(join(dir, ".zshrc"), `PS1='> '\nsource ${root}/shell/zsh/figxit.zsh\n`);
  writeFileSync(join(dir, "bashrc"), `PS1='> '\nsource ${root}/shell/bash/figxit.bash\n`);
  let engines = 0;


  async function late(name: "zsh" | "bash", key: string, second: string) {
    const sock = join(dir, `e${++engines}.sock`);
    const lines: string[] = [];
    const asks: string[][] = [];
    let pending = "";
    let out = "";
    const answer = (socket: Socket, f: string[], rest: string) => {
      const id = f[0] === "A" ? f[1] : f[2];
      socket.write(`${id === undefined ? "A" : `A${SEP}${id}`}${SEP}${rest}\n`);
    };
    const server = Bun.listen({
      unix: sock,
      socket: {
        data(socket, chunk) {
          pending += Buffer.from(chunk).toString();
          for (let newline: number; (newline = pending.indexOf("\n")) >= 0; pending = pending.slice(newline + 1)) {
            const line = pending.slice(0, newline);
            const f = line.split(SEP);
            lines.push(line);
            if (f[0] === "E") socket.write(`S${SEP}1\n`);
            if (f[0] !== "A" && f[0] !== "R") continue;
            asks.push(f);
            if (asks.length < 2) continue;
            answer(socket, asks[0]!, `3${SEP}foobar.txt `);
            answer(socket, f, second);
          }
        },
      },
    });
    const command = name === "zsh" ? ["zsh", "-d", "-i"] : [bash!, "--noprofile", "--rcfile", join(dir, "bashrc"), "-i"];
    const proc = Bun.spawn(command, {
      cwd: project,
      env: {
        PATH: "/usr/bin:/bin",
        HOME: dir,
        ZDOTDIR: dir,
        INPUTRC: "/dev/null",
        FIGXIT_UI: "popup", FIGXIT_BASE_URL: "http://127.0.0.1:9", FIGXIT_EARLIER_APP: "/nonexistent", ...SOME_DISPLAY, FIGXIT_SOCK: sock,
        FIGXIT_BRIDGE: `${process.execPath} run ${root}/engine/src/main.ts bridge`,
        TERM: "xterm",
        LANG: "en_US.UTF-8",
      },
      terminal: { cols: 120, rows: 35, data: (_terminal, data) => (out += Buffer.from(data).toString("latin1")) },
    });
    const edited = (text: string) => until(() => lines.some((line) => line.split(SEP)[3] === text));
    const screen = () => out.replace(/\x1b\[\?1004[hl]/g, "");
    const type = async (keys: string) => {
      for (const key of keys) {
        const before = out.length;
        proc.terminal!.write(key);
        await until(() => out.length > before, 3000);
      }
    };
    try {
      expect(await until(() => out.includes("> ") && lines.length > 0)).toBe(true);
      await type("echo foo");
      expect(await edited("echo foo")).toBe(true);
      proc.terminal!.write("\t");
      expect(await until(() => asks.length === 1 && screen().includes("foobar.txt"))).toBe(true);
      await type("x");
      expect(await edited("echo foobar.txt x")).toBe(true);
      const from = lines.length;
      const next = () => lines.slice(from).find((line) => /^[EX](\x1f|$)/.test(line));
      proc.terminal!.write(key);
      expect(await until(() => next() !== undefined)).toBe(true);
      const line = next() === "X" ? "ran" : next()!.split(SEP)[3];
      const ran = line === "ran" && (await until(() => /[\r\n]foobar\.txt x\r?\n/.test(screen())));
      return { asks: asks.length, line, ran };
    } finally {
      proc.kill(9);
      await proc.exited;
      proc.terminal!.close();
      server.stop(true);
    }
  }

  test("zsh drops the reply to an earlier Tab, and the next Tab applies its own", async () => {
    expect(await late("zsh", "\t", `1${SEP}xenon `)).toEqual({ asks: 2, line: "echo foobar.txt xenon ", ran: false });
  }, 30000);

  test("zsh drops the reply to an earlier Tab, and Enter runs the line as typed", async () => {
    expect(await late("zsh", "\r", `-1${SEP}`)).toEqual({ asks: 2, line: "ran", ran: true });
  }, 30000);

  test.skipIf(!bash)("bash drops the reply to an earlier Tab, and the next Tab applies its own", async () => {
    expect(await late("bash", "\t", `1${SEP}xenon `)).toEqual({ asks: 2, line: "echo foobar.txt xenon ", ran: false });
  }, 30000);

  test.skipIf(!bash)("bash drops the reply to an earlier Tab, and Enter runs the line as typed", async () => {
    expect(await late("bash", "\r", `-1${SEP}`)).toEqual({ asks: 2, line: "ran", ran: true });
  }, 30000);
});

describe.skipIf(!bash)("bash alias list", () => {
  const bashAliases = (calls: string, fails = 0) => (sock: string) => [
    `_figxit_out=1 _figxit_sock=${sock} _figxit_alias_state= fails=${fails}`,
    "_figxit_send() { (( fails-- > 0 )) && return 1; printf '%s\\n' \"$1\"; }",
    `alias k=kubectl ll='ls -l' q="echo 'hi'" bad=$'a\\nb'`,
    body("shell/bash/connect.bash", "_figxit_aliases"),
    calls,
  ];

  test("writes the aliases to the shell's alias file, and tells the engine only when one changes", () => {
    const got = aliasRun([bash!, "--norc", "-c"], bashAliases("_figxit_aliases; _figxit_aliases; alias ll='ls -la'; _figxit_aliases"));
    expect(got.sent).toEqual(["U", "U"]);
    expect(got.aliases).toEqual(ALIASES);
  });

  test("tells the engine again at the next prompt when a send fails", () => {
    const got = aliasRun([bash!, "--norc", "-c"], bashAliases("_figxit_aliases; _figxit_aliases; _figxit_aliases", 1));
    expect(got.sent).toEqual(["U"]);
  });
});

describe.skipIf(!bash)("bash typing burst", () => {
  const dir = join(work, "burst");
  const rc = join(dir, "bashrc");
  const bash50 = !!bash && Bun.spawnSync([bash, "-c", "echo $BASH_VERSION"]).stdout.toString().startsWith("5.0.");
  mkdirSync(dir);
  writeFileSync(join(dir, "inputrc"), "set enable-bracketed-paste off\n");
  writeFileSync(
    rc,
    [
      "PS1='> '",
      "unset HISTFILE",
      `source ${root}/shell/bash/figxit.bash`,
      "_figxit_shaded=1",
      "[[ $FX_MODE == vi ]] && set -o vi",
      'eval "$FX_RC"',
      '_figxit_open() { [[ -n $_figxit_out ]] && return 0; _figxit_pid=$$; exec {_figxit_out}>>"$FX_OUT" {_figxit_in}<>"$FX_ENGINE"; }',
      `fx() { printf 'RAN %s\\n' "$*" >> "$FX_OUT"; }`,
      "",
    ].join("\n"),
  );

  async function start(env: Record<string, string> = {}) {
    const id = Math.random().toString(36).slice(2);
    const out = join(dir, `out-${id}`);
    const engine = join(dir, `engine-${id}`);
    writeFileSync(out, "");
    Bun.spawnSync(["mkfifo", engine]);
    let screen = "";
    const proc = Bun.spawn([bash!, "--noprofile", "--rcfile", rc, "-i"], {
      cwd: dir,
      env: { PATH: "/usr/bin:/bin", HOME: dir, LC_ALL: "en_US.UTF-8", TERM: "xterm-256color", INPUTRC: join(dir, "inputrc"), FIGXIT_UI: "popup", FIGXIT_BASE_URL: "http://127.0.0.1:9", FIGXIT_EARLIER_APP: "/nonexistent", ...SOME_DISPLAY, FIGXIT_SOCK: join(dir, "e.sock"), FX_OUT: out, FX_ENGINE: engine, ...env },
      terminal: {
        cols: 120,
        rows: 35,
        data: (_terminal, data) => {
          screen += Buffer.from(data).toString("latin1");
        },
      },
    });
    const lines = () => readFileSync(out, "utf8").split("\n").filter(Boolean);
    const until = async (what: string, ok: () => boolean, ms = 10000) => {
      for (const stop = performance.now() + ms; !ok(); await Bun.sleep(10)) {
        if (performance.now() > stop) throw new Error(`no ${what}: ${JSON.stringify(lines().slice(-4))} ${JSON.stringify(screen.slice(-200))}`);
      }
    };
    const z = {
      until,
      written: () => screen.length,
      type: (keys: string) => proc.terminal!.write(keys),
      show: () => appendFileSync(engine, "S\x1f1\n"),
      sent: () => lines(),
      ran: () => lines().filter((line) => line.startsWith("RAN ")).map((line) => line.slice(4)),
      edits: () => lines().filter((line) => line.startsWith("E\x1f")).map((line) => line.split("\x1f")[3]),
      async close() {
        proc.kill(9);
        await proc.exited;
        proc.terminal!.close();
      },
    };
    try {
      await until("prompt", () => lines().includes("L") && screen.includes("> "));
    } catch (error) {
      await z.close();
      throw error;
    }
    return z;
  }

  async function burst(keys: string, env: Record<string, string> = {}) {
    const z = await start(env);
    try {
      z.type(keys);
      await z.until("command", () => z.ran().length > 0);
      return { ran: z.ran(), edits: z.edits() };
    } finally {
      await z.close();
    }
  }

  test.skipIf(bash50)(
    "two bursts of 1,000 typed characters: the engine gets each line, and bash draws it a few times instead of once per key",
    async () => {
      const text = 'say "hi" to C:\\temp and 0123456789 '.repeat(58).slice(0, 1995);
      const keys = `fx '${text}'`;
      const z = await start();
      try {
        const from = z.written();
        for (const end of [1000, 2000]) {
          z.type(keys.slice(end - 1000, end));
          await z.until(`the first ${end} characters`, () => z.edits().includes(keys.slice(0, end)), 60000);
        }
        z.type("\r");
        await z.until("command", () => z.ran().length > 0);
        expect(z.ran()).toEqual([text]);
        expect(z.written() - from).toBeLessThan(40000);
      } finally {
        await z.close();
      }
    },
    90000,
  );

  test.skipIf(bash50)(
    "after Esc and a key typed on its own, a burst of 1,000 characters is drawn a few times again",
    async () => {
      const text = "0123456789 ".repeat(91).slice(0, 998);
      const z = await start();
      try {
        z.show();
        z.type(ESC);
        await z.until("Esc", () => z.sent().includes("K\x1fesc"));
        z.type("f");
        await z.until("the first key", () => z.edits().includes("f"));
        const from = z.written();
        z.type(`x ${text}`);
        await z.until("the burst", () => z.edits().includes(`fx ${text}`), 60000);
        expect(z.written() - from).toBeLessThan(40000);
      } finally {
        await z.close();
      }
    },
    90000,
  );

  test.skipIf(bash50)(
    "Esc at the end of a burst closes the popup without waiting for the next key, and that key is typed",
    async () => {
      const z = await start();
      try {
        z.type("fx abc");
        await z.until("the line", () => z.edits().includes("fx abc"));
        z.show();
        z.type(`d${ESC}`);
        await z.until("Esc", () => z.sent().includes("K\x1fesc"));
        z.type("b\r");
        await z.until("command", () => z.ran().length > 0);
        expect(z.ran()).toEqual(["abcdb"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "a bracketed paste with a line break in the middle of a burst stays text, and Enter runs both lines",
    async () => {
      const z = await start({ FX_RC: "bind 'set enable-bracketed-paste on'" });
      try {
        z.type(`fx ab${ESC}[200~p q\rfx r${ESC}[201~cd e f\r`);
        await z.until("both commands", () => z.ran().length > 1);
        expect(z.ran()).toEqual(["abp q", "rcd e f"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  for (const [name, keys, env, ran] of [
    ["a key bound to a command runs in its place", "fx a%bx\x7fc\r", { FX_RC: `bind -x '"%": READLINE_LINE+=-pct-; READLINE_POINT=\${#READLINE_LINE}'` }, "a-pct-bc"],
    ["a key bound to a macro runs it, and the keys typed after it come after its text", "fx @status\r", { FX_RC: `bind '"@": "git "'` }, "git status"],
    ["vi mode: a command key bound to a macro runs it, and the keys typed after it come after its text", "fx \x0fQstatus\r", { FX_MODE: "vi", FX_RC: `bind -m vi-insert '"\\C-o": vi-movement-mode'; bind -m vi-command '"Q": "Agit "'` }, "git status"],
    ["vi mode: Esc leaves insert mode, and dw deletes a word", `fx one two${ESC}0wdw\r`, { FX_MODE: "vi" }, "two"],
    ["vi mode with jk bound to leave insert mode: jk leaves insert mode", "fx one twojk0wdw\r", { FX_MODE: "vi", FX_RC: `bind -m vi-insert '"jk": vi-movement-mode'` }, "two"],
    ["an escape sequence that matches no key keeps its place before the keys typed after it", `fx a${ESC}[2xbc\r`, {}, "a[2xbc"],
    ["an escape sequence that matches no key after Backspace keeps its place before the keys typed after it", `fx ab\x7f${ESC}[2xcd\r`, {}, "a[2xcd"],
    ["overwrite mode: the keys after moving back replace the characters there", `fx abcdef${"\x02".repeat(6)}${ESC}[2~XYZ\r`, {}, "XYZdef"],
    ["non-ASCII characters stay whole", "fx cd é日🎉 x\r", {}, "cd é日🎉 x"],
    ["vi mode: non-ASCII characters stay whole", "fx cd é日🎉 x\r", { FX_MODE: "vi" }, "cd é日🎉 x"],
    ["after a command whose last word is a keymap name, Backspace keeps the keys typed after it in order", ": emacs\rfx ab\x7fc\x02d\r", {}, "adc"],
  ] as const) {
    test(`${name} in a burst`, async () => expect(await burst(keys, env)).toEqual({ ran: [ran], edits: [] }), 30000);
  }

  test("the reader hands a non-ASCII byte back to readline even when the byte is in its set", () => {
    const input = join(dir, "non-ascii");
    writeFileSync(input, Buffer.from("ab\xa9c", "latin1"));
    const script = [
      "declare -A _figxit_insert=([emacs]=$'abc\\xa9') _figxit_held=0 _figxit_pushed= READLINE_LINE='cd '",
      body("shell/bash/hooks.bash", "_figxit_burst"),
      `_figxit_burst emacs < ${input}`,
      'printf \'%s|%s\\n\' "$READLINE_LINE" "$_figxit_pushed"',
      `bind -m emacs '"\\C-x\\C-_q": "\\251"'`,
      "bind -m emacs -s | grep -F 'C-x\\C-_'",
    ].join("\n");
    const env = { PATH: "/usr/bin:/bin", LC_ALL: "en_US.UTF-8", INPUTRC: "/dev/null" };
    const [line, handedBack, byte] = Bun.spawnSync([bash!, "--norc", "--noprofile", "-c", script], { env, stderr: "ignore" }).stdout.toString("latin1").split("\n");
    expect(line).toBe("cd ab|emacs");
    expect(handedBack?.replace("_p", "_q")).toBe(byte!);
  });
});

describe.skipIf(!fish)("fish abbreviation list", () => {
  test("writes the abbreviations that expand a command, and tells the engine only when one changes", () => {
    const got = aliasRun([fish!, "--no-config", "-c"], (sock) => [
      `set -g _figxit_pid 1; set -g _figxit_lost 0; set -g _figxit_sock ${sock}; set -g _figxit_alias_state`,
      "function _figxit_send; printf '%s\\n' $argv[1]; end",
      "abbr -a -- k kubectl; abbr -a -- gco 'git checkout'; abbr -a --position anywhere -- L '| less'",
      readFileSync(join(root, "shell/fish/connect.fish"), "utf8").match(/^function _figxit_aliases\n[\s\S]*?\nend$/m)![0],
      "_figxit_aliases; _figxit_aliases; abbr -a -- d docker; _figxit_aliases",
    ]);
    expect(got.sent).toEqual(["U", "U"]);
    expect(got.aliases).toEqual(
      new Map([
        ["k", "kubectl"],
        ["gco", "git checkout"],
        ["d", "docker"],
      ]),
    );
  });
});

function commandRun(command: string[], script: (sock: string) => string[]) {
  const dir = mkdtempSync(join(work, "commands-"));
  mkdirSync(join(dir, "aliases"));
  const run = Bun.spawnSync([...command, script(join(dir, "e.sock")).join("\n")], { env: pinnedEnv(dir) });
  const files = readdirSync(join(dir, "aliases"));
  const lines = files.length === 1 && files[0]!.endsWith(".commands") ? readFileSync(join(dir, "aliases", files[0]!), "utf8").split("\n") : [];
  return { sent: run.stdout.toString().split("\n").filter(Boolean), path: lines[0], names: lines.slice(1) };
}

describe("shell command report", () => {
  const expectReport = (got: ReturnType<typeof commandRun>) => {
    expect({ sent: got.sent, path: got.path }).toEqual({ sent: ["U", "U"], path: "/fx/one:/fx/two" });
    expect(got.names).toContain("fxtool");
    expect(got.names).toContain("fxlater");
    expect(got.names).toContain("cd");
    expect(got.names).not.toContain("_fxprivate");
  };

  test("zsh writes its PATH, functions and builtins, and tells the engine only when they change", () => {
    expectReport(
      commandRun(["zsh", "-f", "-c"], (sock) => [
        `_figxit_fd=1 _figxit_sock=${sock} _figxit_command_state=`,
        '_figxit_send() { print -r -- "$1" }',
        "fxtool() { :; }; _fxprivate() { :; }; PATH=/fx/one:/fx/two",
        body("shell/zsh/connect.zsh", "_figxit_commands"),
        "_figxit_commands; _figxit_commands; fxlater() { :; }; _figxit_commands",
      ]),
    );
  });

  test.skipIf(!bash)("bash writes its PATH, functions and builtins, and tells the engine only when they change", () => {
    expectReport(
      commandRun([bash!, "--norc", "-c"], (sock) => [
        `_figxit_out=1 _figxit_sock=${sock} _figxit_command_state=`,
        "_figxit_send() { printf '%s\\n' \"$1\"; }",
        "fxtool() { :; }; _fxprivate() { :; }; PATH=/fx/one:/fx/two",
        body("shell/bash/connect.bash", "_figxit_commands"),
        "_figxit_commands; _figxit_commands; fxlater() { :; }; _figxit_commands",
      ]),
    );
  });

  test.skipIf(!fish)("fish writes its PATH, functions and builtins, and tells the engine only when they change", () => {
    expectReport(
      commandRun([fish!, "--no-config", "-c"], (sock) => [
        `set -g _figxit_pid 1; set -g _figxit_lost 0; set -g _figxit_sock ${sock}; set -g _figxit_command_state`,
        "function _figxit_send; printf '%s\\n' $argv[1]; end",
        "function fxtool; end; function _fxprivate; end; set -g PATH /fx/one /fx/two",
        readFileSync(join(root, "shell/fish/connect.fish"), "utf8").match(/^function _figxit_commands\n[\s\S]*?\nend$/m)![0],
        "_figxit_commands; _figxit_commands; function fxlater; end; _figxit_commands",
      ]),
    );
  });
});

describe.skipIf(!fish)("fish key bindings", () => {
  test("a preset key that fish can't read back doesn't replace the binding for typed letters", () => {
    const script = [
      "function bind",
      "  switch \"$argv\"",
      "    case --preset",
      "      printf '%s\\n' \"bind --preset '' self-insert\" 'bind --preset \"$nothing\" fish_clipboard_paste' 'bind --preset ctrl-v fish_clipboard_paste'",
      "    case --user",
      "    case '*'",
      "      echo BIND (string join ' ' -- (string escape -- $argv))",
      "  end",
      "end",
      readFileSync(join(root, "shell/fish/bind.fish"), "utf8"),
      "_figxit_bind",
    ].join("\n");
    const out = Bun.spawnSync([fish!, "--no-config", "-c", script]).stdout.toString().trim().split("\n");
    expect(out).toEqual(["BIND '' self-insert _figxit_hook"]);
  });
});

describe.skipIf(!fish)("fish keys", () => {
  const SEP = "\x1f";
  const dir = join(work, "fish");
  const bin = join(dir, "bin");
  const rc = join(dir, "rc.fish");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "pbpaste"), "#!/bin/sh\nprintf PASTED\n", { mode: 0o755 });
  writeFileSync(
    rc,
    [
      "function fish_prompt; echo -n '> '; end",
      "set -g fish_autosuggestion_enabled 0",
      "function _fx_before --on-event fish_prompt",
      "    functions -e _fx_before",
      "    bind -a >$FX_DIR/before",
      "end",
      `source ${root}/shell/fish/figxit.fish`,
      "set -g _figxit_pid $fish_pid",
      "set -g _figxit_plain 0",
      "set -g _figxit_dir $FX_DIR",
      "function _figxit_send",
      '    string match -q -- "K$_figxit_sep*" $argv[1]; and echo "KEY $(string split -f2 -- $_figxit_sep $argv[1])" >>$FX_OUT',
      '    string match -q -- "E$_figxit_sep*" $argv[1]; and echo "SENT $(string split -f4 -- $_figxit_sep $argv[1])" >>$FX_OUT',
      '    test "$argv[1]" = N; and echo HIDE >>$FX_OUT',
      '    string match -q -- "a$_figxit_sep*" $argv[1]; or return 0',
      "    set -l f (string split -- $_figxit_sep $argv[1])",
      "    echo $f[2]$_figxit_sep(command cat $_figxit_dir/answer) >$_figxit_dir/reply",
      "end",
      "function _fx_ran --on-event fish_preexec",
      "    printf %s $argv[1] >$FX_DIR/ran",
      "    echo RAN >>$FX_OUT",
      "end",
      "function _fx_line",
      "    commandline >$FX_DIR/line",
      "    echo LINE (commandline -C) >>$FX_OUT",
      "end",
      "function _fx_after --on-event fish_prompt",
      "    functions -e _fx_after",
      "    bind -a >$FX_DIR/after",
      "end",
      "bind f12 _fx_line",
      "echo READY >>$FX_OUT",
      "",
    ].join("\n"),
  );

  async function start(term = "xterm", config: string[] = []) {
    const home = mkdtempSync(join(dir, "s-"));
    const out = join(home, "out");
    writeFileSync(out, "");
    writeFileSync(join(home, "state"), "0\n");
    let screen = "";
    const proc = Bun.spawn([fish!, "--no-config", "-i", "-C", `source ${rc}`, ...config.flatMap((line) => ["-C", line])], {
      cwd: home,
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, XDG_CONFIG_HOME: home, XDG_DATA_HOME: home, TERM: term, LANG: "en_US.UTF-8", FX_DIR: home, FX_OUT: out },
      terminal: {
        cols: 120,
        rows: 35,
        data: (terminal, data) => {
          const text = Buffer.from(data).toString("latin1");
          screen += text;
          if (/\x1b\[0?c/.test(text)) terminal.write(`${ESC}[?62c`);
        },
      },
    });
    const lines = () => readFileSync(out, "utf8").split("\n").filter(Boolean);
    const until = async (what: string, ok: () => boolean, ms = 10000) => {
      for (const stop = performance.now() + ms; !ok(); await Bun.sleep(10)) {
        if (performance.now() > stop) throw new Error(`no ${what}: ${JSON.stringify(lines())} ${JSON.stringify(screen.slice(-300))}`);
      }
    };
    const f = {
      until,
      type: (keys: string) => proc.terminal!.write(keys),
      show(answer: string) {
        writeFileSync(join(home, "answer"), answer);
        writeFileSync(join(home, "state"), "1\n");
      },
      keys: () => lines().filter((line) => line.startsWith("KEY ")).map((line) => line.slice(4)),
      sent: () => lines().filter((line) => line.startsWith("SENT ")).map((line) => line.slice(5)),
      hides: () => lines().filter((line) => line === "HIDE").length,
      screen: () => screen,
      bindings: (when: string) => readFileSync(join(home, when), "utf8").split("\n").filter((line) => line.startsWith("bind ")),
      async line() {
        const count = lines().length;
        const found = () => lines().slice(count).find((line) => line.startsWith("LINE "));
        f.type(`${ESC}[24~`);
        await until("line", () => found() !== undefined);
        return { line: readFileSync(join(home, "line"), "utf8").slice(0, -1), cursor: Number(found()!.slice(5)) };
      },
      async ran() {
        await until("command", () => lines().includes("RAN"));
        return readFileSync(join(home, "ran"), "utf8");
      },
      async close() {
        proc.kill(9);
        await proc.exited;
        proc.terminal!.close();
      },
    };
    await until("prompt", () => lines().includes("READY") && screen.includes("> "));
    return f;
  }

  test("with TERM=xterm-256color, typed letters go into the line and to the engine instead of pasting, and Esc Space e p still pastes", async () => {
    const f = await start("xterm-256color");
    try {
      f.type("echo hi\r");
      expect(await f.ran()).toBe("echo hi");
      expect(f.sent()).toContain("echo hi");
      f.type(`${ESC} ep`);
      expect(await f.line()).toEqual({ line: "PASTED", cursor: 6 });
    } finally {
      await f.close();
    }
  }, 30000);

  for (const term of ["xterm", "xterm-256color"]) {
    test(`with TERM=${term}, only the keys Figxit uses get new bindings, and every other preset and user binding stays byte for byte`, async () => {
      const used = ["tab", "ctrl-i", "enter", "ctrl-j", "ctrl-m", "up", "down", "escape", "''", "space", "shift-space", "\\;", "\\|", "\\&", "\\>", "\\<", "\\)", "alt-enter", "shift-enter", "backspace", "shift-backspace", "ctrl-h", "delete", "ctrl-w", "alt-backspace", "ctrl-alt-h", "alt-d", "ctrl-u", "ctrl-k", "ctrl-y", "ctrl-z", "ctrl-_", "left", "right", "ctrl-b", "ctrl-f", "alt-b", "alt-f", "alt-left", "alt-right", "home", "end", "ctrl-a", "ctrl-e", "ctrl-p", "ctrl-n", "ctrl-l"];
      const f = await start(term, ["bind ! 'commandline -i !'", "bind \\e\\x20x 'commandline -i X'", "bind alt-s 'commandline -i \"a b\"'", "bind backspace 'commandline -f backward-delete-char'"]);
      try {
        const key = (line: string) => /^bind (?:--preset )?(\S+) /.exec(line)![1]!;
        const before = f.bindings("before");
        const after = f.bindings("after");
        const added = after.filter((line) => !before.includes(line));
        const removed = before.filter((line) => !after.includes(line));
        expect(added.map(key).sort()).toEqual([...used].sort());
        expect(added.filter((line) => !line.includes("_figxit_"))).toEqual([]);
        expect(removed.map(key).filter((name) => !used.includes(name))).toEqual([]);
        expect(after).toContain("bind \\e\\uF50Ex 'commandline -i X'");
        expect(after).toContain("bind backspace 'commandline -f backward-delete-char' _figxit_hook");
        f.type(`a!b${ESC} x`);
        expect(await f.line()).toEqual({ line: "a!bX", cursor: 4 });
        expect(f.screen()).not.toMatch(/fish:|bind:|test:/);
      } finally {
        await f.close();
      }
    }, 30000);
  }

  test("the characters fish binds apart from letters, Ctrl-U, Ctrl-W, Ctrl-Y, Left, Alt-B, Ctrl-A, Ctrl-K and Ctrl-_ each send the line to the engine", async () => {
    const f = await start();
    try {
      const keys = async (text: string) => {
        const count = f.sent().length;
        f.type(text);
        await f.line();
        return f.sent().slice(count);
      };
      expect(await keys("a;b|c&d>e<f) g")).toEqual([..."a;b|c&d>e<f) g"].map((_, at, all) => all.slice(0, at + 1).join("")));
      expect(await keys("\x15")).toEqual([""]);
      await keys("echo one two");
      expect(await keys("\x17")).toEqual(["echo one "]);
      expect(await keys("\x19")).toEqual(["echo one two"]);
      expect(await keys(`${ESC}[D`)).toEqual(["echo one two"]);
      expect(await keys(`${ESC}b`)).toEqual(["echo one two"]);
      expect(await keys("\x01")).toEqual(["echo one two"]);
      expect(await keys("\x0b")).toEqual([""]);
      expect(await keys("\x1f")).toEqual(["echo one two"]);
    } finally {
      await f.close();
    }
  }, 30000);

  test("Ctrl-L clears the screen and closes the popup, and the next key sends the line again", async () => {
    const f = await start();
    try {
      f.type("ls");
      expect(await f.line()).toEqual({ line: "ls", cursor: 2 });
      f.show(`0${SEP}`);
      const sent = f.sent().length;
      const from = f.screen().length;
      f.type("\x0c");
      await f.line();
      expect(f.hides()).toBe(1);
      await f.until("cleared screen", () => f.screen().slice(from).includes(`${ESC}[2J`));
      f.type(`${ESC}[C`);
      expect(await f.line()).toEqual({ line: "ls", cursor: 2 });
      expect(f.sent().slice(sent)).toEqual(["ls"]);
    } finally {
      await f.close();
    }
  }, 30000);

  test("a user's own Ctrl-L binding stays as it is and leaves the popup open", async () => {
    const f = await start("xterm", ["bind ctrl-l 'commandline -i L'"]);
    try {
      f.type("ls ");
      expect(await f.line()).toEqual({ line: "ls ", cursor: 3 });
      f.show(`0${SEP}`);
      f.type("\x0c");
      expect(await f.line()).toEqual({ line: "ls L", cursor: 4 });
      expect(f.bindings("after")).toContain("bind ctrl-l 'commandline -i L'");
      expect(f.hides()).toBe(0);
    } finally {
      await f.close();
    }
  }, 30000);

  test("after an emoji and wide characters, the engine gets the whole line and Tab replaces only the word", async () => {
    const f = await start();
    try {
      f.type("echo 🎉 日本 && make dep");
      await f.line();
      expect(f.sent().at(-1)).toBe("echo 🎉 日本 && make dep");
      f.show(`3${SEP}deploy `);
      f.type("\t");
      expect(await f.line()).toEqual({ line: "echo 🎉 日本 && make deploy ", cursor: 25 });
    } finally {
      await f.close();
    }
  }, 30000);

  test("Tab on the second line of a block replaces only the word before the cursor", async () => {
    const f = await start();
    try {
      f.type("for x in 1 2\rmake dep");
      await f.line();
      f.show(`3${SEP}deploy `);
      f.type("\t");
      expect(await f.line()).toEqual({ line: "for x in 1 2\nmake deploy ", cursor: 25 });
    } finally {
      await f.close();
    }
  }, 30000);

  test("Tab on the first word of the second line keeps the line break before it", async () => {
    const f = await start();
    try {
      f.type("for x in 1 2\rec");
      await f.line();
      f.show(`2${SEP}echo `);
      f.type("\t");
      expect(await f.line()).toEqual({ line: "for x in 1 2\necho ", cursor: 18 });
    } finally {
      await f.close();
    }
  }, 30000);

  test("Tab on the first line keeps the lines after the cursor once", async () => {
    const f = await start();
    try {
      f.type(`make dep${ESC}\r`);
      f.type("echo done");
      f.type(`${ESC}[D`.repeat(10));
      expect(await f.line()).toEqual({ line: "make dep\necho done", cursor: 8 });
      f.show(`3${SEP}deploy `);
      f.type("\t");
      expect(await f.line()).toEqual({ line: "make deploy \necho done", cursor: 12 });
    } finally {
      await f.close();
    }
  }, 30000);

  test("after Alt-Enter the engine sees the line break, and Tab on the empty line keeps it", async () => {
    const f = await start();
    try {
      f.type("make dep");
      f.type(`${ESC}\r`);
      await f.line();
      expect(f.sent().at(-1)).toBe("make dep\x1e");
      f.show(`0${SEP}make `);
      f.type("\t");
      expect(await f.line()).toEqual({ line: "make dep\nmake ", cursor: 14 });
    } finally {
      await f.close();
    }
  }, 30000);

  test("Backspace to an empty line sends the empty line to the engine", async () => {
    const f = await start();
    try {
      f.type("ab\x7f\x7f");
      await f.line();
      expect(f.sent()).toEqual(["a", "ab", "a", ""]);
    } finally {
      await f.close();
    }
  }, 30000);

  test("Enter on a row in a two-line command runs both lines with only the word completed", async () => {
    const f = await start();
    try {
      f.type("echo one");
      f.type(`${ESC}\r`);
      f.type("echo tw");
      await f.line();
      f.show(`2${SEP}two ${SEP}1`);
      f.type("\r");
      expect(await f.ran()).toBe("echo one\necho two ");
    } finally {
      await f.close();
    }
  }, 30000);

  test("Up and Down go to fish while the popup is hidden, and to the popup while its rows are for the line as it is", async () => {
    const f = await start();
    try {
      f.type("echo one");
      f.type(`${ESC}\r`);
      f.type("echo two");
      f.type(`${ESC}[A`);
      expect(await f.line()).toEqual({ line: "echo one\necho two", cursor: 8 });
      f.type(`${ESC}[B`);
      expect(await f.line()).toEqual({ line: "echo one\necho two", cursor: 17 });
      expect(f.hides()).toBe(2);
      f.show("");
      f.type(`${ESC}[A${ESC}[B`);
      expect(await f.line()).toEqual({ line: "echo one\necho two", cursor: 17 });
      expect({ keys: f.keys(), hides: f.hides() }).toEqual({ keys: ["up", "down"], hides: 2 });
    } finally {
      await f.close();
    }
  }, 30000);

  test("after Ctrl-Left or Ctrl-Right, Up and Down move the cursor in fish and close the popup for the old line", async () => {
    const f = await start();
    try {
      f.type("echo one");
      f.type(`${ESC}\r`);
      f.type("echo two");
      await f.line();
      f.show("");
      f.type(`${ESC}[1;5D${ESC}[A`);
      expect(await f.line()).toEqual({ line: "echo one\necho two", cursor: 5 });
      f.show("");
      f.type(`${ESC}[1;5C${ESC}[B`);
      expect(await f.line()).toEqual({ line: "echo one\necho two", cursor: 17 });
      expect({ keys: f.keys(), hides: f.hides() }).toEqual({ keys: [], hides: 2 });
    } finally {
      await f.close();
    }
  }, 30000);
});

describe.skipIf(!fish)("fish shown flag", () => {
  test("a missing shell folder gives no warning about the flag, and an existing one gets 0 written and 1 read back", () => {
    const dir = mkdtempSync("/tmp/fx");
    const folder = join(dir, "shell");
    const run = (lines: string[]) => {
      const done = Bun.spawnSync(
        [
          fish!,
          "--no-config",
          "-c",
          [
            `set -g _figxit_dir ${folder}`,
            "set -g _figxit_pid $fish_pid; set -g _figxit_lost 0; set -g _figxit_bound 1; set -g _figxit_turn 0; set -g _figxit_restore 1; set -g _figxit_sep \\x1f",
            ...["connect", "hooks", "keys"].map((name) => `source ${root}/shell/fish/${name}.fish`),
            "function _figxit_send; end; function _figxit_open; end; function _figxit_aliases; end; function _figxit_watch; end",
            "function _figxit_pass; end; function _figxit_hook; end; function _figxit_state; end",
            ...lines,
          ].join("\n"),
        ],
        { env: { PATH: "/usr/bin:/bin", HOME: dir, XDG_CONFIG_HOME: join(dir, "config"), XDG_DATA_HOME: join(dir, "data"), LANG: "en_US.UTF-8" } },
      );
      return { out: done.stdout.toString().trim().split("\n"), warned: done.stderr.toString().includes(`${folder}/shown`) };
    };
    try {
      const gone = run(["_figxit_shown; _figxit_prompt; _figxit_cancel; _figxit_recalled; _figxit_clear; _figxit_esc x; _figxit_blur; set _figxit_restore 1; _figxit_focus; echo done"]);
      mkdirSync(folder);
      const there = run([
        "_figxit_shown; or echo none",
        "_figxit_prompt; echo prompt (cat $_figxit_dir/shown)",
        "echo 1 >$_figxit_dir/shown; _figxit_shown; and echo read",
        "_figxit_cancel; echo cancel (cat $_figxit_dir/shown)",
        "echo 1 >$_figxit_dir/shown; _figxit_recalled; echo recalled (cat $_figxit_dir/shown)",
        "echo 1 >$_figxit_dir/shown; _figxit_clear; echo clear (cat $_figxit_dir/shown)",
        "echo 1 >$_figxit_dir/shown; _figxit_esc x; echo esc (cat $_figxit_dir/shown)",
      ]);
      expect({ gone, there }).toEqual({ gone: { out: ["done"], warned: false }, there: { out: ["none", "prompt 0", "read", "cancel 0", "recalled 0", "clear 0", "esc 0"], warned: false } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("terminal name in the shell's hello", () => {
  const NAMES = [
    { TERM_PROGRAM: "", KITTY_WINDOW_ID: "1", ALACRITTY_WINDOW_ID: "" },
    { TERM_PROGRAM: "", KITTY_WINDOW_ID: "", ALACRITTY_WINDOW_ID: "1" },
    { TERM_PROGRAM: "herdr", KITTY_WINDOW_ID: "1", ALACRITTY_WINDOW_ID: "" },
  ];

  const hello = (command: string[], script: string[]) =>
    NAMES.map((names) => {
      const run = Bun.spawnSync([...command, script.join("\n")], { env: { PATH: process.env.PATH ?? "", HOME: work, LANG: "en_US.UTF-8", ...names } });
      return run.stdout.toString().split("\x1f")[5] ?? "";
    });

  test("zsh sends kitty or alacritty when TERM_PROGRAM is empty, and TERM_PROGRAM when it is set", () => {
    const got = hello(
      ["zsh", "-f", "-c"],
      [
        "_figxit_sep=$'\\x1f' _figxit_fd= _figxit_retry=0 _figxit_sock=/nonexistent",
        "zsocket() { REPLY=9 }",
        "zle() { : }",
        '_figxit_send() { print -r -- "$1" }',
        body("shell/zsh/connect.zsh", "_figxit_hello"),
        body("shell/zsh/connect.zsh", "_figxit_connect"),
        "_figxit_connect",
      ],
    );
    expect(got).toEqual(["kitty", "alacritty", "herdr"]);
  });

  test.skipIf(!bash)("bash sends kitty or alacritty when TERM_PROGRAM is empty, and TERM_PROGRAM when it is set", () => {
    const got = hello(
      [bash!, "--norc", "-c"],
      [
        "_figxit_sep=$'\\x1f' _figxit_out= _figxit_retry=0 _figxit_run=(cat)",
        "_figxit_send() { printf '%s\\n' \"$1\"; }",
        body("shell/bash/connect.bash", "_figxit_hello"),
        body("shell/bash/connect.bash", "_figxit_open"),
        "_figxit_open",
      ],
    );
    expect(got).toEqual(["kitty", "alacritty", "herdr"]);
  });

  test.skipIf(!fish)("fish sends kitty or alacritty when TERM_PROGRAM is empty, and TERM_PROGRAM when it is set", () => {
    const dir = mkdtempSync(join(work, "hello-"));
    const got = hello(
      [fish!, "--no-config", "-c"],
      [
        `set -g _figxit_sep \\x1f; set -g _figxit_pid; set -g _figxit_retry 0; set -g _figxit_turn 0; set -g _figxit_lost 0; set -g _figxit_dir ${dir}; set -g _figxit_home ${dir}`,
        "function _figxit_command; echo true; end",
        "function _figxit_send; printf '%s\\n' $argv[1]; end",
        readFileSync(join(root, "shell/fish/connect.fish"), "utf8").match(/^function _figxit_open\n[\s\S]*?\nend$/m)![0],
        "_figxit_open",
      ],
    );
    expect(got).toEqual(["kitty", "alacritty", "herdr"]);
  });
});

describe.skipIf(!fish)("fish bridge restart", () => {
  test("replaces a stopped bridge at the prompt, and leaves another stopped process with the old pid alone", () => {
    const dir = mkdtempSync(join(work, "restart-"));
    const pids: number[] = [];
    try {
      const run = Bun.spawnSync([
        fish!,
        "--no-config",
        "-c",
        [
          `set -g _figxit_bound 1; set -g _figxit_turn 0; set -g _figxit_dir ${dir}`,
          "function _figxit_open; return 1; end",
          readFileSync(join(root, "shell/fish/hooks.fish"), "utf8").match(/^function _figxit_prompt [\s\S]*?\nend$/m)![0],
          `set -l bridge (command sh -c 'sh -c "sleep 5; :" sh --dir "$0" "$1" >/dev/null 2>&1 & echo $!' $_figxit_dir $fish_pid)`,
          `set -l other (command sh -c 'sleep 5 >/dev/null 2>&1 & echo $!')`,
          "echo PIDS $bridge $other",
          "command kill -STOP $bridge $other",
          "for pid in $bridge $other; while not string match -q 'T*' -- (command ps -o stat= -p $pid); end; end",
          "set -g _figxit_lost 1; set -g _figxit_pid $other; _figxit_prompt",
          'echo "OTHER [$_figxit_pid]" (command ps -o stat= -p $other)',
          "set -g _figxit_lost 1; set -g _figxit_pid $bridge; _figxit_prompt",
          'echo "BRIDGE [$_figxit_pid]" (command ps -o stat= -p $bridge)',
        ].join("\n"),
      ], { timeout: 15000 });
      const out = run.stdout.toString();
      pids.push(...(/PIDS (\d+) (\d+)/.exec(out)?.slice(1).map(Number) ?? []));
      expect(out).toContain(`OTHER [${pids[1]}] T`);
      expect(out).toMatch(/^BRIDGE \[\]( [^T]\S*)?$/m);
    } finally {
      for (const pid of pids) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }
    }
  }, 20000);
});

describe("zsh preview after the cursor", () => {
  const SEP = "\x1f";
  const dir = join(work, "preview");
  const zdot = join(dir, "zdot");
  const dump = join(dir, "dump");
  const memo = Bun.spawnSync(["zsh", "-fc", "autoload is-at-least; is-at-least 5.9 && print -n ' memo=figxit'"]).stdout.toString();
  mkdirSync(zdot, { recursive: true });
  const rc = [
    "PS1='> '",
    `source ${root}/shell/zsh/figxit.zsh`,
    `_dump() { print -r -- "POST [$POSTDISPLAY] HL [$region_highlight]" >>${dump} }`,
    "_auto() { POSTDISPLAY=' auto' }",
    "_wipe() { region_highlight=() }",
    "zle -N _dump; zle -N _auto; zle -N _wipe",
    "bindkey '^G' _dump; bindkey '^B' _auto; bindkey '^O' _wipe",
    "",
  ].join("\n");

  const RED = "_red() { region_highlight=(); (( $#BUFFER > 5 )) && region_highlight=(\"5 $#BUFFER fg=red\") }\n_insert() { zle .self-insert; _red }\nzle -N self-insert _insert\n";

  async function previewShell(ui = "inline", extra = "") {
    writeFileSync(join(zdot, ".zshrc"), `${rc}${extra}`);
    let client: Socket | undefined;
    const state = { received: "", out: "" };
    const sock = join(dir, "e.sock");
    rmSync(dump, { force: true });
    const server = Bun.listen({
      unix: sock,
      socket: {
        open(socket) {
          client = socket;
        },
        data(_socket, chunk) {
          state.received += Buffer.from(chunk).toString();
        },
      },
    });
    const proc = Bun.spawn(["zsh", "-d", "-i"], {
      cwd: dir,
      env: { PATH: "/usr/bin:/bin", HOME: dir, ZDOTDIR: zdot, FIGXIT_UI: ui, FIGXIT_BASE_URL: "http://127.0.0.1:9", FIGXIT_EARLIER_APP: "/nonexistent", FIGXIT_SOCK: sock, TERM: "xterm-256color", LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8" },
      terminal: {
        cols: 80,
        rows: 24,
        data(terminal, data) {
          const text = Buffer.from(data).toString();
          state.out += text;
          if (text.includes(`${ESC}[6n`)) terminal.write(`${ESC}[5;12R`);
        },
      },
    });
    const until = async (what: string, ok: () => boolean) => {
      for (const stop = performance.now() + 10000 * SCALE; !ok(); await Bun.sleep(10)) {
        if (performance.now() > stop) throw new Error(`no ${what}: ${JSON.stringify(state.out.slice(-300))}`);
      }
    };
    const dumped = async () => {
      const before = existsSync(dump) ? readFileSync(dump, "utf8").length : 0;
      proc.terminal!.write("\x07");
      await until("dump", () => existsSync(dump) && readFileSync(dump, "utf8").length > before);
      return readFileSync(dump, "utf8").slice(before).trim();
    };
    const frame = (line: string, preview: string) => `P${SEP}${[...line].length}${SEP}${line}${SEP}${ESC}7${ESC}[1B\rLIST${ESC}8${SEP}${preview}${SEP}fg=#6c707a\n`;
    const paint = async (preview: string, line = "make re") => {
      const from = state.out.length;
      client!.write(frame(line, preview));
      await until("list", () => state.out.slice(from).includes("LIST"));
    };
    const type = async (text: string, line: string) => {
      proc.terminal!.write(text);
      await until("line", () => state.received.includes(`${SEP}${line}${SEP}`));
    };
    await until("prompt", () => state.out.includes("> ") && client !== undefined);
    const close = () => {
      proc.kill(9);
      proc.terminal!.close();
      server.stop(true);
    };
    return { state, proc, client: () => client!, until, dumped, frame, paint, type, close };
  }

  test("shows the rest of the selected name in the muted color, and puts back the autosuggestion on close", async () => {
    const shell = await previewShell();
    try {
      await shell.type("make re", "make re");
      shell.proc.terminal!.write("\x02");
      await Bun.sleep(100);
      await shell.paint("lease");
      expect(shell.state.out).toContain(`${ESC}[38;2;108;112;122ml`);
      expect(await shell.dumped()).toBe(`POST [lease] HL [7 12 fg=#6c707a${memo}]`);
      shell.proc.terminal!.write("\x0f");
      await Bun.sleep(100);
      expect(await shell.dumped()).toBe(`POST [lease] HL [7 12 fg=#6c707a${memo}]`);
      shell.client().write(`S${SEP}0\n`);
      await Bun.sleep(200);
      expect(await shell.dumped()).toBe("POST [ auto] HL []");
    } finally {
      shell.close();
    }
  });

  const marks = (line: string, preview: string, word: number) => `W${SEP}${[...line].length}${SEP}${line}${SEP}${preview}${SEP}fg=#6c707a${SEP}${word}${SEP}fg=#112233\n`;

  test("in IDE-style the rest of the name shows too, and a highlighter's red on the typed word comes back on close", async () => {
    const shell = await previewShell("ide", RED);
    const ghost = `fg=#6c707a${memo}`;
    const typed = `fg=#112233${memo}`;
    const settled = async (send: string) => {
      shell.client().write(send);
      await Bun.sleep(200);
      return shell.dumped();
    };
    try {
      await shell.type("make st", "make st");
      expect(await shell.dumped()).toBe("POST [] HL [5 7 fg=red]");
      const from = shell.state.out.length;
      expect(await settled(`S${SEP}1\n${marks("make st", "ats", 2)}`)).toBe(`POST [ats] HL [5 7 fg=red 7 10 ${ghost} 5 7 ${typed}]`);
      expect(shell.state.out.slice(from)).toContain(`${ESC}[38;2;17;34;51mt`);
      expect(shell.state.out.slice(from)).not.toContain(`${ESC}[J`);
      expect(await settled(marks("make st", "op", 2))).toBe(`POST [op] HL [5 7 fg=red 7 9 ${ghost} 5 7 ${typed}]`);
      await shell.type("o", "make sto");
      expect(await shell.dumped()).toBe(`POST [p] HL [5 8 fg=red 8 9 ${ghost} 5 8 ${typed}]`);
      expect(await settled(marks("make st", "ats", 2))).toContain("POST [p]");
      expect(await settled(marks("make sto", "", 3))).toBe(`POST [] HL [5 8 fg=red 5 8 ${typed}]`);
      expect(await settled(`S${SEP}0\n`)).toBe("POST [] HL [5 8 fg=red]");
    } finally {
      shell.close();
    }
  });

  test("closing the list is one synchronized update, so the cursor stays in place", async () => {
    const shell = await previewShell();
    try {
      await shell.type("make re", "make re");
      await shell.paint("");
      const from = shell.state.out.length;
      shell.client().write(`S${SEP}0\n`);
      await shell.until("erase", () => shell.state.out.slice(from).includes(`${ESC}[J`));
      await Bun.sleep(100);
      expect(shell.state.out.slice(from)).toContain(`${ESC}[?2026h${ESC}7${ESC}[1B\r${ESC}[J${ESC}8${ESC}[?2026l`);
    } finally {
      shell.close();
    }
  });

  test("typing the next letter of the preview keeps the rest of it, and a different letter clears it before the engine answers", async () => {
    const shell = await previewShell();
    try {
      await shell.type("make re", "make re");
      await shell.paint("lease");
      await shell.type("l", "make rel");
      expect(await shell.dumped()).toBe(`POST [ease] HL [8 12 fg=#6c707a${memo}]`);
      await shell.type("x", "make relx");
      expect(await shell.dumped()).toBe("POST [] HL []");
    } finally {
      shell.close();
    }
  });

  test("a list that arrives while a key that leaves the line alone is waiting still shows", async () => {
    const shell = await previewShell();
    try {
      await shell.type("make re", "make re");
      const from = shell.state.out.length;
      process.kill(shell.proc.pid, "SIGSTOP");
      shell.client().write(shell.frame("make re", "lease"));
      await Bun.sleep(100);
      shell.proc.terminal!.write("\x07");
      await Bun.sleep(100);
      process.kill(shell.proc.pid, "SIGCONT");
      await shell.until("list", () => shell.state.out.slice(from).includes("LIST"));
      expect(await shell.dumped()).toBe(`POST [lease] HL [7 12 fg=#6c707a${memo}]`);
    } finally {
      shell.close();
    }
  });

  test("typing ahead never shows the list or preview for an older line", async () => {
    const shell = await previewShell();
    try {
      await shell.type("make s", "make s");
      const from = shell.state.out.length;
      process.kill(shell.proc.pid, "SIGSTOP");
      shell.client().write(shell.frame("make s", "moke"));
      await Bun.sleep(100);
      shell.proc.terminal!.write("t");
      await Bun.sleep(100);
      process.kill(shell.proc.pid, "SIGCONT");
      await shell.until("next line", () => shell.state.received.includes(`${SEP}make st${SEP}`));
      await Bun.sleep(200);
      expect(shell.state.out.slice(from)).not.toContain("LIST");
      expect(await shell.dumped()).toBe("POST [] HL []");
    } finally {
      shell.close();
    }
  });
});

describe("terminal background", () => {
  const SEP = "\x1f";
  const dir = join(work, "shade");
  const zdot = join(dir, "zdot");
  mkdirSync(zdot, { recursive: true });
  writeFileSync(join(zdot, ".zshrc"), ["PS1='> '", `source ${root}/shell/zsh/figxit.zsh`, ""].join("\n"));

  async function hello(extra: Record<string, string>) {
    let received = "";
    let out = "";
    const sock = join(dir, "e.sock");
    const server = Bun.listen({
      unix: sock,
      socket: {
        open() {},
        data(_socket, chunk) {
          received += Buffer.from(chunk).toString();
        },
      },
    });
    const proc = Bun.spawn(["zsh", "-d", "-i"], {
      cwd: dir,
      env: { PATH: "/usr/bin:/bin", HOME: dir, ZDOTDIR: zdot, FIGXIT_UI: "inline", FIGXIT_BASE_URL: "http://127.0.0.1:9", FIGXIT_EARLIER_APP: "/nonexistent", FIGXIT_SOCK: sock, TERM: "xterm-256color", LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8", ...extra },
      terminal: {
        cols: 80,
        rows: 24,
        data(terminal, data) {
          const text = Buffer.from(data).toString();
          out += text;
          if (text.includes(`${ESC}]11;?\x07`)) terminal.write(`${ESC}]11;rgb:f3f3/f4f4/f8f8\x07`);
          if (text.includes(`${ESC}]10;?\x07`)) terminal.write(`${ESC}]10;rgb:2020/2121/2424\x07`);
          if (text.includes(`${ESC}[5n`)) terminal.write(`${ESC}[0n`);
          if (text.includes(`${ESC}[6n`)) terminal.write(`${ESC}[5;3R`);
        },
      },
    });
    try {
      for (const stop = performance.now() + 10000 * SCALE; !received.includes("rgb:"); await Bun.sleep(10)) {
        if (performance.now() > stop) throw new Error(`no color: ${JSON.stringify(out.slice(-300))}`);
      }
      proc.terminal!.write("ls");
      for (const stop = performance.now() + 10000 * SCALE; !received.includes(`${SEP}ls${SEP}`); await Bun.sleep(10)) {
        if (performance.now() > stop) throw new Error(`no line: ${JSON.stringify(received.slice(-300))}`);
      }
      const lines = received.split("\n");
      return { fields: lines.findLast((l) => l.startsWith("H"))!.split(SEP), asked: out.includes(`${ESC}]11;?`), line: lines.findLast((l) => l.startsWith("E"))!.split(SEP)[3] };
    } finally {
      proc.kill(9);
      proc.terminal!.close();
      server.stop(true);
    }
  }

  test("zsh asks the terminal for its background and text colors and sends them in the hello", async () => {
    const { fields, asked, line } = await hello({});
    expect(asked).toBe(true);
    expect(fields.at(-3)).toBe("");
    expect(fields.at(-2)).toBe("rgb:f3f3/f4f4/f8f8 rgb:2020/2121/2424");
    expect(line).toBe("ls");
  });

  test("zsh also asks when COLORFGBG is set, which only names color slots", async () => {
    const { fields, asked } = await hello({ COLORFGBG: "0;15" });
    expect(asked).toBe(true);
    expect(fields.slice(-3, -1)).toEqual(["0;15", "rgb:f3f3/f4f4/f8f8 rgb:2020/2121/2424"]);
  });

  const COLORS = `${ESC}]11;rgb:f3f3/f4f4/f8f8\x07${ESC}]10;rgb:2020/2121/2424\x07${END}`;

  async function early(shell: string, answer: (terminal: Bun.Terminal, asked: string) => void, engine: (line: string) => string = () => "", setup = "") {
    const home = mkdtempSync(join(work, "early-"));
    const ran = join(home, "ran");
    const sock = join(home, "e.sock");
    const rc = join(home, "rc.bash");
    writeFileSync(ran, "");
    writeFileSync(join(home, "stopped"), "");
    writeFileSync(rc, `PS1='> '\nHISTFILE=\nsource ${root}/shell/bash/figxit.bash\n${setup}\n`);
    let received = "";
    let screen = "";
    const server = Bun.listen({
      unix: sock,
      socket: {
        data(socket, chunk) {
          const text = Buffer.from(chunk).toString();
          received += text;
          for (const line of text.split("\n")) socket.write(engine(line));
        },
      },
    });
    const proc = Bun.spawn(shell === "zsh" ? ["zsh", "-d", "-i"] : [bash!, "--noprofile", "--rcfile", rc, "-i"], {
      cwd: home,
      env: { PATH: "/usr/bin:/bin", HOME: home, ZDOTDIR: zdot, FIGXIT_HOME: root, FIGXIT_UI: "inline", FIGXIT_EARLIER_APP: "/nonexistent", FIGXIT_SOCK: sock, FIGXIT_HELPER_SOCK: join(home, "h.sock"), FIGXIT_BRIDGE: `${process.execPath} ${root}/engine/src/main.ts bridge`, INPUTRC: "/dev/null", TERM: "xterm-256color", LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8", FX_RAN: ran },
      terminal: {
        cols: 120,
        rows: 24,
        data(terminal, data) {
          const text = Buffer.from(data).toString();
          screen += text;
          answer(terminal, text);
        },
      },
    });
    return {
      type: (keys: string) => proc.terminal!.write(keys),
      ran: () => readFileSync(ran, "utf8"),
      screen: () => screen,
      received: () => received.split("\n"),
      color: () => received.split("\n").findLast((line) => line.startsWith("H"))?.split(SEP).at(-2),
      async until(what: string, ok: () => boolean) {
        if (!(await until(ok, 10000 * SCALE))) throw new Error(`no ${what}: ran ${JSON.stringify(readFileSync(ran, "utf8"))}, screen ${JSON.stringify(screen.slice(-300))}`);
      },
      stop() {
        proc.kill(9);
        proc.terminal!.close();
        server.stop(true);
      },
    };
  }

  for (const shell of ["zsh", "bash"]) {
    for (const when of ["at once", "late", "in pieces", "never"]) {
      test.skipIf(shell === "bash" && !bash)(`${shell} runs what you typed before its first prompt, in order, when the terminal answers the color question ${when}`, async () => {
        let pieces = Promise.resolve();
        let release = () => {};
        const z = await early(shell, (terminal, asked) => {
          if (!asked.includes(`${ESC}]11;?`)) return;
          if (when === "at once") terminal.write(COLORS);
          if (when === "late") release = () => terminal.write(COLORS);
          if (when === "in pieces")
            pieces = (async () => {
              for (const key of COLORS) {
                terminal.write(key);
                await Bun.sleep(5);
              }
            })();
        });
        const forProgram = shell === "zsh" || process.platform === "darwin";
        try {
          z.type(`echo one >> $FX_RAN\r${forProgram ? "head -1 >> $FX_RAN\rñ 日本\r" : ""}echo three >> $FX_RAN\r`);
          await z.until("typed lines", () => z.ran().includes("three"));
          await z.until("color question", () => z.screen().includes(`${ESC}]11;?`));
          release();
          await pieces;
          if (when !== "never") await z.until("color", () => z.color() === "rgb:f3f3/f4f4/f8f8 rgb:2020/2121/2424");
          z.type(`${ESC}[200~echo four >> $FX_RAN\necho five >> $FX_RAN${ESC}[201~\r`);
          await z.until("pasted lines", () => z.ran().includes("five"));
          expect(z.ran()).toBe(`one\n${forProgram ? "ñ 日本\n" : ""}three\nfour\nfive\n`);
          expect(z.screen()).not.toContain("rgb:");
        } finally {
          z.stop();
        }
      }, 40000);
    }

    test.skipIf(shell === "bash" && !bash)(`${shell}: a list closed with Ctrl-L stays closed when a slow color answer arrives`, async () => {
      let release = () => {};
      const z = await early(shell, (terminal, asked) => {
        if (asked.includes(`${ESC}]11;?`)) release = () => terminal.write(COLORS);
      });
      try {
        await z.until("color question", () => z.screen().includes(`${ESC}]11;?`));
        z.type("ls");
        const edits = () => z.received().filter((line) => line.startsWith(`E${SEP}`));
        await z.until("line", () => edits().at(-1)?.split(SEP)[3] === "ls");
        z.type("\x0c");
        await z.until("close", () => z.received().at(-2) === "N");
        const before = edits().length;
        release();
        await z.until("color", () => z.color() === "rgb:f3f3/f4f4/f8f8 rgb:2020/2121/2424");
        await Bun.sleep(200);
        expect(edits().length).toBe(before);
        z.type("x");
        await z.until("next line", () => edits().at(-1)?.split(SEP)[3] === "lsx");
      } finally {
        z.stop();
      }
    }, 40000);

    test.skipIf(shell === "bash" && !bash)(`${shell} sends the line when the color answer arrives right behind the last key`, async () => {
      const z = await early(shell, () => {});
      try {
        await z.until("color question", () => z.screen().includes(`${ESC}]11;?`));
        z.type(`ls${COLORS}`);
        await z.until("line", () => z.received().some((line) => line.startsWith(`E${SEP}`) && line.split(SEP)[3] === "ls"));
        await z.until("color", () => z.color() === "rgb:f3f3/f4f4/f8f8 rgb:2020/2121/2424");
        expect(z.screen()).not.toContain("rgb:");
      } finally {
        z.stop();
      }
    }, 40000);

    test.skipIf(shell === "bash" && !bash)(`${shell} tells a slow color answer from the cursor answer right behind it`, async () => {
      const z = await early(
        shell,
        (terminal, asked) => {
          if (asked.includes(`${ESC}[6n`)) terminal.write(`${COLORS}${ESC}[?62;22c${ESC}[5;12R${END}`);
        },
        (line) => (line.startsWith(`E${SEP}`) ? `Q${SEP}7\n` : ""),
      );
      try {
        await z.until("color question", () => z.screen().includes(`${ESC}]11;?`));
        z.type("ls");
        await z.until("cursor", () => z.received().some((line) => line.startsWith(`C${SEP}7${SEP}5${SEP}12${SEP}`)));
        await z.until("color", () => z.color() === "rgb:f3f3/f4f4/f8f8 rgb:2020/2121/2424");
        expect(z.screen()).not.toContain("rgb:");
      } finally {
        z.stop();
      }
    }, 40000);
  }

  test.skipIf(!bash)("bash keeps what you type during the color question, in order, where the system can't hand keys back", async () => {
    const z = await early("bash", () => {}, () => "", "_figxit_retype() { return 1; }");
    try {
      await z.until("color question", () => z.screen().includes(`${ESC}]11;?`));
      for (const key of "echo one >> $FX_RAN\recho two >> $FX_RAN\recho 'ñ' >> $FX_RAN\r") {
        z.type(key);
        await Bun.sleep(15);
      }
      await z.until("typed lines", () => z.ran().includes("ñ"));
      expect(z.ran()).toBe("one\ntwo\nñ\n");
    } finally {
      z.stop();
    }
  }, 40000);

  test.skipIf(!bash)("bash asks the terminal for its background and text colors and sends them in the hello", async () => {
    const z = await early("bash", (terminal, asked) => {
      if (asked.includes(`${ESC}]11;?`)) terminal.write(COLORS.replaceAll("\x07", `${ESC}\\`));
    });
    try {
      await z.until("color", () => z.color() === "rgb:f3f3/f4f4/f8f8 rgb:2020/2121/2424");
    } finally {
      z.stop();
    }
  }, 40000);
});

describe("shell scripts from a source checkout", () => {
  function checkout(name: string, source: boolean) {
    const tree = join(work, name);
    cpSync(join(root, "shell"), join(tree, "shell"), { recursive: true });
    if (source) {
      mkdirSync(join(tree, "engine/src"), { recursive: true });
      writeFileSync(join(tree, "engine/src/main.ts"), "");
    }
    mkdirSync(join(tree, "state/aliases"), { recursive: true });
    writeFileSync(join(tree, "state/stopped"), "");
    return tree;
  }

  async function prompt(argv: string[], tree: string, env: Record<string, string>) {
    let out = "";
    const proc = Bun.spawn(argv, {
      cwd: tree,
      env: { PATH: "/usr/bin:/bin", HOME: tree, FIGXIT_SOCK: join(tree, "state/e.sock"), TERM: "xterm-256color", LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8", ...env },
      terminal: {
        cols: 80,
        rows: 24,
        data(terminal, data) {
          const text = Buffer.from(data).toString();
          out += text;
          if (text.includes(`${ESC}[6n`)) terminal.write(`${ESC}[5;3R`);
        },
      },
    });
    const until = async (what: string, ok: () => boolean) => {
      for (const stop = performance.now() + 10000 * SCALE; !ok(); await Bun.sleep(20)) {
        if (performance.now() > stop) throw new Error(`no ${what}: ${JSON.stringify(out.slice(-300))}`);
      }
    };
    await until("prompt", () => out.includes("> "));
    const run = async (line: string, want: string) => {
      const from = out.length;
      proc.terminal!.write(`${line}\r`);
      await until(want, () => out.slice(from).includes(want));
      return out.slice(from);
    };
    const close = () => {
      proc.kill(9);
      proc.terminal!.close();
    };
    return { run, close };
  }

  function edit(file: string, ahead: number) {
    appendFileSync(file, "\n_figxit_probe() { echo PROBE-$1; }\n");
    const later = new Date(Date.now() + ahead);
    utimesSync(file, later, later);
  }

  for (const source of [true, false]) {
    const from = source ? "a source checkout" : "an install";
    test(`zsh from ${from} picks up a new script at the next prompt`, async () => {
      const tree = checkout(`zsh-${source}`, source);
      writeFileSync(join(tree, ".zshrc"), `PS1='> '\nsource ${tree}/shell/zsh/figxit.zsh\n`);
      const shell = await prompt(["zsh", "-d", "-i"], tree, { ZDOTDIR: tree });
      try {
        edit(join(tree, "shell/zsh/keys.zsh"), 5000);
        await shell.run("", "> ");
        await shell.run("_figxit_probe ok", "PROBE-ok");
      } finally {
        shell.close();
      }
    }, 20000);

    test.skipIf(!bash)(`bash from ${from} picks up a new script at the next prompt`, async () => {
      const tree = checkout(`bash-${source}`, source);
      writeFileSync(join(tree, "bashrc"), `PS1='> '\nsource ${tree}/shell/bash/figxit.bash\n`);
      const shell = await prompt([bash!, "--noprofile", "--rcfile", join(tree, "bashrc"), "-i"], tree, {});
      try {
        await Bun.sleep(50);
        edit(join(tree, "shell/bash/keys.bash"), 0);
        await shell.run("", "> ");
        await shell.run("_figxit_probe ok", "PROBE-ok");
      } finally {
        shell.close();
      }
    }, 20000);
  }
});

describe("the state folder is emptied while a shell is open", () => {
  const shells: [string, string | null | undefined, (home: string) => string[]][] = [
    ["zsh", "zsh", () => ["zsh", "-d", "-i"]],
    ["bash", bash, (home) => [bash!, "--noprofile", "--rcfile", join(home, "bashrc"), "-i"]],
    ["fish", fish, (home) => [fish!, "--no-config", "-i", "-C", `source ${root}/shell/fish/figxit.fish; cd ${home}`]],
  ];
  for (const [name, found, command] of shells) {
    test.skipIf(!found)(
      `${name}: the shell reports its commands again to the next engine`,
      async () => {
        const home = mkdtempSync(join(work, "w-"));
        const sock = join(home, "e.sock");
        writeFileSync(join(home, "stopped"), "");
        writeFileSync(join(home, ".zshrc"), `PS1='> '\nsource ${root}/shell/zsh/figxit.zsh\n`);
        writeFileSync(join(home, "bashrc"), `PS1='> '\nsource ${root}/shell/bash/figxit.bash\n`);
        const env = { ...pinnedEnv(home), ZDOTDIR: home, INPUTRC: "/dev/null", TERM: "xterm", FIGXIT_UI: "inline", FIGXIT_BASE_URL: "http://127.0.0.1:9", FIGXIT_EARLIER_APP: "/nonexistent", FIGXIT_SOCK: sock, FIGXIT_HELPER_SOCK: join(home, "h.sock"), FIGXIT_BRIDGE: `${process.execPath} run ${root}/engine/src/main.ts bridge` };
        const engine = () => Bun.spawn([process.execPath, join(root, "engine/src/main.ts"), "daemon"], { env, stdout: "ignore", stderr: "ignore" });
        let daemon = engine();
        expect(await until(() => existsSync(sock))).toBe(true);
        const proc = Bun.spawn(command(home), { cwd: home, env, terminal: { cols: 100, rows: 30, data: (terminal, data) => void (/\x1b\[0?c/.test(Buffer.from(data).toString("latin1")) && terminal.write("\x1b[?62c")) } });
        const report = join(home, "aliases", `${proc.pid}.commands`);
        const reported = async () => {
          for (const stop = performance.now() + 20_000; !existsSync(report); await Bun.sleep(500)) {
            if (performance.now() > stop) return false;
            proc.terminal!.write("\r");
          }
          return true;
        };
        try {
          expect(await reported()).toBe(true);
          daemon.kill();
          await daemon.exited;
          rmSync(join(home, "aliases"), { recursive: true });
          rmSync(sock, { force: true });
          daemon = engine();
          expect(await until(() => existsSync(join(home, "aliases")))).toBe(true);
          expect(await reported()).toBe(true);
        } finally {
          proc.kill("SIGKILL");
          daemon.kill();
        }
      },
      60000,
    );
  }
});
