import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseKeys } from "../src/prompt";
import { figxitCommand, plan, popupNote, unresolved, setup, type Deps } from "../src/setup";
import { addWaitingHelper, waitingPackages } from "../src/lifecycle";
import { shellChoices } from "../src/quick";
import { pinnedEnv } from "./env";
import { temp } from "./temp";

const cli = join(import.meta.dir, "../src/main.ts");
const fish = Bun.which("fish");
const writtenIn = (home: string) => readdirSync(home).filter((name) => name !== "Library" && name !== ".bun");

function run(work: string, args: string[], onPath = true, extra: Record<string, string> = {}) {
  const bin = temp(mkdtempSync(join(tmpdir(), "figxit-bin-")));
  if (onPath) writeFileSync(join(bin, "figxit"), "#!/bin/sh\n", { mode: 0o755 });
  const path = (process.env.PATH ?? "").split(":").filter((dir) => !existsSync(join(dir, "figxit")));
  const env = { ...pinnedEnv(work), PATH: [bin, ...path].join(":"), FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_HELPER_SOCK: join(work, "h.sock"), ...extra };
  const result = Bun.spawnSync([process.execPath, cli, "setup", ...args], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
}

test("--yes adds the init line to each chosen shell, writes ui to the config, and prepares the popup", async () => {
  const work = temp(mkdtempSync(join(tmpdir(), "figxit-setup-")));
  writeFileSync(join(work, ".zshrc"), "alias g=git");
  const shells = fish ? "zsh,fish" : "zsh";
  let told = "";
  const helper = Bun.listen({ unix: join(work, "h.sock"), socket: { data: (_socket, chunk) => void (told += chunk.toString()) } });
  const result = run(work, ["--shell", shells, "--ui", "popup", "--yes"]);
  await Bun.sleep(200);
  helper.stop(true);
  expect(result.out).toContain("• Started the IDE-style helper");
  if (process.platform === "darwin") {
    expect(told).toContain('{"cmd":"access"}');
  } else expect(told).not.toContain("access");
  expect(result.err).toBe("");
  expect(result.code).toBe(0);
  expect(result.out).toContain("• Added figxit to ~/.zshrc\n");
  expect(result.out).toContain("• Set ui to ide\n");
  expect(result.out).toContain("Open a new terminal or run exec zsh");
  expect(readFileSync(join(work, ".zshrc"), "utf8")).toMatch(/^alias g=git\neval "\$\(\/\S+\/figxit init zsh\)"\n$/);
  expect(readFileSync(join(work, "figxit-config"), "utf8")).toBe("ui = ide\n");
  if (fish) expect(readFileSync(join(work, "config/fish/conf.d/figxit.fish"), "utf8")).toMatch(/^status is-interactive; and \/\S+\/figxit init fish \| source\n$/);
});

test.skipIf(process.platform !== "darwin")("--yes keeps IDE-style for someone who used the Figxit app before, and moves its settings into the config", async () => {
  const work = temp(mkdtempSync(join(tmpdir(), "figxit-setup-")));
  writeFileSync(join(work, "earlier.plist"), '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>theme</key><string>dark</string><key>compact</key><true/><key>editorTree</key><false/></dict></plist>');
  writeFileSync(join(work, "enter-inserts"), "");
  writeFileSync(join(work, "zed-input"), "");
  const helper = Bun.listen({ unix: join(work, "h.sock"), socket: { data: (socket) => void socket.write("{}\n") } });
  const result = run(work, ["--shell", "zsh", "--yes"], true, { FIGXIT_EARLIER_APP: join(work, "earlier.plist") });
  helper.stop(true);
  expect(result.code).toBe(0);
  expect(readFileSync(join(work, "figxit-config"), "utf8")).toBe("popup-theme = dark\ncompact = on\nzed-terminals = on\nenter = insert\nui = ide\n");
  expect(existsSync(join(work, "enter-inserts"))).toBe(false);
  expect(existsSync(join(work, "zed-input"))).toBe(false);
});

test("a second run keeps the lines that are already there", () => {
  const work = temp(mkdtempSync(join(tmpdir(), "figxit-setup-")));
  run(work, ["--shell", "zsh", "--yes"]);
  const again = run(work, ["--shell", "zsh", "--yes"]);
  expect(again.code).toBe(0);
  expect(again.out).toContain("· ~/.zshrc already loads figxit");
  expect(again.out).not.toContain("• Set ui");
  expect(readFileSync(join(work, ".zshrc"), "utf8")).toMatch(/^eval "\$\(\/\S+\/figxit init zsh\)"\n$/);
  expect(readFileSync(join(work, "figxit-config"), "utf8")).toBe("ui = inline\n");
});

test("--layout is no longer an option", () => {
  const work = temp(mkdtempSync(join(tmpdir(), "figxit-setup-")));
  const result = run(work, ["--layout", "gutter", "--yes"]);
  expect(result.code).toBe(2);
  expect(result.err).toContain("unknown option --layout");
  expect(writtenIn(work)).toEqual([]);
});

test("a line that points to a missing figxit is replaced in place", () => {
  const work = temp(mkdtempSync(join(tmpdir(), "figxit-setup-")));
  writeFileSync(join(work, ".zshrc"), `alias g=git\neval "$('/gone/Figxit.app/Contents/MacOS/figxit-engine' init zsh)"\nalias h=history\n`);
  const result = run(work, ["--shell", "zsh", "--yes"]);
  expect(result.code).toBe(0);
  expect(result.out).toContain("• Fixed figxit in ~/.zshrc");
  expect(readFileSync(join(work, ".zshrc"), "utf8")).toMatch(/^alias g=git\neval "\$\(\/\S+\/figxit init zsh\)"\nalias h=history\n$/);
});

test("with no figxit on PATH, setup writes the absolute command it runs from, and keeps it on a second run", () => {
  const work = temp(mkdtempSync(join(tmpdir(), "figxit-setup-")));
  const root = temp(mkdtempSync(join(tmpdir(), "figxit-root-")));
  mkdirSync(join(root, "share/shell/zsh"), { recursive: true });
  writeFileSync(join(root, "share/shell/zsh/figxit.zsh"), "");
  const withApp = { FIGXIT_ROOT: root };
  const result = run(work, ["--shell", "zsh", "--yes"], false, withApp);
  expect(result.err).toBe("");
  expect(result.code).toBe(0);
  const line = `eval "$(${process.execPath} ${cli} init zsh)"\n`;
  expect(readFileSync(join(work, ".zshrc"), "utf8")).toBe(line);
  expect(run(work, ["--shell", "zsh", "--yes"], false, withApp).out).toContain("· ~/.zshrc already loads figxit");
  expect(readFileSync(join(work, ".zshrc"), "utf8")).toBe(line);
});

test("the init line has the path of the figxit on PATH, or else of the engine that runs", () => {
  expect(figxitCommand("/usr/local/bin/figxit", "/src/engine/src/main.ts", "/opt/bun")).toEqual(["/usr/local/bin/figxit"]);
  expect(figxitCommand(null, "/src/engine/src/main.ts", "/opt/bun")).toEqual(["/opt/bun", "/src/engine/src/main.ts"]);
  expect(figxitCommand(null, "/$bunfs/root/figxit", "/usr/lib/figxit/figxit-engine")).toEqual(["/usr/lib/figxit/figxit-engine"]);
  expect(unresolved(["/gone/bun", cli], { executable: () => false })).toBe("/gone/bun");
  expect(unresolved([process.execPath, "/gone/main.ts"], { executable: () => true })).toBe("/gone/main.ts");
  expect(unresolved([process.execPath, cli], { executable: () => true })).toBeNull();
});

test("without a terminal or --yes, and with an unknown shell, nothing is written", () => {
  const work = temp(mkdtempSync(join(tmpdir(), "figxit-setup-")));
  const plain = run(work, []);
  expect(plain.code).toBe(1);
  expect(plain.out).toMatch(/^· zsh +not set up$/m);
  expect(plain.err).toBe("figxit setup: input is not a terminal. Run figxit setup --yes\n");
  const unknown = run(work, ["--shell", "zsh,tcsh", "--yes"]);
  expect(unknown.code).toBe(2);
  expect(unknown.err).toBe("figxit setup: tcsh is not supported, use zsh, bash or fish\n");
  expect(run(work, ["--ui", "floating", "--yes"]).code).toBe(2);
  expect(writtenIn(work)).toEqual([]);
});

test("keys arrive split into moves, toggles and choices", () => {
  expect(parseKeys("\x1b[A\x1bOB\x1b[C\x1b[D \r\x1b\x03j\x7f\x1b[3~")).toEqual(["up", "down", "right", "left", "space", "enter", "cancel", "interrupt", "j", "backspace", "delete"]);
});

let work = "";
let saved: Record<string, string | undefined> = {};
const PINNED = ["FIGXIT_CONFIG", "FIGXIT_SYSTEM_CONFIG", "TERM_PROGRAM", "TMUX", "SSH_CONNECTION", "SSH_TTY"];

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "figxit-setup-"));
  saved = Object.fromEntries(PINNED.map((name) => [name, process.env[name]]));
  process.env.FIGXIT_CONFIG = join(work, "config");
  process.env.FIGXIT_SYSTEM_CONFIG = join(work, "system");
  delete process.env.TERM_PROGRAM;
  delete process.env.TMUX;
  delete process.env.SSH_CONNECTION;
  delete process.env.SSH_TTY;
});

afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  temp(work);
});

function deps(): Deps & { doctors: number; prepared: string[] } {
  const found = {
    names: ["zsh", "bash", "fish"],
    findShell: (name: string) => (name === "fish" ? null : { path: `/bin/${name}`, version: "5.9", old: false }),
    setupFile: (name: string) => join(work, `.${name}rc`),
    setupIn: (name: string) => {
      const file = join(work, `.${name}rc`);
      return existsSync(file) && readFileSync(file, "utf8").includes(`figxit init ${name}`) ? { file, command: "figxit" } : null;
    },
    loginShell: () => "zsh",
    executable: () => true,
    which: () => "/usr/local/bin/figxit",
    initFails: () => null,
    prepared: [] as string[],
    prepare: async (step: string) => (found.prepared.push(step), null),
    doctors: 0,
    doctor: async () => (found.doctors++, 0),
    font: true,
    nerdFont: () => found.font,
  };
  return found;
}

function keys(...list: string[]) {
  return keysAt(120, ...list);
}

function keysAt(width: number, ...list: string[]) {
  let screen = "";
  async function* next() {
    for (const key of list) {
      await Bun.sleep(1);
      yield key;
    }
  }
  return {
    io: { keys: next(), write: (text: string) => void (screen += text), width: () => width, height: () => 60, background: "dark" as const },
    screen: () => screen,
    last: () => screen.split("\x1b[H").at(-1)!.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ""),
  };
}

