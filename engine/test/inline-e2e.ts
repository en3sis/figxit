import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pinnedEnv } from "./env";
import { writeSpecs } from "./specs";

const root = join(import.meta.dir, "../..");
const work = mkdtempSync("/tmp/fx-");
const project = join(work, "proj");
const tmuxName = `figxit-inline-${process.pid}`;
const name = process.env.FIGXIT_E2E_SHELL ?? "zsh";
const engine = `${process.execPath} run ${root}/engine/src/main.ts`;
const helperCalls: string[] = [];
const failures: string[] = [];

await Bun.$`mkdir -p ${project}`;
writeSpecs(join(work, "user-specs"));
writeFileSync(join(project, "Makefile"), "admin-url:\nbuild:\ndeploy:\ndev: ## Start the stack\n");
writeFileSync(join(work, ".zshrc"), `PS1='> '\nsource ${root}/shell/zsh/figxit.zsh\n`);
writeFileSync(join(work, ".bashrc"), `HISTFILE=${work}/history\nPS1='> '\nsource ${root}/shell/bash/figxit.bash\n`);
const launch: Record<string, string[]> = {
  zsh: ["zsh", "-i"],
  bash: [existsSync("/opt/homebrew/bin/bash") ? "/opt/homebrew/bin/bash" : "bash", "--noprofile", "--rcfile", join(work, ".bashrc"), "-i"],
};

const helper = Bun.listen({ unix: join(work, "h.sock"), socket: { data: (_socket, chunk) => void helperCalls.push(chunk.toString()) } });
const env: Record<string, string | undefined> = {
  ...pinnedEnv(work),
  FIGXIT_UI: process.env.FIGXIT_E2E_UI ?? "inline",
  TMUX_TMPDIR: work,
  FIGXIT_AUTOSTART: "1",
  FIGXIT_SOCK: join(work, "e.sock"),
  FIGXIT_HELPER_SOCK: join(work, "h.sock"),
  FIGXIT_ENGINE: `${engine} daemon ${work}`,
  FIGXIT_BRIDGE: `${engine} bridge ${work}`,
  TERM: "xterm-256color",
};
delete env.TMUX;
delete env.TMUX_PANE;

