import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { chmodSync, closeSync, constants, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Socket } from "bun";
import { pack, packSeparate, type Separate } from "../src/registry/file";
import { utf16Index } from "../src/daemon";
import { pinnedEnv } from "./env";
import { writeSpecs } from "./specs";
import { drain, send } from "./send";
import { temp } from "./temp";
import { readState } from "../src/update";
import { poll } from "./wait";

const plain = (text?: string) => (text ?? "").replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b[78D]/g, "");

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

const SPECS = {
  pwn: '{ name: "pwn", options: [null, , { name: "-a" }, { name: "--x", requiresSeparator: true, args: { suggestions: ["three"] } }], subcommands: [null, { name: "x", args: { suggestions: ["two"] } }], args: { generators: [null] } }',
  pwq: '{ name: "pwq", args: { generators: ["ls"], suggestions: ["four"] } }',
  pwo: '{ name: "pwo", options: [{ name: "-o", args: [null] }], args: [{ name: "file" }, { suggestions: ["five"] }] }',
  pwt: '{ name: "pwt", subcommands: [{ name: "ok" }], get options() { throw new Error("broken spec"); } }',
  pwl: '{ name: "pwl", args: { generators: [{ custom: async () => { await Bun.sleep(100); return [{ get name() { throw new Error("late failure"); } }]; } }] } }',
  pwm: '(() => { let runs = 0; return { name: "pwm", args: { generators: { cache: { strategy: "max-age", ttl: 1 }, custom: async () => (++runs === 1 ? [{ name: "old-a" }] : (await Bun.sleep(300), [{ name: "new-a" }])) } } }; })()',
  pwr: '(() => { let runs = 0; return { name: "pwr", args: { generators: { cache: { strategy: "stale-while-revalidate", ttl: 1 }, custom: async () => (++runs === 1 ? [{ name: "old-a" }, { name: "old-b" }] : (await Bun.sleep(300), [{ name: "new-a" }, { name: "new-b" }])) } } }; })()',
  pws: '{ name: "pws", subcommands: Array.from({ length: 12 }, (_, i) => ({ name: `s${String(i + 1).padStart(2, "0")}` })) }',
  pwc: '{ name: "pwc", args: { generators: [{ trigger: { on: "change" }, custom: async (tokens) => { (await import("node:fs")).appendFileSync(process.env.HOME + "/passes", tokens.at(-1) + "\\n"); return [{ name: tokens.at(-1) + "z" }]; } }] } }',
};

async function start(work: string, fromEngine: (chunk: Uint8Array) => void = () => {}, extra: Record<string, string> = {}) {
  writeFileSync(join(work, "stopped"), "");
  const env = { ...pinnedEnv(work), FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_HELPER_SOCK: join(work, "h.sock"), ...extra };
  const daemon = Bun.spawn([process.execPath, join(import.meta.dir, "../src/main.ts"), "daemon"], { env, stdout: "ignore", stderr: "pipe" });
  let shell: Socket | undefined;
  for (const stop = Date.now() + 15000; !shell && Date.now() < stop; await Bun.sleep(50)) {
    shell = await Bun.connect({ unix: join(work, "e.sock"), socket: { data: (_socket, chunk) => fromEngine(chunk) } }).catch(() => undefined);
  }
  return { daemon, shell };
}

describe("the cursor from the shell", () => {
  test("counts characters, and the engine reads it as a UTF-16 index", () => {
    expect(utf16Index("🎉ab", 3)).toBe(4);
    expect(utf16Index("echo 🎉 && make dep ", 19)).toBe(20);
    expect(utf16Index("üé 日本 x", 6)).toBe(6);
    expect(utf16Index("👨‍👩‍👧 x", 6)).toBe(9);
    expect(utf16Index("e\u0301 x", 3)).toBe(3);
    expect(utf16Index("echo 🎉\nmake dep", 15)).toBe(16);
  });

  test("stays inside the line", () => {
    expect(utf16Index("🎉ab", 99)).toBe(4);
    expect(utf16Index("🎉ab", -1)).toBe(0);
    expect(utf16Index("", 3)).toBe(0);
  });
});