test("the first run opens Quick Config, and Done writes the login shell's line without the long status", async () => {
  const found = deps();
  const typed = keys("enter");
  expect(await setup([], found, typed.io)).toBe(0);
  expect(typed.last()).toContain("Quick Config ───");
  expect(typed.last()).toMatch(/Done\s+Open Settings/);
  expect(typed.last()).toMatch(/Shells\s+zsh\s+Adds one line to /);
  expect(readFileSync(join(work, ".zshrc"), "utf8")).toMatch(/^eval "\$\(\/\S+\/figxit init zsh\)"\n$/);
  expect(readFileSync(join(work, "config"), "utf8")).toBe("ui = inline\n");
  expect(found.doctors).toBe(0);
});

test("Esc and Ctrl-C in Quick Config write nothing, also after a change", async () => {
  expect(await setup([], deps(), keys("down", "down", "right", "cancel").io)).toBe(1);
  expect(await setup([], deps(), keys("cancel").io)).toBe(1);
  expect(await setup([], deps(), keys("interrupt").io)).toBe(130);
  expect(readdirSync(work)).toEqual([]);
});

test("Open Settings sets up first, then opens the settings", async () => {
  const typed = keys("right", "enter", "cancel");
  expect(await setup([], deps(), typed.io)).toBe(0);
  expect(typed.last()).toMatch(/› Shells\s+zsh/);
  expect(readFileSync(join(work, ".zshrc"), "utf8")).toMatch(/^eval "\$\(\/\S+\/figxit init zsh\)"\n$/);
});

test("leaving setup with no shell set up says how to run it again", async () => {
  const printed: string[] = [];
  const log = console.log;
  console.log = (...words: unknown[]) => void printed.push(words.join(" "));
  try {
    const typed = keys("cancel");
    await setup([], deps(), typed.io);
    printed.push(typed.last());
  } finally {
    console.log = log;
  }
  expect(printed.join("\n")).toContain("Skipped · no shell loads Figxit yet");
  expect(printed.join("\n")).toMatch(/Set up\s+figxit setup/);
});

