import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { appendFileSync, chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Socket } from "bun";
import { advance, Bridge, current, launcher, type Located, parseReports, QUERY, SHADE, splitTyped } from "../src/bridge";
import { pinnedEnv } from "./env";

const SEP = "\x1f";
const line = (...fields: (string | number)[]) => fields.join(SEP);

function lines(receive: (text: string) => void) {
  const decoder = new TextDecoder();
  let pending = "";
  return (chunk: Uint8Array) => {
    pending += decoder.decode(chunk, { stream: true });
    for (let newline: number; (newline = pending.indexOf("\n")) >= 0; pending = pending.slice(newline + 1)) receive(pending.slice(0, newline));
  };
}

async function until<T>(find: () => T | undefined, what: string, ms = 8000): Promise<T> {
  for (const stop = Date.now() + ms; Date.now() < stop; await Bun.sleep(5)) {
    const found = find();
    if (found !== undefined) return found;
  }
  throw new Error(`no ${what}`);
}

const TAKE = 'use POSIX; $SIG{TTOU} = "IGNORE"; my $up = getppid(); select(undef, undef, undef, 0.01) until -e $ENV{FX_TAKE} or getppid() != $up; setpgid(0, 0); open(my $tty, "+<", "/dev/tty"); tcsetpgrp(fileno($tty), getpgrp()); select(undef, undef, undef, 0.05) while getppid() == $up;';

function fishBridge(options: { engine?: boolean; status?: boolean; taken?: boolean } = {}) {
  const work = mkdtempSync("/tmp/fx");
  const dir = join(work, "shell-1");
  const env: Record<string, string | undefined> = { ...process.env, HOME: work, LC_ALL: "en_US.UTF-8" };
  for (const name of Object.keys(env)) if (name.startsWith("FIGXIT_")) delete env[name];
  env.FIGXIT_SOCK = join(work, "e.sock");
  env.FIGXIT_HELPER_SOCK = join(work, "h.sock");
  writeFileSync(join(work, "stopped"), "");
  if (options.taken) env.FX_TAKE = join(work, "take");
  const fromBridge: string[] = [];
  let client: Socket | undefined;
  const server = options.engine
    ? Bun.listen({
        unix: env.FIGXIT_SOCK,
        socket: {
          open: (socket) => void (client = socket),
          data: (_socket, chunk) => void fromBridge.push(...chunk.toString().split("\n").filter(Boolean)),
        },
      })
    : null;
  let screen = "";
  let answered = 0;
  let queries = 0;
  const late: Promise<void>[] = [];
  const held: string[] = [];
  let typed: { before: string; rest: number; split: number; hold: boolean; after: string; later: string; paste: string } | null = null;
  const answers: Record<string, string> = { "\x1b[5n": "\x1b[0n", "\x1b[14t": "\x1b[4;480;800t", "\x1b[16t": "\x1b[6;20;10t", "\x1b[6n": "\x1b[12;7R" };
  if (options.status === false) delete answers["\x1b[5n"];
  const proc = Bun.spawn(["/bin/sh", "-c", `stty -icanon -echo -iexten -icrnl -inlcr min 1 time 0 && if [ -n "$FX_TAKE" ]; then perl -e '${TAKE}' & fi; exec "$@"`, "sh", process.execPath, join(import.meta.dir, "../src/main.ts"), "bridge", "--dir", dir, String(process.pid)], {
    env,
    terminal: {
      cols: 80,
      rows: 24,
      data(_terminal, data) {
        screen += Buffer.from(data).toString("latin1");
        for (let end: number; (end = screen.indexOf("\x1b[6n", answered)) >= 0; ) {
          const asked = screen.slice(answered, end + 4);
          answered = end + 4;
          queries++;
          const keys = typed ?? { before: "", rest: 0, split: 4, hold: false, after: "", later: "", paste: "" };
          typed = null;
          const reply = [...asked.matchAll(/\x1b\[(?:5n|14t|16t|6n)/g)].map(([query]) => answers[query]).join("") + keys.after;
          if (keys.paste) keys.before += bracketed(end) ? `\x1b[200~${keys.paste}\x1b[201~` : keys.paste;
          if (keys.before) proc.terminal!.write(keys.before);
          if (keys.hold) held.push(reply);
          else if (keys.rest) {
            proc.terminal!.write(reply.slice(0, keys.split));
            late.push(Bun.sleep(keys.rest).then(() => void proc.terminal!.write(reply.slice(keys.split))));
          } else proc.terminal!.write(reply);
          if (keys.later) late.push(Bun.sleep(20).then(() => void proc.terminal!.write(keys.later)));
        }
      },
    },
  });
  const bracketed = (end: number) => screen.lastIndexOf("\x1b[?2004h", end) > screen.lastIndexOf("\x1b[?2004l", end);
  const send = (...lines: string[]) => appendFileSync(join(dir, "in"), lines.map((text) => text + "\n").join(""));
  const read = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : "");
  const reply = (id: number) => {
    const text = read("reply");
    return text.startsWith(`${id}${SEP}`) ? text.slice(0, -1).split(SEP).slice(1) : undefined;
  };
  const ask = (id: number, keys: { before?: string; rest?: number; split?: number; hold?: boolean; after?: string; later?: string; paste?: string } = {}) => {
    typed = { before: keys.before ?? "", rest: keys.rest ?? 0, split: keys.split ?? 4, hold: keys.hold ?? false, after: keys.after ?? "", later: keys.later ?? "", paste: keys.paste ?? "" };
    send(line("p", id, 80, 24, 0));
  };
  return {
    fromBridge,
    queries: () => queries,
    modes: () => [...screen.matchAll(/\x1b\[\?2004([hl])/g)].map(([, mode]) => mode),
    toBridge: (text: string) => client?.write(text + "\n"),
    type: (text: string) => void proc.terminal!.write(text),
    send,
    reply,
    take: () => writeFileSync(join(work, "take"), ""),
    seen: () => read("seen").trim(),
    note: () => read("reply").trim(),
    folder: () => existsSync(dir),
    signal: (name: NodeJS.Signals) => proc.kill(name),
    exited: () => proc.exited,
    hangup: () => proc.terminal!.close(),
    size: () => statSync(join(dir, "in")).size,
    async start(hello = line("H", process.pid, "", "", "/bin", "")) {
      await until(() => existsSync(join(dir, "state")) || undefined, "bridge");
      send(hello);
    },
    ask,
    async press(id: number, keys: Parameters<typeof ask>[1] = {}, ms = 8000) {
      ask(id, keys);
      const answer = await until(() => reply(id), `reply ${id}`, ms);
      for (const text of held.splice(0)) proc.terminal!.write(text);
      return answer;
    },
    async stop() {
      await Promise.all(late);
      if (existsSync(dir)) send("q");
      else proc.kill();
      await proc.exited;
      proc.terminal!.close();
      server?.stop(true);
      rmSync(work, { recursive: true, force: true });
      return Number(proc.resourceUsage()?.cpuTime.total ?? 0) / 1000;
    },
  };
}

function rig(options: { connected?: boolean; tty?: boolean; draw?: boolean; typing?: () => boolean; quiet?: () => boolean; locate?: (cols: string, lines: string) => Located } = {}) {
  const engine: string[] = [];
  const drawn: string[] = [];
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
    retype: (keys, until) => Boolean(retyped.push([keys.toString("latin1"), until])),
    draw: (text) => options.draw !== false && Boolean(drawn.push(text)),
    ...(options.typing ? { typing: options.typing } : {}),
    ...(options.quiet ? { quiet: options.quiet } : {}),
    ...(options.locate ? { locate: options.locate } : {}),
  });
  const tick = (ms: number) => {
    for (const timer of timers.filter((entry) => entry.live && entry.ms <= ms)) {
      timer.live = false;
      timer.run();
    }
  };
  return { bridge, engine, shell, tty, drawn, retyped, tick, writable: (on: boolean) => void (writable = on) };
}