describe("daemon", () => {
  const work = temp(mkdtempSync("/tmp/fx"));
  const cwd = join(work, "proj");
  const late = join(work, "late");
  const prod = join(work, "prod");
  const COL = 41;
  const shown: any[] = [];
  const replies: string[] = [];
  const queries: number[] = [];
  let hold = false;
  let shell: Socket | undefined;
  let toEngine: Socket<unknown> | undefined;
  let lateCursor = 0;
  let daemon: ReturnType<typeof Bun.spawn> | undefined;
  let helper: ReturnType<typeof Bun.listen> | undefined;
  let extras: ReturnType<typeof Bun.serve> | undefined;
  let status = 503;
  let release = () => {};
  let gate = Promise.resolve();
  const event = (name: string, id: number) => `${JSON.stringify({ event: name, id })}\n`;
  const fits = (most: number, dropped = 0) => (message: any) =>
    message.cmd === "show" ? `${JSON.stringify({ event: "shown", id: message.id, dropped, rows: Math.min(most, message.items.length - dropped) })}\n` : "";
  const confirm = fits(8);
  let answer = confirm;
  let later = Promise.resolve();
  const fromEngine = lines((reply) => {
    const message = JSON.parse(reply);
    shown.push(message);
    const sent = answer(message);
    if (sent) toEngine?.write(sent);
  });
  const listen = () =>
    Bun.listen({
      unix: join(work, "h.sock"),
      socket: {
        open: (socket) => void (toEngine = socket),
        data: (_socket, chunk) => fromEngine(chunk),
      },
    });

  beforeAll(async () => {
    mkdirSync(cwd);
    mkdirSync(late);
    for (const name of ["日本", "🎉x", "👨‍👩‍👧x", "🇪🇸x", "e\u0301t"]) mkdirSync(join(cwd, name));
    writeFileSync(join(cwd, "Makefile"), "build:\ndeploy:\ndev:\n");
    mkdirSync(join(cwd, "logs"));
    writeFileSync(join(cwd, "logs", "api.1.gz"), "");
    mkdirSync(prod);
    writeFileSync(join(prod, "Makefile"), "deploy-prod:\n");
    writeFileSync(join(work, "stopped"), "");
    mkdirSync(join(work, "bin"));
    writeFileSync(join(work, "bin", "zoxide"), "#!/bin/sh\nfor term; do :; done\ncase $term in slow*) sleep 0.8; echo /tmp/$term; exit ;; esac\nsleep 0.1\necho /tmp/alpha\necho /tmp/alps\n", { mode: 0o755 });
    writeFileSync(join(work, "engine-error"), "Error: from an earlier run\n");
    writeFileSync(join(work, "extra-prompts"), "null\n");
    const specs = join(work, "user-specs");
    mkdirSync(specs);
    writeFileSync(
      join(specs, "slowcmd.js"),
      'export default { name: "slowcmd", args: { name: "thing", generators: { script: ["/bin/sh", "-c", "until [ -e gate ]; do sleep 0.01; done"], scriptTimeout: 10000, postProcess: () => [{ name: "one" }, { name: "two" }] } } };\n',
    );
    chmodSync(join(specs, "slowcmd.js"), 0o644);
    writeFileSync(
      join(specs, "slowmix.js"),
      'export default { name: "slowmix", subcommands: [{ name: "zeta" }], args: { name: "thing", generators: { script: ["/bin/sh", "-c", "until [ -e gate ]; do sleep 0.01; done"], scriptTimeout: 10000, postProcess: () => [{ name: "alpha" }] } } };\n',
    );
    chmodSync(join(specs, "slowmix.js"), 0o644);
    writeSpecs(specs, SPECS);
    const path = (name: string) => JSON.stringify(join(work, name));
    const wait = (name: string) =>
      `writeFileSync(${path(`${name}-started`)}, "");\nwhile (!existsSync(${path(`${name}-go`)})) await Bun.sleep(10);\nwriteFileSync(${path(`${name}-done`)}, "");`;
    for (const [name, body] of Object.entries({
      slow: `${wait("slow")}\nexport default { name: "slow", subcommands: [{ name: "alpha" }, { name: "alpine" }] };`,
      gen: `export default { name: "gen", args: { generators: { trigger: { on: "change" }, custom: async (tokens) => {\nif (tokens.at(-1) !== "o") return [{ name: "newrow" }];\n${wait("gen")}\nreturn [{ name: "oldrow" }];\n} } } };`,
      cached: `let calls = 0;\nexport default { name: "cached", args: { generators: { cache: { ttl: 1 }, custom: async () => {\nif (++calls === 1) return [{ name: "pa" }, { name: "pb" }];\n${wait("cached")}\nreturn [{ name: "pc" }];\n} } } };`,
    })) {
      writeFileSync(join(specs, `${name}.js`), `import { existsSync, writeFileSync } from "node:fs";\n${body}\n`);
      chmodSync(join(specs, `${name}.js`), 0o644);
    }
    const keys = generateKeyPairSync("ed25519");
    const separate: Record<string, Separate> = {};
    for (const name of ["aws", "az", "gcloud"]) {
      const alone = packSeparate(1, { name, commands: { "from-download": {} } }, keys.privateKey);
      writeFileSync(join(work, `served-${name}`), alone.data);
      separate[name] = alone.separate;
    }
    writeFileSync(join(work, "specs"), pack(1, {}, keys.privateKey, { separate }));
    extras = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        await gate;
        return status === 200 ? new Response(Bun.file(join(work, new URL(request.url).pathname.slice(1)))) : new Response("", { status });
      },
    });
    helper = listen();
    const env = {
      ...pinnedEnv(work),
      FIGXIT_SOCK: join(work, "e.sock"),
      FIGXIT_HELPER_SOCK: join(work, "h.sock"),
      FIGXIT_SPECS_URL: `http://127.0.0.1:${extras.port}/served`,
      FIGXIT_SPECS_KEY: keys.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
    };
    daemon = Bun.spawn([process.execPath, join(import.meta.dir, "../src/main.ts"), "daemon", work], { env, stdout: "ignore", stderr: "ignore" });
    const toShell = lines((reply) => {
      const f = reply.split(SEP);
      if (f[0] === "Q" && hold) queries.push(Number(f[1]));
      else if (f[0] === "Q") {
        setTimeout(() => shell?.write(line("C", f[1]!, 5, COL, 120, 30, "") + "\n"), lateCursor);
        lateCursor = 0;
      } else replies.push(reply);
    });
    for (const stop = Date.now() + 15000; !shell && Date.now() < stop; await Bun.sleep(50)) {
      shell = await Bun.connect({ unix: join(work, "e.sock"), socket: { data: (_socket, chunk) => toShell(chunk), drain } }).catch(() => undefined);
    }
    shell?.write(line("H", process.pid, "", "", `${join(work, "bin")}:${process.env.PATH ?? ""}`, "") + "\n");
  }, 20000);

  afterAll(async () => {
    shell?.end();
    daemon?.kill();
    helper?.stop(true);
    release();
    extras?.stop(true);
    await daemon?.exited;
    rmSync(work, { recursive: true, force: true });
  });

  function write(text: string) {
    if (shell) send(shell, text);
  }

  function edit(text: string, cursor = [...text].length, dir = cwd): number {
    const from = shown.length;
    write(`${line("E", cursor, dir, text, "120 30")}\n`);
    return from;
  }

  function type(text: string, cursor = [...text].length, dir = cwd): number {
    write("L\n");
    return edit(text, cursor, dir);
  }

  const show = (from: number) => poll(() => shown.slice(from).find((message) => message.cmd === "show"));
  const labels = (message: any) => message?.items.map((item: any) => item.label);

  function accept(request = "A"): Promise<string | undefined> {
    const from = replies.length;
    write(`${request}\n`);
    return poll(() => replies.slice(from).find((reply) => reply.startsWith(`A${SEP}`)));
  }

  function enter(): Promise<string | undefined> {
    const from = replies.length;
    write(`${line("R", 1)}\n`);
    return poll(() => replies.slice(from).find((reply) => reply.startsWith(`A${SEP}`)));
  }

  const E = (text: string, at = cwd) => line("E", [...text].length, at, text, "120 30");
  const HELLO = line("H", process.pid, "", "", `${join(work, "bin")}:${process.env.PATH ?? ""}`, "");

  async function session(row: number, hello = HELLO, col = COL) {
    const got: string[] = [];
    const start = shown.length;
    let queries = 0;
    let held = false;
    let socket: Socket | undefined;
    const receive = lines((reply) => {
      const f = reply.split(SEP);
      if (f[0] !== "Q") return void got.push(reply);
      queries++;
      if (!held) socket?.write(line("C", f[1]!, row, col, 120, 30, "") + "\n");
    });
    socket = await Bun.connect({ unix: join(work, "e.sock"), socket: { data: (_socket, chunk) => receive(chunk) } });
    socket.write(`${hello}\n`);
    return {
      got,
      queries: () => queries,
      send: (...sent: string[]) => void socket!.write(sent.map((text) => `${text}\n`).join("")),
      state: () => got.filter((reply) => reply.startsWith(`S${SEP}`)).at(-1),
      shows: () => shown.slice(start).filter((message) => message.cmd === "show" && message.grid.row === row - 1),
      accept(request = "A") {
        const from = got.length;
        socket!.write(`${request}\n`);
        return poll(() => got.slice(from).find((reply) => reply.startsWith(`A${SEP}`)));
      },
      hold: () => void (held = true),
      end: () => socket!.end(),
    };
  }

  type Session = Awaited<ReturnType<typeof session>>;
  const hidden = (s: Session) => poll(() => (s.state() === line("S", 0)) || undefined);
  const counted = () => Number(readFileSync(join(work, "shells"), "utf8"));

  function down(): Promise<unknown> {
    const from = shown.length;
    write(`${line("K", "down")}\n`);
    return poll(() => shown.slice(from).find((message) => message.cmd === "select"));
  }

  const marked = (name: string) => poll(() => (existsSync(join(work, name)) ? true : undefined));

  async function finish(name: string) {
    writeFileSync(join(work, `${name}-go`), "");
    await marked(`${name}-done`);
  }

  const told = (from: number, visible: number) => poll(() => replies.slice(from).find((reply) => reply === line("S", visible)));
  const hideAfter = (from: number) => poll(() => shown.slice(from).find((message) => message.cmd === "hide"));

  test("the list says when its command is not installed, once the shell has reported its commands", async () => {
    const report = join(work, "aliases", `${process.pid}.commands`);
    expect((await show(type("make ")))?.note).toBeUndefined();
    writeFileSync(report, `${join(work, "empty")}\ncd\n`);
    shell?.write("U\n");
    expect((await show(type("make ")))?.note).toBe("make isn't installed. Options come from its spec.");
    writeFileSync(report, `${join(work, "empty")}\nmake\n`);
    shell?.write("U\n");
    expect((await show(type("make ")))?.note).toBeUndefined();
    rmSync(report);
    shell?.write("U\n");
  });

  test("the popup lists Makefile targets by section, and each row carries its section apart from its description", async () => {
    const dir = join(work, "sections");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "Makefile"), "##@ Release\nship: ## Publish\n##@ Develop\nrun: ## Start it\n##@ Release\ntag: ## Tag it\n");
    const message = await show(type("make ", 5, dir));
    expect(message?.items.map((item: any) => [item.label, item.group, item.detail])).toEqual([
      ["run", "Develop", "Start it"],
      ["ship", "Release", "Publish"],
      ["tag", "Release", "Tag it"],
    ]);
  }, 20000);

  test("the popup gets the typed letters of each row, and its place in a list longer than it shows", async () => {
    const dir = join(work, "long");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "Makefile"), Array.from({ length: 12 }, (_, at) => `task${String(at).padStart(2, "0")}:\n`).join(""));
    const message = await show(type("make ta", 7, dir));
    expect([message?.items.length, message?.first, message?.total, message?.items[0].hits]).toEqual([12, 0, 12, [0, 1]]);
    for (let step = 0; step < 7; step++) await down();
    const from = shown.length;
    write(`${line("K", "down")}\n`);
    expect((await show(from))?.first).toBe(1);
  }, 20000);

  test("the popup scrolls by the rows that fit on screen, not by a fixed eight", async () => {
    const dir = join(work, "tall");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "Makefile"), Array.from({ length: 30 }, (_, at) => `task${String(at).padStart(2, "0")}:\n`).join(""));
    answer = fits(14);
    try {
      const message = await show(type("make ta", 7, dir));
      expect([message?.items.length, message?.fixed]).toEqual([30, false]);
      for (let step = 0; step < 13; step++) await down();
      const from = shown.length;
      write(`${line("K", "down")}\n`);
      expect(await show(from)).toMatchObject({ first: 1, selected: 13 });
      answer = fits(12, 2);
      const again = shown.length;
      write(`${line("K", "down")}\n`);
      expect(await show(again)).toMatchObject({ first: 2, selected: 13 });
      answer = fits(12);
      const last = await poll(() => shown.slice(again).find((message) => message.cmd === "select"));
      expect(last?.selected).toBe(11);
    } finally {
      answer = confirm;
    }
  }, 20000);

  test("an emoji before the word: the popup completes the word and Tab replaces only the word", async () => {
    const message = await show(type("echo 🎉 && make dep"));
    expect(message?.items.map((item: any) => item.label)).toEqual(["deploy"]);
    expect([message?.grid.col, message?.caret]).toEqual([COL - 1 - 3, 3]);
    expect(await accept()).toBe(line("A", 3, "deploy "));
  }, 20000);

  test("twenty edits in one write: the generator runs once, for the last line", async () => {
    const words = Array.from({ length: 20 }, (_, index) => "q".repeat(index + 1));
    const passes = join(work, "passes");
    const before = existsSync(passes) ? readFileSync(passes, "utf8").length : 0;
    shell?.write("L\n");
    const from = shown.length;
    shell?.write(words.map((word) => `${line("E", 4 + word.length, cwd, `pwc ${word}`, "120 30")}\n`).join(""));
    expect((await show(from))?.items.map((item: any) => item.label)).toEqual([`${words[19]}z`]);
    expect(readFileSync(passes, "utf8").slice(before)).toBe(`${words[19]}\n`);
  }, 20000);

  test("a Tab between two edits in one write takes no row from the popup of the older line, and the last line still completes", async () => {
    expect((await show(type("make d")))?.items.map((item: any) => item.label)).toEqual(["deploy", "dev"]);
    const tab = replies.length;
    const from = shown.length;
    shell?.write(`${line("E", 7, cwd, "make de", "120 30")}\nA\n${line("E", 8, cwd, "make dep", "120 30")}\n`);
    expect(await poll(() => replies.slice(tab).find((reply) => reply.startsWith(`A${SEP}`)))).toBe(line("A", -1, ""));
    expect((await show(from))?.items.map((item: any) => item.label)).toEqual(["deploy"]);
  }, 20000);

  test("an edit followed by a hide in the same write runs no generator", async () => {
    expect((await show(type("pwc v")))?.items.map((item: any) => item.label)).toEqual(["vz"]);
    const from = shown.length;
    shell?.write(`${line("E", 5, cwd, "pwc w", "120 30")}\nN\n`);
    expect(await poll(() => shown.slice(from).find((message) => message.cmd === "hide"))).toBeDefined();
    expect((await show(edit("pwc s")))?.items.map((item: any) => item.label)).toEqual(["sz"]);
    const passes = readFileSync(join(work, "passes"), "utf8").split("\n");
    expect(passes.slice(passes.indexOf("v"))).toEqual(["v", "s", ""]);
  }, 20000);

  test("two edits in one write while the popup is open: it stays open and lists the last line's rows once they load", async () => {
    expect((await show(type("pwc m")))?.items.map((item: any) => item.label)).toEqual(["mz"]);
    const from = shown.length;
    shell?.write(`${line("E", 6, cwd, "pwc mn", "120 30")}\n${line("E", 7, cwd, "pwc mno", "120 30")}\n`);
    const next = await poll(() => shown.slice(from).find((message) => message.cmd === "show" || message.cmd === "hide"));
    expect({ cmd: next?.cmd, labels: next?.items?.map((item: any) => item.label) }).toEqual({ cmd: "show", labels: ["mnoz"] });
    await Bun.sleep(500);
    expect(shown.slice(from).filter((message) => message.cmd === "hide")).toEqual([]);
    const passes = readFileSync(join(work, "passes"), "utf8").split("\n");
    expect(passes.slice(passes.indexOf("m"))).toEqual(["m", "mno", ""]);
  }, 20000);

  test("an emoji before a space: the popup lists what comes next", async () => {
    const message = await show(type("echo 🎉 && make "));
    expect(message?.items.map((item: any) => item.label)).toEqual(["build", "deploy", "dev"]);
    expect(await accept()).toBe(line("A", 0, "build "));
  }, 20000);

  test("an emoji before a finished word: the popup closes, and Tab changes nothing", async () => {
    expect((await show(type("echo 🎉 && make dep")))?.items[0]?.label).toBe("deploy");
    const from = edit("echo 🎉 && make dep ");
    expect(await poll(() => shown.slice(from).find((message) => message.cmd === "hide"))).toBeDefined();
    expect(await accept()).toBe(line("A", -1, ""));
  }, 20000);

  test("the hide a focus-out sends closes the popup, and Tab changes nothing", async () => {
    expect((await show(type("make ")))?.items[0]?.label).toBe("build");
    const from = shown.length;
    shell?.write(`${line("N", "blur")}\n`);
    expect(await poll(() => shown.slice(from).find((message) => message.cmd === "hide"))).toBeDefined();
    expect(await accept()).toBe(line("A", -1, ""));
  }, 20000);

  test("a late list from a shell you left: the popup stays with the shell you type in", async () => {
    const a = await session(3);
    const b = await session(13);
    try {
      a.send("L", E("slowcmd ", late));
      expect(await a.accept()).toBe(line("A", -1, ""));
      b.send("L", E("make d"));
      expect((await poll(() => b.shows()[0]))?.items.map((item: any) => item.label)).toEqual(["deploy", "dev"]);
      writeFileSync(join(late, "gate"), "");
      b.send(E("slowcmd ", late));
      expect(await poll(() => b.shows().find((message) => message.items[0]?.label === "one"))).toBeDefined();
      expect(a.shows()).toEqual([]);
      expect(a.got).not.toContain(line("S", 1));
      expect(await b.accept()).toBe(line("A", 0, "one "));
      expect(await a.accept()).toBe(line("A", -1, ""));
    } finally {
      a.end();
      b.end();
    }
  }, 20000);

  test("Up, Down, Tab, Enter, a hide or a command in another shell closes the popup", async () => {
    const a = await session(3);
    const b = await session(13);
    try {
      for (const input of [line("K", "up"), line("K", "down"), "A", line("R", 1), "N", "X"]) {
        const from = shown.length;
        a.send("L", E("make d"));
        await poll(() => (a.state() === line("S", 1)) || undefined);
        b.send(input);
        expect([input, await hidden(a)]).toEqual([input, true]);
        expect(await poll(() => shown.slice(from).find((message) => message.cmd === "hide"))).toBeDefined();
      }
    } finally {
      a.end();
      b.end();
    }
  }, 30000);

  test("a new prompt in another shell leaves the popup open", async () => {
    const a = await session(3);
    let b: Session | undefined;
    try {
      a.send("L", E("make d"));
      await poll(() => a.shows()[0]);
      expect(await poll(() => (counted() === 2) || undefined)).toBe(true);
      b = await session(13, `${HELLO}\nL`);
      expect(await poll(() => (counted() === 3) || undefined)).toBe(true);
      expect(a.state()).toBe(line("S", 1));
      expect(await a.accept()).toBe(line("A", 1, "deploy "));
    } finally {
      a.end();
      b?.end();
    }
  }, 20000);

  test("a hide from a shell that lost focus leaves the popup open", async () => {
    const a = await session(3);
    const b = await session(13);
    try {
      b.send("L", E("make d"));
      await poll(() => (b.state() === line("S", 1)) || undefined);
      b.send(line("N", "blur"));
      expect(await hidden(b)).toBe(true);
      b.send(E("make d"));
      expect(await poll(() => (b.state() === line("S", 1)) || undefined)).toBe(true);
      expect(await poll(() => (counted() === 3) || undefined)).toBe(true);
      const from = shown.length;
      a.send(line("N", "blur"));
      a.end();
      expect(await poll(() => (counted() === 2) || undefined)).toBe(true);
      expect(shown.slice(from)).toEqual([]);
      expect(b.state()).toBe(line("S", 1));
      expect(await b.accept()).toBe(line("A", 1, "deploy "));
    } finally {
      a.end();
      b.end();
    }
  }, 20000);

  test("a broken extra-prompts file still offers the download", async () => {
    writeFileSync(join(work, "extra-prompts"), "null\n");
    const message = await show(type("aws "));
    expect(message?.items[0]?.label).toBe("Download aws completions");
  }, 20000);

  async function download(name: string, code: number, dismiss: (a: Session, b: Session) => Promise<unknown>) {
    status = code;
    gate = new Promise((resolve) => (release = resolve));
    const a = await session(3);
    const b = await session(13);
    try {
      a.send("L", E(`${name} `));
      expect((await poll(() => a.shows()[0]))?.items[0]?.label).toBe(`Download ${name} completions`);
      expect(await poll(() => a.state() === line("S", 1) || undefined)).toBe(true);
      a.send("A");
      expect(await poll(() => a.shows().find((message) => message.items[0]?.label === `Downloading ${name} completions…`))).toBeDefined();
      expect(await dismiss(a, b)).toBeDefined();
      const shows = a.shows().length;
      const states = a.got.length;
      const queries = a.queries();
      release();
      for (let label = "Downloading"; label.startsWith("Downloading"); ) {
        const from = b.shows().length;
        b.send(E(`${name} `));
        label = (await poll(() => b.shows()[from]))?.items[0]?.label ?? "";
      }
      expect(a.shows().slice(shows)).toEqual([]);
      expect(a.got.slice(states)).not.toContain(line("S", 1));
      expect(a.queries()).toBe(queries);
      expect(await poll(() => b.state() === line("S", 1) || undefined)).toBe(true);
    } finally {
      release();
      a.end();
      b.end();
    }
  }

  for (const [name, dismiss] of [
    ["Esc", (a) => (a.send(line("K", "esc")), hidden(a))],
    ["Esc and a hide", (a) => (a.send(line("K", "esc"), "N"), hidden(a))],
    ["the helper hiding the popup", (a) => (toEngine?.write(event("hidden", a.shows().at(-1).id)), hidden(a))],
    ["another shell's popup", (a, b) => (b.send("L", E("make d")), hidden(a))],
    [
      "closing the shell",
      (a) => {
        const from = shown.length;
        a.end();
        return poll(() => shown.slice(from).find((message) => message.cmd === "hide"));
      },
    ],
  ] as [string, (a: Session, b: Session) => Promise<unknown>][]) {
    test(`a failed extras download after ${name}: the popup stays closed`, () => download("aws", 503, dismiss), 20000);
  }

  test("an extras download after Esc: the popup stays closed", () => download("gcloud", 200, (a) => (a.send(line("K", "esc")), hidden(a))), 20000);

  test("an extras download with the popup still open: the downloaded list replaces the row", async () => {
    status = 200;
    gate = new Promise((resolve) => (release = resolve));
    const a = await session(3);
    try {
      a.send("L", E("az "));
      expect((await poll(() => a.shows()[0]))?.items[0]?.label).toBe("Download az completions");
      expect(await poll(() => a.state() === line("S", 1) || undefined)).toBe(true);
      a.send("A");
      expect(await poll(() => a.shows().find((message) => message.items[0]?.label === "Downloading az completions…"))).toBeDefined();
      release();
      expect(await poll(() => a.shows().find((message) => !message.items[0]?.label.startsWith("Download")))).toBeDefined();
      expect(a.state()).toBe(line("S", 1));
    } finally {
      release();
      a.end();
    }
  }, 20000);

  test("a word that reaches the last column: the next key asks the terminal where the cursor is", async () => {
    const d = await session(23, HELLO, 117);
    try {
      d.send("L");
      for (const [text, queries] of [
        ["make d", 1],
        ["make de", 1],
        ["make dep", 1],
        ["make depl", 2],
      ] as const) {
        const from = d.shows().length;
        d.send(E(text));
        await poll(() => d.shows()[from]);
        expect([text, d.queries()]).toEqual([text, queries]);
      }
    } finally {
      d.end();
    }
  }, 20000);

  test("after a hide, the next key in the same word asks the terminal where the cursor is", async () => {
    const d = await session(23);
    try {
      d.send("L", E("make d"));
      await poll(() => d.shows()[0]);
      d.send("N", E("make de"));
      await poll(() => d.shows()[1]);
      expect(d.queries()).toBe(2);
    } finally {
      d.end();
    }
  }, 20000);

  test("a popup in tmux that stays open: the focus check slows down, and the next key speeds it up again", async () => {
    const bin = join(work, "bin");
    const log = join(work, "tmux-focus");
    writeFileSync(log, "");
    writeFileSync(
      join(bin, "tmux"),
      `#!/bin/sh\ncase "$*" in\n*window_active*) echo >> '${log}'; echo "1 1 0" ;;\n*) echo "0 0 10 4 120 30 8 16 on bottom xterm-256color 120 30" ;;\nesac\n`,
    );
    chmodSync(join(bin, "tmux"), 0o755);
    const checks = () => readFileSync(log, "utf8").length;
    const t = await session(27, line("H", process.pid, join(work, "tmux.sock"), "%1", `${bin}:${process.env.PATH ?? ""}`, ""));
    try {
      t.send("L", E("make d"));
      await poll(() => t.shows()[0]);
      const before = checks();
      await Bun.sleep(5000);
      expect(t.state()).toBe(line("S", 1));
      expect(checks() - before).toBeLessThanOrEqual(10);
      const from = t.shows().length;
      t.send(E("make de"));
      await poll(() => t.shows()[from]);
      const after = checks();
      expect(await poll(() => (checks() > after) || undefined, 2000)).toBe(true);
    } finally {
      t.end();
    }
  }, 20000);

  for (const [name, word, folder, chars, cells] of [
    ["a CJK letter", "日", "日本/", 1, 2],
    ["an emoji", "🎉", "🎉x/", 1, 2],
    ["a family emoji", "👨‍👩‍👧", "👨‍👩‍👧x/", 5, 2],
    ["a flag", "🇪🇸", "🇪🇸x/", 2, 2],
    ["a combining accent", "e\u0301", "e\u0301t/", 2, 1],
  ] as const) {
    test(`a word with ${name}: Tab removes it in characters, and the popup starts its width left of the cursor`, async () => {
      const message = await show(type(`cd ${word}`));
      expect(message?.items[0]?.label).toBe(folder);
      expect([message?.grid.col, message?.caret]).toEqual([COL - 1 - cells, cells]);
      expect(await accept()).toBe(line("A", chars, folder));
    }, 20000);
  }

  test("a Tab reply starts with the id of its request", async () => {
    expect((await show(type("make dep")))?.items[0]?.label).toBe("deploy");
    expect(await accept(line("A", 7))).toBe(line("A", 7, 3, "deploy "));
  }, 20000);

  test("an Enter reply starts with the id of its request, and the run flag stays last", async () => {
    expect((await show(type("make dep")))?.items[0]?.label).toBe("deploy");
    shell?.write(`${line("K", "down")}\n`);
    expect(await accept(line("R", 1, 8))).toBe(line("A", 8, 3, "deploy ", 1));
  }, 20000);

  test("a second engine exits with status 3, and the first one keeps serving", async () => {
    const env = { ...pinnedEnv(work), FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_HELPER_SOCK: join(work, "h.sock") };
    const second = Bun.spawn([process.execPath, join(import.meta.dir, "../src/main.ts"), "daemon", work], { env, stdout: "ignore", stderr: "ignore" });
    expect(await second.exited).toBe(3);
    expect((await show(type("make dep")))?.items[0]?.label).toBe("deploy");
  }, 20000);

  async function spare(command = (args: string[]) => args) {
    const dir = mkdtempSync("/tmp/fx");
    mkdirSync(join(dir, "proj"));
    writeFileSync(join(dir, "proj/Makefile"), "deploy:\n");
    writeFileSync(join(dir, "stopped"), "");
    const events: string[] = [];
    const fromEngine = lines((message) => events.push(JSON.parse(message).cmd));
    const fake = Bun.listen({ unix: join(dir, "h.sock"), socket: { data: (_socket, chunk) => fromEngine(chunk), close() { events.push("close"); } } });
    const env = { ...pinnedEnv(dir), FIGXIT_SOCK: join(dir, "e.sock"), FIGXIT_HELPER_SOCK: join(dir, "h.sock") };
    const engine = Bun.spawn(command([process.execPath, join(import.meta.dir, "../src/main.ts"), "daemon", dir]), { env, stdout: "pipe", stderr: "ignore" });
    let socket: Socket | undefined;
    const toShell = lines((reply) => {
      const f = reply.split(SEP);
      if (f[0] === "Q") socket?.write(line("C", f[1]!, 5, COL, 120, 30, "") + "\n");
    });
    for (const stop = Date.now() + 15000; !socket && Date.now() < stop; await Bun.sleep(50)) {
      socket = await Bun.connect({ unix: env.FIGXIT_SOCK, socket: { data: (_socket, chunk) => toShell(chunk) } }).catch(() => undefined);
    }
    socket?.write(line("H", process.pid, "", "", process.env.PATH ?? "", "") + "\n");
    socket?.write(`L\n${line("E", 8, join(dir, "proj"), "make dep", "120 30")}\n`);
    await poll(() => (events.includes("show") ? true : undefined));
    const after = () => (events.includes("close") ? events.slice(events.lastIndexOf("show")) : undefined);
    const close = () => {
      socket?.end();
      engine.kill("SIGKILL");
      fake.stop(true);
      rmSync(dir, { recursive: true, force: true });
    };
    return { dir, engine, socket, events, after, close };
  }

  async function background(prefix: string) {
    const spared = await spare((args) => ["/bin/sh", "-c", `${prefix}"$0" "$@" >/dev/null & echo $!; wait`, ...args]);
    const pid = Number(new TextDecoder().decode((await (spared.engine.stdout as ReadableStream<Uint8Array>).getReader().read()).value));
    const alive = () => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    return { ...spared, pid, alive };
  }

  for (const [name, stop] of [
    ["SIGTERM", (engine, _socket) => engine.kill("SIGTERM")],
    ["SIGINT", (engine, _socket) => engine.kill("SIGINT")],
    ["a T line from a shell", (_engine, socket) => socket?.write("T\n")],
  ] as [string, (engine: ReturnType<typeof Bun.spawn>, socket: Socket | undefined) => void][]) {
    test(`${name} while the popup shows: the engine hides it, then exits`, async () => {
      const { engine, socket, after, close } = await spare();
      try {
        stop(engine, socket);
        expect(await Promise.race([engine.exited, Bun.sleep(8000).then(() => "still running")])).toBe(0);
        expect(await poll(after)).toEqual(["show", "hide", "close"]);
      } finally {
        close();
      }
    }, 20000);
  }

  test("an engine started in the background with SIGINT ignored, as the bridge starts it, keeps serving after SIGINT", async () => {
    const { dir, socket, events, pid, alive, close } = await background("");
    const shows = () => events.slice(events.indexOf("show"));
    try {
      process.kill(pid, "SIGINT");
      for (const text of ["make de", "make d"]) {
        const count = shows().length;
        socket?.write(`${line("E", text.length, join(dir, "proj"), text, "120 30")}\n`);
        await poll(() => (shows().length > count ? true : undefined));
      }
      expect(shows()).toEqual(["show", "show", "show"]);
      expect(alive()).toBe(true);
    } finally {
      if (pid > 0 && alive()) process.kill(pid, "SIGKILL");
      close();
    }
  }, 20000);

  test("a shell that pauses reading gets every show and accept reply whole when it reads again", async () => {
    const got: string[] = [];
    const receive = lines((reply) => {
      const f = reply.split(SEP);
      if (f[0] === "Q") paused.write(line("C", f[1]!, 5, COL, 120, 30, "") + "\n");
      else got.push(reply);
    });
    const paused = await Bun.connect({ unix: join(work, "e.sock"), socket: { data: (_socket, chunk) => receive(chunk) } });
    const shownAt = shown.length;
    paused.write(`${line("E", 18, cwd, "echo 🎉 && make dep", "120 30")}\n`);
    expect((await show(shownAt))?.items.length).toBe(1);
    expect(await poll(() => (got.includes(line("S", 1)) ? true : undefined))).toBe(true);
    const twoAt = shown.length;
    paused.write(`${line("E", 17, cwd, "echo 🎉 && make de", "120 30")}\n`);
    expect((await show(twoAt))?.items.length).toBe(2);
    const from = got.length;
    const sentinel = shown.length;
    paused.pause();
    paused.write("A\n".repeat(3000));
    expect(await poll(() => shown.slice(sentinel).find((message) => message.cmd === "hide"))).toBeDefined();
    paused.resume();
    const all = await poll(() => (got.length >= from + 3001 ? got.slice(from) : undefined));
    paused.end();
    expect(all?.length).toBe(3001);
    expect(all).toEqual([line("A", 2, "deploy "), line("S", 0), ...Array<string>(2999).fill(line("A", -1, ""))]);
  }, 20000);

  test("a helper that pauses reading gets every message whole when it reads again", async () => {
    expect((await show(type("echo 🎉 && make de")))?.items.length).toBe(2);
    const from = shown.length;
    toEngine?.pause();
    shell?.write(`${line("K", "down")}\n`.repeat(400));
    const reply = await accept();
    toEngine?.resume();
    expect(reply).toBe(line("A", 2, "deploy "));
    const got = await poll(() => (shown.length >= from + 401 ? shown.slice(from) : undefined));
    expect(got?.length).toBe(401);
    expect(got?.map((message) => message.cmd)).toEqual([...Array<string>(400).fill("select"), "hide"]);
  }, 20000);

  test("the shell's alias file completes an alias like its command", async () => {
    const file = join(work, "aliases", String(process.pid));
    writeFileSync(file, "m=make\nll=ls -l\n");
    chmodSync(file, 0o664);
    shell?.write("U\n");
    const message = await show(type("m "));
    expect(message?.items.map((item: any) => item.label)).toEqual(["build", "deploy", "dev"]);
    expect(await accept()).toBe(line("A", 0, "build "));
  }, 20000);

  test("an inline session gets its list as a frame for its edit, without the helper or a cursor query", async () => {
    const a = await session(4, line(HELLO, "", "", "", "", "1", "inline", "", "", "xterm-256color"));
    const from = shown.length;
    a.send("L", line("E", 6, cwd, "make d", "120 30"));
    const painted = await poll(() => a.got.find((reply) => reply.startsWith(line("P", 6, "make d", ""))));
    expect(plain(painted)).toContain("deploy");
    expect(plain(painted)).toContain("dev");
    expect(painted).not.toContain("\n");
    expect(await poll(() => a.got.find((reply) => reply === line("S", 1)))).toBeDefined();
    a.send(line("K", "down"));
    const moved = await poll(() => a.got.filter((reply) => reply.startsWith(line("P", 6, "make d", ""))).at(1));
    expect(plain(moved)).toContain("2/");
    expect(moved!.split("›")).toHaveLength(2);
    expect(plain(moved!.slice(moved!.indexOf("›"))).split("\r")[0]).toMatch(/^› \S+ {2}dev /);
    expect(await a.accept()).toBe(line("A", 1, "dev "));
    expect(shown.slice(from).length).toBe(0);
    expect(a.queries()).toBe(0);
    a.end();
  });

  test("an inline session that types on before its frame arrives still gets the frame of its latest line", async () => {
    const a = await session(4, line(HELLO, "", "", "", "", "1", "inline", "", "", "xterm-256color"));
    a.send("L", line("E", 6, cwd, "make d", "120 30"));
    a.send(line("E", 7, cwd, "make de", "120 30"));
    expect(plain(await poll(() => a.got.find((reply) => reply.startsWith(line("P", 7, "make de", "")))))).toContain("deploy");
    a.end();
  });

  test("the list fits its rows as soon as fewer match", async () => {
    const a = await session(4, line(HELLO, "", "", "", "", "1", "inline", "", "", "xterm-256color"));
    const heights = (edit: number, text: string) => a.got.filter((reply) => reply.startsWith(line("P", edit, text, ""))).map((reply) => reply.split("\x1b[1B\r").length - 1);
    a.send("L", line("E", 5, cwd, "make ", "120 30"));
    const [full] = (await poll(() => (heights(5, "make ").length ? heights(5, "make ") : undefined)))!;
    a.send(line("E", 6, cwd, "make b", "120 30"));
    const [fitted] = (await poll(() => (heights(6, "make b").length ? heights(6, "make b") : undefined)))!;
    expect(fitted).toBeLessThan(full!);
    a.end();
  });

  test("a line with nothing to list closes the list for the keys at once, and clears its rows after a pause", async () => {
    const a = await session(4, line(HELLO, "", "", "", "", "1", "inline", "", "", "xterm-256color"));
    a.send("L", line("E", 6, cwd, "make d", "120 30"));
    await poll(() => a.got.find((reply) => reply === line("S", 1)));
    a.send(line("E", 8, cwd, "make dzz", "120 30"));
    await poll(() => a.got.find((reply) => reply === line("S", 0, 1)));
    expect(a.got.at(-1)).toBe(line("S", 0, 1));
    expect(await a.accept()).toBe(line("A", -1, ""));
    await poll(() => (a.got.at(-1) === line("S", 0) ? true : undefined));
    a.end();
  });

  test("the rows left on screen clear at once when the line runs", async () => {
    const a = await session(4, line(HELLO, "", "", "", "", "1", "inline", "", "", "xterm-256color"));
    a.send("L", line("E", 6, cwd, "make d", "120 30"));
    await poll(() => a.got.find((reply) => reply === line("S", 1)));
    a.send(line("E", 8, cwd, "make dzz", "120 30"));
    await poll(() => a.got.find((reply) => reply === line("S", 0, 1)));
    const from = performance.now();
    a.send("X");
    await poll(() => (a.got.includes(line("S", 0)) ? true : undefined));
    expect(performance.now() - from).toBeLessThan(120);
    a.end();
  });

  test("descriptions stay in their column while you type a word", async () => {
    const targets = join(work, "targets");
    mkdirSync(targets);
    writeFileSync(join(targets, "Makefile"), "a-much-longer-target:\nab:\nabc:\n");
    const a = await session(4, line(HELLO, "", "", "", "", "1", "inline", "", "", "xterm-256color"));
    const column = async (edit: number, text: string) => {
      a.send(line("E", edit, targets, text, "120 30"));
      const painted = plain(await poll(() => a.got.find((reply) => reply.startsWith(line("P", edit, text, "")))));
      return painted.split("\r").find((row) => row.includes(" abc "))?.indexOf("make target");
    };
    a.send("L");
    const all = await column(6, "make ");
    expect(all).toBeGreaterThan(20);
    expect(await column(7, "make ab")).toBe(all);
    a.end();
  });

  test("an inline session in a truecolor terminal on a light background gets the selected row in 24-bit color", async () => {
    const a = await session(4, line(HELLO, "", "", "", "", "1", "inline", "", "", "xterm-256color", "truecolor", "0;15"));
    a.send("L", line("E", 6, cwd, "make d", "120 30"));
    await poll(() => a.got.find((reply) => reply.startsWith(line("P", 6, "make d", ""))));
    a.send(line("K", "down"));
    expect(await poll(() => a.got.filter((reply) => reply.startsWith(line("P", 6, "make d", ""))).at(1))).toMatch(/\x1b\[48;2;217;227;249m\x1b\[38;2;23;100;255m\S/);
    a.end();
  });

  test("an inline session with the cursor before the end of the line gets no list", async () => {
    const a = await session(4, line(HELLO, "", "", "", "", "1", "inline", "", "", "xterm-256color"));
    a.send("L", line("E", 5, cwd, "make d", "120 30"));
    await Bun.sleep(300);
    expect(a.got.some((reply) => reply.startsWith(`P${SEP}`))).toBe(false);
    expect(a.state()).not.toBe(line("S", 1));
    a.end();
  });

  test("Enter with no helper: the line runs as typed", async () => {
    helper?.stop(true);
    rmSync(join(work, "h.sock"), { force: true });
    const a = await session(3);
    try {
      a.send("L", E("make dep"));
      await poll(() => a.queries() || undefined);
      expect([await a.accept(line("R", 1)), await a.accept(line("R", 1))]).toEqual([line("A", -1, ""), line("A", -1, "")]);
      expect(a.got).not.toContain(line("S", 1));
    } finally {
      a.end();
      helper = listen();
    }
  }, 20000);

  for (const [name, reply] of [
    ["never answers", () => ""],
    ["rejects the show", (message) => (message.cmd === "show" ? '{"ok":false,"error":"bad request"}\n' : "")],
    [
      "hides the popup 250 ms later without showing it",
      (message) => {
        if (message.cmd === "show") later = Bun.sleep(250).then(() => void toEngine?.write(event("hidden", message.id)));
        return "";
      },
    ],
  ] as [string, (message: any) => string][]) {
    test(`Enter with a helper that ${name}: the line runs as typed`, async () => {
      answer = reply;
      const a = await session(3);
      try {
        a.send("L", E("make dep"));
        await poll(() => a.shows()[0]);
        expect(await a.accept(line("R", 1))).toBe(line("A", -1, ""));
        expect(a.got).not.toContain(line("S", 1));
      } finally {
        await later;
        answer = confirm;
        a.end();
      }
    }, 20000);
  }

  test("Enter after the helper quit with the popup open: the line runs as typed", async () => {
    const a = await session(3);
    try {
      a.send("L", E("make dep"));
      await poll(() => (a.state() === line("S", 1)) || undefined);
      helper?.stop(true);
      expect(await hidden(a)).toBe(true);
      expect(await a.accept(line("R", 1))).toBe(line("A", -1, ""));
    } finally {
      a.end();
      rmSync(join(work, "h.sock"), { force: true });
      helper = listen();
    }
  }, 20000);

  for (const [name, other] of [
    ["the same shell", false],
    ["another shell", true],
  ] as const) {
    test(`a hidden event for an older popup leaves the newer popup in ${name} open`, async () => {
      const a = await session(3);
      const b = other ? await session(13) : a;
      try {
        a.send("L", E("make d"));
        const old = await poll(() => a.shows()[0]);
        await poll(() => (a.state() === line("S", 1)) || undefined);
        b.send(other ? "L" : "N");
        if (!other) await hidden(a);
        answer = (message) => (message.cmd === "show" ? event("hidden", old.id) + event("shown", message.id) : "");
        const from = b.shows().length;
        b.send(E("make de"));
        await poll(() => b.shows()[from]);
        expect(await poll(() => (b.state() === line("S", 1)) || undefined)).toBe(true);
        expect(await b.accept()).toBe(line("A", 2, "deploy "));
      } finally {
        answer = confirm;
        a.end();
        if (other) b.end();
      }
    }, 20000);
  }

  test("the helper showing an older popup while the shell waits for the newer one: Tab inserts nothing", async () => {
    const a = await session(3);
    try {
      answer = () => "";
      a.send("L", E("make d"));
      const old = await poll(() => a.shows()[0]);
      a.hold();
      a.send(`${E("make d")}\n${E("make de")}`);
      await poll(() => a.queries() === 2 || undefined);
      toEngine?.write(event("shown", old.id));
      expect(await poll(() => (a.state() === line("S", 1)) || undefined)).toBe(true);
      expect(await a.accept()).toBe(line("A", -1, ""));
    } finally {
      answer = confirm;
      a.end();
    }
  }, 20000);

  test("a shell that loses focus before the helper shows its popup: the popup stays closed when the helper shows it", async () => {
    const a = await session(3);
    try {
      answer = () => "";
      a.send("L", E("make d"));
      const show = await poll(() => a.shows()[0]);
      const from = shown.length;
      a.send(line("N", "blur"));
      expect(await poll(() => shown.slice(from).find((message) => message.cmd === "hide"))).toBeDefined();
      toEngine?.write(event("shown", show.id));
      expect([await a.accept(), await a.accept()]).toEqual([line("A", -1, ""), line("A", -1, "")]);
      expect(a.got).not.toContain(line("S", 1));
    } finally {
      answer = confirm;
      a.end();
    }
  }, 20000);

  test("another shell that loses focus before the helper shows the popup: the popup opens", async () => {
    const a = await session(3);
    const b = await session(13);
    try {
      answer = () => "";
      a.send("L", E("make d"));
      const show = await poll(() => a.shows()[0]);
      expect(await poll(() => (counted() === 3) || undefined)).toBe(true);
      b.send(line("N", "blur"));
      b.end();
      expect(await poll(() => (counted() === 2) || undefined)).toBe(true);
      toEngine?.write(event("shown", show.id));
      expect(await poll(() => (a.state() === line("S", 1)) || undefined)).toBe(true);
      expect(await a.accept()).toBe(line("A", 1, "deploy "));
    } finally {
      answer = confirm;
      a.end();
      b.end();
    }
  }, 20000);

  test("slow rows that replace a popup the helper has shown: Tab waits until the helper shows the new list", async () => {
    const mix = join(work, "mix");
    mkdirSync(mix);
    const a = await session(3);
    try {
      a.send("L", E("slowmix ", mix));
      expect((await poll(() => a.shows()[0]))?.items.map((item: any) => item.label)).toEqual(["zeta"]);
      await poll(() => (a.state() === line("S", 1)) || undefined);
      answer = () => "";
      writeFileSync(join(mix, "gate"), "");
      await poll(() => a.shows()[1]);
      expect(await a.accept()).toBe(line("A", -1, ""));
    } finally {
      answer = confirm;
      writeFileSync(join(mix, "gate"), "");
      a.end();
    }
  }, 20000);

  test("a popup the helper has not shown yet closes when the next key has only slow rows", async () => {
    const slow = join(work, "slow");
    mkdirSync(slow);
    const a = await session(3);
    try {
      answer = () => "";
      a.send("L", E("make d"));
      await poll(() => a.shows()[0]);
      const from = shown.length;
      a.send(E("slowcmd ", slow));
      expect(await poll(() => shown.slice(from).find((message) => message.cmd === "hide"))).toBeDefined();
    } finally {
      answer = confirm;
      writeFileSync(join(slow, "gate"), "");
      a.end();
    }
  }, 20000);

  test("slow rows that come in time for a popup the helper has not shown yet: the popup stays open until the helper shows them", async () => {
    const quick = join(work, "quick");
    mkdirSync(quick);
    writeFileSync(join(quick, "gate"), "");
    const a = await session(3);
    try {
      answer = () => "";
      a.send("L", E("make d"));
      await poll(() => a.shows()[0]);
      const from = shown.length;
      a.send(E("slowcmd ", quick));
      const next = await poll(() => shown.slice(from).find((message) => message.cmd === "show" || message.cmd === "hide"));
      expect(next?.items?.[0]?.label).toBe("one");
      await Bun.sleep(500);
      expect(shown.slice(from).filter((message) => message.cmd === "hide")).toEqual([]);
      toEngine?.write(event("shown", next.id));
      expect(await poll(() => (a.state() === line("S", 1)) || undefined)).toBe(true);
      expect(await a.accept()).toBe(line("A", 0, "one "));
    } finally {
      answer = confirm;
      a.end();
    }
  }, 20000);

  test("a key with only slow rows, then a popup in another shell: the delayed close leaves the newer popup open", async () => {
    const slow = join(work, "slow-other");
    mkdirSync(slow);
    const a = await session(3);
    const b = await session(13);
    try {
      a.send("L", E("make d"));
      await poll(() => (a.state() === line("S", 1)) || undefined);
      a.send(E("slowcmd ", slow));
      expect(await a.accept()).toBe(line("A", -1, ""));
      b.send("L", E("make d"));
      const next = await poll(() => b.shows()[0]);
      expect(await poll(() => (b.state() === line("S", 1)) || undefined)).toBe(true);
      await Bun.sleep(500);
      expect(shown.slice(shown.indexOf(next)).filter((message) => message.cmd === "hide")).toEqual([]);
      expect(b.state()).toBe(line("S", 1));
      expect(await b.accept()).toBe(line("A", 1, "deploy "));
    } finally {
      writeFileSync(join(slow, "gate"), "");
      a.end();
      b.end();
    }
  }, 20000);

  test("removes the alias file of a shell that has exited, and keeps the others", async () => {
    const kept = join(work, "aliases", String(process.pid));
    writeFileSync(kept, "m=make\n");
    const exited = Bun.spawn(["true"]);
    await exited.exited;
    const gone = join(work, "aliases", String(exited.pid));
    writeFileSync(gone, "x=y\n");
    const other = await Bun.connect({ unix: join(work, "e.sock"), socket: { data() {} } });
    other.end();
    expect(await poll(() => (existsSync(gone) ? undefined : true))).toBe(true);
    expect(existsSync(kept)).toBe(true);
  }, 20000);

  test("the popup stays open while the next list of folders loads", async () => {
    expect((await show(type("z al")))?.items.map((item: any) => item.label)).toEqual(["/tmp/alpha", "/tmp/alps"]);
    const from = edit("z alp");
    const next = await poll(() => shown.slice(from).find((message) => message.cmd === "show" || message.cmd === "hide"));
    expect(next?.cmd).toBe("show");
  }, 20000);

  test("arrows and Tab do nothing while the next list of folders loads", async () => {
    await show(type("z be"));
    const from = edit("z bet");
    shell?.write(line("K", "down") + "\n");
    expect(await accept()).toBe(line("A", -1, ""));
    expect(await show(from)).toBeDefined();
  }, 20000);

  test("Enter on a row that completes the typed word inserts it and runs the line", async () => {
    expect(labels(await show(type("make dep")))).toEqual(["deploy"]);
    expect(await accept(line("R", 1))).toBe(line("A", 3, "deploy ", 1));
  }, 20000);

  test("Tab, and Enter without the run flag, insert the row and do not run the line", async () => {
    await show(type("make dep"));
    expect(await accept()).toBe(line("A", 3, "deploy "));
    await show(type("make dep"));
    expect(await accept("R")).toBe(line("A", 3, "deploy "));
  }, 20000);

  test("Enter inserts a red row and does not run the line", async () => {
    const row = (await show(type("make deploy-p", 13, prod)))?.items[0];
    expect([row?.tint, row?.action]).toEqual(["D70015", "↵ insert"]);
    expect(await accept(line("R", 1))).toBe(line("A", 8, "deploy-prod "));
  }, 20000);

  test("a red target typed in full keeps its red on the Run row, and Enter closes the list without running", async () => {
    const run = (await show(type("make deploy-prod", 16, prod)))?.items[0];
    expect(run?.icon).toBe("sf:paperplane.fill");
    expect(run?.tint).toBe("D70015");
    expect(run?.action).toBe("↵ close");
    expect(await accept(line("R", 1))).toBe(line("A", 0, " "));
  }, 20000);

  test("with the enter-inserts setting, Enter inserts the row and does not run the line", async () => {
    writeFileSync(join(work, "enter-inserts"), "");
    try {
      await show(type("make dep"));
      expect(await accept(line("R", 1))).toBe(line("A", 3, "deploy "));
    } finally {
      rmSync(join(work, "enter-inserts"));
    }
  }, 20000);

  test("Enter refuses a row nobody chose, and the Run row", async () => {
    expect((await show(type("make ")))?.selected).toBe(-1);
    expect(await accept(line("R", 1))).toBe(line("A", -1, ""));
    expect((await show(type("git")))?.items[0]?.icon).toBe("brand:git");
    expect(await accept(line("R", 1))).toBe(line("A", -1, ""));
  }, 20000);

  test("Tab sent with the next edit, before its list is shown, is refused", async () => {
    expect(labels(await show(type("make de")))).toEqual(["deploy", "dev"]);
    const from = shown.length;
    expect(await accept(`${line("E", 7, cwd, "make bu", "120 30")}\nA`)).toBe(line("A", -1, ""));
    expect(labels(await show(from))).toEqual(["build"]);
  }, 20000);

  test("an arrow on one list chooses no row on the next list", async () => {
    expect((await show(type("make ")))?.selected).toBe(-1);
    expect(await down()).toBeDefined();
    expect((await show(type("make ")))?.selected).toBe(-1);
    expect(await accept(line("R", 1))).toBe(line("A", -1, ""));
  }, 20000);

  test("Downs in one write that scroll the popup each move one row, and Tab takes the row they reached", async () => {
    const from = replies.length;
    expect(labels(await show(type("pws ")))).toHaveLength(12);
    await told(from, 1);
    expect(await accept([...Array(10).fill(line("K", "down")), "A"].join("\n"))).toBe(line("A", 0, "s10 "));
  }, 20000);

  test("a spec that loads after a newer edit does not replace the newer list", async () => {
    type("slow ");
    expect(labels(await show(edit("make ")))).toEqual(["build", "deploy", "dev"]);
    await finish("slow");
    expect(await accept()).toBe(line("A", 0, "build "));
  }, 20000);

  test("a generator list that comes after a newer edit does not replace the newer list", async () => {
    type("gen o");
    await marked("gen-started");
    expect(labels(await show(edit("gen n")))).toEqual(["newrow"]);
    await finish("gen");
    expect(await accept()).toBe(line("A", 1, "newrow "));
  }, 20000);

  test("a late list without the row an arrow moved to replaces the list and clears the pick", async () => {
    await show(type("cached p"));
    expect(labels(await show(type("cached p")))).toEqual(["pa", "pb"]);
    expect(await down()).toBeDefined();
    const from = shown.length;
    await finish("cached");
    expect(labels(await poll(() => shown.slice(from).find((message) => message.cmd === "show")))).toEqual(["pc"]);
    expect(await accept()).toBe(line("A", 1, "pc "));
  }, 20000);

  test("a cursor answer to an older query does not place the popup of a newer one", async () => {
    hold = true;
    try {
      const asked = queries.length;
      const from = type("make ");
      const first = await poll(() => queries[asked]);
      edit("make d");
      const second = await poll(() => queries[asked + 1]);
      shell?.write(`${line("C", first!, 5, 10, 120, 30, "")}\n${line("C", second!, 5, COL, 120, 30, "")}\n`);
      const message = await show(from);
      expect(labels(message)).toEqual(["deploy", "dev"]);
      expect(message?.grid.col).toBe(COL - 1 - 1);
    } finally {
      hold = false;
    }
  }, 20000);

  for (const [name, request] of [
    ["Esc", line("K", "esc")],
    ["L", "L"],
    ["N", "N"],
    ["X", "X"],
  ] as const) {
    test(`the shell is told when the popup opens, and when ${name} closes it`, async () => {
      const from = replies.length;
      await show(type("make "));
      expect(await told(from, 1)).toBe(line("S", 1));
      const after = replies.length;
      const shownAfter = shown.length;
      shell?.write(`${request}\n`);
      expect(await told(after, 0)).toBe(line("S", 0));
      expect(await hideAfter(shownAfter)).toBeDefined();
    }, 20000);
  }

  test("the shell is told when the helper hides the popup", async () => {
    const from = replies.length;
    await show(type("make "));
    expect(await told(from, 1)).toBe(line("S", 1));
    const after = replies.length;
    toEngine?.write(event("hidden", shown.findLast((message) => message.cmd === "show")?.id));
    expect(await told(after, 0)).toBe(line("S", 0));
  }, 20000);

  test("a popup in another shell closes this shell's popup, and closes when that shell exits", async () => {
    const from = replies.length;
    await show(type("make "));
    expect(await told(from, 1)).toBe(line("S", 1));
    const toOther = lines((reply) => {
      const f = reply.split(SEP);
      if (f[0] === "Q") other.write(line("C", f[1]!, 5, COL, 120, 30, "") + "\n");
    });
    const other = await Bun.connect({ unix: join(work, "e.sock"), socket: { data: (_socket, chunk) => toOther(chunk) } });
    const after = replies.length;
    const shownAfter = shown.length;
    other.write(`${line("E", 6, cwd, "make d", "120 30")}\n`);
    expect(await told(after, 0)).toBe(line("S", 0));
    expect(labels(await show(shownAfter))).toEqual(["deploy", "dev"]);
    const closed = shown.length;
    other.end();
    expect(await hideAfter(closed)).toBeDefined();
  }, 20000);

  test("a show names its shell, and in tmux the client that shows the pane, as tmux names it now, without a tmux run of its own", async () => {
    const message = await show(type("make d"));
    expect(message?.pid).toBe(process.pid);
    expect(message?.client).toBeUndefined();
    const bin = join(work, "bin-client");
    const client = join(work, "tmux-client");
    const alone = join(work, "tmux-client-alone");
    mkdirSync(bin);
    writeFileSync(client, "1111");
    writeFileSync(alone, "");
    writeFileSync(
      join(bin, "tmux"),
      `#!/bin/sh\nfor last; do :; done\ncase "$last" in\n'#{client_pid}') echo >> '${alone}'; cat '${client}' ;;\n*window_active*) echo "1 1 0" ;;\n*) echo "0 0 10 4 120 30 8 16 on bottom xterm-256color 120 30 $(cat '${client}')" ;;\nesac\n`,
    );
    chmodSync(join(bin, "tmux"), 0o755);
    const t = await session(28, line("H", 4242, join(work, "tmux.sock"), "%2", `${bin}:${join(work, "bin")}:${process.env.PATH ?? ""}`, ""));
    const clients: unknown[] = [];
    const next = async () => {
      const from = t.shows().length;
      t.send("L", E("make d"));
      const message = await poll(() => t.shows()[from]);
      expect(message?.pid).toBe(4242);
      clients.push(message?.client);
    };
    try {
      await next();
      writeFileSync(client, "2222");
      await Bun.sleep(1100);
      for (const stop = Date.now() + 5000; clients.at(-1) !== 2222 && Date.now() < stop; await Bun.sleep(50)) await next();
    } finally {
      t.end();
    }
    expect(clients[0]).toBe(1111);
    expect(clients.at(-1)).toBe(2222);
    expect(readFileSync(alone, "utf8")).toBe("");
  }, 20000);

  test("a show in tmux names the client that shows the pane when the shell reports no cursor, as fish in tmux does", async () => {
    const bin = join(work, "bin-no-cursor");
    mkdirSync(bin);
    writeFileSync(join(bin, "tmux"), `#!/bin/sh\nfor last; do :; done\ncase "$last" in\n*window_active*) echo "1 1 0" ;;\n*) echo "0 0 10 4 120 30 8 16 on bottom xterm-256color 120 30 3333" ;;\nesac\n`);
    chmodSync(join(bin, "tmux"), 0o755);
    let socket: Socket | undefined;
    const receive = lines((reply) => {
      const f = reply.split(SEP);
      if (f[0] === "Q") socket?.write(`${line("C", f[1]!)}\n`);
    });
    const from = shown.length;
    socket = await Bun.connect({ unix: join(work, "e.sock"), socket: { data: (_socket, chunk) => receive(chunk) } });
    try {
      socket.write(`${line("H", 4343, join(work, "tmux.sock"), "%3", `${bin}:${join(work, "bin")}:${process.env.PATH ?? ""}`, "")}\nL\n${E("make d")}\n`);
      const message = await poll(() => shown.slice(from).find((message) => message.cmd === "show" && message.pid === 4343));
      expect(message?.grid.row).toBe(4);
      expect(message?.client).toBe(3333);
    } finally {
      socket.end();
    }
  }, 20000);

  test("a list that loads after the popup closed still shows, and Tab takes its row", async () => {
    expect((await show(type("z sl")))?.items.map((item: any) => item.label)).toEqual(["/tmp/alpha", "/tmp/alps"]);
    await poll(() => (replies.at(-1) === line("S", 1) ? true : undefined));
    const said = replies.length;
    const from = edit("z slow");
    const hidden = await poll(() => {
      const at = shown.findIndex((message, index) => index >= from && message.cmd === "hide");
      return at < 0 ? undefined : at;
    });
    expect(hidden).toBeDefined();
    expect((await show(hidden! + 1))?.items.map((item: any) => item.label)).toEqual(["/tmp/slow"]);
    const states = () => replies.slice(said).filter((reply) => reply.startsWith(`S${SEP}`));
    expect(await poll(() => (states().length >= 2 ? states() : undefined))).toEqual([line("S", 0), line("S", 1)]);
    expect(await accept()).toBe(line("A", 4, "/tmp/slow "));
  }, 20000);

  test("a newer key typed while a slow list loads gets its own list", async () => {
    await show(type("z sl"));
    const from = edit("z slowa");
    edit("z slowb");
    expect((await show(from))?.items.map((item: any) => item.label)).toEqual(["/tmp/slowb"]);
  }, 20000);

  test("a list whose cursor reply comes late still shows, and Tab takes its row", async () => {
    await show(type("z al"));
    lateCursor = 300;
    expect((await show(edit("z al b")))?.items.map((item: any) => item.label)).toEqual(["/tmp/alpha", "/tmp/alps"]);
    expect(await accept()).toBe(line("A", 1, "/tmp/alpha "));
  }, 20000);

  test("a cursor past the end of the line is read as the end", async () => {
    const message = await show(type("cd 🎉", 99));
    expect(message?.items[0]?.label).toBe("🎉x/");
    expect(await accept()).toBe(line("A", 1, "🎉x/"));
  }, 20000);

  test("a name that matches only by scattered letters is listed unselected, and Enter runs the line as typed", async () => {
    const message = await show(type("rm logs/agz"));
    expect(message?.items.map((item: any) => item.label)).toEqual(["logs/api.1.gz"]);
    expect(message?.selected).toBe(-1);
    expect(await enter()).toBe(line("A", -1, ""));
  }, 20000);

  test("Tab, or Down and Enter, still take a name that matches only by scattered letters", async () => {
    await show(type("rm logs/agz"));
    expect(await accept()).toBe(line("A", 8, "logs/api.1.gz "));
    await show(type("rm logs/agz"));
    const from = shown.length;
    shell?.write(`${line("K", "down")}\n`);
    expect((await poll(() => shown.slice(from).find((message) => message.cmd === "select")))?.selected).toBe(0);
    expect(await enter()).toBe(line("A", 8, "logs/api.1.gz ", 1));
  }, 20000);

  test("a name that starts with the typed letters, in any case, is selected, and Enter takes it", async () => {
    for (const word of ["logs/ap", "logs/AP"]) {
      const message = await show(type(`rm ${word}`));
      expect(message?.selected).toBe(0);
      expect(await enter()).toBe(line("A", word.length, "logs/api.1.gz ", 1));
    }
  }, 20000);

  test("a lone - or -- lists the options unselected, and Enter runs the line as typed", async () => {
    for (const text of ["ls -", "ls --", "git -", "git --", "rm -"]) {
      const message = await show(type(text));
      expect({ text, first: message?.items[0]?.label.startsWith("-"), selected: message?.selected }).toEqual({ text, first: true, selected: -1 });
      expect({ text, reply: await enter() }).toEqual({ text, reply: line("A", -1, "") });
    }
  }, 20000);

  test("after a lone dash, Tab, or Down and Enter, take the first option, and a letter after the dashes selects it", async () => {
    await show(type("git -"));
    expect(await accept()).toBe(line("A", 1, "--bare "));
    await show(type("rm -"));
    const from = shown.length;
    shell?.write(`${line("K", "down")}\n`);
    expect((await poll(() => shown.slice(from).find((message) => message.cmd === "select")))?.selected).toBe(0);
    expect(await enter()).toBe(line("A", 1, "-d ", 1));
    const message = await show(type("git --b"));
    expect(message?.selected).toBe(0);
    expect(await enter()).toBe(line("A", 3, "--bare ", 1));
  }, 20000);

  test("values older than their cache time are not shown again: the popup waits for the new rows, and Tab inserts one", async () => {
    expect((await show(type("pwm ")))?.items.map((item: any) => item.label)).toEqual(["old-a"]);
    await Bun.sleep(10);
    expect((await show(type("pwm ")))?.items.map((item: any) => item.label)).toEqual(["new-a"]);
    expect(await accept()).toBe(line("A", 0, "new-a "));
  }, 20000);

  test("a refresh that drops the row picked with Down replaces the list and clears the pick", async () => {
    expect((await show(type("pwr ")))?.items.map((item: any) => item.label)).toEqual(["old-a", "old-b"]);
    await Bun.sleep(10);
    const from = type("pwr ");
    expect((await show(from))?.items.map((item: any) => item.label)).toEqual(["old-a", "old-b"]);
    shell?.write(`${line("K", "down")}\n`);
    const message = await poll(() => shown.slice(from).find((message) => message.cmd === "show" && message.items[0]?.label === "new-a"));
    expect(message?.items.map((item: any) => item.label)).toEqual(["new-a", "new-b"]);
    expect(message?.selected).toBe(-1);
    expect(await accept()).toBe(line("A", 0, "new-a "));
  }, 20000);

  test("keeps the error of an earlier run as engine-error.last when it starts", () => {
    expect(existsSync(join(work, "engine-error"))).toBe(false);
    expect(readFileSync(join(work, "engine-error.last"), "utf8")).toBe("Error: from an earlier run\n");
  });

  for (const [text, labels] of [
    ["pwn -", ["--x", "-a"]],
    ["pwn ", ["x"]],
    ["pwn x ", ["two"]],
    ["pwn --x=", ["--x=three"]],
    ["pwq ", ["four"]],
    ["pwo -o x ", ["five"]],
  ] as const) {
    test(`a user spec with null, missing or string entries: \`${text}\` lists the rows from the rest of the spec`, async () => {
      const message = await show(type(text));
      expect(message?.items.map((item: any) => item.label).sort()).toEqual([...labels]);
    }, 20000);
  }

  test("a user spec that throws while the line is read: the popup closes, and a line typed right after still completes", async () => {
    expect((await show(type("pwt ")))?.items.map((item: any) => item.label)).toEqual(["ok"]);
    const hidden = edit("pwt -");
    expect(await poll(() => shown.slice(hidden).find((message) => message.cmd === "hide"))).toBeDefined();
    const from = shown.length;
    shell?.write(`L\n${line("E", 5, cwd, "pwt -", "120 30")}\nL\n${line("E", 5, cwd, "make ", "120 30")}\n`);
    const message = await show(from);
    expect(message?.items.map((item: any) => item.label)).toEqual(["build", "deploy", "dev"]);
  }, 20000);

  test("a user spec whose generator fails after a newer line came in: the engine keeps running", async () => {
    const from = shown.length;
    shell?.write(`L\n${line("E", 4, cwd, "pwl ", "120 30")}\nL\n${line("E", 5, cwd, "make ", "120 30")}\n`);
    expect((await show(from))?.items.map((item: any) => item.label)).toEqual(["build", "deploy", "dev"]);
    await Bun.sleep(300);
    const message = await show(type("make "));
    expect(message?.items.map((item: any) => item.label)).toEqual(["build", "deploy", "dev"]);
  }, 20000);
});

