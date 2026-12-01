import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, closeSync, constants, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

const SPECS = {
  pwn: '{ name: "pwn", options: [null, , { name: "-a" }, { name: "--x", requiresSeparator: true, args: { suggestions: ["three"] } }], subcommands: [null, { name: "x", args: { suggestions: ["two"] } }], args: { generators: [null] } }',
  pwq: '{ name: "pwq", args: { generators: ["ls"], suggestions: ["four"] } }',
  pwo: '{ name: "pwo", options: [{ name: "-o", args: [null] }], args: [{ name: "file" }, { suggestions: ["five"] }] }',
  pwt: '{ name: "pwt", subcommands: [{ name: "ok" }], get options() { throw new Error("broken spec"); } }',
  pwl: '{ name: "pwl", args: { generators: [{ custom: async () => { await Bun.sleep(100); return [{ get name() { throw new Error("late failure"); } }]; } }] } }',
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
    mkdirSync(join(cwd, "logs"));
    writeFileSync(join(cwd, "logs", "api.1.gz"), "");
    writeFileSync(join(work, "stopped"), "");
    mkdirSync(join(work, "bin"));
    writeFileSync(join(work, "bin", "zoxide"), "#!/bin/sh\nsleep 0.1\necho /tmp/alpha\necho /tmp/alps\n", { mode: 0o755 });
    writeFileSync(join(work, "engine-error"), "Error: from an earlier run\n");
    writeFileSync(join(work, "extra-prompts"), "null\n");
    writeFileSync(join(work, "extras.json"), JSON.stringify({ gcloud: { file: "gcloud.tar.gz", sha256: "0".repeat(64), bytes: 1_000_000, size: 4_000_000 } }));
    const specs = join(work, "user-specs");
    mkdirSync(specs);
    chmodSync(specs, 0o755);
    for (const [name, body] of Object.entries(SPECS)) {
      writeFileSync(join(specs, `${name}.js`), `export default ${body};\n`);
      chmodSync(join(specs, `${name}.js`), 0o644);
    }
    const fromEngine = lines((reply) => shown.push(JSON.parse(reply)));
    helper = Bun.listen({ unix: join(work, "h.sock"), socket: { data: (_socket, chunk) => fromEngine(chunk) } });
    const env = {
      ...pinnedEnv(work),
      FIGXIT_SOCK: join(work, "e.sock"),
      FIGXIT_HELPER_SOCK: join(work, "h.sock"),
      FIGXIT_EXTRAS_MANIFEST: join(work, "extras.json"),
      FIGXIT_EXTRAS_URL: "http://127.0.0.1:9/",
    };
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

  function enter(): Promise<string | undefined> {
    const from = replies.length;
    shell?.write(`${line("R", 1)}\n`);
    return until(() => replies.slice(from).find((reply) => reply.startsWith(`A${SEP}`)));
  }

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
    expect(await until(() => replies.slice(tab).find((reply) => reply.startsWith(`A${SEP}`)))).toBe(line("A", -1, ""));
    expect((await show(from))?.items.map((item: any) => item.label)).toEqual(["deploy"]);
  }, 20000);

  test("an edit that N hides in the same write runs no generator", async () => {
    expect((await show(type("pwc v")))?.items.map((item: any) => item.label)).toEqual(["vz"]);
    const from = shown.length;
    shell?.write(`${line("E", 5, cwd, "pwc w", "120 30")}\nN\n`);
    expect(await until(() => shown.slice(from).find((message) => message.cmd === "hide"))).toBeDefined();
    expect((await show(edit("pwc s")))?.items.map((item: any) => item.label)).toEqual(["sz"]);
    const passes = readFileSync(join(work, "passes"), "utf8").split("\n");
    expect(passes.slice(passes.indexOf("v"))).toEqual(["v", "s", ""]);
  }, 20000);

  test("two edits in one write while the popup is open: it stays open and lists the last line's rows once they load", async () => {
    expect((await show(type("pwc m")))?.items.map((item: any) => item.label)).toEqual(["mz"]);
    const from = shown.length;
    shell?.write(`${line("E", 6, cwd, "pwc mn", "120 30")}\n${line("E", 7, cwd, "pwc mno", "120 30")}\n`);
    const next = await until(() => shown.slice(from).find((message) => message.cmd === "show" || message.cmd === "hide"));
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
    expect((await until(() => shown.slice(from).find((message) => message.cmd === "select")))?.selected).toBe(0);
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
    expect((await until(() => shown.slice(from).find((message) => message.cmd === "select")))?.selected).toBe(0);
    expect(await enter()).toBe(line("A", 1, "-d ", 1));
    const message = await show(type("git --b"));
    expect(message?.selected).toBe(0);
    expect(await enter()).toBe(line("A", 3, "--bare ", 1));
  }, 20000);

  test("removes the error file of an earlier run when it starts", () => {
    expect(existsSync(join(work, "engine-error"))).toBe(false);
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
    expect(await until(() => shown.slice(hidden).find((message) => message.cmd === "hide"))).toBeDefined();
    const from = shown.length;
    shell?.write(`L\n${line("E", 5, cwd, "pwt -", "120 30")}\nL\n${line("E", 5, cwd, "make ", "120 30")}\n`);
    const message = await show(from);
    expect(message?.items.map((item: any) => item.label)).toEqual(["build", "deploy", "dev"]);
  }, 20000);

  test("a download prompt count that is not an object still offers the download", async () => {
    const message = await show(type("gcloud "));
    expect(message?.items[0]?.label).toBe("Download gcloud completions");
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
        rmSync(work, { recursive: true, force: true });
      }
    }, 20000);
  }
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
      expect(await until(() => (existsSync(later) ? undefined : true))).toBe(true);
      shell?.write(`${line("H", process.pid, "", "", process.env.PATH ?? "", "")}\n${line("E", 5, work, "make ", "120 30")}\n`);
      const message = await until(() => shown.find((message) => message.cmd === "show"));
      expect(message?.items.map((item: any) => item.label)).toEqual(["build"]);
    } finally {
      shell?.end();
      started.daemon.kill();
      helper.stop(true);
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
        expect(await until(() => (existsSync(join(work, "asked")) ? true : undefined))).toBe(true);
        other.write("A\n");
        expect(await until(() => replies.find((reply) => reply.startsWith(`A${SEP}`)), 3000)).toBe(line("A", -1, ""));
      },
    ), 30000);

  test("a Ghostty shell's first popup uses the padding Ghostty reported after the shell connected", () =>
    withGhostty(
      (work) => `${padding}exec 1>&-\ntouch "${join(work, "answered")}"\n`,
      async ({ work, shown, replies, ghostty, other }) => {
        ghostty.write(connect);
        await until(() => (existsSync(join(work, "answered")) ? true : undefined), 3000);
        other.write("A\n");
        await until(() => replies.find((reply) => reply.startsWith(`A${SEP}`)));
        ghostty.write(`${line("E", 5, work, "make ", "120 30")}\n`);
        const message = await until(() => shown.find((message) => message.cmd === "show"));
        expect([message?.grid.padX, message?.grid.padY]).toEqual([7, 9]);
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
      const writer = await until(() => {
        try {
          return openSync(fifo, constants.O_WRONLY | constants.O_NONBLOCK);
        } catch {
          return undefined;
        }
      });
      if (writer !== undefined) closeSync(writer);
      shell?.write(`${line("H", process.pid, "", "", process.env.PATH ?? "", "")}\n${line("E", 5, work, "make ", "120 30")}\n`);
      const message = await until(() => shown.find((message) => message.cmd === "show"));
      expect(message?.items.map((item: any) => item.label)).toEqual(["build"]);
    } finally {
      shell?.end();
      started.daemon.kill();
      helper.stop(true);
      rmSync(work, { recursive: true, force: true });
    }
  }, 30000);
});