const tmux = (...args: string[]) => Bun.spawnSync(["tmux", "-L", tmuxName, "-f", "/dev/null", ...args], { env, stdout: "pipe", stderr: "pipe" });
const keys = async (...args: string[]) => {
  tmux("send-keys", "-t", "main", ...args);
  await Bun.sleep(500);
};
const screen = () => tmux("capture-pane", "-p", "-t", "main").stdout.toString().trimEnd();
const lines = () => screen().split("\n");
const until = async (ok: () => boolean, ms = 8000) => {
  for (const stop = performance.now() + ms; !ok() && performance.now() < stop; ) await Bun.sleep(50);
  return ok();
};
const check = (what: string, ok: boolean) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `\n${screen()}\n----`}`);
  if (!ok) failures.push(what);
};
const promptRow = (text: string) => lines().findLastIndex((line) => line === `> ${text}`.trimEnd());

console.log(name);
try {
  tmux("new-session", "-d", "-s", "main", "-x", "80", "-y", "24", "-c", project, "env", "-u", "TMUX", "-u", "TMUX_PANE", ...launch[name]!);
  await Bun.sleep(1500);
  for (let tries = 0; tries < 20 && !(await Bun.file(join(work, "shells")).text().catch(() => "")).trim().startsWith("1"); tries++) await keys("", "Enter");
  await keys("C-l");

  await keys("make ");
  check("the rows appear under the prompt line", await until(() => lines().slice(promptRow("make ") + 1, promptRow("make ") + 3).some((line) => /admin-url/.test(line))));
  check("the help text and the hint line show", await until(() => /dev\s+Start the stack/.test(screen()) && /esc close\s+4\b/.test(screen())));

  await keys("Down");
  check("Down highlights the first row and the count follows", await until(() => /esc close\s+1\/4\b/.test(screen())));
  await keys("Down");
  check("a second Down moves on", await until(() => /esc close\s+2\/4\b/.test(screen())));
  await keys("Tab");
  check("Tab inserts the row", await until(() => promptRow("make build ") >= 0));
  check("and the list is gone", await until(() => !/esc close/.test(screen())));

  await keys("C-u");
  await keys("make d");
  check("typing filters the list", await until(() => /deploy/.test(screen()) && /esc close/.test(screen()) && !/admin-url/.test(screen())));
  check("the footer is right under the last row", await until(() => lines().findIndex((line) => /esc close/.test(line)) === lines().findLastIndex((line) => /make target|Start the stack/.test(line)) + 2));
  await keys("e");
  await until(() => /esc close/.test(screen()));
  await keys("Enter");
  check("Enter runs the row and the output has no list in it", await until(() => /Nothing to be done for .deploy'/.test(screen())) && !/esc close|Start the stack/.test(screen()));

  await keys("make ");
  await until(() => /esc close/.test(screen()));
  await keys("C-c");
  check("Ctrl-C leaves no rows behind", await until(() => !/esc close|admin-url/.test(screen())));

  await keys("C-l");
  await keys("seq 40", "Enter");
  await keys("make ");
  const bottom = await until(() => /esc close/.test(screen()));
  const row = lines().findLastIndex((line) => /^\S* ?make( deploy)?\s*$/.test(line));
  check("at the bottom of the screen the output scrolls up and the list fits under the prompt", bottom && row >= 0 && row <= 23 - 6 && lines().slice(row + 1, row + 4).some((line) => /admin-url/.test(line)));
  await keys("BSpace", "BSpace", "BSpace", "BSpace", "BSpace");
  check("an emptied line closes the list", await until(() => !/esc close/.test(screen())));

  await keys("C-u");
  await keys("C-l");
  await keys("make d");
  await until(() => /esc close/.test(screen()));
  tmux("send-keys", "-t", "main", "z", "Tab");
  await Bun.sleep(600);
  check("Tab right after the last match leaves no old rows", !/esc close|deploy|Start the stack/.test(screen()) && promptRow("make dz") >= 0);

  await keys("C-u");
  await keys("make d");
  await until(() => /esc close/.test(screen()));
  tmux("send-keys", "-t", "main", "z", "Enter");
  await Bun.sleep(600);
  check("Enter right after the last match leaves no old rows", /No rule to make target .dz'/.test(screen()) && !/esc close|Start the stack/.test(screen()));

  writeFileSync(join(work, "updates.json"), JSON.stringify({ latest: "99.0.0", checked: Date.now() }));
  await keys("make d");
  check("the footer offers the new version with its key", await until(() => /ctrl-o update/.test(screen())));
  await keys("C-o");
  check("ctrl-o starts the update", await until(() => promptRow("figxit update") >= 0));
  if (name === "bash") await keys("Up", "Up");
  check("the line typed before the update comes back", await until(() => lines().findLastIndex((line) => /^> make d(eploy)?$/.test(line)) > promptRow("figxit update")));
  rmSync(join(work, "updates.json"));
  await keys("C-c");

  await keys("make d");
  await until(() => /esc close/.test(screen()));
  await keys("Escape");
  check("esc closes it and keeps the line", await until(() => !/esc close/.test(screen()) && promptRow("make d") >= 0));

  check("the popup helper was never asked to show", !helperCalls.some((call) => call.includes('"show"')));
} finally {
  tmux("kill-server");
  helper.stop(true);
  Bun.spawnSync(["pkill", "-f", `daemon ${work}`]);
  rmSync(work, { recursive: true, force: true });
}
console.log(failures.length ? `${failures.length} failed` : "all passed");
process.exit(failures.length ? 1 : 0);