test("Quick Config changes a value with the arrows, and Done saves only what changed", async () => {
  const typed = keys("up", "right", "up", "right", "enter", "enter");
  expect(await setup([], deps(), typed.io)).toBe(0);
  expect(readFileSync(join(work, "config"), "utf8")).toBe("ui = inline\ntheme = en3sis\nhistory = off\n");
  expect(typed.last()).toMatch(/History\s+Off\s+Stops recording/);
});

test("Quick Config offers the login shell first, then all, then each", () => {
  const shell = (name: string, found = false, old = false) => ({ name, version: "", file: "", found, stale: null, old, login: name === "zsh" });
  expect(shellChoices([shell("zsh"), shell("bash")], "zsh")).toEqual([["zsh"], ["zsh", "bash"], ["bash"]]);
  expect(shellChoices([shell("zsh"), shell("bash", true)], "zsh")).toEqual([["bash"], ["zsh", "bash"]]);
  expect(shellChoices([shell("zsh", false, true), shell("bash")], "zsh")).toEqual([["bash"]]);
});

const ideKeys = ["up", "up", "up", "up", "right", "enter", "enter"];

test("picking IDE-style asks before it installs the missing packages, then starts the helper", async () => {
  const ran: string[] = [];
  const found = { ...deps(), noDesktop: () => false, packages: () => ({ command: "sudo apt install -y libegl1", packages: ["libegl1"] }), unlock: async () => true, quietly: async (command: string) => (ran.push(command), null), addHelper: () => null };
  const typed = keys(...ideKeys, "enter");
  expect(await setup([], found, typed.io)).toBe(0);
  expect(typed.last()).toContain("Install 1 package for IDE-style?");
  expect(ran).toEqual(["sudo apt install -y libegl1"]);
  expect(found.prepared).toEqual(["helper"]);
  expect(readFileSync(join(work, "config"), "utf8")).toBe("ui = ide\n");
});

test("Use Inline, or packages that fail to install, leave the inline list on", async () => {
  const ran: string[] = [];
  const found = { ...deps(), noDesktop: () => false, packages: () => ({ command: "apt install -y libegl1", packages: ["libegl1"] }), quietly: async (command: string) => (ran.push(command), "E: no network"), again: async () => false };
  expect(await setup([], found, keys(...ideKeys, "right", "enter").io)).toBe(0);
  expect(ran).toEqual([]);
  expect(readFileSync(join(work, "config"), "utf8")).toBe("ui = inline\n");
  rmSync(join(work, ".zshrc"));
  expect(await setup([], found, keys(...ideKeys, "enter").io)).toBe(0);
  expect(ran).toEqual(["apt install -y libegl1"]);
  expect(readFileSync(join(work, "config"), "utf8")).toBe("ui = inline\n");
  expect(found.prepared).toEqual([]);
});

test("without a desktop, IDE-style is saved and nothing is installed or started", async () => {
  const found = { ...deps(), noDesktop: () => true, packages: () => ({ command: "apt install -y libegl1", packages: ["libegl1"] }) };
  const typed = keys(...ideKeys);
  expect(await setup([], found, typed.io)).toBe(0);
  expect(typed.screen()).toContain("Needs a desktop · Inline here");
  expect(found.prepared).toEqual([]);
  expect(readFileSync(join(work, "config"), "utf8")).toBe("ui = ide\n");
});

test("the waiting helper names its packages, and moves into place once its libraries load", () => {
  const root = join(work, "figxit");
  for (const folder of ["share", "bin"]) mkdirSync(join(root, folder), { recursive: true });
  expect(waitingPackages(root, 1000, "/usr/bin/sudo")).toBeNull();
  copyFileSync("/bin/ls", join(root, "share/figxit-helper"));
  writeFileSync(join(root, "share/helper-missing"), "note");
  writeFileSync(join(root, "share/helper-packages"), "apt libegl1 libproxy1v5\n");
  expect(waitingPackages(root, 1000, "/usr/bin/sudo")).toEqual({ command: "sudo apt install -y libegl1 libproxy1v5", packages: ["libegl1", "libproxy1v5"] });
  expect(waitingPackages(root, 0, null)?.command).toBe("apt install -y libegl1 libproxy1v5");
  expect(waitingPackages(root, 1000, null)).toBeNull();
  writeFileSync(join(root, "share/helper-packages"), "apt libegl1;reboot\n");
  expect(waitingPackages(root, 0, null)).toBeNull();
  if (process.platform === "darwin") return;
  expect(addWaitingHelper(root)).toBeNull();
  expect(existsSync(join(root, "bin/figxit-helper"))).toBe(true);
  expect(readdirSync(join(root, "share"))).toEqual([]);
});