function bareBridge(background = false) {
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

  test("splits typed bytes into text and the keys between them", () => {
    expect(splitTyped("ake dev")).toEqual(["ake dev", ""]);
    expect(splitTyped("ls\rpwd")).toEqual(["ls", "enter", "pwd", ""]);
    expect(splitTyped("\x7f")).toEqual(["", "backspace"]);
    expect(splitTyped("a\x1b[D")).toEqual(["a", "left"]);
    expect(splitTyped("")).toEqual(["", ""]);
    expect(splitTyped("\x1b[Ax\x17yz\x15\n")).toEqual(["", "up", "x", "ctrl-w", "yz", "ctrl-u", "", "enter"]);
    expect(splitTyped("\x1bOB\tq\x1b[C")).toEqual(["", "down", "", "tab", "q", "right"]);
    expect(splitTyped("\x1b[Ox\x1b[I")).toEqual(["", "focus-out", "x", "focus-in"]);
  });

  test("drops the keys fish cannot replay and keeps the text around them", () => {
    expect(splitTyped("\x1bbc\x1b[1;2Rd\x1b]11;rgb:0000/0000/0000\x1b\\é\x01f")).toEqual(["cdéf", ""]);
    expect(splitTyped("ab\x1b[1;")).toEqual(["ab", ""]);
  });

  test("keeps a bracketed paste as one paste with its line breaks, and only Enter outside it is a key", () => {
    expect(splitTyped("\x1b[200~echo one\recho two\n\x1b[201~")).toEqual(["", "paste", "echo one\recho two\r", ""]);
    expect(splitTyped("ab\x1b[200~c\x1b[A\td\x1f\x1b[201~\r")).toEqual(["ab", "paste", "c[A\td", "", "", "enter"]);
    expect(splitTyped("\x1b[200~x\r\x1b[201~y\x1b[200~\rz")).toEqual(["", "paste", "x\r", "", "y", "paste", "\rz", ""]);
  });

  test("drops Esc and the key after it as one Alt key, and keeps a paste or focus report after Esc", () => {
    expect(splitTyped("\x1b\x1b[A")).toEqual(["", ""]);
    expect(splitTyped("a\x1b\x1bOAb\x1b\x1b[1;3D")).toEqual(["ab", ""]);
    expect(splitTyped("\x1b\x1b[O")).toEqual(["", "focus-out"]);
    expect(splitTyped("\x1b\x1b[200~echo one\recho two\r\x1b[201~")).toEqual(["", "paste", "echo one\recho two\r", ""]);
  });

  test("moves the cursor cell by a width and wraps at the right edge", () => {
    expect(advance(["2", "4", "80", "24", "c"], 5)).toEqual(["2", "9", "80", "24", "c"]);
    expect(advance(["2", "78", "80", "24", "c"], 5)).toEqual(["3", "3", "80", "24", "c"]);
    expect(advance(["24", "78", "80", "24", "c"], 5)).toEqual(["24", "3", "80", "24", "c"]);
    expect(advance(["2", "4", "80", "24", "c"], -1)).toEqual(["2", "3", "80", "24", "c"]);
  });

  test("takes the first cursor report after the status reply, so a key that looks like one stays a key", () => {
    const parsed = parseReports("\x1b[1;2Rab\x1b[0n\x1b[6;20;10t\x1b[12;7Rc", "80", "24", SEP, true);
    expect(parsed.fields).toEqual(["12", "7", "80", "24", line(20, 10, "")]);
    expect(parsed.typed).toBe("\x1b[1;2Rabc");
    expect(parseReports("\x1b[1;2R", "80", "24", SEP, true).fields).toBeNull();
    expect(parseReports("\x1b[3;9R", "80", "24", SEP).fields).toEqual(["3", "9", "80", "24", SEP]);
  });
});

