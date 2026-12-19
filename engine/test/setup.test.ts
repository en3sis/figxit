import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { body, windowed } from "../src/inline";
import { look } from "../src/render";
import { figxitCommand, parseKeys, plan, popupNote, preview, reviewLines, SAMPLE, unresolved, setup, type Deps } from "../src/setup";
import { pinnedEnv } from "./env";
import { temp } from "./temp";

const cli = join(import.meta.dir, "../src/main.ts");
const fish = Bun.which("fish");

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
  expect(result.out).toContain("✓ then   start the IDE-style helper");
  if (process.platform === "darwin") {
    expect(result.out).toContain("✓ then   ask for Accessibility access");
    expect(told.split("\n")[0]).toBe('{"cmd":"access"}');
  } else expect(told).not.toContain("access");
  expect(result.err).toBe("");
  expect(result.code).toBe(0);
  expect(result.out).toContain("✓ Done. Open a new terminal, or run exec zsh");
  expect(readFileSync(join(work, ".zshrc"), "utf8")).toBe('alias g=git\neval "$(figxit init zsh)"\n');
  expect(readFileSync(join(work, "figxit-config"), "utf8")).toBe("ui = popup\n");
  if (fish) expect(readFileSync(join(work, "config/fish/conf.d/figxit.fish"), "utf8")).toBe("status is-interactive; and figxit init fish | source\n");
});

test("a second run keeps the lines that are already there", () => {
  const work = temp(mkdtempSync(join(tmpdir(), "figxit-setup-")));
  run(work, ["--shell", "zsh", "--yes"]);
  const again = run(work, ["--shell", "zsh", "--yes"]);
  expect(again.code).toBe(0);
  expect(again.out).toContain("keep   ~/.zshrc");
  expect(readFileSync(join(work, ".zshrc"), "utf8")).toBe('eval "$(figxit init zsh)"\n');
  expect(readFileSync(join(work, "figxit-config"), "utf8")).toBe("ui = inline\nlayout = panel\n");
});

test("--layout picks the look with --yes, and a bad value writes nothing", () => {
  const work = temp(mkdtempSync(join(tmpdir(), "figxit-setup-")));
  expect(run(work, ["--layout", "fzf", "--yes"]).err).toContain("--layout takes panel or gutter");
  expect(readdirSync(work)).toEqual([]);
  expect(run(work, ["--shell", "zsh", "--layout", "gutter", "--yes"]).code).toBe(0);
  expect(readFileSync(join(work, "figxit-config"), "utf8")).toBe("ui = inline\nlayout = gutter\n");
  expect(run(work, ["--shell", "zsh", "--yes"]).out).toMatch(/keep +\S+ +layout = gutter/);
  expect(readFileSync(join(work, "figxit-config"), "utf8")).toBe("ui = inline\nlayout = gutter\n");
});

test("a line that points to a missing figxit is replaced in place", () => {
  const work = temp(mkdtempSync(join(tmpdir(), "figxit-setup-")));
  writeFileSync(join(work, ".zshrc"), `alias g=git\neval "$('/gone/Figxit.app/Contents/MacOS/figxit-engine' init zsh)"\nalias h=history\n`);
  const result = run(work, ["--shell", "zsh", "--yes"]);
  expect(result.code).toBe(0);
  expect(result.out).toContain("fix in ~/.zshrc");
  expect(readFileSync(join(work, ".zshrc"), "utf8")).toBe('alias g=git\neval "$(figxit init zsh)"\nalias h=history\n');
});

test("with no figxit on PATH, setup writes the absolute command it runs from, and keeps it on a second run", () => {
  const work = temp(mkdtempSync(join(tmpdir(), "figxit-setup-")));
  const app = temp(mkdtempSync(join(tmpdir(), "figxit-app-")));
  mkdirSync(join(app, "Figxit.app/Contents/Resources/shell/zsh"), { recursive: true });
  writeFileSync(join(app, "Figxit.app/Contents/Resources/shell/zsh/figxit.zsh"), "");
  const withApp = { FIGXIT_APP: join(app, "Figxit.app") };
  const result = run(work, ["--shell", "zsh", "--yes"], false, withApp);
  expect(result.err).toBe("");
  expect(result.code).toBe(0);
  const line = `eval "$(${process.execPath} ${cli} init zsh)"\n`;
  expect(readFileSync(join(work, ".zshrc"), "utf8")).toBe(line);
  expect(run(work, ["--shell", "zsh", "--yes"], false, withApp).out).toContain("keep   ~/.zshrc");
  expect(readFileSync(join(work, ".zshrc"), "utf8")).toBe(line);
});