test("once a shell loads figxit, setup opens on a list of sections, each with a summary", async () => {
  writeFileSync(join(work, ".zshrc"), 'eval "$(figxit init zsh)"\n');
  const typed = keys("cancel");
  expect(await setup([], deps(), typed.io)).toBe(0);
  expect(typed.screen()).not.toContain("Set up");
  expect(typed.last()).toMatch(/› Shells\s+zsh\r?\n/);
  expect(typed.last()).toMatch(/Look\s+Inline · Plain · en3sis · Nerd/);
  expect(typed.last()).toMatch(/Keys\s+Default keys · Run runs the line/);
  expect(typed.last()).toMatch(/History\s+On/);
  expect(typed.last()).toMatch(/Updates\s+Notify/);
  expect(typed.last()).not.toContain("IDE-style");
  expect(typed.last()).not.toContain("List style");
  expect(typed.last()).not.toContain("› ls");
  expect(existsSync(join(work, "config"))).toBe(false);
});

test("with Symbols icons, the first run and every settings section use only characters every default macOS and Linux monospace font has", async () => {
  const everyFont = new Set([..."‹›«»•×·…◊─│"]);
  const none = { ...deps(), nerdFont: () => false };
  const shown: string[] = [];
  writeFileSync(join(work, "config"), "icons = unicode\n");
  const first = keys("cancel");
  await setup([], none, first.io);
  shown.push(first.screen());
  writeFileSync(join(work, ".zshrc"), 'eval "$(figxit init zsh)"\n');
  for (let section = 0; section < 8; section++) {
    const typed = keys(...Array(section).fill("down"), "enter", "enter", "cancel", "cancel", "cancel");
    await setup([], none, typed.io);
    shown.push(typed.screen());
  }
  const outside = [...new Set([...shown.join("").replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b[78]/g, "")])].filter((char) => char.charCodeAt(0) > 0x7e && !everyFont.has(char));
  expect(outside).toEqual([]);
});

test("the Look preview shows the list's footer only with Footer on, and the grayed rest of the name only with Ghost text on", async () => {
  writeFileSync(join(work, ".zshrc"), 'eval "$(figxit init zsh)"\n');
  const on = keys("down", "enter");
  await setup([], deps(), on.io);
  expect(on.last()).toContain("› lsof");
  expect(on.last()).toMatch(/esc close\s+2\/4/);
  writeFileSync(join(work, "config"), "hints = off\npreview = off\n");
  const off = keys("down", "enter");
  await setup([], deps(), off.io);
  expect(off.last()).not.toContain("esc close");
  expect(off.last()).toMatch(/│ › ls +│/);
  expect(off.last()).toContain(" Preview ");
});

test("Look opens its settings with a preview of the list, and Esc goes back to the sections", async () => {
  writeFileSync(join(work, ".zshrc"), 'eval "$(figxit init zsh)"\n');
  const typed = keys("down", "enter");
  await setup([], deps(), typed.io);
  expect(typed.last()).toContain("Settings › Look");
  expect(typed.last()).toMatch(/› List style\s+‹ Inline ›/);
  expect(typed.last()).toContain("› ls");
  expect(typed.last()).toContain("lsof");
  expect(typed.last()).not.toContain("1/4");
  const back = keys("down", "enter", "cancel");
  await setup([], deps(), back.io);
  expect(back.last()).toMatch(/› Look\s+Inline/);
});

test("space adds and removes a shell's line at once", async () => {
  writeFileSync(join(work, ".zshrc"), 'alias g=git\neval "$(figxit init zsh)"\n');
  expect(await setup([], deps(), keys("enter", "down", "space", "cancel", "cancel").io)).toBe(0);
  expect(readFileSync(join(work, ".bashrc"), "utf8")).toMatch(/^eval "\$\(\/\S+\/figxit init bash\)"\n$/);
  const typed = keys("enter", "space");
  expect(await setup([], deps(), typed.io)).toBe(0);
  expect(readFileSync(join(work, ".zshrc"), "utf8")).toBe("alias g=git\n");
  expect(typed.last()).toMatch(/· zsh .*Not set up/);
});

