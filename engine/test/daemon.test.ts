import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Socket } from "bun";
import { utf16Index } from "../src/daemon";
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
  const work = mkdtempSync("/tmp/fx");
  const cwd = join(work, "proj");
  const COL = 41;
  const shown: any[] = [];
  const replies: string[] = [];
  let shell: Socket | undefined;
  let daemon: ReturnType<typeof Bun.spawn> | undefined;
  let helper: ReturnType<typeof Bun.listen> | undefined;

  beforeAll(async () => {
    mkdirSync(cwd);
    for (const name of ["日本", "🎉x", "👨‍👩‍👧x", "🇪🇸x", "e\u0301t"]) mkdirSync(join(cwd, name));
    writeFileSync(join(cwd, "Makefile"), "build:\ndeploy:\ndev:\n");
    writeFileSync(join(work, "stopped"), "");
    mkdirSync(join(work, "bin"));
    writeFileSync(join(work, "bin", "zoxide"), "#!/bin/sh\nsleep 0.1\necho /tmp/alpha\necho /tmp/alps\n", { mode: 0o755 });
    const fromEngine = lines((reply) => shown.push(JSON.parse(reply)));
    helper = Bun.listen({ unix: join(work, "h.sock"), socket: { data: (_socket, chunk) => fromEngine(chunk) } });
    const env = { ...pinnedEnv(work), FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_HELPER_SOCK: join(work, "h.sock") };
    daemon = Bun.spawn([process.execPath, join(import.meta.dir, "../src/main.ts"), "daemon", work], { env, stdout: "ignore", stderr: "ignore" });
    const toShell = lines((reply) => {
      const f = reply.split(SEP);
      if (f[0] === "Q") shell?.write(line("C", f[1]!, 5, COL, 120, 30, "") + "\n");
      else replies.push(reply);
    });
    for (const stop = Date.now() + 15000; !shell && Date.now() < stop; await Bun.sleep(50)) {
      shell = await Bun.connect({ unix: join(work, "e.sock"), socket: { data: (_socket, chunk) => toShell(chunk) } }).catch(() => undefined);
    }
    shell?.write(line("H", process.pid, "", "", `${join(work, "bin")}:${process.env.PATH ?? ""}`, "") + "\n");
  }, 20000);

  afterAll(() => {
    shell?.end();
    daemon?.kill();
    helper?.stop(true);
    rmSync(work, { recursive: true, force: true });
  });

  function edit(text: string, cursor = [...text].length): number {
    const from = shown.length;
    shell?.write(`${line("E", cursor, cwd, text, "120 30")}\n`);
    return from;
  }

  function type(text: string, cursor = [...text].length): number {
    shell?.write("L\n");
    return edit(text, cursor);
  }

  const show = (from: number) => until(() => shown.slice(from).find((message) => message.cmd === "show"));

  function accept(): Promise<string | undefined> {
    const from = replies.length;
    shell?.write("A\n");
    return until(() => replies.slice(from).find((reply) => reply.startsWith(`A${SEP}`)));
  }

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
    await until(() => (events.includes("show") ? true : undefined));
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
        expect(await until(after)).toEqual(["show", "hide", "close"]);
      } finally {
        close();
      }
    }, 20000);
  }

  test("an engine the helper started exits when the helper is gone, and hides the popup first", async () => {
    const { engine, pid, alive, after, close } = await background("FIGXIT_PARENT=$$ ");
    try {
      expect(alive()).toBe(true);
      engine.kill("SIGKILL");
      expect(await until(() => (alive() ? undefined : "gone"))).toBe("gone");
      expect(await until(after)).toEqual(["show", "hide", "close"]);
    } finally {
      if (pid > 0 && alive()) process.kill(pid, "SIGKILL");
      close();
    }
  }, 20000);

  test("an engine started in the background with SIGINT ignored, as the bridge starts it, keeps serving after SIGINT", async () => {
    const { dir, socket, events, pid, alive, close } = await background("");
    const shows = () => events.slice(events.indexOf("show"));
    try {
      process.kill(pid, "SIGINT");
      for (const text of ["make de", "make d"]) {
        const count = shows().length;
        socket?.write(`${line("E", text.length, join(dir, "proj"), text, "120 30")}\n`);
        await until(() => (shows().length > count ? true : undefined));
      }
      expect(shows()).toEqual(["show", "show", "show"]);
      expect(alive()).toBe(true);
    } finally {
      if (pid > 0 && alive()) process.kill(pid, "SIGKILL");
      close();
    }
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
    const exited = Bun.spawn(["true"]);
    await exited.exited;
    const gone = join(work, "aliases", String(exited.pid));
    writeFileSync(gone, "x=y\n");
    const other = await Bun.connect({ unix: join(work, "e.sock"), socket: { data() {} } });
    other.end();
    expect(await until(() => (existsSync(gone) ? undefined : true))).toBe(true);
    expect(existsSync(join(work, "aliases", String(process.pid)))).toBe(true);
  }, 20000);

  test("the popup stays open while the next list of folders loads", async () => {
    expect((await show(type("z al")))?.items.map((item: any) => item.label)).toEqual(["/tmp/alpha", "/tmp/alps"]);
    const from = edit("z alp");
    const next = await until(() => shown.slice(from).find((message) => message.cmd === "show" || message.cmd === "hide"));
    expect(next?.cmd).toBe("show");
  }, 20000);

  test("arrows and Tab do nothing while the next list of folders loads", async () => {
    await show(type("z be"));
    edit("z bet");
    shell?.write(line("K", "down") + "\n");
    expect(await accept()).toBe(line("A", -1, ""));
  }, 20000);

  test("a cursor past the end of the line is read as the end", async () => {
    const message = await show(type("cd 🎉", 99));
    expect(message?.items[0]?.label).toBe("🎉x/");
    expect(await accept()).toBe(line("A", 1, "🎉x/"));
  }, 20000);
});