test("the command for the init line is figxit only when it is on PATH", () => {
  expect(figxitCommand("/usr/local/bin/figxit", "/src/engine/src/main.ts", "/opt/bun")).toEqual(["figxit"]);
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
  expect(plain.err).toContain("pass --yes");
  const unknown = run(work, ["--shell", "zsh,tcsh", "--yes"]);
  expect(unknown.code).toBe(1);
  expect(unknown.err).toBe("figxit setup: tcsh is not supported, use zsh, bash, fish\n");
  expect(run(work, ["--ui", "floating", "--yes"]).code).toBe(1);
  expect(readdirSync(work)).toEqual([]);
});

test("keys arrive split into moves, toggles and choices", () => {
  expect(parseKeys("\x1b[A\x1bOB \r\x1b\x03j")).toEqual(["up", "down", "space", "enter", "cancel", "interrupt", "down"]);
});

let work = "";
let saved: string | undefined;

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "figxit-setup-"));
  saved = process.env.FIGXIT_CONFIG;
  process.env.FIGXIT_CONFIG = join(work, "config");
});

afterEach(() => {
  if (saved === undefined) delete process.env.FIGXIT_CONFIG;
  else process.env.FIGXIT_CONFIG = saved;
  temp(work);
});

function deps(): Deps & { doctors: number; prepared: string[] } {
  const found = {
    names: ["zsh", "bash", "fish"],
    findShell: (name: string) => (name === "fish" ? null : { path: `/bin/${name}`, version: "5.9", old: false }),
    setupFile: (name: string) => join(work, `.${name}rc`),
    setupIn: () => null,
    loginShell: () => "zsh",
    executable: () => true,
    which: () => "/usr/local/bin/figxit",
    initFails: () => null,
    prepared: [] as string[],
    prepare: async (step: string) => (found.prepared.push(step), null),
    doctors: 0,
    doctor: async () => (found.doctors++, 0),
  };
  return found;
}

function keys(...list: string[]) {
  let screen = "";
  async function* next() {
    yield* list;
  }
  return { io: { keys: next(), write: (text: string) => void (screen += text), width: () => 200 }, screen: () => screen };
}

test("inline has four steps with the look, the review shows it, and Cancel writes nothing", async () => {
  const shells = deps();
  const typed = keys("enter", "enter", "down", "enter", "down", "enter");
  expect(await setup([], shells, typed.io)).toBe(1);
  expect(typed.screen()).toContain("step 3 of 4");
  expect(typed.screen()).toContain("How should the list look?");
  expect(typed.screen()).toContain("step 4 of 4");
  expect(typed.screen()).toContain("layout = gutter");
  expect(typed.screen()).toContain('add to ');
  expect(typed.screen()).toContain('eval "$(figxit init zsh)"');
  expect(typed.screen()).toContain("ui = inline");
  expect(typed.screen()).toContain("Inline: under the prompt, works everywhere (SSH, tmux)");
  expect(typed.screen()).toContain("IDE-style: floating autocomplete at the cursor");
  expect(typed.screen()).not.toContain("figxit-popup");
  expect(typed.screen()).not.toContain("start the IDE-style helper");
  expect(shells.doctors).toBe(0);
  expect(existsSync(join(work, ".zshrc"))).toBe(false);
  expect(existsSync(join(work, "config"))).toBe(false);
});

test("Esc and Ctrl-C leave without writing", async () => {
  expect(await setup([], deps(), keys("cancel").io)).toBe(1);
  expect(await setup([], deps(), keys("enter", "interrupt").io)).toBe(130);
  expect(readdirSync(work)).toEqual([]);
});

