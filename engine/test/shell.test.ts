import { describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Socket } from "bun";
import { parseAliases } from "../src/aliases";
import { QUERY } from "../src/bridge";

const root = join(import.meta.dir, "../..");
const work = mkdtempSync(join(tmpdir(), "figxit-shell-"));
const ESC = "\x1b";
const ITERM = `${ESC}[4;777;987t${ESC}]1337;ReportCellSize=21.0;8.0;1.0${ESC}\\`;
const ITERM_BOTH = `${ESC}[4;777;987t${ESC}[6;21;8t${ESC}]1337;ReportCellSize=20.5;8.0\x07`;
const PLAIN = `${ESC}[4;600;960t${ESC}[6;20;8t`;
const END = `${ESC}[0n`;

function body(file: string, name: string): string {
  const found = new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?\\n\\}$`, "m").exec(readFileSync(join(root, file), "utf8"));
  if (!found) throw new Error(`${name} is not in ${file}`);
  return found[0];
}

function result(out: string): { sent: string; left: string } {
  return { sent: /SENT ([^\r\n]*)/.exec(out)?.[1] ?? "", left: /LEFT \[([^\]]*)\]/.exec(out)?.[1] ?? "" };
}

const fish = Bun.which("fish");
const bash = ["/opt/homebrew/bin/bash", "/usr/local/bin/bash", Bun.which("bash") ?? ""].find((path) => {
  if (!path) return false;
  try {
    return Number(Bun.spawnSync([path, "-c", "echo ${BASH_VERSINFO[0]}"]).stdout.toString()) >= 5;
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
      "typeset -g _figxit_sep=$'\\x1f' _figxit_asked=${FX_ASKED-7} _figxit_cell= _figxit_typed=",
      "typeset -gi _figxit_reports=${FX_REPORTS:-1} _figxit_seen=${FX_SEEN:-0} _figxit_ends=${FX_ENDS:-1}",
      "typeset -gF _figxit_wait=${FX_WAIT:-1}",
      "COLUMNS=120 LINES=35",
      '_figxit_send() { print -r -- "SENT ${1//$_figxit_sep/|}" }',
      body("shell/zsh/cursor.zsh", "_figxit_report"),
      "print -r -- READY",
      "repeat ${FX_RUNS:-1}; do",
      "  _figxit_report $FX_MODE",
      '  print -r -- "LEFT [$REPLY] REPORTS $_figxit_reports STATUS $?"',
      "  _figxit_asked=${_figxit_asked:-8}",
      "done",
      "local rest= c",
      "while read -s -k 1 -t 0.3 c; do rest+=$c; done",
      'print -r -- "REST [$rest]"',
      'print -r -- "TYPED [$_figxit_typed] ENDS $_figxit_ends"',
      "",
    ].join("\n"),
  );

  const STATES: Record<string, string> = { "1": "on", "0": "paused", "-1": "off" };

  async function read(chunks: (string | number)[], env: Record<string, string> = {}) {
    let out = "";
    const started = performance.now();
    let answered = 0;
    const proc = Bun.spawn(["zsh", "-f", script], {
      env: { ...process.env, ...env },
      terminal: {
        cols: 120,
        rows: 35,
        data: (_terminal, data) => {
          out += Buffer.from(data).toString("latin1");
          if (!answered && out.includes("LEFT [")) answered = performance.now() - started;
        },
      },
    });
    for (const stop = performance.now() + 10000; !out.includes("READY") && performance.now() < stop; ) await Bun.sleep(5);
    for (const chunk of chunks) {
      if (typeof chunk === "number") await Bun.sleep(chunk);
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

  test("waits for a cursor position that comes 300 ms after the first reply", async () => {
    const { sent, left } = await read(["62c", 300, `${ESC}[5;12R${END}`]);
    expect({ sent, left }).toEqual({ sent: ["C|7|5|12|120|35|"], left: [" on"] });
  });

  test("keeps reports on after a reply that comes too late", async () => {
    const { sent, left } = await read(["62c", 250, `62c${ESC}[5;12R${END}`], { FX_WAIT: "0.2", FX_RUNS: "2", FX_SEEN: "1" });
    expect({ sent, left }).toEqual({ sent: ["C|7", "C|8|5|12|120|35|"], left: [" on", " on"] });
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

  test("turns reports off when the terminal answers without a cursor position", async () => {
    const { sent, left } = await read([`62cxy${END}`]);
    expect({ sent, left }).toEqual({ sent: ["C|7"], left: ["xy off"] });
  });

  test("turns reports off when the terminal does not answer at all", async () => {
    const { left } = await read([], { FX_WAIT: "0.2", FX_MODE: "drain" });
    expect(left).toEqual([" off"]);
  });

  test("turns reports back on when a reply comes after the shell stopped asking", async () => {
    const { sent, left } = await read([`62c${ESC}[5;12R${END}`], { FX_REPORTS: "-1", FX_ASKED: "" });
    expect({ sent, left }).toEqual({ sent: [], left: [" on"] });
  });

  test("right after asking, reads the end marker that follows the cursor position", async () => {
    const { sent, left, rest } = await read([`${ESC}[?62c${ESC}[5;12R`, 100, `${END}x`], { FX_MODE: "ask" });
    expect({ sent, left, rest }).toEqual({ sent: ["C|7|5|12|120|35|"], left: [" on"], rest: "x" });
  });

  test("right after asking, keeps the keys typed before and inside the reply until the end marker comes", async () => {
    const { sent, left, rest, typed } = await read([`cd${ESC}[?62c${PLAIN}e${ESC}[5;12R${END}`], { FX_MODE: "ask" });
    expect({ sent, left, rest, typed }).toEqual({ sent: ["C|7|5|12|120|35|20|8|600|960"], left: [" on"], rest: END, typed: "cde" });
  });

  test("right after asking, keeps a lone Esc typed before or inside the reply", async () => {
    const { sent, rest, typed } = await read([`${ESC}${ESC}[?62c${ESC}${ESC}[5;12R${END}`], { FX_MODE: "ask" });
    expect({ sent, rest, typed }).toEqual({ sent: ["C|7|5|12|120|35|"], rest: END, typed: `${ESC}${ESC}` });
  });

  test("right after asking, holds keys typed just before the end marker and asks for a new marker", async () => {
    const { left, rest, typed, marked } = await read([`${ESC}[?62c${ESC}[5;12R`, 50, "x", 50, `${END}`], { FX_MODE: "ask" });
    expect({ left, rest, typed, marked }).toEqual({ left: [" on"], rest: "", typed: "x", marked: true });
  });

  test("right after asking, waits past the time limit for a reply that comes after typed keys", async () => {
    const { sent, left, rest, typed } = await read(["ab", 400, `${ESC}[?62c${ESC}[5;12R${END}`], { FX_MODE: "ask", FX_WAIT: "0.2", FX_SEEN: "1" });
    expect({ sent, left, rest, typed }).toEqual({ sent: ["C|7|5|12|120|35|"], left: [" on"], rest: END, typed: "ab" });
  });

  test("right after asking, stops at the time limit when nothing comes", async () => {
    const { sent, left, rest, typed } = await read([400, `${ESC}[?62c${ESC}[5;12R${END}`], { FX_MODE: "ask", FX_WAIT: "0.2", FX_SEEN: "1" });
    expect({ sent, left, rest, typed }).toEqual({ sent: ["C|7"], left: [" on"], rest: `${ESC}[?62c${ESC}[5;12R${END}`, typed: "" });
  });

  test("right after asking, waits past the time limit for an end marker that comes after typed keys", async () => {
    const { left, rest, typed, marked } = await read([`${ESC}[?62c${ESC}[5;12R`, 50, "x", 350, END], { FX_MODE: "ask", FX_WAIT: "0.2" });
    expect({ left, rest, typed, marked }).toEqual({ left: [" on"], rest: "", typed: "x", marked: true });
  });

  test("right after asking, holds keys and asks for a new end marker when the reply has no position", async () => {
    const { sent, left, typed, marked } = await read([`xy${ESC}[?62c${END}`], { FX_MODE: "ask" });
    expect({ sent, left, typed, marked }).toEqual({ sent: ["C|7"], left: [" off"], typed: "xy", marked: true });
  });

  test("right after asking, Ctrl-C still reads a late reply and reports the interrupt", async () => {
    const { sent, left, rest, status } = await read([50, "\x03", 400, `${ESC}[?62c${ESC}[5;12R${END}`], { FX_MODE: "ask", FX_WAIT: "0.2", FX_SEEN: "1" });
    expect({ sent, left, rest, status }).toEqual({ sent: ["C|7|5|12|120|35|"], left: [" on"], rest: END, status: [1] });
  });

  test("right after asking, a second Ctrl-C ends the wait after the time limit", async () => {
    const { sent, typed, status, answered } = await read(["ab", 300, "\x03", 100, "\x03"], { FX_MODE: "ask", FX_WAIT: "0.2", FX_SEEN: "1" });
    expect({ sent, typed, status }).toEqual({ sent: ["C|7"], typed: "ab", status: [1] });
    expect(answered).toBeGreaterThan(550);
    expect(answered).toBeLessThan(2000);
  });

  test("stops waiting for end markers after a reply without one", async () => {
    const { sent, ends } = await read([`${ESC}[?62c${ESC}[5;12R`, 400, `${ESC}[?62c${ESC}[5;12R`], { FX_MODE: "ask", FX_WAIT: "0.3", FX_RUNS: "2" });
    expect({ sent, ends }).toEqual({ sent: ["C|7|5|12|120|35|", "C|8|5|12|120|35|"], ends: "0" });
  });
});

describe("zsh cursor query", () => {
  const dir = join(work, "query");
  const fifo = join(dir, "engine");
  const other = join(dir, "other");
  const rc = join(dir, "rc.zsh");
  const figxit = readFileSync(join(root, "shell/zsh/figxit.zsh"), "utf8");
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
      "typeset -gi _figxit_reports=1 _figxit_seen=0 _figxit_ends=0 _figxit_visible=0 _figxit_held=0 _figxit_depth=0",
      "typeset -gA _figxit_orig _figxit_base",
      "typeset -g _figxit_last= _figxit_fd= _figxit_sock=$PWD/none.sock",
      `source ${root}/shell/zsh/connect.zsh`,
      `source ${root}/shell/zsh/cursor.zsh`,
      `source ${root}/shell/zsh/hooks.zsh`,
      `source ${root}/shell/zsh/keys.zsh`,
      "_figxit_connect() { return 0 }",
      "_figxit_bind() { }",
      "if [[ -n $FX_KEYS ]]; then",
      `  source ${root}/shell/zsh/bind.zsh`,
      /^typeset -gA _figxit_keys=\([\s\S]*?^\)$/m.exec(figxit)![0],
      ...figxit.match(/^zle -N .*$/gm)!,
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
      "zle -N _figxit_recv",
      "zle -N figxit-report",
      "zle -N figxit-report-end",
      "zle -N figxit-tab",
      "zle -N _fx_line",
      "bindkey '^[[?' figxit-report",
      "bindkey '^[[0n' figxit-report-end",
      "bindkey '^[[24~' _fx_line",
      "zle -N zle-line-init _figxit_line_init",
      "zle -N zle-line-pre-redraw _figxit_redraw",
      `exec {fd}<>${fifo}`,
      "zle -F -w $fd _figxit_recv",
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
      env: { ...clean, ...env, FX_OUT: out },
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
    await until("prompt", () => lines().includes("READY"));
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
        z.type('functions[_fx_recv]=$functions[_figxit_recv]; _figxit_recv() { _fx_recv "$@"; _figxit_redraw }\r');
        await z.typed("wc ");
        await z.query(7);
        expect(await z.line()).toEqual(["LINE [wc ] REPORTS 1"]);
        await z.query(8, ["ab", 50, `${ESC}[?62;22c${ESC}[5;12R`, 100, END]);
        await Bun.sleep(100);
        expect({ line: await z.line(), ran: z.lines().filter((line) => line.startsWith("RAN wc")) }).toEqual({ line: ["LINE [wc ab] REPORTS 1"], ran: [] });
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
        await z.query(8, [`${ESC}[?62;22c${ESC}[5;12R`, 50, "a", 50, END]);
        await z.until("new end marker query", () => marks() > before + 1);
        z.type(END);
        await Bun.sleep(100);
        z.type("b");
        expect(await z.line()).toEqual(["LINE [wc ab] REPORTS 1"]);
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
        await z.query(8, ["a", 50, `${ESC}[?62;22c${ESC}[5;12R`]);
        z.engine("Q\x1f9");
        await z.until("answer to 9", () => z.lines().includes("SENT C|9"));
        z.type(END);
        await Bun.sleep(100);
        z.type("b");
        expect({ queries: z.queries(), line: await z.line() }).toEqual({ queries: 2, line: ["LINE [wc ab] REPORTS 1"] });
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
    "keys typed while zsh waits past the time limit for the reply come back in order",
    async () => {
      const z = await start({ FX_WAIT: "0.3" });
      try {
        await z.typed("echo one");
        await z.query(6);
        await z.query(7, [50, "x", 400, `${ESC}[D`, 100, reply("")]);
        z.type("y");
        expect(await z.line()).toEqual(["LINE [echo oneyx] REPORTS 1"]);
        expect(z.sent()).toEqual(["SENT C|6|5|12|120|35|20|8|600|960", "SENT C|7|5|12|120|35|20|8|600|960"]);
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
    "when the terminal stops answering, two Ctrl-C end the wait, and the next query is answered",
    async () => {
      const z = await start({ FX_WAIT: "0.3" });
      try {
        await z.typed("wc ");
        await z.query(6);
        await z.line();
        const prompts = z.prompts();
        z.engine("Q\x1f7");
        await z.until("query 7", () => z.queries() > 1);
        z.type("ab");
        await Bun.sleep(800);
        z.type("\x03");
        await Bun.sleep(200);
        z.type("\x03");
        await z.until("answer to 7", () => z.sent().includes("SENT C|7"));
        z.type(END);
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
        expect(told().slice(told().indexOf("hide"))).toEqual(["hide", "wc a2x"]);
      } finally {
        await z.close();
      }
    },
    30000,
  );

  test(
    "a terminal that never answers leaves typed keys alone, and reports turn off",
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
        expect({ queries: z.queries(), line: await z.line() }).toEqual({ queries: 1, line: ["LINE [wc ab] REPORTS -1"] });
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

describe("zsh with an engine that stops reading", () => {
  const SEP = "\x1f";
  const zdot = join(work, "zdot");
  mkdirSync(zdot);
  writeFileSync(join(zdot, ".zshrc"), `PS1='> '\nsource ${root}/shell/zsh/figxit.zsh\n`);
  writeFileSync(join(work, "stallmarker-file"), "");
  let engines = 0;

  async function until(done: () => boolean, ms = 10000) {
    const stop = performance.now() + ms;
    while (!done()) {
      if (performance.now() > stop) return false;
      await Bun.sleep(10);
    }
    return true;
  }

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
      env: { PATH: "/usr/bin:/bin", HOME: work, ZDOTDIR: zdot, FIGXIT_SOCK: sock, TERM: "xterm", LANG: "en_US.UTF-8" },
      terminal: { cols: 120, rows: 35, data: (_terminal, data) => (out += Buffer.from(data).toString("latin1")) },
    });
    const shell = {
      out: () => out,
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
        "COLUMNS=120 LINES=35 PWD=/p BUFFER='make b' CURSOR=6",
        '_figxit_send() { (( full )) && { _figxit_stalled=1 _figxit_visible=0; return 1 }; print -r -- "SENT ${1//$_figxit_sep/|}" }',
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
        "COLUMNS=120 LINES=35 PWD=/p",
        '_figxit_send() { () { setopt localoptions nomultibyte; print -r -- "SENT ${1[1]} ${#1}" } $1 }',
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
      shell.engine().write(`S${SEP}1\n`);
      await Bun.sleep(200);
      shell.write("\x1b[A");
      await Bun.sleep(200);
      shell.write("\r");
      expect(await until(() => shell.out().split("done-42").length === 3)).toBe(true);
      await shell.type("echo pending");

      await shell.resume();
      expect(shell.received()).not.toContain("done");
      shell.engine().write(`S${SEP}0\n`);
      expect(await until(() => /\nL\nE\x1f12\x1f[^\x1f\n]*\x1fecho pending\x1f120 35\n$/.test(shell.received()))).toBe(true);
      await shell.type("x");
      expect(await until(() => /\nE\x1f13\x1f[^\x1f\n]*\x1fecho pendingx\x1f120 35\n$/.test(shell.received()))).toBe(true);
      expect(shell.lines().filter((l) => !/^([HLXNU]|E(\x1f[^\x1f]*){4})(\x1f|$)/.test(l))).toEqual([]);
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
    return result(Bun.spawnSync([bash!, script], { stdin: Buffer.from(reply, "latin1"), stderr: "ignore" }).stdout.toString());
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
        FIGXIT_SOCK: sock,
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
            answered = end + last.length;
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
        await b.typed(" b c");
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

const ALIASES = new Map([
  ["k", "kubectl"],
  ["ll", "ls -la"],
  ["q", "echo 'hi'"],
]);

function aliasRun(command: string[], script: (sock: string) => string[], folder = true) {
  const dir = mkdtempSync(join(work, "aliases-"));
  if (folder) mkdirSync(join(dir, "aliases"));
  const run = Bun.spawnSync([...command, script(join(dir, "e.sock")).join("\n")]);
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
    expect(out).toEqual(["BIND '' self-insert _figxit_hook", "BIND ctrl-v fish_clipboard_paste _figxit_hook"]);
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
