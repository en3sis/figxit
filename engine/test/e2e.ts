import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pinnedEnv } from "./env";
import { writeSpecs } from "./specs";
import { until } from "./wait";

const root = join(import.meta.dir, "../..");
const work = mkdtempSync("/tmp/fx-");
const engineSock = join(work, "e.sock");
const helperSock = join(work, "h.sock");
const tmuxName = `figxit-e2e-${process.pid}`;
const project = join(work, "proj");
const messages: any[] = [];
const failures: string[] = [];

await Bun.$`mkdir -p ${project}`;
writeSpecs(join(work, "user-specs"));
writeFileSync(join(project, "Makefile"), "admin-url:\nbuild:\ndeploy:\ndev: ## Start the stack\n");
Bun.spawnSync(["sh", "-c", "git init -q -b main && git -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -q --allow-empty -m init && git branch feature-x"], { cwd: project, env: pinnedEnv(work) });
writeFileSync(join(project, "a.txt"), "");
writeFileSync(join(project, "b.txt"), "");
for (const folder of ["日本docs", "🎉party"]) mkdirSync(join(project, folder));
const real = process.env.FIGXIT_E2E_REAL === "1";
const plain = process.env.FIGXIT_E2E_PLAIN === "1";
const name = process.env.FIGXIT_E2E_SHELL ?? "zsh";
const engine = process.env.FIGXIT_E2E_ENGINE ?? `${process.execPath} run ${root}/engine/src/main.ts`;
const bash = existsSync("/opt/homebrew/bin/bash") ? "/opt/homebrew/bin/bash" : "bash";
const launch: Record<string, string[]> = {
  zsh: ["zsh", "-i"],
  bash: [bash, "--noprofile", "--rcfile", join(work, ".bashrc"), "-i"],
  fish: ["fish", "-i"],
};
if (!launch[name]) throw new Error(`unknown shell ${name}`);
const shell = plain ? ["env", "-u", "TMUX", "-u", "TMUX_PANE", ...launch[name]] : launch[name];
const rc = real ? `source $HOME/.zshrc\nunset FIGXIT_ROOT\nHISTFILE=${work}/history` : `PS1='> '`;
writeFileSync(join(work, ".zshrc"), `${rc}\nalias m=make\nsource ${root}/shell/zsh/figxit.zsh\n`);
writeFileSync(join(work, "menu.zsh"), "zmodload zsh/complist\nautoload -Uz compinit && compinit -D -u\nzstyle ':completion:*' menu select\n");
mkdirSync(join(work, "config/fish"), { recursive: true });
writeFileSync(
  join(work, "config/fish/config.fish"),
  `set -g fish_greeting\nset -g fish_autosuggestion_enabled 0\nfunction fish_prompt; echo -n '> '; end\nabbr -a -- m make\nsource ${root}/shell/fish/figxit.fish\n`,
);
writeFileSync(join(work, ".bashrc"), `HISTFILE=${work}/history\nPS1='> '\nalias m=make\nsource ${root}/shell/bash/figxit.bash\n`);

let pending = "";
const helperClients = new Set<any>();
const fakeHelper = Bun.listen({
  unix: helperSock,
  socket: {
    open(socket) {
      helperClients.add(socket);
    },
    close(socket) {
      helperClients.delete(socket);
    },
    data(socket, chunk) {
      pending += chunk.toString();
      let newline: number;
      while ((newline = pending.indexOf("\n")) >= 0) {
        const message = JSON.parse(pending.slice(0, newline));
        messages.push({ ...message, at: performance.now() });
        pending = pending.slice(newline + 1);
        if (message.cmd === "show") socket.write(`${JSON.stringify({ event: "shown", id: message.id })}\n`);
        socket.write('{"ok":true}\n');
      }
    },
  },
});

