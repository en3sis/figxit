import { describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { advance, Bridge, type Located, parseReports, QUERY, splitTyped } from "../src/bridge";

const SEP = "\x1f";
const line = (...fields: (string | number)[]) => fields.join(SEP);

function rig(options: { connected?: boolean; tty?: boolean; locate?: (cols: string, lines: string) => Located } = {}) {
  const engine: string[] = [];
  const shell: string[] = [];
  const tty: string[] = [];
  const retyped: [string, number][] = [];
  const timers: { run: () => void; ms: number; live: boolean }[] = [];
  let writable = options.tty !== false;
  const bridge = new Bridge({
    engine(text) {
      if (options.connected === false) return false;
      engine.push(text);
      return true;
    },
    shell: (text) => void shell.push(text),
    tty(text) {
      if (!writable) return false;
      tty.push(text);
      return true;
    },
    delay(run, ms) {
      const timer = { run, ms, live: true };
      timers.push(timer);
      return () => void (timer.live = false);
    },
    retype: (keys, until) => void retyped.push([keys.toString("latin1"), until]),
    ...(options.locate ? { locate: options.locate } : {}),
  });
  const tick = (ms: number) => {
    for (const timer of timers.filter((entry) => entry.live && entry.ms <= ms)) {
      timer.live = false;
      timer.run();
    }
  };
  return { bridge, engine, shell, tty, retyped, tick, writable: (on: boolean) => void (writable = on) };
}

async function until<T>(find: () => T | undefined, what: string, ms = 8000): Promise<T> {
  for (const stop = Date.now() + ms; Date.now() < stop; await Bun.sleep(5)) {
    const found = find();
    if (found !== undefined) return found;
  }
  throw new Error(`no ${what}`);
}

function fishBridge(background = false) {
  const work = mkdtempSync("/tmp/fx-");
  const dir = join(work, "shell-1");
  const env: Record<string, string | undefined> = { ...process.env, HOME: work };
  for (const name of Object.keys(env)) if (name.startsWith("FIGXIT_") || name === "TERM_PROGRAM") delete env[name];
  env.FIGXIT_SOCK = join(work, "e.sock");
  writeFileSync(join(work, "stopped"), "");
  let screen = "";
  let answered = 0;
  let silent = false;
  const proc = Bun.spawn(["/bin/sh", "-c", `stty -icanon -echo min 1 time 0 && ${background ? 'set -m; "$@" $$ & wait' : 'exec "$@" $$'}`, "sh", process.execPath, join(import.meta.dir, "../src/main.ts"), "bridge", "--dir", dir], {
    env,
    terminal: {
      cols: 80,
      rows: 24,
      data(terminal, data) {
        screen += Buffer.from(data).toString("latin1");
        for (let end: number; (end = screen.indexOf("\x1b[6n", answered)) >= 0; ) {
          const asked = screen.slice(answered, end);
          answered = end + 4;
          if (!silent) terminal.write(`${asked.includes("\x1b[14t") ? "\x1b[4;480;800t\x1b[6;20;10t" : ""}\x1b[12;7R`);
        }
      },
    },
  });
  const send = (...lines: string[]) => appendFileSync(join(dir, "in"), lines.map((text) => text + "\n").join(""));
  const reply = (id: number) => {
    const text = existsSync(join(dir, "reply")) ? readFileSync(join(dir, "reply"), "utf8") : "";
    return text.startsWith(`${id}${SEP}`) ? text.slice(0, -1).split(SEP).slice(1) : undefined;
  };
  return {
    send,
    queries: () => screen.split("\x1b[6n").length - 1,
    async start() {
      await until(() => existsSync(join(dir, "state")) || undefined, "bridge");
      send(line("H", 1, "", "", "/bin", ""));
    },
    press(id: number, answer = true) {
      silent = !answer;
      send(line("p", id, 80, 24, 0));
      return until(() => reply(id), `reply ${id}`);
    },
    async stop() {
      send("q");
      await proc.exited;
      proc.terminal!.close();
      rmSync(work, { recursive: true, force: true });
    },
  };
}

describe("terminal reports", () => {
  test("reads the cursor cell, the cell size, and the keys typed around them", () => {
    const raw = "ab\x1b[?62;4c\x1b[4;600;960t\x1b[6;20;8tc\x1b[12;34R";
    const parsed = parseReports(raw, "120", "30", SEP);
    expect(parsed.fields).toEqual(["12", "34", "120", "30", line(20, 8, 600, 960)]);
    expect(parsed.typed).toBe("abc");
  });

  test("takes the cell size in points from the ReportCellSize reply of iTerm2", () => {
    const stable = parseReports("\x1b[?64;1;2c\x1b[4;777;987t\x1b]1337;ReportCellSize=21.0;8.0;1.0\x1b\\x\x1b[25;1R", "120", "35", SEP);
    expect(stable.fields).toEqual(["25", "1", "120", "35", line("21.0", "8.0", 777, 987)]);
    expect(stable.typed).toBe("x");
    const both = parseReports("\x1b[4;777;987t\x1b[6;17;7t\x1b]1337;ReportCellSize=16.9;7.8\x07\x1b[1;1R", "120", "35", SEP);
    expect(both.fields).toEqual(["1", "1", "120", "35", line("16.9", "7.8", 777, 987)]);
    expect(both.typed).toBe("");
  });

  test("keeps the known cell size when the terminal sends only the cursor", () => {
    const parsed = parseReports("\x1b[3;9R", "80", "24", line(18, 9, "", ""));
    expect(parsed.fields).toEqual(["3", "9", "80", "24", line(18, 9, "", "")]);
  });

  test("returns no fields without a cursor report", () => {
    expect(parseReports("xy", "80", "24", SEP)).toEqual({ fields: null, cell: SEP, typed: "xy" });
  });

  test("splits typed bytes into text and the first control key", () => {
    expect(splitTyped("ake dev")).toEqual({ text: "ake dev", key: "" });
    expect(splitTyped("ls\rpwd")).toEqual({ text: "ls", key: "enter" });
    expect(splitTyped("\x7f")).toEqual({ text: "", key: "backspace" });
    expect(splitTyped("a\x1b[D")).toEqual({ text: "a", key: "" });
  });

  test("moves the cursor cell by a width and wraps at the right edge", () => {
    expect(advance(["2", "4", "80", "24", "c"], 5)).toEqual(["2", "9", "80", "24", "c"]);
    expect(advance(["2", "78", "80", "24", "c"], 5)).toEqual(["3", "3", "80", "24", "c"]);
    expect(advance(["24", "78", "80", "24", "c"], 5)).toEqual(["24", "3", "80", "24", "c"]);
    expect(advance(["2", "4", "80", "24", "c"], -1)).toEqual(["2", "3", "80", "24", "c"]);
  });
});

describe("bash bridge", () => {
  test("passes shell lines to the engine and engine state to the shell", () => {
    const { bridge, engine, shell } = rig();
    bridge.fromShell(line("H", 1, "/tmp/tmux", "%1", "/bin", ""));
    bridge.fromShell(line("E", 3, "/p", "git"));
    bridge.fromShell(line("K", "down"));
    bridge.fromEngine(line("S", 1));
    bridge.fromEngine(line("A", 2, "status "));
    expect(engine).toEqual([line("H", 1, "/tmp/tmux", "%1", "/bin", ""), line("E", 3, "/p", "git"), line("K", "down")]);
    expect(shell).toEqual([line("S", 1), line("A", 2, "status ")]);
  });

  test("asks the terminal after the settle time and tags the report with the sequence", () => {
    const { bridge, engine, tty, tick } = rig();
    bridge.fromShell(line("H", 1, "", "", "/bin", ""));
    bridge.fromShell(line("E", 5, "/p", "make "));
    bridge.fromEngine(line("Q", 7));
    expect(tty).toEqual([]);
    tick(10);
    expect(tty).toEqual([QUERY]);
    bridge.fromShell(line("c", 2, 7, 120, 30, 20, 8, 600, 960));
    expect(engine.at(-1)).toBe(line("C", 7, 2, 7, 120, 30, 20, 8, 600, 960));
  });

  test("in tmux, asks the terminal only for a shell that reads the report", () => {
    const tmux = rig();
    tmux.bridge.fromShell(line("H", 1, "/tmp/tmux", "%1", "/bin", ""));
    tmux.bridge.fromShell(line("E", 5, "/p", "make "));
    tmux.bridge.fromEngine(line("Q", 7));
    tmux.tick(10);
    expect(tmux.tty).toEqual([]);
    expect(tmux.engine.at(-1)).toBe(line("C", 7));

    const reads = rig();
    reads.bridge.fromShell(line("H", 1, "/tmp/tmux", "%1", "/bin", "", "", "", "", 1));
    reads.bridge.fromShell(line("E", 5, "/p", "make "));
    reads.bridge.fromEngine(line("Q", 7));
    reads.tick(10);
    expect(reads.tty).toEqual([QUERY]);
  });

  test("a second question waits for the open report and then asks again", () => {
    const { bridge, engine, tty, tick } = rig();
    bridge.fromShell(line("H", 1, "", "", "/bin", ""));
    bridge.fromShell(line("E", 1, "/p", "m"));
    bridge.fromEngine(line("Q", 1));
    tick(10);
    bridge.fromShell(line("E", 2, "/p", "ma"));
    bridge.fromEngine(line("Q", 2));
    expect(tty.length).toBe(1);
    bridge.fromShell(line("c", 2, 4, 80, 24, SEP));
    expect(engine.at(-1)).toBe(line("C", 1, 2, 4, 80, 24, SEP));
    tick(10);
    expect(tty.length).toBe(2);
    bridge.fromShell(line("c", 2, 5, 80, 24, SEP));
    expect(engine.at(-1)).toBe(line("C", 2, 2, 5, 80, 24, SEP));
  });

  test("a report from a cleared line is asked again one time", () => {
    const { bridge, engine, tty, tick } = rig();
    bridge.fromShell(line("H", 1, "", "", "/bin", ""));
    bridge.fromShell(line("E", 1, "/p", "m"));
    bridge.fromEngine(line("Q", 1));
    tick(10);
    bridge.fromShell(line("c", "again"));
    tick(10);
    expect(tty.length).toBe(2);
    bridge.fromShell(line("c", "again"));
    expect(engine.at(-1)).toBe(line("C", 1));
    tick(10);
    expect(tty.length).toBe(2);
  });

  test("answers at once with no position when the line is not being edited", () => {
    const { bridge, engine, tty, tick } = rig();
    bridge.fromShell(line("H", 1, "", "", "/bin", ""));
    bridge.fromShell(line("E", 1, "/p", "m"));
    bridge.fromShell("X");
    bridge.fromEngine(line("Q", 4));
    tick(10);
    expect(tty).toEqual([]);
    expect(engine.at(-1)).toBe(line("C", 4));
  });

  test("tells the shell at Enter if a report is still on its way", () => {
    const { bridge, shell, tick } = rig();
    bridge.fromShell(line("H", 1, "", "", "/bin", ""));
    bridge.fromShell(line("E", 1, "/p", "m"));
    bridge.fromShell("X");
    expect(shell.at(-1)).toBe(line("Z", 0));
    bridge.fromShell(line("E", 1, "/p", "m"));
    bridge.fromEngine(line("Q", 2));
    tick(10);
    bridge.fromShell("X");
    expect(shell.at(-1)).toBe(line("Z", 1));
  });

  test("gives keys typed after Enter back to the terminal with the shell's deadline, then tells the shell", () => {
    const { bridge, engine, shell, retyped } = rig();
    bridge.fromShell(line("t", 1234, "61620d1b5b323030"));
    expect(retyped).toEqual([["ab\r\x1b[200", 1234]]);
    expect(shell).toEqual(["t"]);
    expect(engine).toEqual([]);
  });

  test("stops asking when the terminal does not answer", () => {
    const { bridge, engine, tty, tick } = rig();
    bridge.fromShell(line("H", 1, "", "", "/bin", ""));
    bridge.fromShell(line("E", 1, "/p", "m"));
    bridge.fromEngine(line("Q", 1));
    tick(10);
    tick(1000);
    expect(engine.at(-1)).toBe(line("C", 1));
    bridge.fromEngine(line("Q", 2));
    tick(10);
    expect(tty.length).toBe(1);
    expect(engine.at(-1)).toBe(line("C", 2));
  });

  test("closes the popup state when the engine goes away", () => {
    const { bridge, shell } = rig();
    bridge.lost();
    expect(shell).toEqual([line("S", 0)]);
  });

  test("after the shell gives up on a reply, asks again only at the next prompt", () => {
    const { bridge, engine, tty, tick } = rig();
    bridge.fromShell(line("H", 1, "", "", "/bin", ""));
    bridge.fromShell(line("E", 1, "/p", "m"));
    bridge.fromEngine(line("Q", 1));
    tick(10);
    bridge.fromShell("c");
    bridge.fromEngine(line("Q", 2));
    tick(10);
    expect(tty.length).toBe(1);
    expect(engine.slice(-2)).toEqual([line("C", 1), line("C", 2)]);
    bridge.fromShell("L");
    bridge.fromShell(line("E", 1, "/p", "g"));
    bridge.fromEngine(line("Q", 3));
    tick(10);
    expect(tty).toEqual([QUERY, QUERY]);
    bridge.fromShell(line("c", 2, 3, 80, 24, SEP));
    expect(engine.at(-1)).toBe(line("C", 3, 2, 3, 80, 24, SEP));
  });

  test("after waiting 1 s for a reply, asks again at the next prompt", () => {
    const { bridge, engine, tty, tick } = rig();
    bridge.fromShell(line("H", 1, "", "", "/bin", ""));
    bridge.fromShell(line("E", 1, "/p", "m"));
    bridge.fromEngine(line("Q", 1));
    tick(10);
    tick(1000);
    expect(engine.at(-1)).toBe(line("C", 1));
    bridge.fromShell("L");
    bridge.fromShell(line("E", 1, "/p", "g"));
    bridge.fromEngine(line("Q", 2));
    tick(10);
    expect(tty).toEqual([QUERY, QUERY]);
  });

  test("stops asking for good when the terminal sends the end marker without a cursor position", () => {
    const { bridge, engine, tty, tick } = rig();
    bridge.fromShell(line("H", 1, "", "", "/bin", ""));
    bridge.fromShell(line("E", 1, "/p", "m"));
    bridge.fromEngine(line("Q", 1));
    tick(10);
    bridge.fromShell(line("c", "end"));
    bridge.fromShell("L");
    bridge.fromShell(line("E", 1, "/p", "g"));
    bridge.fromEngine(line("Q", 2));
    tick(10);
    expect(tty.length).toBe(1);
    expect(engine.filter((text) => text.startsWith("C"))).toEqual([line("C", 1), line("C", 2)]);
  });

  test("a terminal write that fails gives no position and does not stop the next question", () => {
    const { bridge, engine, tty, tick, writable } = rig();
    bridge.fromShell(line("H", 1, "", "", "/bin", ""));
    bridge.fromShell(line("E", 1, "/p", "m"));
    writable(false);
    bridge.fromEngine(line("Q", 1));
    tick(10);
    expect(engine.at(-1)).toBe(line("C", 1));
    writable(true);
    bridge.fromEngine(line("Q", 2));
    tick(10);
    expect(tty).toEqual([QUERY]);
  });
});

describe("fish bridge", () => {
  const found = (fields: string[] | null, typed = "", busy = false) => () => ({ fields, typed, busy });

  test("keeps the position asked before an edit and gives it to the engine", () => {
    const { bridge, engine, shell } = rig({ locate: found(["2", "8", "120", "30", SEP]) });
    bridge.fromShell(line("H", 1, "", "", "/bin", ""));
    bridge.fromShell(line("p", 1, 120, 30, 0));
    expect(shell.at(-1)).toBe(line("r", 1, "", ""));
    bridge.fromShell(line("E", 5, "/p", "make "));
    bridge.fromEngine(line("Q", 3));
    expect(engine.at(-1)).toBe(line("C", 3, 2, 8, 120, 30, SEP));
  });

  test("returns typed keys and moves the position past the text", () => {
    const { bridge, engine, shell } = rig({ locate: found(["2", "4", "120", "30", SEP], "ake \r", true) });
    bridge.fromShell(line("H", 1, "", "", "/bin", ""));
    bridge.fromShell(line("p", 1, 120, 30, 1));
    expect(shell.at(-1)).toBe(line("r", 1, "ake ", "enter"));
    bridge.fromShell(line("E", 5, "/p", "make "));
    bridge.fromEngine(line("Q", 3));
    expect(engine.at(-1)).toBe(line("C", 3, 2, 9, 120, 30, SEP));
  });

  test("gives no position for an edit that did not ask, and none in tmux", () => {
    const { bridge, engine } = rig({ locate: found(["2", "4", "120", "30", SEP]) });
    bridge.fromShell(line("H", 1, "", "", "/bin", ""));
    bridge.fromShell(line("p", 1, 120, 30, 0));
    bridge.fromShell(line("E", 1, "/p", "m"));
    bridge.fromShell(line("E", 2, "/p", "ma"));
    bridge.fromEngine(line("Q", 2));
    expect(engine.at(-1)).toBe(line("C", 2));
    const tmux = rig({ locate: found(["2", "4", "120", "30", SEP]) });
    tmux.bridge.fromShell(line("H", 1, "/tmp/tmux", "%1", "/bin", ""));
    tmux.bridge.fromShell(line("p", 1, 120, 30, 0));
    expect(tmux.shell.at(-1)).toBe(line("r", 1, "", ""));
  });

  test("answers an accept request with the engine reply and the request id", () => {
    const { bridge, engine, shell } = rig({ locate: found(null) });
    bridge.fromShell(line("a", 9, "R"));
    expect(engine.at(-1)).toBe(line("R", "", 9));
    bridge.fromEngine(line("A", 9, 2, "build "));
    expect(shell.at(-1)).toBe(line("r", 9, 2, "build "));
  });

  test("a late reply goes to the request it answers, not to the next one", () => {
    const { bridge, engine, shell } = rig({ locate: found(null) });
    bridge.fromShell(line("a", 1, "A"));
    bridge.fromShell(line("a", 2, "A"));
    expect(engine).toEqual([line("A", 1), line("A", 2)]);
    bridge.fromEngine(line("A", 1, 3, "foobar.txt "));
    bridge.fromEngine(line("A", 2, 1, "xenon "));
    expect(shell).toEqual([line("r", 1, 3, "foobar.txt "), line("r", 2, 1, "xenon ")]);
  });

  test("without an engine, refuses the request still open after a late reply to an earlier one", () => {
    const { bridge, engine, shell } = rig({ locate: found(null) });
    bridge.fromShell(line("a", 1, "A"));
    bridge.fromShell(line("a", 2, "R", 1));
    expect(engine).toEqual([line("A", 1), line("R", 1, 2)]);
    bridge.fromEngine(line("A", 1, 3, "foobar.txt "));
    bridge.lost();
    expect(shell).toEqual([line("r", 1, 3, "foobar.txt "), line("r", 2, -1, ""), line("S", 0)]);
  });

  test("refuses an accept request at once without an engine", () => {
    const { bridge, shell } = rig({ connected: false, locate: found(null) });
    bridge.fromShell(line("a", 4, "A"));
    expect(shell.at(-1)).toBe(line("r", 4, -1, ""));
  });

  test("confirms each prompt so the shell can see that the bridge is alive", () => {
    const { bridge, engine, shell } = rig({ locate: found(null) });
    bridge.fromShell(line("L", 12));
    expect(shell.at(-1)).toBe(line("s", 12));
    expect(engine.at(-1)).toBe(line("L", 12));
  });

  test("passes the run flag of Enter to the engine, and the run flag of the reply back to the shell", () => {
    const { bridge, engine, shell } = rig({ locate: found(null) });
    bridge.fromShell(line("a", 9, "R", 1));
    expect(engine.at(-1)).toBe(line("R", 1, 9));
    bridge.fromEngine(line("A", 9, 2, "build ", 1));
    expect(shell.at(-1)).toBe(line("r", 9, 2, "build ", 1));
  });

  test("after a cursor position that never came, asks the terminal again only at the next prompt", async () => {
    const fish = fishBridge();
    try {
      await fish.start();
      await fish.press(1, false);
      await fish.press(2);
      expect(fish.queries()).toBe(1);
      fish.send(line("L", 1));
      await fish.press(3);
      expect(fish.queries()).toBe(2);
    } finally {
      await fish.stop();
    }
  }, 20000);

  test("types no keys into the terminal for a t line, so the next lookup finds none waiting and asks", async () => {
    const fish = fishBridge();
    try {
      await fish.start();
      fish.send(line("t", Date.now() + 60000, Buffer.from("zz\r").toString("hex")));
      expect(await fish.press(1)).toEqual(["", ""]);
      await until(() => fish.queries() || undefined, "lookup that asks the terminal");
    } finally {
      await fish.stop();
    }
  }, 20000);

  test("leaves the terminal alone while the bridge runs outside its foreground process group", async () => {
    const fish = fishBridge(true);
    try {
      await fish.start();
      expect(await fish.press(1)).toEqual(["", ""]);
      expect(fish.queries()).toBe(0);
    } finally {
      await fish.stop();
    }
  }, 20000);
});