test("left and right change a value and save it as it changes, skipping Omarchy when it is not installed", async () => {
  writeFileSync(join(work, ".zshrc"), 'eval "$(figxit init zsh)"\n');
  const typed = keys("down", "enter", "down", "right", "right", "down", "right", "down", "right", "cancel");
  expect(await setup([], deps(), typed.io)).toBe(0);
  expect(readFileSync(join(work, "config"), "utf8")).toBe("theme = terminal\nlook = card\nicons = unicode\n");
  expect(typed.screen()).toContain("‹ en3sis ›");
  expect(typed.screen()).not.toContain("‹ Omarchy ›");
  expect(typed.last()).toMatch(/Look\s+Inline · Card · terminal · Symbols/);
});

test("the theme recolors the setup screen as it changes", async () => {
  writeFileSync(join(work, ".zshrc"), 'eval "$(figxit init zsh)"\n');
  const typed = keys("down", "enter", "down", "right", "right");
  const term = [process.env.TERM, process.env.COLORTERM];
  Object.assign(process.env, { TERM: "xterm-256color", COLORTERM: "truecolor" });
  try {
    await setup([], deps(), typed.io);
  } finally {
    for (const [at, name] of ["TERM", "COLORTERM"].entries()) {
      if (term[at] === undefined) delete process.env[name];
      else process.env[name] = term[at];
    }
  }
  const frames = typed.screen().split("\x1b[H");
  const terminal = frames.at(-1)!;
  const brand = frames.find((frame) => frame.includes("‹ en3sis ›"))!;
  expect(brand).toContain("48;2;");
  expect(terminal).toContain("‹ Terminal ›");
  expect(terminal).not.toContain("48;2;");
});

test("Keys lists the keys of each list action, adds a key no other action uses, and removes one while another is left", async () => {
  writeFileSync(join(work, ".zshrc"), 'eval "$(figxit init zsh)"\n');
  const next = ["down", "down", "enter", "enter"];
  const added = keys(...next, "down", "enter", ...Array(10).fill("right"), "enter");
  expect(await setup([], deps(), added.io)).toBe(0);
  expect(readFileSync(join(work, "config"), "utf8")).toBe("keys-next = down,ctrl-j\n");
  expect(added.last()).toContain("Settings › Keys › Next");
  expect(added.last()).toMatch(/Down\s+Ctrl-J\s+› \+ Add a key/);
  await setup([], deps(), keys(...next, "delete", "delete", "cancel", "cancel").io);
  expect(readFileSync(join(work, "config"), "utf8")).toBe("keys-next = ctrl-j\n");
  const listed = keys("down", "down", "enter");
  await setup([], deps(), listed.io);
  expect(listed.last()).toMatch(/Next\s+Ctrl-J\s+Moves to the next row/);
  expect(listed.last()).toMatch(/Close\s+Esc\s+Closes the list/);
});

test("putting a list key back to its default wins over the system config", async () => {
  writeFileSync(join(work, ".zshrc"), 'eval "$(figxit init zsh)"\n');
  writeFileSync(join(work, "system"), "keys-next = tab\n");
  writeFileSync(join(work, "config"), "keys-next = down,ctrl-j\n");
  await setup([], deps(), keys("down", "down", "enter", "enter", "down", "delete", "cancel", "cancel").io);
  expect(readFileSync(join(work, "config"), "utf8")).toBe("keys-next = down\n");
});

test("Never record opens a list of patterns that says what each one skips, to add, edit and remove", async () => {
  writeFileSync(join(work, ".zshrc"), 'eval "$(figxit init zsh)"\n');
  const history = ["down", "down", "down", "enter", "down", "enter"];
  const typed = keys(...history, "enter", ..."vault", "space", "*", "enter", "enter", ..."op", "enter");
  expect(await setup([], deps(), typed.io)).toBe(0);
  expect(readFileSync(join(work, "config"), "utf8")).toBe("history-ignore = vault *, op\n");
  expect(typed.last()).toContain("Settings › History › Never record");
  expect(typed.last()).toContain('Skips lines starting "vault "');
  expect(typed.last()).toContain('Skips lines with "op"');
  expect(typed.last()).toContain("+ Add a pattern");
  const edited = keys(...history, "down", "enter", "backspace", "backspace", ..."1password", "enter", "up", "delete", "cancel");
  expect(await setup([], deps(), edited.io)).toBe(0);
  expect(readFileSync(join(work, "config"), "utf8")).toBe("history-ignore = 1password\n");
  expect(edited.last()).toMatch(/Never record\s+1 pattern\s+1password/);
  expect(await setup([], deps(), keys(...history, "enter", ..."x", "cancel", "cancel", "cancel").io)).toBe(0);
  expect(readFileSync(join(work, "config"), "utf8")).toBe("history-ignore = 1password\n");
});