describe("fish bridge on a terminal", () => {
  async function position(bridge: ReturnType<typeof fishBridge>, id: number) {
    const count = bridge.fromBridge.length;
    bridge.send(line("E", 0, "/p", "", "80 24"));
    await until(() => bridge.fromBridge.slice(count).find((text) => text.startsWith("E")), "E line");
    bridge.toBridge(line("Q", id));
    return until(() => bridge.fromBridge.find((text) => text.startsWith(`C${SEP}${id}`)), "position");
  }

  test(
    "keys typed between the query and the reply come back in order",
    async () => {
      const bridge = fishBridge();
      try {
        await bridge.start();
        expect(await bridge.press(1, { before: "\x1b[Ax\x17yz" })).toEqual(["", "up", "x", "ctrl-w", "yz", ""]);
        expect(await bridge.press(2, { before: "a\tb\x7f\x7f" })).toEqual(["a", "tab", "b", "backspace", "", "backspace"]);
        expect(await bridge.press(3, { before: "echo one\recho two\r" })).toEqual(["echo one", "enter", "echo two", "enter"]);
        expect(await bridge.press(4, { before: "\x1bbc é" })).toEqual(["c é", ""]);
        expect(await bridge.press(5, { after: "\x1b[B" })).toEqual(["", "down"]);
        expect(await bridge.press(6, { before: "\x1b[O", after: "\x1b[I" })).toEqual(["", "focus-out", "", "focus-in"]);
        expect(await bridge.press(7)).toEqual(["", ""]);
        expect(bridge.queries()).toBe(7);
      } finally {
        await bridge.stop();
      }
    },
    20000,
  );

  test(
    "a paste during the lookup comes back as one paste, also when it ends after the reply",
    async () => {
      const bridge = fishBridge();
      try {
        await bridge.start();
        expect(await bridge.press(1, { before: "\x1b[200~echo one\recho two\r\x1b[201~" })).toEqual(["", "paste", "echo one\recho two\r", ""]);
        expect(await bridge.press(2, { before: "\x1b[200~ls\r", later: "pwd\r\x1b[201~\r" })).toEqual(["", "paste", "ls\rpwd\r", "", "", "enter"]);
        expect(await bridge.press(3)).toEqual(["", ""]);
        expect(bridge.queries()).toBe(3);
      } finally {
        await bridge.stop();
      }
    },
    20000,
  );

  test(
    "a 1 MB paste during the lookup comes back whole",
    async () => {
      const bridge = fishBridge();
      try {
        await bridge.start();
        const text = "echo one\r".repeat(120000);
        expect(await bridge.press(1, { before: `\x1b[200~${text}\x1b[201~` }, 50000)).toEqual(["", "paste", text, ""]);
      } finally {
        await bridge.stop();
      }
    },
    60000,
  );

  test(
    "a paste that keeps coming is read to its end, also when it pauses, and fish is told to keep waiting",
    async () => {
      const bridge = fishBridge();
      try {
        await bridge.start();
        expect(await bridge.press(1)).toEqual(["", ""]);
        const answer = bridge.press(2, { after: "\x1b[200~x" });
        await until(() => (bridge.queries() === 2 ? true : undefined), "query");
        let sent = 1;
        const notes = new Set<string>();
        for (const stop = performance.now() + 700; performance.now() < stop; await Bun.sleep(10)) {
          bridge.type("x");
          sent++;
          if (bridge.note().startsWith("+")) notes.add(bridge.note());
        }
        await Bun.sleep(150);
        bridge.type("x\x1b[201~");
        expect(await answer).toEqual(["", "paste", "x".repeat(sent + 1), ""]);
        expect([...notes].slice(0, 2)).toEqual([line("+2", 1), line("+2", 2)]);
        expect(await bridge.press(3)).toEqual(["", ""]);
        expect(bridge.queries()).toBe(3);
      } finally {
        await bridge.stop();
      }
    },
    20000,
  );

  test(
    "a paste that stops coming ends the lookup after 2 seconds with the part that came, and fish is told to keep waiting until then",
    async () => {
      const bridge = fishBridge();
      try {
        await bridge.start();
        expect(await bridge.press(1)).toEqual(["", ""]);
        const asked = performance.now();
        const notes = new Set<string>();
        const watch = setInterval(() => bridge.note().startsWith("+") && notes.add(bridge.note()), 10);
        expect(await bridge.press(2, { after: "\x1b[200~x" }).finally(() => clearInterval(watch))).toEqual(["", "paste", "x", ""]);
        expect(performance.now() - asked).toBeGreaterThan(2000);
        expect(notes.size).toBeGreaterThan(4);
        expect(await bridge.press(3)).toEqual(["", ""]);
        expect(bridge.queries()).toBe(3);
      } finally {
        await bridge.stop();
      }
    },
    20000,
  );

  test.skipIf(!Bun.which("perl"))(
    "a paste that stops coming also ends the lookup after 2 seconds while another process group has the terminal",
    async () => {
      const bridge = fishBridge({ taken: true });
      try {
        await bridge.start();
        expect(await bridge.press(1)).toEqual(["", ""]);
        bridge.ask(2, { after: "\x1b[200~x" });
        await until(() => (bridge.note().startsWith("+2") ? true : undefined), "note");
        bridge.take();
        await Bun.sleep(200);
        bridge.type("y");
        expect(await until(() => bridge.reply(2), "reply 2")).toEqual(["", "paste", "x", ""]);
      } finally {
        await bridge.stop();
      }
    },
    20000,
  );

  test(
    "a paste over 4 MB during the lookup is dropped whole, and none of it reaches fish",
    async () => {
      const bridge = fishBridge();
      try {
        await bridge.start();
        expect(await bridge.press(1, { before: `\x1b[200~${"echo one\r".repeat(500000)}\x1b[201~` }, 50000)).toEqual(["", ""]);
        expect(await bridge.press(2)).toEqual(["", ""]);
        expect(bridge.queries()).toBe(2);
      } finally {
        await bridge.stop();
      }
    },
    60000,
  );

  test(
    "turns bracketed paste on for the lookup, so a paste then comes back as one paste, and leaves it on for fish",
    async () => {
      const bridge = fishBridge();
      try {
        await bridge.start();
        expect(await bridge.press(1, { paste: "echo one\recho two\r" })).toEqual(["", "paste", "echo one\recho two\r", ""]);
        expect(await bridge.press(2)).toEqual(["", ""]);
        expect(await bridge.press(3)).toEqual(["", ""]);
        expect(bridge.modes()).toEqual(["h", "h", "h"]);
      } finally {
        await bridge.stop();
      }
    },
    20000,
  );

  test(
    "Esc during the lookup takes neither the paste nor the key after it",
    async () => {
      const bridge = fishBridge();
      try {
        await bridge.start();
        expect(await bridge.press(1, { before: "\x1b\x1b[200~echo one\recho two\r\x1b[201~" })).toEqual(["", "paste", "echo one\recho two\r", ""]);
        expect(await bridge.press(2, { before: "x\x1b\x1b[Ay" })).toEqual(["xy", ""]);
        expect(bridge.queries()).toBe(2);
      } finally {
        await bridge.stop();
      }
    },
    20000,
  );

  test(
    "a key that looks like a cursor report is not taken as the position",
    async () => {
      const bridge = fishBridge({ engine: true });
      try {
        await bridge.start();
        await bridge.press(1);
        expect(await bridge.press(2, { before: "\x1b[1;2R", rest: 20, split: 1 })).toEqual(["", ""]);
        bridge.send(line("E", 0, "/p", "", "80 24"));
        await until(() => bridge.fromBridge.find((text) => text.startsWith("E")), "E line");
        bridge.toBridge(line("Q", 5));
        expect(await until(() => bridge.fromBridge.find((text) => text.startsWith(`C${SEP}5`)), "position")).toBe(line("C", 5, 12, 7, 80, 24, line(20, 10, 480, 800)));
        expect(await bridge.press(3)).toEqual(["", ""]);
        expect(bridge.queries()).toBe(3);
      } finally {
        await bridge.stop();
      }
    },
    20000,
  );

  test(
    "the first lookup takes the reply after the status answer, and reads the replies after a key that looks like one",
    async () => {
      const bridge = fishBridge({ engine: true });
      try {
        await bridge.start();
        expect(await bridge.press(1, { before: "\x1b[1;2R", rest: 20, split: 1 })).toEqual(["", ""]);
        expect(await position(bridge, 5)).toBe(line("C", 5, 12, 7, 80, 24, line(20, 10, 480, 800)));
        expect(await bridge.press(2)).toEqual(["", ""]);
        expect(bridge.queries()).toBe(2);
      } finally {
        await bridge.stop();
      }
    },
    20000,
  );

  test(
    "gives up on the reply after one wait and leaves what comes later to fish",
    async () => {
      const bridge = fishBridge({ engine: true });
      try {
        await bridge.start();
        const asked = performance.now();
        expect(await bridge.press(1, { hold: true, after: "z" })).toEqual(["", ""]);
        expect(performance.now() - asked).toBeLessThan(500);
        expect(await position(bridge, 5)).toBe(line("C", 5));
        expect(await bridge.press(2)).toEqual(["", ""]);
        expect(bridge.queries()).toBe(1);
      } finally {
        await bridge.stop();
      }
    },
    20000,
  );

  test(
    "reads the reply to its end once the terminal has begun to answer",
    async () => {
      const bridge = fishBridge({ engine: true });
      try {
        await bridge.start();
        expect(await bridge.press(1)).toEqual(["", ""]);
        expect(await bridge.press(2, { rest: 100 })).toEqual(["", ""]);
        expect(await position(bridge, 5)).toBe(line("C", 5, 12, 7, 80, 24, line(20, 10, 480, 800)));
        expect(await bridge.press(3)).toEqual(["", ""]);
        expect(bridge.queries()).toBe(3);
      } finally {
        await bridge.stop();
      }
    },
    20000,
  );

  test(
    "a key that looks like a cursor report is not taken as the position when the reply comes late",
    async () => {
      const bridge = fishBridge({ engine: true });
      try {
        await bridge.start();
        expect(await bridge.press(1)).toEqual(["", ""]);
        expect(await bridge.press(2, { before: "\x1b[1;2R", hold: true })).toEqual(["", ""]);
        expect(await position(bridge, 5)).toBe(line("C", 5));
      } finally {
        await bridge.stop();
      }
    },
    20000,
  );

  test(
    "a terminal that does not answer the status query still gives the position",
    async () => {
      const bridge = fishBridge({ engine: true, status: false });
      try {
        await bridge.start();
        expect(await bridge.press(1)).toEqual(["", ""]);
        expect(await position(bridge, 5)).toBe(line("C", 5, 12, 7, 80, 24, line(20, 10, 480, 800)));
        expect(await bridge.press(2)).toEqual(["", ""]);
        expect(await position(bridge, 6)).toBe(line("C", 6, 12, 7, 80, 24, line(20, 10, 480, 800)));
        expect(bridge.queries()).toBe(2);
      } finally {
        await bridge.stop();
      }
    },
    20000,
  );

  test(
    "a request that fish stopped waiting for does not read the terminal",
    async () => {
      const bridge = fishBridge();
      try {
        await bridge.start();
        bridge.send(line("p", 1, 80, 24, 0), line("d", 1));
        bridge.send(line("p", 2, 80, 24, 0), line("E", 0, "/p", "ab", "80 24"), line("p", 3, 80, 24, 0));
        expect(await until(() => bridge.reply(3), "reply 3")).toEqual(["", ""]);
        expect(await bridge.press(4)).toEqual(["", ""]);
        expect(bridge.queries()).toBe(2);
      } finally {
        await bridge.stop();
      }
    },
    20000,
  );

  test(
    "ignores SIGINT during the lookup",
    async () => {
      const bridge = fishBridge({ engine: true });
      try {
        await bridge.start();
        const answer = bridge.press(1, { rest: 100 });
        await until(() => (bridge.queries() === 1 ? true : undefined), "query");
        bridge.signal("SIGINT");
        expect(await answer).toEqual(["", ""]);
        expect(await position(bridge, 5)).toBe(line("C", 5, 12, 7, 80, 24, line(20, 10, 480, 800)));
      } finally {
        await bridge.stop();
      }
    },
    20000,
  );

  test(
    "removes its folder on a hangup or SIGTERM",
    async () => {
      for (const signal of ["SIGHUP", "SIGTERM"] as const) {
        const bridge = fishBridge();
        try {
          await bridge.start();
          expect(await bridge.press(1)).toEqual(["", ""]);
          bridge.signal(signal);
          await bridge.exited();
          expect(bridge.folder()).toBe(false);
        } finally {
          await bridge.stop();
        }
      }
    },
    20000,
  );

  test(
    "a hangup while a paste is still coming ends the lookup and removes the folder",
    async () => {
      const bridge = fishBridge();
      try {
        await bridge.start();
        expect(await bridge.press(1)).toEqual(["", ""]);
        bridge.ask(2, { after: "\x1b[200~x" });
        await until(() => (bridge.queries() === 2 ? true : undefined), "query");
        await Bun.sleep(100);
        const closed = performance.now();
        bridge.hangup();
        await bridge.exited();
        expect(performance.now() - closed).toBeLessThan(1000);
        expect(bridge.folder()).toBe(false);
      } finally {
        await bridge.stop();
      }
    },
    20000,
  );

  test.skipIf(process.platform !== "darwin")(
    "waits for a slow reply without spinning",
    async () => {
      const cpu: number[] = [];
      for (const rest of [0, 200]) {
        const bridge = fishBridge();
        try {
          await bridge.start();
          for (let id = 1; id <= 10; id++) await bridge.press(id, { rest });
          expect(bridge.queries()).toBe(10);
        } finally {
          cpu.push(await bridge.stop());
        }
      }
      expect((cpu[1]! - cpu[0]!) / 10).toBeLessThan(25);
    },
    20000,
  );
});