describe("a daemon that hits an error it does not handle", () => {
  for (const [what, code] of [
    ["an exception", 'setTimeout(() => { throw new TypeError("figxit test error"); });'],
    ["a rejection", 'Promise.reject(new TypeError("figxit test error"));'],
  ] as const) {
    test(`${what} from a user spec: the engine writes it to engine-error and stderr and exits with 1`, async () => {
      const work = mkdtempSync("/tmp/fx");
      const specs = join(work, "user-specs");
      mkdirSync(specs);
      chmodSync(specs, 0o755);
      writeFileSync(join(specs, "boom.js"), `${code}\nexport default { name: "boom" };\n`);
      chmodSync(join(specs, "boom.js"), 0o644);
      const { daemon, shell } = await start(work);
      try {
        shell?.write(`${line("E", 5, work, "boom ", "120 30")}\n`);
        expect(await Promise.race([daemon.exited, Bun.sleep(8000).then(() => "running")])).toBe(1);
        const report = readFileSync(join(work, "engine-error"), "utf8");
        expect(report).toStartWith("TypeError: figxit test error\n    at ");
        expect(await new Response(daemon.stderr).text()).toBe(report);
      } finally {
        shell?.end();
        daemon.kill();
        await daemon.exited;
        rmSync(work, { recursive: true, force: true });
      }
    }, 20000);
  }
});

