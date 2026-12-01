import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Socket } from "bun";
import { parseAliases } from "../src/aliases";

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
  const F11 = `${ESC}[23~`;
  const F10 = `${ESC}[21~`;
  const F9 = `${ESC}[20~`;
  const ANSWERS: Record<string, string> = { c: `${ESC}[?62;22c`, "14t": `${ESC}[4;600;960t`, "16t": `${ESC}[6;20;8t`, "6n": `${ESC}[5;12R`, "5n": END };
  const helper: { cmd: string; items?: { label: string }[] }[] = [];
  let daemon: ReturnType<typeof Bun.spawn> | undefined;
  let listener: ReturnType<typeof Bun.listen> | undefined;
  let link: Socket<unknown> | undefined;

  async function serve() {
    daemon?.kill();
    rmSync(engineSock, { force: true });
    const env: Record<string, string | undefined> = {
      ...process.env,
      HOME: dir,
      FIGXIT_SOCK: engineSock,
      FIGXIT_HELPER_SOCK: helperSock,
      FIGXIT_ATUIN_DB: join(dir, "none.db"),
      FIGXIT_EXTRAS_DIR: join(dir, "extras"),
      FIGXIT_USER_ALIASES: join(dir, "user-aliases"),
      FIGXIT_USER_SPECS: join(dir, "specs"),
    };
    delete env.FIGXIT_SPECS;
    delete env.FIGXIT_APP;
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
    mkdirSync(join(dir, "specs"));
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
        `[[ -n $FX_SUDO ]] && { _fx_sudo() { READLINE_LINE="sudo $READLINE_LINE"; READLINE_POINT=\${#READLINE_LINE}; }; bind -x '"\\e\\e": _fx_sudo'; }`,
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
        data(_socket, chunk) {
          pending += Buffer.from(chunk).toString();
          for (let newline: number; (newline = pending.indexOf("\n")) >= 0; pending = pending.slice(newline + 1)) helper.push(JSON.parse(pending.slice(0, newline)));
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

  afterAll(() => {
    daemon?.kill();
    listener?.stop(true);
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
  const hidden = () => link?.write(`{"event":"hidden"}\n`);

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
        FIGXIT_SOCK: engineSock,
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

    test.skipIf(skip)(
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

    test.skipIf(skip)(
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
        const z = await start(shell, { FIGXIT_SOCK: join(dir, "none.sock") });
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
        const env = { PATH: "/usr/bin:/bin", HOME: dir, ZDOTDIR: zdot, XDG_CONFIG_HOME: join(dir, "config"), XDG_DATA_HOME: join(dir, "data"), FIGXIT_SOCK: engineSock, TERM: "xterm-256color", LANG: "en_US.UTF-8" };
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
          FIGXIT_SOCK: engineSock,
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
    const precmd = shell === "bash" ? { PROMPT_COMMAND: `printf '<precmd%s>' "$?"` } : { FX_PRECMD: "1" };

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
    "bash: a command the user bound to Esc Esc with bind -x still runs",
    async () => {
      const z = await start("bash", { FX_SUDO: "1" });
      try {
        z.type("echo a");
        await z.settle("visible=0 [echo a] 6");
        z.type(ESC);
        await Bun.sleep(10);
        z.type(ESC);
        await z.settle("visible=0 [sudo echo a] 11");
      } finally {
        z.close();
      }
    },
    30000,
  );

  test.skipIf(!bash)(
    "bash: with the popup closed, Esc then a key is its Meta key however long the wait, and a letter without a Meta key is typed",
    async () => {
      const cases: [string, Record<string, string>, (string | number)[], string][] = [
        ["Esc, b", {}, ["echo one two", ESC, 300, "b", "X"], "visible=0 [echo one Xtwo] 10"],
        ["Esc, 1 s, b", {}, ["echo one two", ESC, 1000, "b", "X"], "visible=0 [echo one Xtwo] 10"],
        ["Esc, .", { FX_HISTORY: "echo alpha beta" }, ["echo one ", ESC, 300, "."], "visible=0 [echo one beta] 13"],
        ["Esc, e", {}, [ESC, 300, "e", "cho"], "visible=0 [echo] 4"],
        ["Esc and e in one write", {}, [`${ESC}e`, "cho"], "visible=0 [echo] 4"],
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
      const z = await start("zsh", { FIGXIT_SOCK: late });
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

  test(
    "zsh: Esc still finishes : and a Ctrl-R search in vi mode and waits for a Meta key in an emacs Ctrl-R search, also after a keymap switch, and an Esc the user bound there is kept",
    async () => {
      const cases: [string, Record<string, string>, string[], string[], string][] = [
        ["vi: : then Esc", { FX_VI: "1" }, [], ["echo abc def", ESC, ":backward-kill-line", ESC], "vicmd [f]"],
        ["vi: Ctrl-R, Esc, then x", { FX_VI: "1" }, [], ["\x12one", ESC, "x"], "main [echo xone two]"],
        ["emacs: Ctrl-R, Esc, then b", {}, [], ["\x12one", ESC, "b"], "main [echo one two]"],
        ["vi, then emacs: Ctrl-R, Esc, then b", { FX_VI: "1" }, ["bindkey -e"], ["\x12one", ESC, "b"], "main [echo one two]"],
        ["emacs, then vi: Ctrl-R, Esc, then x", {}, ["bindkey -v; bindkey -M viins '^R' history-incremental-search-backward"], ["\x12one", ESC, "x"], "main [echo xone two]"],
        ["vi, then emacs as Figxit is sourced again: Ctrl-R, Esc, then b", { FX_VI: "1" }, [`source ${root}/shell/zsh/figxit.zsh; bindkey -e`], ["\x12one", ESC, "b"], "main [echo one two]"],
        ["emacs: the user's Esc", { FX_BREAK: "1" }, [], ["xyz", "\x12one", ESC], "main [xyz]"],
        ["vi: the user's Esc", { FX_VI: "1", FX_BREAK: "1" }, [], ["xyz", "\x12one", ESC], "main [xyz]"],
      ];
      const got: Record<string, string> = {};
      for (const [name, env, commands, keys] of cases) {
        const z = await start("zsh", { FX_HISTORY: "echo one two", ...env });
        try {
          for (const command of commands) {
            z.type(`${command}\r`);
            await z.state();
          }
          for (const key of keys) {
            z.type(key);
            if (key === ESC) await Bun.sleep(300);
          }
          got[name] = await z.state(F11, 3000).catch(() => "still reading");
        } finally {
          z.close();
        }
      }
      expect(got).toEqual(Object.fromEntries(cases.map(([name, , , , expected]) => [name, expected])));
    },
    60000,
  );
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
      "typeset -gA _figxit_wrapped",
      "typeset -g _figxit_last= _figxit_fd= _figxit_sock=$PWD/none.sock",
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
              socket.write(line === "cd al" ? `A${SEP}2${SEP}alpha/${f[0] === "R" ? `${SEP}1` : ""}\nS${SEP}0\n` : `A${SEP}-1${SEP}\n`);
            } else if (f[0] === "N" || f[0] === "X" || f[0] === "L" || (f[0] === "K" && f[1] === "esc")) {
              socket.write(`S${SEP}0\n`);
            }
          }
        },
      },
    });
    const proc = Bun.spawn(["zsh", "-d", "-i"], {
      cwd: dir,
      env: { PATH: "/usr/bin:/bin", HOME: dir, ZDOTDIR: zdot, FIGXIT_SOCK: sock, TERM: "xterm-256color", LANG: "en_US.UTF-8", FX_OUT: log, ...env },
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
        expect(sent(z, from)).toEqual([`K${SEP}up`, `K${SEP}down`, `K${SEP}esc`, "A", `R${SEP}1`]);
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
        expect(z.lines().slice(from).filter((entry) => entry.startsWith(`E${SEP}`)).map((entry) => entry.split(SEP)[3])).toEqual(["ls xZy"]);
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
        const line = await until("line after Tab", () => z.lines().slice(from).find((entry) => entry !== "A"));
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
    "each command sends the engine one X, also a command that goes on over a continuation line and an exit",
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
      const gone = run(["_figxit_shown; _figxit_prompt; _figxit_cancel; _figxit_recalled; _figxit_esc x; _figxit_blur; set _figxit_restore 1; _figxit_focus; echo done"]);
      mkdirSync(folder);
      const there = run([
        "_figxit_shown; or echo none",
        "_figxit_prompt; echo prompt (cat $_figxit_dir/shown)",
        "echo 1 >$_figxit_dir/shown; _figxit_shown; and echo read",
        "_figxit_cancel; echo cancel (cat $_figxit_dir/shown)",
        "echo 1 >$_figxit_dir/shown; _figxit_recalled; echo recalled (cat $_figxit_dir/shown)",
        "echo 1 >$_figxit_dir/shown; _figxit_esc x; echo esc (cat $_figxit_dir/shown)",
      ]);
      expect({ gone, there }).toEqual({ gone: { out: ["done"], warned: false }, there: { out: ["none", "prompt 0", "read", "cancel 0", "recalled 0", "esc 0"], warned: false } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