describe("fish request file", () => {
  const filler = Array.from({ length: 700 }, (_, at) => line("E", at, "/p", "x".repeat(80), "80 24")).join("\n");
  const tmux = line("H", process.pid, "/tmp/tmux", "%1", "/bin", "");

  test("skips a request that fish stopped waiting for", () => {
    const p = (id: number) => line("p", id, 80, 24, 0);
    expect(current([p(1), line("d", 1)])).toEqual([]);
    expect(current([p(1), line("E", 2, "/p", "ab", "80 24"), p(2)])).toEqual([line("E", 2, "/p", "ab", "80 24"), p(2)]);
    expect(current([line("a", 3, "A"), line("L", 4)])).toEqual([line("L", 4)]);
    expect(current([line("d", 4)])).toEqual([]);
    expect(current([line("E", 1, "/p", "a", "80 24"), p(5)])).toEqual([line("E", 1, "/p", "a", "80 24"), p(5)]);
  });

  test(
    "is emptied only while fish waits for a reply",
    async () => {
      const bridge = fishBridge();
      try {
        await bridge.start(tmux);
        bridge.send(filler, line("L", 1));
        await until(() => (bridge.seen() === "1" ? true : undefined), "seen 1");
        expect(bridge.size()).toBeGreaterThan(65536);
        bridge.send(line("p", 1, 80, 24, 0));
        await until(() => bridge.reply(1), "reply 1");
        expect(bridge.size()).toBe(0);
      } finally {
        await bridge.stop();
      }
    },
    20000,
  );

  test(
    "loses no request that fish writes right after a prompt line",
    async () => {
      const bridge = fishBridge();
      try {
        await bridge.start(tmux);
        const lost: number[] = [];
        for (let turn = 1; turn <= 300; turn++) {
          bridge.send(filler, line("L", turn));
          for (const stop = Date.now() + 2000; bridge.seen() !== String(turn) && Date.now() < stop; );
          bridge.send(line("p", turn, 80, 24, 0));
          for (const stop = Date.now() + 2000; !bridge.reply(turn) && Date.now() < stop; await Bun.sleep(1));
          if (!bridge.reply(turn)) lost.push(turn);
        }
        expect(lost).toEqual([]);
      } finally {
        await bridge.stop();
      }
    },
    60000,
  );
});