describe("daemons that start at the same time", () => {
  const spawn = (work: string) =>
    Bun.spawn([process.execPath, join(import.meta.dir, "../src/main.ts"), "daemon"], {
      env: { ...pinnedEnv(work), FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_HELPER_SOCK: join(work, "h.sock") },
      stdout: "ignore",
      stderr: "pipe",
    });

  test("the one that loses the socket exits with status 3 and writes no engine error", async () => {
    for (let round = 0; round < 6; round++) {
      const work = mkdtempSync("/tmp/fx");
      writeFileSync(join(work, "stopped"), "");
      const daemons = [spawn(work), spawn(work)];
      try {
        await Promise.race([...daemons.map((daemon) => daemon.exited), Bun.sleep(5000)]);
        await Bun.sleep(200);
        expect(daemons.map((daemon) => daemon.exitCode).sort()).toEqual([3, null]);
        expect(await Bun.connect({ unix: join(work, "e.sock"), socket: { data() {} } }).then((socket) => (socket.end(), true), () => false)).toBe(true);
        expect(existsSync(join(work, "engine-error"))).toBe(false);
      } finally {
        for (const daemon of daemons) daemon.kill();
        await Promise.all(daemons.map((daemon) => daemon.exited));
        rmSync(work, { recursive: true, force: true });
      }
    }
  }, 60000);

  test("a socket file left by an engine that was killed: the next engine replaces it and serves", async () => {
    const work = mkdtempSync("/tmp/fx");
    writeFileSync(join(work, "stopped"), "");
    const killed = Bun.spawn([process.execPath, "-e", `Bun.listen({ unix: ${JSON.stringify(join(work, "e.sock"))}, socket: { data() {} } }); setInterval(() => {}, 1000);`]);
    expect(await poll(() => (existsSync(join(work, "e.sock")) || undefined))).toBe(true);
    killed.kill("SIGKILL");
    await killed.exited;
    const daemon = spawn(work);
    try {
      let connected = false;
      for (const stop = Date.now() + 8000; !connected && Date.now() < stop; await Bun.sleep(50)) {
        connected = await Bun.connect({ unix: join(work, "e.sock"), socket: { data() {} } }).then((socket) => (socket.end(), true), () => false);
      }
      expect(connected).toBe(true);
      expect(daemon.exitCode).toBeNull();
    } finally {
      daemon.kill();
      await daemon.exited;
      rmSync(work, { recursive: true, force: true });
    }
  }, 20000);

  test("a socket path it cannot listen on, with no engine behind it: the engine writes the failure to engine-error and exits with 1", async () => {
    const work = mkdtempSync("/tmp/fx");
    writeFileSync(join(work, "stopped"), "");
    mkdirSync(join(work, "e.sock"));
    const daemon = spawn(work);
    try {
      expect(await Promise.race([daemon.exited, Bun.sleep(8000).then(() => "running")])).toBe(1);
      expect(readFileSync(join(work, "engine-error"), "utf8")).toContain(join(work, "e.sock"));
    } finally {
      daemon.kill();
      await daemon.exited;
      rmSync(work, { recursive: true, force: true });
    }
  }, 20000);
});