test("space adds bash, down picks the popup, and Apply writes both shells and runs the doctor", async () => {
  const shells = deps();
  expect(await setup([], shells, keys("down", "space", "enter", "down", "enter", "enter").io)).toBe(0);
  expect(readFileSync(join(work, ".zshrc"), "utf8")).toBe('eval "$(figxit init zsh)"\n');
  expect(readFileSync(join(work, ".bashrc"), "utf8")).toBe('eval "$(figxit init bash)"\n');
  expect(readFileSync(join(work, "config"), "utf8")).toBe("ui = popup\n");
  expect(shells.prepared).toEqual(process.platform === "darwin" ? ["helper", "access"] : ["helper"]);
  expect(shells.doctors).toBe(1);
});

test("IDE-style skips the look step", async () => {
  const typed = keys("enter", "down", "enter", "down", "enter");
  expect(await setup([], deps(), typed.io)).toBe(1);
  expect(typed.screen()).toContain("step 3 of 3");
  expect(typed.screen()).not.toContain("How should the list look?");
  expect(typed.screen()).not.toContain("layout = ");
});

test("the look step draws a preview through the list renderer, and redraws it when the selection moves", async () => {
  const env = { TERM: "xterm-256color", COLORTERM: "", COLORFGBG: "" };
  for (const layout of ["panel", "gutter"] as const) {
    const shape = { ...look(60, 40, env.TERM, "", "", layout), hints: true, rows: 6 };
    const view = windowed(SAMPLE, 0, 0, 6);
    expect(preview(layout, 60, env)).toEqual(["~/project > make", ...body(view.lines, view.selected, { index: 0, total: 3 }, shape)]);
  }
  const strip = (text: string) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
  const panel = preview("panel", 60, env).map(strip);
  expect(panel.slice(0, 6)).toEqual(["~/project > make", "    Develop", expect.stringMatching(/^  ▶ dev +Start the dev server/), expect.stringMatching(/^  ✓ test/), "    Deploy", expect.stringMatching(/^  ➤ release/)]);
  expect(preview("gutter", 90, env).map(strip).at(-1)).toBe("  figxit 1/3 ── ↑↓ move · tab insert · enter run · esc close");
  const typed = keys("enter", "enter", "down", "cancel");
  await setup([], deps(), typed.io);
  const [before, after] = typed.screen().split("How should the list look?").slice(1).map(strip);
  expect(before).toContain("Develop");
  expect(before).not.toContain("▌");
  expect(after).toContain("▌ ▶ dev");
  expect(after).not.toContain("▌ ✓ test");
  expect(after).toContain("figxit 1/3 ─");
});

test("--yes refuses a login shell that is too old and writes nothing", async () => {
  const old = { ...deps(), loginShell: () => "bash", findShell: () => ({ path: "/bin/bash", version: "3.2", old: true }) };
  expect(await setup(["--yes"], old)).toBe(1);
  expect(readdirSync(work)).toEqual([]);
});

test("when the init command fails, setup refuses and writes nothing", async () => {
  const failing = { ...deps(), initFails: () => "Figxit.app with its shell files was not found" };
  expect(await setup(["--shell", "zsh", "--yes"], failing)).toBe(1);
  expect(readdirSync(work)).toEqual([]);
});

test("IDE-style names what it needs only where it needs it, and its steps show in the review", () => {
  expect(popupNote("darwin", {})).toBe("asks for Accessibility access on macOS");
  expect(popupNote("linux", { XDG_CURRENT_DESKTOP: "KDE" })).toBe("");
  expect(popupNote("linux", { XDG_CURRENT_DESKTOP: "ubuntu:GNOME" })).toBe("");
  expect(popupNote("linux", { XDG_CURRENT_DESKTOP: "Hyprland" })).toBe("");
  expect(popupNote("linux", { HYPRLAND_INSTANCE_SIGNATURE: "abc" })).toBe("");
  expect(popupNote("linux", { XDG_CURRENT_DESKTOP: "XFCE" })).toBe("needs KDE Plasma, GNOME or Hyprland");
  expect(popupNote("linux", {})).toBe("needs KDE Plasma, GNOME or Hyprland");
  const steps = (platform: NodeJS.Platform) => reviewLines(plan([], "popup", ["figxit"], platform)).filter((line) => line.startsWith("then"));
  expect(steps("darwin")).toEqual(["then   start the IDE-style helper", "then   ask for Accessibility access"]);
  expect(steps("linux")).toEqual(["then   start the IDE-style helper"]);
  expect(reviewLines(plan([], "inline", ["figxit"], "darwin")).some((line) => line.startsWith("then"))).toBe(false);
});