describe("bridge on a real engine socket", () => {
  const work = mkdtempSync("/tmp/fx");
  const engine: string[] = [];
  const shell: string[] = [];
  let peer: Socket<unknown> | undefined;
  let server: ReturnType<typeof Bun.listen> | undefined;
  let stop = () => {};
  let send = (_text: string) => {};

  beforeAll(async () => {
    writeFileSync(join(work, "stopped"), "");
    const fromBridge = lines((text) => engine.push(text));
    server = Bun.listen({ unix: join(work, "e.sock"), socket: { open: (socket) => void (peer = socket), data: (_socket, chunk) => fromBridge(chunk) } });
    const env = { ...pinnedEnv(work), FIGXIT_SOCK: join(work, "e.sock") };
    const bridge = Bun.spawn([process.execPath, join(import.meta.dir, "../src/main.ts"), "bridge"], { env, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
    stop = () => bridge.kill();
    send = (text) => {
      bridge.stdin.write(text + "\n");
      bridge.stdin.flush();
    };
    const toShell = lines((text) => shell.push(text));
    (async () => {
      for await (const chunk of bridge.stdout) toShell(chunk);
    })();
    send(line("H", process.pid));
    await until(() => (engine.includes(line("H", process.pid)) ? true : undefined), "hello", 15000);
  }, 20000);

  afterAll(() => {
    stop();
    server?.stop(true);
    rmSync(work, { recursive: true, force: true });
  });

  test("a reply split inside a multibyte character reaches the shell intact", async () => {
    const from = engine.length;
    send(line("a", 7, "A"));
    expect(await until(() => (engine.slice(from).includes(line("A", 7)) ? true : undefined), "A")).toBe(true);
    const reply = Buffer.from(`${line("A", 7, 3, "日本/")}\n`);
    const cut = reply.indexOf(Buffer.from("日")) + 1;
    peer?.write(reply.subarray(0, cut));
    await Bun.sleep(100);
    peer?.write(reply.subarray(cut));
    expect(await until(() => shell.find((text) => text.startsWith(line("r", 7, ""))), "reply")).toBe(line("r", 7, 3, "日本/"));
  }, 20000);

  test("a line longer than the socket buffer reaches the engine whole, and the next line stays apart", async () => {
    const long = line("E", 20005, "/tmp", `echo ${"y".repeat(20000)}`, "120 30");
    const from = engine.length;
    send(long);
    send("X");
    const got = await until(() => (engine.at(-1)?.endsWith("X") ? engine.slice(from) : undefined), "X");
    expect(got?.map((text) => text.length)).toEqual([long.length, 1]);
    expect(got).toEqual([long, "X"]);
  }, 20000);

  test("an engine that restarts gets the shell's hello and variables again", async () => {
    const vars = line("V", "KUBECONFIG=/a/config");
    send(vars);
    await until(() => (engine.includes(vars) ? true : undefined), "V");
    server?.stop(true);
    peer?.end();
    const from = engine.length;
    const fromBridge = lines((text) => engine.push(text));
    server = Bun.listen({ unix: join(work, "e.sock"), socket: { open: (socket) => void (peer = socket), data: (_socket, chunk) => fromBridge(chunk) } });
    await Bun.sleep(3100);
    send("L");
    const got = await until(() => (engine.slice(from).includes("L") ? engine.slice(from) : undefined), "L", 10000);
    expect(got).toEqual([line("H", process.pid), vars, "L"]);
  }, 20000);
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

  describe("after one answer from the terminal", () => {
    const answered = (text: string, col: number, at = text.length) => {
      const r = rig();
      r.bridge.fromShell(line("H", 1, "", "", "/bin", ""));
      const edit = (now: string, seq: number, point = [...now].length, size = "80 24") => {
        r.bridge.fromShell(line("E", point, "/p", now, size));
        r.bridge.fromEngine(line("Q", seq));
        r.tick(10);
        return r.tty.length;
      };
      edit(text, 1, at);
      r.bridge.fromShell(line("c", 5, col, 80, 24, 20, 8));
      return { ...r, edit };
    };

    test("a space or a deleted word moves the list without asking again, so bash doesn't redraw the line", () => {
      const { edit, engine } = answered("c", 6);
      expect(edit("cat ", 2)).toBe(1);
      expect(engine.at(-1)).toBe(line("C", 2, 5, 9, 80, 24, 20, 8));
      expect(edit("cat notes ", 3)).toBe(1);
      expect(engine.at(-1)).toBe(line("C", 3, 5, 15, 80, 24, 20, 8));
      expect(edit("ca", 4)).toBe(1);
      expect(engine.at(-1)).toBe(line("C", 4, 5, 7, 80, 24, 20, 8));
    });

    test("asks again when the place can't be known from what was typed", () => {
      expect(answered("c", 76).edit("cat a", 2)).toBe(2);
      expect(answered("c", 6).edit("ls ", 2)).toBe(2);
      expect(answered("c", 6).edit("cat é ", 2)).toBe(2);
      expect(answered("c", 6).edit("cat ", 2, 1)).toBe(2);
      expect(answered("cat", 6, 1).edit("cat ", 2)).toBe(2);
      expect(answered("c", 6).edit("cat ", 2, 4, "100 24")).toBe(2);
      for (const change of [line("N"), line("L"), line("X")]) {
        const r = answered("c", 6);
        r.bridge.fromShell(change);
        expect(r.edit("cat ", 2)).toBe(2);
      }
    });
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

  test("asks for the colors only while the line is edited, not during a search or a y/n question", () => {
    const { bridge, tty, tick } = rig({ quiet: () => true });
    bridge.fromShell(line("H", 1, "", "", "/bin", ""));
    bridge.fromShell("q");
    bridge.fromShell(line("E", 3, "/p", "git"));
    tick(10);
    bridge.fromShell("N");
    for (let turn = 0; turn < 5; turn++) tick(10);
    expect(tty).toEqual([]);
    bridge.fromShell(line("E", 4, "/p", "gits"));
    for (let turn = 0; turn < 5; turn++) tick(10);
    expect(tty).toEqual([SHADE]);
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
    expect(shell).toEqual([line("t", 1)]);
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

  test("launches the engine at most once in 3, 6, 12 s and so on, and again at once after a connection", () => {
    const state = mkdtempSync("/tmp/fx");
    try {
      const launched: number[] = [];
      const commands: string[][] = [];
      let now = 0;
      const app = launcher(join(state, "e.sock"), { FIGXIT_ROOT: "/x/figxit" }, (command) => {
        launched.push(now);
        commands.push(command);
      });
      for (now = 0; now <= 39000; now += 3000) app.launch(now);
      expect(launched).toEqual([0, 3000, 9000, 21000]);
      app.connected();
      for (now = 42000; now <= 48000; now += 3000) app.launch(now);
      expect(launched).toEqual([0, 3000, 9000, 21000, 42000, 45000]);
      expect(commands.at(-1)).toEqual(["/x/figxit/bin/figxit-engine", "start"]);
    } finally {
      rmSync(state, { recursive: true, force: true });
    }
  });

  test("does not launch the engine while stopped, when the state folder or a folder above it can't be searched, or for a socket path over 103 bytes", () => {
    const state = mkdtempSync("/tmp/fx");
    const launched: string[] = [];
    const attempt = (sock: string) => launcher(sock, { FIGXIT_ROOT: "/x/figxit" }, () => void launched.push(sock)).launch(0);
    try {
      writeFileSync(join(state, "stopped"), "");
      attempt(join(state, "e.sock"));
      rmSync(join(state, "stopped"));
      chmodSync(state, 0);
      attempt(join(state, "e.sock"));
      attempt(join(state, "figxit", "e.sock"));
      chmodSync(state, 0o700);
      const long = join(state, "x".repeat(110 - state.length - 8), "e.sock");
      expect(Buffer.byteLength(long)).toBe(110);
      attempt(long);
      expect(launched).toEqual([]);
      attempt(join(state, "e.sock"));
      expect(launched).toEqual([join(state, "e.sock")]);
    } finally {
      chmodSync(state, 0o700);
      rmSync(state, { recursive: true, force: true });
    }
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

  test("returns every typed key, and no position when a key edits the line before fish sends it", () => {
    const { bridge, engine, shell } = rig({ locate: found(["2", "4", "120", "30", SEP], "x\x7fy") });
    bridge.fromShell(line("H", 1, "", "", "/bin", ""));
    bridge.fromShell(line("p", 1, 120, 30, 0));
    expect(shell.at(-1)).toBe(line("r", 1, "x", "backspace", "y", ""));
    bridge.fromShell(line("E", 5, "/p", "may"));
    bridge.fromEngine(line("Q", 3));
    expect(engine.at(-1)).toBe(line("C", 3));
  });

  test("returns a paste as text with its line breaks, and no position for the line after it", () => {
    const { bridge, engine, shell } = rig({ locate: found(["2", "4", "120", "30", SEP], "\x1b[200~a\nb\x1b[201~") });
    bridge.fromShell(line("H", 1, "", "", "/bin", ""));
    bridge.fromShell(line("p", 1, 120, 30, 0));
    expect(shell.at(-1)).toBe(line("r", 1, "", "paste", "a\rb", ""));
    bridge.fromShell(line("E", 5, "/p", "ma\x1eb"));
    bridge.fromEngine(line("Q", 3));
    expect(engine.at(-1)).toBe(line("C", 3));
  });

  test("gives no position for the line when fish's cursor did not land after the typed text, as after an abbreviation", () => {
    const { bridge, engine, shell } = rig({ locate: found(["2", "4", "120", "30", SEP], " 🎉") });
    bridge.fromShell(line("H", 1, "", "", "/bin", ""));
    bridge.fromShell(line("p", 1, 120, 30, 0, 3));
    expect(shell.at(-1)).toBe(line("r", 1, " 🎉", ""));
    bridge.fromShell(line("E", 14, "/p", "git checkout 🎉"));
    bridge.fromEngine(line("Q", 3));
    expect(engine.at(-1)).toBe(line("C", 3));
    bridge.fromShell(line("p", 2, 120, 30, 0, 14));
    bridge.fromShell(line("E", 16, "/p", "git checkout 🎉 🎉"));
    bridge.fromEngine(line("Q", 4));
    expect(engine.at(-1)).toBe(line("C", 4, 2, 7, 120, 30, SEP));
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
    const fish = bareBridge();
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

  test("types no keys into the terminal for a typed-keys request, so the next lookup finds none waiting and asks", async () => {
    const fish = bareBridge();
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
    const fish = bareBridge(true);
    try {
      await fish.start();
      expect(await fish.press(1)).toEqual(["", ""]);
      expect(fish.queries()).toBe(0);
    } finally {
      await fish.stop();
    }
  }, 20000);
});

describe("the inline list in bash", () => {
  const BASH = line("H", 1, "", "", "/bin", "", "", "", "", 1, 1, "", "", "", "xterm");
  const ERASE = "\x1b[?2026h\x1b7\x1b[1B\r\x1b[J\x1b8\x1b[?2026l";

  test("draws the frame of the latest line, tells the shell once, and never hands the frame to it", () => {
    const { bridge, drawn, shell } = rig();
    bridge.fromShell(BASH);
    bridge.fromShell(line("E", 3, "/", "git", "80 24"));
    bridge.fromEngine(line("P", 3, "git", "frame"));
    bridge.fromEngine(line("S", 1));
    bridge.fromEngine(line("P", 3, "git", "moved"));
    expect(drawn).toEqual(["frame", "moved"]);
    expect(shell).toEqual([line("S", 1)]);
  });

  test("after switching to IDE-style, the next prompt hears that the popup is open", () => {
    const { bridge, shell } = rig();
    bridge.fromShell(BASH);
    bridge.fromShell(line("E", 3, "/", "git", "80 24"));
    bridge.fromEngine(line("P", 3, "git", "frame"));
    bridge.fromEngine(line("S", 1));
    bridge.fromShell(line("L"));
    shell.length = 0;
    bridge.fromShell(line("E", 4, "/", "git", "80 24"));
    bridge.fromEngine(line("S", 1));
    expect(shell).toEqual([line("S", 1)]);
  });

  test("a frame for an older line is not drawn and closes nothing, and the next frame opens the list", () => {
    const { bridge, drawn, shell, engine } = rig();
    bridge.fromShell(BASH);
    bridge.fromShell(line("E", 3, "/", "git", "80 24"));
    bridge.fromShell(line("E", 4, "/", "git ", "80 24"));
    bridge.fromEngine(line("P", 3, "git", "old"));
    bridge.fromEngine(line("S", 1));
    expect(drawn).toEqual([]);
    expect(shell).toEqual([]);
    expect(engine).not.toContain("N");
    bridge.fromEngine(line("P", 4, "git ", "new"));
    expect(drawn).toEqual(["new"]);
    expect(shell).toEqual([line("S", 1)]);
  });

  test("a frame that arrives while keys are waiting is drawn once they are read, unless the line has changed", () => {
    let waiting = true;
    const { bridge, drawn, tick } = rig({ typing: () => waiting });
    bridge.fromShell(BASH);
    bridge.fromShell(line("E", 6, "/", "make s", "80 24"));
    bridge.fromEngine(line("P", 6, "make s", "smoke"));
    expect(drawn).toEqual([]);
    waiting = false;
    tick(20);
    expect(drawn).toEqual(["smoke"]);
    waiting = true;
    bridge.fromShell(line("E", 7, "/", "make st", "80 24"));
    bridge.fromEngine(line("P", 7, "make st", "stats"));
    bridge.fromShell(line("E", 8, "/", "make sta", "80 24"));
    waiting = false;
    tick(20);
    expect(drawn).toEqual(["smoke"]);
  });

  test("with no way to check who owns the terminal, nothing is drawn and the shell never hears the list is open", () => {
    const { bridge, shell } = rig({ draw: false });
    bridge.fromShell(BASH);
    bridge.fromShell(line("E", 3, "/", "git", "80 24"));
    bridge.fromEngine(line("P", 3, "git", "frame"));
    bridge.fromEngine(line("S", 1));
    expect(shell).toEqual([]);
  });

  test("Enter erases a drawn list before the shell gets its reply, and a late frame is not drawn", () => {
    const { bridge, drawn, shell } = rig();
    bridge.fromShell(BASH);
    bridge.fromShell(line("E", 3, "/", "git", "80 24"));
    bridge.fromEngine(line("P", 3, "git", "frame"));
    bridge.fromShell("X");
    expect(drawn).toEqual(["frame", ERASE]);
    expect(shell.at(-1)).toBe(line("Z", 0));
    bridge.fromEngine(line("P", 3, "git", "late"));
    expect(drawn.at(-1)).toBe(ERASE);
  });

  test("a hide erases the list once, and a new prompt after Ctrl-C clears below the cursor", () => {
    const { bridge, drawn } = rig();
    bridge.fromShell(BASH);
    bridge.fromShell(line("E", 3, "/", "git", "80 24"));
    bridge.fromEngine(line("P", 3, "git", "frame"));
    bridge.fromEngine(line("S", 0));
    bridge.fromEngine(line("S", 0));
    expect(drawn).toEqual(["frame", ERASE]);
    bridge.fromShell(line("E", 4, "/", "git ", "80 24"));
    bridge.fromEngine(line("P", 4, "git ", "again"));
    bridge.fromShell("L");
    expect(drawn.slice(2)).toEqual(["again", "\x1b[J"]);
  });
});