describe("a daemon that starts next to a folder named like an exited shell's pid", () => {
  test("starts, removes the other alias files of exited shells and completes a line", async () => {
    const work = mkdtempSync("/tmp/fx");
    const exited = [Bun.spawn(["true"]), Bun.spawn(["true"]), Bun.spawn(["true"])];
    await Promise.all(exited.map((child) => child.exited));
    const [folder, file, later] = exited.map((child) => join(work, "aliases", String(child.pid))) as [string, string, string];
    mkdirSync(folder, { recursive: true });
    writeFileSync(file, "x=y\n");
    writeFileSync(join(work, "Makefile"), "build:\n");
    const shown: any[] = [];
    const fromEngine = lines((reply) => shown.push(JSON.parse(reply)));
    const helper = Bun.listen({ unix: join(work, "h.sock"), socket: { data: (_socket, chunk) => fromEngine(chunk) } });
    let shell: Socket | undefined;
    const toShell = lines((reply) => {
      const f = reply.split(SEP);
      if (f[0] === "Q") shell?.write(`${line("C", f[1]!, 5, 7, 120, 30, "")}\n`);
    });
    const started = await start(work, toShell);
    shell = started.shell;
    try {
      expect(shell).toBeDefined();
      expect(existsSync(file)).toBe(false);
      writeFileSync(later, "x=y\n");
      (await Bun.connect({ unix: join(work, "e.sock"), socket: { data() {} } })).end();
      expect(await poll(() => (existsSync(later) ? undefined : true))).toBe(true);
      shell?.write(`${line("H", process.pid, "", "", process.env.PATH ?? "", "")}\n${line("E", 5, work, "make ", "120 30")}\n`);
      const message = await poll(() => shown.find((message) => message.cmd === "show"));
      expect(message?.items.map((item: any) => item.label)).toEqual(["build"]);
    } finally {
      shell?.end();
      started.daemon.kill();
      helper.stop(true);
      await started.daemon.exited;
      rmSync(work, { recursive: true, force: true });
    }
  }, 20000);
});