test("Files lists the commands that put files or folders first, and takes only command names", async () => {
  writeFileSync(join(work, ".zshrc"), 'eval "$(figxit init zsh)"\n');
  const files = ["down", "down", "down", "down", "enter", "enter"];
  const typed = keys(...files, "enter", ..."exa", "space", ";", "enter", "cancel", "down", "enter", "enter", ..."vim", "enter", "cancel", "cancel");
  expect(await setup([], deps(), typed.io)).toBe(0);
  expect(readFileSync(join(work, "config"), "utf8")).toBe("files-first = exa\nfolders-first = vim\n");
  const plain = typed.screen().replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
  expect(plain).toContain("Settings › Files › Files first");
  expect(plain).toContain("exa lists files first");
  expect(typed.last()).toMatch(/Files\s+exa files first · vim folders first/);
});

test("arrows change a value and Enter keeps it and goes back to the sections", async () => {
  writeFileSync(join(work, ".zshrc"), 'eval "$(figxit init zsh)"\n');
  const typed = keys("down", "enter", "down", "right", "enter");
  expect(await setup([], deps(), typed.io)).toBe(0);
  expect(readFileSync(join(work, "config"), "utf8")).toBe("theme = en3sis\n");
  expect(typed.last()).toMatch(/› Look\s+Inline · Plain · en3sis/);
});

test("Height goes from a fixed number back to Auto", async () => {
  writeFileSync(join(work, ".zshrc"), 'eval "$(figxit init zsh)"\n');
  writeFileSync(join(work, "config"), "rows = 30\n");
  expect(await setup([], deps(), keys("down", "enter", "down", "down", "down", "down", "down", "down", "right").io)).toBe(0);
  expect(readFileSync(join(work, "config"), "utf8")).toBe("rows = auto\n");
});