const env: Record<string, string | undefined> = {
  ...pinnedEnv(work),
  ...(real ? { HOME: process.env.HOME } : {}),
  TMUX_TMPDIR: work,
  FIGXIT_AUTOSTART: "1",
  FIGXIT_SOCK: engineSock,
  FIGXIT_HELPER_SOCK: helperSock,
  FIGXIT_ENGINE: `${engine} daemon ${work}`,
  FIGXIT_BRIDGE: `${engine} bridge ${work}`,
};
delete env.TMUX;
delete env.TMUX_PANE;

const tmux = (...args: string[]) =>
  Bun.spawnSync(["tmux", "-L", tmuxName, "-f", "/dev/null", ...args], { env, stdout: "pipe", stderr: "pipe" });
const send = (...args: string[]) => tmux("send-keys", "-t", "main", ...args);
let typed = 0;
const keys = async (...args: string[]) => {
  typed = messages.length;
  send(...args);
  await Bun.sleep(400);
};
const screen = () => tmux("capture-pane", "-p", "-t", "main").stdout.toString().trimEnd();
const lastLine = () => screen().split("\n").at(-1) ?? "";
const drawn = async (ok: () => boolean) => {
  let last = screen();
  for (let since = performance.now(); !ok() && performance.now() - since < 30000; ) {
    await Bun.sleep(50);
    const now = screen();
    if (now !== last) [last, since] = [now, performance.now()];
  }
};
const listed = (word: string) => until(() => messages.length > typed && messages.at(-1).cmd === "show" && messages.at(-1).caret === Bun.stringWidth(word));
const lastShow = () => messages.reduce((shown, m) => (m.cmd === "show" ? m : m.cmd === "select" && shown ? { ...shown, selected: m.selected } : shown), undefined);
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : " -> " + JSON.stringify(detail)}`);
  if (!ok) failures.push(name);
};

console.log(`${name}, ${plain ? "no tmux geometry" : "tmux"}`);
let client: ReturnType<typeof Bun.spawn> | undefined;
try {
  tmux("new-session", "-d", "-s", "main", "-x", "120", "-y", "30", "-c", project, ...shell);
  client = Bun.spawn(["tmux", "-L", tmuxName, "-f", "/dev/null", "attach-session", "-t", "main"], {
    env: { ...env, TERM: "xterm-256color" },
    terminal: { cols: 120, rows: 31, data() {} },
  });
  await Bun.sleep(real ? 4000 : 1500);
  const connected = async () => (await Bun.file(join(work, "shells")).text().catch(() => "")).trim() === "1";
  for (let tries = 0; tries < 20 && !(await connected()); tries++) {
    await keys("", "Enter");
    await Bun.sleep(600);
  }
  await keys("C-l");
  await keys("", "Enter");
  await keys("", "Enter");
  await Bun.sleep(500);

  await keys("make ");
  await listed("");
  let show = lastShow();
  check("popup opens after 'make '", !!show, messages);
  check("the engine counts the connected shell", await connected());
  check("lists the Makefile targets", show?.items.map((i: any) => i.label).sort().join() === "admin-url,build,deploy,dev", show?.items);
  check("carries the help text", show?.items.find((i: any) => i.label === "dev")?.detail === "Start the stack", show?.items);
  const anchorCol = show?.grid.col;
  check("anchors at the token start", real || anchorCol === 7, show?.grid);
  check("no row is highlighted before a letter or an arrow key", show?.selected === -1, show);

  await keys("de");
  await listed("de");
  show = lastShow();
  const filtered: string[] = show?.items.map((i: any) => i.label) ?? [];
  check("typing filters the list", filtered.slice().sort().join() === "deploy,dev", show?.items);
  check("the anchor column does not move", show?.grid.col === anchorCol, show?.grid);
  if (!plain) check("tmux gives the pane position", show?.grid.pane !== true && (real || (show?.grid.row === 2 && show?.grid.col === 7)), show?.grid);
  if (!plain) check("tmux gives the client size, with the status line", show?.grid.cols === 120 && show?.grid.rows === 31, show?.grid);
  if (plain) {
    check("the shell reports the cursor cell", show?.grid.pane === true && (real || show?.grid.row === 2) && show?.grid.cols === 120 && show?.grid.rows === 30, show?.grid);
    await keys("C-u");
    send("make dev extra words typed in one burst");
    check("a burst of keys arrives complete and in order", await until(() => /^\S+ make dev extra words typed in one burst( |$)/.test(lastLine())), screen());
    await keys("C-u");
    await keys("make de");
    await listed("de");
  }

  await keys("Down");
  check("Down moves the selection", await until(() => lastShow()?.selected === 1), lastShow());

  await keys("Tab");
  await keys("X");
  check("Tab inserts the selection and a space", await until(() => screen().includes(`make ${filtered[1]} X`)), screen());

  await keys("C-u");
  await keys("make dep");
  await listed("dep");
  send("Enter");
  await until(() => /for [`']deploy'/.test(screen()) && lastLine() === ">");
  check("Enter inserts the highlighted target and runs the line", /for [`']deploy'/.test(screen()), screen());
  writeFileSync(join(work, "enter-inserts"), "");
  await keys("make bu");
  await listed("bu");
  await keys("Enter");
  check("with the setting off, Enter inserts the highlighted target and does not run", (await until(() => lastLine().includes("make build"))) && !/for [`']build'/.test(screen()), screen());
  await keys("Enter");
  check("a second Enter runs the line", await until(() => /for [`']build'/.test(screen())), screen());
  rmSync(join(work, "enter-inserts"));

  await keys("make build");
  check("a complete target with nothing else to list closes the list", await until(() => messages.at(-1)?.cmd === "hide"), messages.slice(-3));
  await keys("C-u");

  await keys("make build ");
  check("no second list after a target", await until(() => messages.at(-1)?.cmd === "hide"), messages.slice(-3));
  await keys("C-u");

  await keys("echo 🎉 && make dep");
  await listed("dep");
  show = lastShow();
  check("after an emoji, the popup lists the target", show?.items[0]?.label === "deploy" && messages.at(-1)?.cmd === "show", messages.slice(-2));
  check("after an emoji, the popup anchors at the word start", real || show?.grid.col === 18, show?.grid);
  await keys("Tab");
  await keys("X");
  check("after an emoji, Tab replaces only the word", await until(() => screen().includes("echo 🎉 && make deploy X")), screen());
  await keys("C-u");

  await keys("echo 🎉 && make dep ");
  check("after an emoji, no list after a finished word", await until(() => messages.at(-1)?.cmd === "hide"), messages.slice(-2));
  await keys("Enter");
  check("after an emoji, Enter runs the line as typed", (await until(() => /target [`']dep'/.test(screen()))) && !screen().includes("ddeploy"), screen());

  for (const [word, folder] of [["日本d", "日本docs/"], ["🎉p", "🎉party/"]] as const) {
    await keys(`cd ${word}`);
    await listed(word);
    show = lastShow();
    check(`the word ${word} lists ${folder}`, show?.items[0]?.label === folder && messages.at(-1)?.cmd === "show", messages.slice(-2));
    check(`the word ${word} anchors the popup at its start`, real || show?.grid.col === 5, show?.grid);
    await keys("Tab");
    await keys("X");
    check(`Tab replaces ${word} with ${folder}`, await until(() => screen().includes(`cd ${folder}X`)), screen());
    await keys("C-u");
  }

  await keys(name === "fish" ? "echo hi" : " echo hi");
  const before = messages.length;
  await keys("Enter");
  check("Enter runs the line", await until(() => screen().includes("\nhi")), screen());
  check("the popup is hidden after the line", await until(() => messages.at(-1)?.cmd === "hide"), messages.slice(before));

  await keys("bun ");
  await Bun.sleep(600);
  await until(() => messages.at(-1)?.cmd === "show" && lastShow().items.some((i: any) => i.label === "add"));
  let names: string[] = lastShow()?.items.map((i: any) => i.label) ?? [];
  check("bun lists spec subcommands", names.includes("add") && names.includes("build"), names);
  check("bun shows no scripts from other projects", !names.some((n) => n === "ios" || n.includes(":")), names);
  check("subcommands carry the icon of their verb", ["add", "remove", "run"].every((name) => lastShow()?.items.find((i: any) => i.label === name)?.icon === { add: "sf:plus.circle.fill", remove: "sf:trash.fill", run: "sf:play.fill" }[name]), lastShow()?.items);
  await keys("C-u");

  await keys("git checkout ");
  await Bun.sleep(900);
  await until(() => messages.at(-1)?.cmd === "show" && lastShow().items.some((i: any) => i.label === "feature-x"));
  names = lastShow()?.items.map((i: any) => i.label) ?? [];
  check("git checkout lists branches", names.includes("feature-x"), names);
  await keys("C-u");

  await keys("docker run --na");
  await listed("--na");
  names = lastShow()?.items.map((i: any) => i.label) ?? [];
  check("docker run lists options", names[0] === "--name", names);
  await keys("Tab");
  await keys("X");
  check("an option is inserted with a space", await until(() => screen().includes("docker run --name X")), screen());
  await keys("C-u");

  await keys("m ");
  await listed("");
  names = lastShow()?.items.map((i: any) => i.label) ?? [];
  check("an alias lists what its command lists", messages.at(-1)?.cmd === "show" && names.slice().sort().join() === "admin-url,build,deploy,dev", names);
  await keys("C-u");

  if (real) {
    await keys(" zzqx ./");
    check("no popup for a path", messages.at(-1)?.cmd === "hide", messages.at(-1));
    await keys("Tab");
    await Bun.sleep(800);
    const menu = screen();
    check("Tab opens the fzf-tab menu when hidden", menu.includes("a.txt") && menu.includes("b.txt") && !/nested|not found|error/i.test(menu), menu);
    await keys("Escape");
    await keys("C-u");
  } else {
    await until(() => messages.at(-1)?.cmd === "hide");
    await keys("Up");
    check("Up falls back to history when hidden", await until(() => /> +echo hi$/.test(screen())), screen());
    await keys("C-u");

    const ran = messages.length;
    await keys("make dev");
    await keys("Enter");
    await until(() => /for [`']dev'/.test(screen()) && lastLine() === ">" && messages.slice(ran).at(-1)?.cmd === "hide");
    const recalled = messages.length;
    await keys("Up");
    check("a line from history opens no popup", (await until(() => /> +make dev$/.test(screen()))) && !messages.slice(recalled).some((m) => m.cmd === "show"), messages.slice(recalled));
    await keys("Up");
    check("a second Up goes further back in history", await until(() => /> +echo hi$/.test(screen())), screen());
    await keys("C-u");
    await keys("make dev");
    check("typing opens the popup again after a recall", await until(() => lastShow()?.items[0]?.label === "dev" && messages.at(-1)?.cmd === "show"), messages.slice(-2));
    await keys("C-u");
  }

  await keys("make ");
  await listed("");
  check("popup is open before the helper hides it", messages.at(-1)?.cmd === "show", messages.at(-1));
  for (const client of helperClients) client.write(`${JSON.stringify({ event: "hidden", id: lastShow()?.id })}\n`);
  await Bun.sleep(300);
  const count = messages.length;
  await keys("Down");
  check("keys leave the popup alone after the helper hid it", messages.length === count, messages.slice(count));
  await keys("C-c");
  await until(() => lastLine() === ">");

  if (!plain) {
    await keys("make ");
    check("popup is open before the window switch", await listed(""), messages.at(-1));
    tmux("new-window", "-t", "main", "-c", project, "sleep", "30");
    await Bun.sleep(800);
    check("a tmux window switch hides the popup", await until(() => messages.at(-1)?.cmd === "hide"), messages.slice(-2));
    tmux("kill-window", "-t", "main");
    await Bun.sleep(300);
    await keys("C-u");
    await until(() => lastLine() === ">");
  }

  await keys("make ");
  check("popup is open before the pane switch", await listed(""), messages.at(-1));
  tmux("split-window", "-t", "main", "-c", project, ...shell);
  await Bun.sleep(real ? 4000 : 1500);
  await keys("zq");
  check("typing in another pane hides the first popup", await until(() => messages.at(-1)?.cmd === "hide"), messages.slice(-3));
  await keys("C-u");

  if (name !== "zsh") {
    Bun.spawnSync(["pkill", "-9", "-f", `bridge ${work}`]);
    await Bun.sleep(300);
    await keys("echo still here");
    await keys("Enter");
    await until(() => /^still here$/m.test(screen()));
    const after = screen();
    check("typing and Enter work after the bridge is killed", /^still here$/m.test(after) && !/pipe|warning|error/i.test(after), after);
    await Bun.sleep(3200);
    await keys("", "Enter");
    await Bun.sleep(1500);
    await keys("make ");
    check("the popup returns when the bridge starts again", await listed(""), messages.slice(-2));
    await keys("C-u");
  }

  const enginePid = Number(Bun.spawnSync(["pgrep", "-f", `daemon ${work}`]).stdout.toString().split("\n")[0]);
  check("finds the engine to stop", enginePid > 0);
  if (enginePid > 0) {
    process.kill(enginePid, "SIGSTOP");
    try {
      send("-l", `: ${"x".repeat(1500)}`);
      await drawn(() => screen().replaceAll("\n", "").endsWith(`: ${"x".repeat(1500)}`));
      for (let i = 1; i <= 12; i++) {
        send("y");
        if (!(await until(() => lastLine().endsWith("x" + "y".repeat(i))))) break;
      }
      check("typing goes on while the engine is stopped", lastLine().endsWith("x" + "y".repeat(12)), screen().split("\n").slice(-2));
      send("C-u");
      await until(() => lastLine() === ">");
      const line = name === "fish" ? "echo stopped-ok" : " echo stopped-ok";
      send(line);
      await until(() => lastLine().endsWith(line));
      send("Enter");
      check("Enter runs a line while the engine is stopped", await until(() => /^stopped-ok$/m.test(screen())), screen());
    } finally {
      process.kill(enginePid, "SIGCONT");
    }
    await Bun.sleep(1000);
    await keys("make ");
    await listed("");
    check("the popup returns once the engine runs again", messages.at(-1)?.cmd === "show" && lastShow()?.items.some((i: any) => i.label === "deploy"), messages.slice(-2));
    await keys("C-u");
  }

  const word: number[] = [];
  const letter: number[] = [];
  const timed = async (key: string, into: number[]) => {
    const from = messages.length;
    const start = performance.now();
    await keys(key);
    const shown = messages.slice(from).find((m) => m.cmd === "show");
    if (shown) into.push(shown.at - start);
  };
  for (let round = 0; round < 7; round++) {
    await keys("make");
    await timed("Space", word);
    await timed("d", letter);
    await keys("C-u");
  }
  const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1]?.toFixed(1);
  console.log(`     key to show, median of 7, includes tmux send-keys: new word ${median(word)} ms, next letter ${median(letter)} ms`);

  await keys("C-u");
  await keys("make ");
  await listed("");
  const likely = lastShow()?.selected ?? -1;
  await keys("Down");
  check("Down moves to the next row", await until(() => lastShow()?.selected === likely + 1), lastShow());
  await keys("Down");
  check("a second Down moves one more row", await until(() => lastShow()?.selected === likely + 2), lastShow());
  await keys("C-u");
  await until(() => lastLine() === ">");
  await keys("make ");
  await listed("");
  const startRow = lastShow()?.items[Math.max(lastShow()?.selected ?? 0, 0)]?.label;
  check("a new line starts again from the row history marks as likely", lastShow()?.selected === likely, lastShow());
  await keys("Tab");
  check("Tab inserts the row the list starts on", await until(() => new RegExp(`> +make ${startRow}( |$)`).test(lastLine())), screen());

  await keys("C-u");
  await keys("echo esc-marker");
  await keys("Enter");
  await keys("make ");
  check("the popup is open before Escape", await listed(""), messages.slice(-2));
  await keys("Escape");
  await Bun.sleep(800);
  check("Escape closes the popup", await until(() => messages.at(-1)?.cmd === "hide"), messages.slice(-2));
  await keys("Up");
  check("Up falls back to history after Escape", await until(() => (name === "fish" ? /> +make\S*/ : /> +echo esc-marker$/).test(screen())), screen());
  await keys("C-u");

  await keys("Escape");
  if (name !== "fish") await keys("b");
  await keys("echo esc-ok");
  await keys("Enter");
  check(name === "fish" ? "the shell works after an Escape with the popup closed" : "Escape then b with the popup closed is Meta-b, which moves nothing on an empty line", screen().includes("esc-ok") && !/error|not found/i.test(screen()), screen());

  if (name === "zsh" && !real) {
    await keys(` source ${join(work, "menu.zsh")}`);
    await keys("Enter");
    await keys("C-l");
    await keys("wc a");
    await until(() => messages.at(-1)?.cmd === "show" && messages.at(-1).items.some((i: any) => i.label === "a.txt"));
    check("menu: the popup is open after 'wc a'", messages.at(-1)?.cmd === "show", messages.slice(-2));
    await keys("Tab");
    await keys("Tab");
    await keys("Tab");
    await keys("Enter");
    const menuLine = () => screen().split("\n").find((line) => line.startsWith(">")) ?? "";
    check("Enter in zsh's completion menu picks the entry and does not run the line", (await until(() => /^> +wc \S+ \S+ ?$/.test(menuLine()))) && !screen().includes("total"), screen());
    await keys("C-u");
  }

  if (name !== "fish") {
    await keys(" alias mk=make");
    await keys("Enter");
    await keys("mk ");
    await listed("");
    names = lastShow()?.items.map((i: any) => i.label) ?? [];
    check("an alias made in the open shell lists what its command lists", messages.at(-1)?.cmd === "show" && names.slice().sort().join() === "admin-url,build,deploy,dev", names);
    await keys("C-u");
  }

  if (name !== "fish") {
    await keys(name === "zsh" ? "bindkey -v" : "set -o vi");
    await keys("Enter");
    await keys("make ");
    await listed("");
    const viRow = lastShow()?.items[0]?.label;
    await keys("Tab");
    check("vi mode: Tab inserts the first row", await until(() => new RegExp(`> +make ${viRow}( |$)`).test(lastLine())), screen());
    await keys("C-u");
    await keys("make ");
    check("vi mode: the popup is open before Escape", await listed(""), messages.slice(-2));
    await keys("Escape");
    await Bun.sleep(800);
    check("vi mode: Escape closes the popup, and it stays closed in command mode", await until(() => messages.at(-1)?.cmd === "hide"), messages.slice(-2));
    await keys("ddiecho vi-ok");
    await keys("Escape");
    await keys("Enter");
    check("vi mode: the same Escape goes to command mode", await until(() => /^vi-ok$/m.test(screen())), screen());
  }
} finally {
  tmux("kill-server");
  client?.kill();
  client?.terminal?.close();
  Bun.spawnSync(["pkill", "-f", `daemon ${work}`]);
  fakeHelper.stop(true);
  rmSync(work, { recursive: true, force: true });
}

if (failures.length) {
  console.log(`\n${failures.length} failed`);
  process.exit(1);
}
console.log("\nall passed");