describe("a daemon that reads Ghostty's padding", () => {
  async function withGhostty(script: (work: string) => string, check: (session: { work: string; shown: any[]; replies: string[]; ghostty: Socket; other: Socket }) => Promise<void>) {
    const work = mkdtempSync("/tmp/fx");
    writeFileSync(join(work, "Makefile"), "build:\ndeploy:\n");
    writeFileSync(join(work, "ghostty"), `#!/bin/sh\n${script(work)}`);
    chmodSync(join(work, "ghostty"), 0o755);
    const shown: any[] = [];
    const fromEngine = lines((reply) => shown.push(JSON.parse(reply)));
    const helper = Bun.listen({ unix: join(work, "h.sock"), socket: { data: (_socket, chunk) => fromEngine(chunk) } });
    let ghostty: Socket | undefined;
    const toGhostty = lines((reply) => {
      const f = reply.split(SEP);
      if (f[0] === "Q") ghostty?.write(`${line("C", f[1]!, 5, 7, 120, 30, "")}\n`);
    });
    const started = await start(work, toGhostty, { FIGXIT_GHOSTTY: join(work, "ghostty") });
    ghostty = started.shell;
    const replies: string[] = [];
    const toOther = lines((reply) => replies.push(reply));
    const other = await Bun.connect({ unix: join(work, "e.sock"), socket: { data: (_socket, chunk) => toOther(chunk) } });
    try {
      await check({ work, shown, replies, ghostty: ghostty!, other });
    } finally {
      writeFileSync(join(work, "release"), "");
      other.end();
      ghostty?.end();
      started.daemon.kill();
      helper.stop(true);
      await started.daemon.exited;
      rmSync(work, { recursive: true, force: true });
    }
  }

  const padding = 'echo "window-padding-x = 7"\necho "window-padding-y = 9"\n';
  const connect = `${line("H", process.pid, "", "", process.env.PATH ?? "", "ghostty")}\n`;

  test("another shell's Tab is answered while Ghostty is slow to report its padding", () =>
    withGhostty(
      (work) => `touch "${join(work, "asked")}"\ni=0\nwhile [ ! -e "${join(work, "release")}" ] && [ $i -lt 300 ]; do sleep 0.02; i=$((i + 1)); done\n${padding}`,
      async ({ work, replies, ghostty, other }) => {
        ghostty.write(`${connect}${line("E", 5, work, "make ", "120 30")}\n`);
        expect(await poll(() => (existsSync(join(work, "asked")) ? true : undefined))).toBe(true);
        other.write("A\n");
        expect(await poll(() => replies.find((reply) => reply.startsWith(`A${SEP}`)), 3000)).toBe(line("A", -1, ""));
      },
    ), 30000);

  test("a Ghostty shell's first popup waits for Ghostty's padding", () =>
    withGhostty(
      () => `sleep 0.3\n${padding}`,
      async ({ work, shown, ghostty }) => {
        ghostty.write(`${connect}${line("E", 5, work, "make ", "120 30")}\n`);
        const message = await poll(() => shown.find((message) => message.cmd === "show"));
        expect([message?.grid.padX, message?.grid.padY]).toEqual([7, 9]);
      },
    ), 30000);

  test("Ghostty's balanced padding reaches the popup", () =>
    withGhostty(
      () => `${padding}echo "window-padding-balance = true"\n`,
      async ({ work, shown, ghostty }) => {
        ghostty.write(`${connect}${line("E", 5, work, "make ", "120 30")}\n`);
        const message = await poll(() => shown.find((message) => message.cmd === "show"));
        expect(message?.grid.balance).toBe("true");
      },
    ), 30000);

  test("in tmux on Ghostty, the first popup waits for Ghostty's padding too", () =>
    withGhostty(
      () => `sleep 0.3\n${padding}`,
      async ({ work, shown, ghostty }) => {
        mkdirSync(join(work, "bin"));
        writeFileSync(join(work, "bin", "tmux"), "#!/bin/sh\necho '0 0 6 4 120 31 8 17 on bottom xterm-ghostty 120 30 4242'\n", { mode: 0o755 });
        const hello = line("H", process.pid, "/tmp/tmux-fake,1,0", "%0", `${join(work, "bin")}:/usr/bin:/bin`, "tmux");
        ghostty.write(`${hello}\n${line("E", 5, work, "make ", "120 30")}\n`);
        const message = await poll(() => shown.find((message) => message.cmd === "show"));
        expect([message?.grid.padX, message?.grid.padY, message?.client]).toEqual([7, 9, 4242]);
      },
    ), 30000);
});