test("with IDE-style, a helper that does not start shows as a thing to fix on its section", async () => {
  writeFileSync(join(work, ".zshrc"), 'eval "$(figxit init zsh)"\n');
  writeFileSync(join(work, "config"), "ui = popup\n");
  const failing = { ...deps(), prepare: async () => "the IDE-style helper is not installed. Run figxit update", accessAllowed: async () => true };
  const typed = keys("up", "enter");
  await setup([], failing, typed.io);
  expect(typed.screen().replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")).toMatch(/IDE-style\s+! App not running/);
  expect(typed.screen()).toContain("1 thing to fix");
  expect(typed.last()).toContain("Settings › IDE-style");
  expect(typed.last()).toContain("Editor terminals");
});

test("turning on Zed terminals in the settings tells the helper once the screen closes", async () => {
  writeFileSync(join(work, ".zshrc"), 'eval "$(figxit init zsh)"\n');
  writeFileSync(join(work, "config"), "ui = ide\n");
  let applied = 0;
  const found = { ...deps(), accessAllowed: async () => true, applyInput: async () => (applied++, 0) };
  const typed = keys("up", "enter", "up", "right", "cancel", "cancel");
  expect(await setup([], found, typed.io)).toBe(0);
  expect(readFileSync(join(work, "config"), "utf8")).toBe("ui = ide\nzed-terminals = on\n");
  expect(applied).toBe(1);
  await setup([], found, keys("up", "enter", "cancel", "cancel").io);
  expect(applied).toBe(1);
});

test("--icons applies at once without the settings screen", async () => {
  expect(await setup(["--icons", "ascii"], deps())).toBe(0);
  expect(readFileSync(join(work, "config"), "utf8")).toBe("ui = inline\nicons = ascii\n");
  expect(await setup(["--icons", "auto", "--yes"], deps())).toBe(2);
});

test("choosing Nerd icons with no Nerd Font found says how to get the font", async () => {
  const none = { ...deps(), nerdFont: () => false };
  const logs: string[] = [];
  const spy = spyOn(console, "log").mockImplementation((line: string) => void logs.push(line));
  try {
    expect(await setup(["--icons", "nerd", "--yes"], none)).toBe(0);
  } finally {
    spy.mockRestore();
  }
  expect(logs.join("\n")).toContain("No Nerd Font found");
});

test.skipIf(process.platform !== "darwin")("picking Nerd icons in settings with no Nerd Font found offers to install the Symbols Nerd Font, and installs it only on yes", async () => {
  writeFileSync(join(work, ".zshrc"), 'eval "$(figxit init zsh)"\n');
  const installed: string[] = [];
  const run = async (answer: boolean) => {
    writeFileSync(join(work, "config"), "");
    const none = { ...deps(), nerdFont: () => false, which: () => "/opt/homebrew/bin/brew", ask: async () => answer, install: async (command: string) => (installed.push(command), true) };
    const spy = spyOn(console, "log").mockImplementation(() => {});
    try {
      expect(await setup([], none, keys("down", "enter", "down", "down", "down", "left", "cancel", "cancel").io)).toBe(0);
    } finally {
      spy.mockRestore();
    }
  };
  await run(false);
  expect(installed).toEqual([]);
  await run(true);
  expect(installed).toEqual(["brew install --cask font-symbols-only-nerd-font"]);
  expect(readFileSync(join(work, "config"), "utf8")).toBe("icons = nerd\n");
});

test("--yes refuses a login shell that is too old and writes nothing", async () => {
  const old = { ...deps(), loginShell: () => "bash", findShell: () => ({ path: "/bin/bash", version: "3.2", old: true }) };
  expect(await setup(["--yes"], old)).toBe(1);
  expect(readdirSync(work)).toEqual([]);
});

test("when the init command fails, setup refuses and writes nothing", async () => {
  const failing = { ...deps(), initFails: () => "the shell files were not found" };
  expect(await setup(["--shell", "zsh", "--yes"], failing)).toBe(1);
  expect(readdirSync(work)).toEqual([]);
});

test("IDE-style names what it needs only where it needs it, and its steps show in the review", () => {
  expect(popupNote("darwin", {})).toBe("Needs Accessibility");
  expect(popupNote("linux", { XDG_CURRENT_DESKTOP: "KDE" })).toBe("");
  expect(popupNote("linux", { XDG_CURRENT_DESKTOP: "ubuntu:GNOME" })).toBe("");
  expect(popupNote("linux", { XDG_CURRENT_DESKTOP: "Hyprland" })).toBe("");
  expect(popupNote("linux", { HYPRLAND_INSTANCE_SIGNATURE: "abc" })).toBe("");
  expect(popupNote("linux", { XDG_CURRENT_DESKTOP: "XFCE" })).toBe("Needs KDE Plasma, GNOME or Hyprland");
  expect(popupNote("linux", {})).toBe("Needs KDE Plasma, GNOME or Hyprland");
  const steps = (ui: string, platform: NodeJS.Platform) => plan([], ui, ["figxit"], platform).flatMap((change) => (change.step ? [change.step] : []));
  expect(steps("ide", "darwin")).toEqual(["helper", "access"]);
  expect(steps("ide", "linux")).toEqual(["helper"]);
  expect(steps("inline", "darwin")).toEqual([]);
});

test.skipIf(process.platform === "darwin")("on Linux without the helper, choosing IDE-style names the missing packages at once", () => {
  const work = temp(mkdtempSync(join(tmpdir(), "figxit-setup-")));
  const root = join(work, "figxit");
  mkdirSync(join(root, "share"), { recursive: true });
  const note = "IDE-style needs packages this system does not have. Run sudo apt install cmake, then run helper-linux/install.sh again.";
  writeFileSync(join(root, "share/helper-missing"), `${note}\n`);
  const started = Date.now();
  const result = run(work, ["--shell", "zsh", "--ui", "ide", "--yes"], true, { FIGXIT_ROOT: root });
  expect(Date.now() - started).toBeLessThan(3000);
  expect(result.err).toBe(`figxit setup: ${note}\n`);
});

test("settings open with the Figxit badge, end with the keys, and a long status drops its last parts to fit", async () => {
  writeFileSync(join(work, ".zshrc"), 'eval "$(figxit init zsh)"\n');
  const typed = keysAt(48, "cancel");
  expect(await setup([], { ...deps(), status: async () => "• engine running · 2 shells · v2.0.0" }, typed.io)).toBe(0);
  await Bun.sleep(5);
  const lines = typed.last().split("\n").map((line) => line.trimEnd());
  expect(lines[0]).toMatch(/^ ❯≡ FIGXIT   Settings +• engine running$/);
  expect(lines.at(-1)!.trim()).toBe("\u{f0e79} move   \u{f0311} open   esc done");
});
