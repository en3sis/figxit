import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Socket } from "bun";
import { utf16Index } from "../src/daemon";
import { pinnedEnv } from "./env";
import { drain, send } from "./send";
import { temp } from "./temp";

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

async function until<T>(find: () => T | undefined, ms = 8000): Promise<T | undefined> {
  for (const stop = Date.now() + ms; Date.now() < stop; await Bun.sleep(10)) {
    const found = find();
    if (found !== undefined) return found;
  }
  return undefined;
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
  const prod = join(work, "prod");
  const COL = 41;
  const shown: any[] = [];
  const replies: string[] = [];
  const queries: number[] = [];
  let hold = false;
  let shell: Socket | undefined;
  let toEngine: Socket<unknown> | undefined;
  let daemon: ReturnType<typeof Bun.spawn> | undefined;
  let helper: ReturnType<typeof Bun.listen> | undefined;

  beforeAll(async () => {
    mkdirSync(cwd);
    for (const name of ["日本", "🎉x", "👨‍👩‍👧x", "🇪🇸x", "e\u0301t"]) mkdirSync(join(cwd, name));
    writeFileSync(join(cwd, "Makefile"), "build:\ndeploy:\ndev:\n");
    mkdirSync(prod);
    writeFileSync(join(prod, "Makefile"), "deploy-prod:\n");
    writeFileSync(join(work, "stopped"), "");
    mkdirSync(join(work, "bin"));
    writeFileSync(join(work, "bin", "zoxide"), "#!/bin/sh\nsleep 0.1\necho /tmp/alpha\necho /tmp/alps\n", { mode: 0o755 });
    const specs = join(work, "user-specs");
    mkdirSync(specs);
    chmodSync(specs, 0o755);
    const path = (name: string) => JSON.stringify(join(work, name));
    const gate = (name: string) =>
      `writeFileSync(${path(`${name}-started`)}, "");\nwhile (!existsSync(${path(`${name}-go`)})) await Bun.sleep(10);\nwriteFileSync(${path(`${name}-done`)}, "");`;
    for (const [name, body] of Object.entries({
      slow: `${gate("slow")}\nexport default { name: "slow", subcommands: [{ name: "alpha" }, { name: "alpine" }] };`,
      gen: `export default { name: "gen", args: { generators: { trigger: { on: "change" }, custom: async (tokens) => {\nif (tokens.at(-1) !== "o") return [{ name: "newrow" }];\n${gate("gen")}\nreturn [{ name: "oldrow" }];\n} } } };`,
      cached: `let calls = 0;\nexport default { name: "cached", args: { generators: { cache: { ttl: 1 }, custom: async () => {\nif (++calls === 1) return [{ name: "pa" }, { name: "pb" }];\n${gate("cached")}\nreturn [{ name: "pc" }];\n} } } };`,
    })) {
      writeFileSync(join(specs, `${name}.js`), `import { existsSync, writeFileSync } from "node:fs";\n${body}\n`);
      chmodSync(join(specs, `${name}.js`), 0o644);
    }
    const fromEngine = lines((reply) => shown.push(JSON.parse(reply)));
    helper = Bun.listen({ unix: join(work, "h.sock"), socket: { open: (socket) => void (toEngine = socket), data: (_socket, chunk) => fromEngine(chunk) } });
    const env = { ...pinnedEnv(work), FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_HELPER_SOCK: join(work, "h.sock") };
    daemon = Bun.spawn([process.execPath, join(import.meta.dir, "../src/main.ts"), "daemon", work], { env, stdout: "ignore", stderr: "ignore" });
    const toShell = lines((reply) => {
      const f = reply.split(SEP);
      if (f[0] === "Q" && hold) queries.push(Number(f[1]));
      else if (f[0] === "Q") shell?.write(line("C", f[1]!, 5, COL, 120, 30, "") + "\n");
      else replies.push(reply);
    });
    for (const stop = Date.now() + 15000; !shell && Date.now() < stop; await Bun.sleep(50)) {
      shell = await Bun.connect({ unix: join(work, "e.sock"), socket: { data: (_socket, chunk) => toShell(chunk), drain } }).catch(() => undefined);
    }
    shell?.write(line("H", process.pid, "", "", `${join(work, "bin")}:${process.env.PATH ?? ""}`, "") + "\n");
  }, 20000);

  afterAll(() => {
    shell?.end();
    daemon?.kill();
    helper?.stop(true);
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

  const show = (from: number) => until(() => shown.slice(from).find((message) => message.cmd === "show"));
  const labels = (message: any) => message?.items.map((item: any) => item.label);

  function accept(request = "A"): Promise<string | undefined> {
    const from = replies.length;
    write(`${request}\n`);
    return until(() => replies.slice(from).find((reply) => reply.startsWith(`A${SEP}`)));
  }

  function down(): Promise<unknown> {
    const from = shown.length;
    write(`${line("K", "down")}\n`);
    return until(() => shown.slice(from).find((message) => message.cmd === "select"));
  }

  const marked = (name: string) => until(() => (existsSync(join(work, name)) ? true : undefined));

  async function release(name: string) {
    writeFileSync(join(work, `${name}-go`), "");
    await marked(`${name}-done`);
  }

  const told = (from: number, visible: number) => until(() => replies.slice(from).find((reply) => reply === line("S", visible)));
  const hidden = (from: number) => until(() => shown.slice(from).find((message) => message.cmd === "hide"));

  test("an emoji before the word: the popup completes the word and Tab replaces only the word", async () => {
    const message = await show(type("echo 🎉 && make dep"));
    expect(message?.items.map((item: any) => item.label)).toEqual(["deploy"]);
    expect([message?.grid.col, message?.caret]).toEqual([COL - 1 - 3, 3]);
    expect(await accept()).toBe(line("A", 3, "deploy "));
  }, 20000);

  test("an emoji before a space: the popup lists what comes next", async () => {
    const message = await show(type("echo 🎉 && make "));
    expect(message?.items.map((item: any) => item.label)).toEqual(["build", "deploy", "dev"]);
    expect(await accept()).toBe(line("A", 0, "build "));
  }, 20000);

  test("an emoji before a finished word: the popup closes, and Tab changes nothing", async () => {
    expect((await show(type("echo 🎉 && make dep")))?.items[0]?.label).toBe("deploy");
    const from = edit("echo 🎉 && make dep ");
    expect(await until(() => shown.slice(from).find((message) => message.cmd === "hide"))).toBeDefined();
    expect(await accept()).toBe(line("A", -1, ""));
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

  test("after a command name, the popup starts one cell right of the cursor", async () => {
    const message = await show(type("make"));
    expect(message?.items[0]?.label).toBe("make");
    expect([message?.grid.col, message?.caret]).toEqual([COL, -1]);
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

  test("removes the alias file of a shell that has exited, and keeps the others", async () => {
    const kept = join(work, "aliases", String(process.pid));
    writeFileSync(kept, "m=make\n");
    const exited = Bun.spawn(["true"]);
    await exited.exited;
    const gone = join(work, "aliases", String(exited.pid));
    writeFileSync(gone, "x=y\n");
    const other = await Bun.connect({ unix: join(work, "e.sock"), socket: { data() {} } });
    other.end();
    expect(await until(() => (existsSync(gone) ? undefined : true))).toBe(true);
    expect(existsSync(kept)).toBe(true);
  }, 20000);

  test("the popup stays open while the next list of folders loads", async () => {
    expect((await show(type("z al")))?.items.map((item: any) => item.label)).toEqual(["/tmp/alpha", "/tmp/alps"]);
    const from = edit("z alp");
    const next = await until(() => shown.slice(from).find((message) => message.cmd === "show" || message.cmd === "hide"));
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
    expect((await show(type("make deploy-p", 13, prod)))?.items[0]?.tint).toBe("D70015");
    expect(await accept(line("R", 1))).toBe(line("A", 8, "deploy-prod "));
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
    expect((await show(type("make build")))?.items[0]?.icon).toBe("sf:return");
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

  test("a spec that loads after a newer edit does not replace the newer list", async () => {
    type("slow ");
    expect(labels(await show(edit("make ")))).toEqual(["build", "deploy", "dev"]);
    await release("slow");
    expect(await accept()).toBe(line("A", 0, "build "));
  }, 20000);

  test("a generator list that comes after a newer edit does not replace the newer list", async () => {
    type("gen o");
    await marked("gen-started");
    expect(labels(await show(edit("gen n")))).toEqual(["newrow"]);
    await release("gen");
    expect(await accept()).toBe(line("A", 1, "newrow "));
  }, 20000);

  test("a late list without the row an arrow moved to keeps the list on screen", async () => {
    await show(type("cached p"));
    expect(labels(await show(type("cached p")))).toEqual(["pa", "pb"]);
    expect(await down()).toBeDefined();
    await release("cached");
    expect(await accept()).toBe(line("A", 1, "pb "));
  }, 20000);

  test("a cursor answer to an older query does not place the popup of a newer one", async () => {
    hold = true;
    try {
      const asked = queries.length;
      const from = type("make ");
      const first = await until(() => queries[asked]);
      edit("make d");
      const second = await until(() => queries[asked + 1]);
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
      expect(await hidden(shownAfter)).toBeDefined();
    }, 20000);
  }

  test("the shell is told when the helper hides the popup", async () => {
    const from = replies.length;
    await show(type("make "));
    expect(await told(from, 1)).toBe(line("S", 1));
    const after = replies.length;
    toEngine?.write('{"event":"hidden"}\n');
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
    expect(await hidden(closed)).toBeDefined();
  }, 20000);

  test("a cursor past the end of the line is read as the end", async () => {
    const message = await show(type("cd 🎉", 99));
    expect(message?.items[0]?.label).toBe("🎉x/");
    expect(await accept()).toBe(line("A", 1, "🎉x/"));
  }, 20000);
});