describe("a daemon whose history is still loading", () => {
  test("accepts a shell before the history has loaded, and completes once it has", async () => {
    const work = mkdtempSync("/tmp/fx");
    writeFileSync(join(work, "Makefile"), "build:\n");
    const fifo = join(work, "none.db");
    Bun.spawnSync(["mkfifo", fifo]);
    const shown: any[] = [];
    const fromEngine = lines((reply) => shown.push(JSON.parse(reply)));
    const helper = Bun.listen({ unix: join(work, "h.sock"), socket: { data: (_socket, chunk) => fromEngine(chunk) } });
    let shell: Socket | undefined;
    const toShell = lines((reply) => {
      const f = reply.split(SEP);
      if (f[0] === "Q") shell?.write(`${line("C", f[1]!, 5, 7, 120, 30, "")}\n`);
    });
    const started = await start(work, toShell);
    shell = started.shell;
    try {
      expect(shell).toBeDefined();
      const writer = await poll(() => {
        try {
          return openSync(fifo, constants.O_WRONLY | constants.O_NONBLOCK);
        } catch {
          return undefined;
        }
      });
      if (writer !== undefined) closeSync(writer);
      shell?.write(`${line("H", process.pid, "", "", process.env.PATH ?? "", "")}\n${line("E", 5, work, "make ", "120 30")}\n`);
      const message = await poll(() => shown.find((message) => message.cmd === "show"));
      expect(message?.items.map((item: any) => item.label)).toEqual(["build"]);
    } finally {
      shell?.end();
      started.daemon.kill();
      helper.stop(true);
      await started.daemon.exited;
      rmSync(work, { recursive: true, force: true });
    }
  }, 30000);
});

test("after a crash, the next prompt in one shell says to run figxit status", async () => {
  const work = mkdtempSync("/tmp/fx");
  writeFileSync(join(work, "engine-error"), "TypeError: from the run that crashed\n");
  const got: string[] = [];
  const started = await start(work, lines((reply) => got.push(reply)));
  const other: string[] = [];
  const toOther = lines((reply) => other.push(reply));
  const second = await Bun.connect({ unix: join(work, "e.sock"), socket: { data: (_socket, chunk) => toOther(chunk) } });
  const hello = line("H", process.pid, "", "", process.env.PATH ?? "", "", "", "", "", "", "1", "inline", "", "", "xterm-256color");
  try {
    started.shell!.write(`${hello}\nL\n`);
    const notice = await poll(() => got.find((reply) => reply.startsWith(`M${SEP}`)));
    expect(notice?.replace(/\x1b\[[0-9;]*m/g, "")).toBe(`M${SEP}figxit: the engine crashed and restarted. Run figxit status`);
    second.write(`${hello}\nL\n`);
    started.shell!.write("L\n");
    await Bun.sleep(300);
    expect(got.filter((reply) => reply.startsWith(`M${SEP}`)).length).toBe(1);
    expect(other.some((reply) => reply.startsWith(`M${SEP}`))).toBe(false);
  } finally {
    second.end();
    started.shell?.end();
    started.daemon.kill();
    await started.daemon.exited;
    rmSync(work, { recursive: true, force: true });
  }
}, 30000);

describe.skipIf(process.platform !== "darwin")("a daemon for someone who used the Figxit app before and has not chosen a style", () => {
  test("one shell a day is told to run figxit config, and none once the style is in the config", async () => {
    const work = mkdtempSync("/tmp/fx");
    writeFileSync(join(work, "earlier.plist"), "");
    const got: string[] = [];
    const started = await start(work, lines((reply) => got.push(reply)), { FIGXIT_EARLIER_APP: join(work, "earlier.plist") });
    const other: string[] = [];
    const toOther = lines((reply) => other.push(reply));
    const second = await Bun.connect({ unix: join(work, "e.sock"), socket: { data: (_socket, chunk) => toOther(chunk) } });
    const hello = line("H", process.pid, "", "", process.env.PATH ?? "", "", "", "", "", "", "1", "inline", "", "", "xterm-256color");
    try {
      started.shell!.write(`${hello}\nL\n`);
      const notice = await poll(() => got.find((reply) => reply.startsWith(`M${SEP}`)));
      expect(notice?.replace(/\x1b\[[0-9;]*m/g, "")).toBe(`M${SEP}figxit: the list can now open under the prompt. Run figxit config`);
      second.write(`${hello}\nL\n`);
      started.shell!.write("L\n");
      await Bun.sleep(300);
      expect(got.filter((reply) => reply.startsWith(`M${SEP}`)).length).toBe(1);
      expect(other.some((reply) => reply.startsWith(`M${SEP}`))).toBe(false);
      rmSync(join(work, "style-asked"));
      writeFileSync(join(work, "figxit-config"), "ui = popup\n");
      const third: string[] = [];
      const toThird = lines((reply) => third.push(reply));
      const late = await Bun.connect({ unix: join(work, "e.sock"), socket: { data: (_socket, chunk) => toThird(chunk) } });
      late.write(`${hello}\nL\n`);
      await Bun.sleep(300);
      late.end();
      expect(third.some((reply) => reply.startsWith(`M${SEP}`))).toBe(false);
    } finally {
      second.end();
      started.shell?.end();
      started.daemon.kill();
      await started.daemon.exited;
      rmSync(work, { recursive: true, force: true });
    }
  }, 30000);
});

describe("the rest of the selected name in an IDE-style zsh", () => {
  async function withMarks(check: (session: { type: (text: string) => Promise<string[] | undefined>; key: (name: string) => Promise<string | undefined>; got: string[]; work: string }) => Promise<void>) {
    const work = mkdtempSync("/tmp/fx");
    writeFileSync(join(work, "Makefile"), "stats:\nstop:\n");
    const got: string[] = [];
    let toEngine: Socket<unknown> | undefined;
    const fromEngine = lines((reply) => {
      const message = JSON.parse(reply);
      if (message.cmd === "show") toEngine?.write(`${JSON.stringify({ event: "shown", id: message.id })}\n`);
    });
    const helper = Bun.listen({ unix: join(work, "h.sock"), socket: { open: (socket) => void (toEngine = socket), data: (_socket, chunk) => fromEngine(chunk) } });
    let shell: Socket | undefined;
    const started = await start(work, lines((reply) => {
      got.push(reply);
      const f = reply.split(SEP);
      if (f[0] === "Q") shell?.write(`${line("C", f[1]!, 5, 7, 120, 30, "")}\n`);
    }));
    shell = started.shell;
    const ask = (text: string, wanted: (reply: string) => boolean) => {
      got.length = 0;
      shell!.write(`${text}\n`);
      return poll(() => got.find(wanted));
    };
    const mark = (reply: string) => reply.startsWith(`W${SEP}`);
    try {
      shell!.write(`${line("H", process.pid, "", "", process.env.PATH ?? "", "", "", "", "", "", "1", "ide", "", "1", "xterm-256color", "truecolor", "", "rgb:ffff/ffff/ffff rgb:1111/2222/3333")}\nL\n`);
      await check({
        got,
        work,
        type: async (text) => (await ask(line("E", text.length, work, text, "120 30"), mark))?.split(SEP),
        key: (name) => ask(line("K", name), (reply) => mark(reply) || reply === line("S", 0)),
      });
    } finally {
      shell?.end();
      started.daemon.kill();
      await started.daemon.exited;
      helper.stop(true);
      rmSync(work, { recursive: true, force: true });
    }
  }

  test("follows what you type and the arrow keys, and draws no inline list", () =>
    withMarks(async ({ type, key, got }) => {
      expect(await type("make ")).toEqual(["W", "5", "make "]);
      expect(await type("make st")).toEqual(["W", "7", "make st", "ats", "fg=#67696c", "2", "fg=#112233"]);
      expect((await key("down"))?.split(SEP)[3]).toBe("op");
      expect(await key("esc")).toBe(line("S", 0));
      expect(got.some((reply) => reply.startsWith(`P${SEP}`))).toBe(false);
    }), 30000);

  test("with preview = off only the color of the typed word is sent", () =>
    withMarks(async ({ type, work }) => {
      writeFileSync(join(work, "figxit-config"), "preview = off\n");
      const f = await type("make st");
      expect([f?.[3], f?.[5]]).toEqual(["", "2"]);
    }), 30000);
});

describe.skipIf(process.platform !== "darwin")("a shell open while the list style changes", () => {
  test("the list stays under the prompt until the IDE-style helper answers, then floats, and goes back with ui = inline", async () => {
    const work = mkdtempSync("/tmp/fx");
    writeFileSync(join(work, "Makefile"), "build:\ndeploy:\n");
    const config = join(work, "figxit-config");
    writeFileSync(config, "ui = inline\n");
    const got: string[] = [];
    let shell: Socket | undefined;
    const started = await start(work, lines((reply) => {
      got.push(reply);
      const f = reply.split(SEP);
      if (f[0] === "Q") shell?.write(`${line("C", f[1]!, 5, 7, 120, 30, "")}\n`);
    }), { FIGXIT_UI: "" });
    shell = started.shell;
    const shown: any[] = [];
    let helper: ReturnType<typeof Bun.listen> | undefined;
    const type = () => {
      got.length = shown.length = 0;
      shell!.write(`L\n${line("E", 5, work, "make ", "120 30")}\n`);
    };
    const inline = () => poll(() => got.find((reply) => reply.startsWith(`P${SEP}`)));
    const floating = () => poll(() => shown.find((message) => message.cmd === "show"));
    try {
      shell!.write(`${line("H", process.pid, "", "", process.env.PATH ?? "", "", "", "", "", "", "1", "", "", "", "xterm-256color")}\n`);
      type();
      expect(await inline()).toBeDefined();
      writeFileSync(config, "ui = ide\n");
      type();
      expect(await inline()).toBeDefined();
      const fromEngine = lines((reply) => shown.push(JSON.parse(reply)));
      helper = Bun.listen({ unix: join(work, "h.sock"), socket: { data: (_socket, chunk) => fromEngine(chunk) } });
      shell!.write("L\n");
      await Bun.sleep(300);
      type();
      expect(await floating()).toBeDefined();
      expect(got.some((reply) => reply.startsWith(`P${SEP}`))).toBe(false);
      writeFileSync(config, "ui = inline\n");
      type();
      expect(await inline()).toBeDefined();
    } finally {
      shell?.end();
      started.daemon.kill();
      await started.daemon.exited;
      helper?.stop(true);
      rmSync(work, { recursive: true, force: true });
    }
  }, 30000);
});

describe.skipIf(process.platform !== "darwin")("a daemon whose IDE-style helper has no Accessibility after a split pane", () => {
  test("an IDE-style shell is told once to allow it", async () => {
    const work = mkdtempSync("/tmp/fx");
    writeFileSync(join(work, "split-pane"), "");
    const helper = Bun.listen({ unix: join(work, "h.sock"), socket: { data: (socket) => void socket.write('{"axTrusted":false}\n') } });
    const got: string[] = [];
    const started = await start(work, lines((reply) => got.push(reply)));
    const hello = line("H", process.pid, "", "", process.env.PATH ?? "", "", "", "", "", "", "1", "popup", "", "", "xterm-256color");
    try {
      started.shell!.write(`${hello}\nL\n`);
      const notice = await poll(() => got.find((reply) => reply.startsWith(`M${SEP}`)));
      expect(notice?.replace(/\x1b\[[0-9;]*m/g, "")).toBe(`M${SEP}figxit: IDE-style needs Accessibility for split panes. Run figxit access`);
      started.shell!.write("L\n");
      await Bun.sleep(300);
      expect(got.filter((reply) => reply.startsWith(`M${SEP}`)).length).toBe(1);
    } finally {
      started.shell?.end();
      started.daemon.kill();
      await started.daemon.exited;
      helper.stop(true);
      rmSync(work, { recursive: true, force: true });
    }
  }, 30000);
});

describe("a daemon that knows of a newer version", () => {
  test("the list footer says the new version is available, and nothing is printed at the prompt", async () => {
    const work = mkdtempSync("/tmp/fx");
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("99.0.0\n") });
    const got: string[] = [];
    const started = await start(work, lines((reply) => got.push(reply)), { FIGXIT_BASE_URL: `http://localhost:${server.port}` });
    const hello = line("H", process.pid, "", "", process.env.PATH ?? "", "", "", "", "", "", "1", "inline", "", "", "xterm-256color");
    writeFileSync(join(work, "Makefile"), "deploy:\n\ttrue\ndev:\n\ttrue\n");
    try {
      expect(await poll(() => (readState(join(work, "updates.json")).latest === "99.0.0" ? true : undefined))).toBe(true);
      started.shell!.write(`${hello}\nL\n${line("E", 6, work, "make d", "120 30")}\n`);
      const painted = await poll(() => got.find((reply) => reply.startsWith(line("P", 6, "make d", ""))));
      expect(plain(painted)).toMatch(/(\S )?v99\.0\.0 available {2}\d+\/\d+/);
      started.shell!.write(`${line("F", 7)}\n`);
      expect(await poll(() => got.find((reply) => reply.startsWith(line("A", 7, ""))))).toBe(line("A", 7, 0, "figxit update", 1));
      await Bun.sleep(300);
      expect(got.some((reply) => reply.startsWith(`M${SEP}`))).toBe(false);
    } finally {
      started.shell?.end();
      started.daemon.kill();
      await started.daemon.exited;
      server.stop(true);
      rmSync(work, { recursive: true, force: true });
    }
  }, 30000);
});
