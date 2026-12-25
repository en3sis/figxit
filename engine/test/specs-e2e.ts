import { generateKeyPairSync } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pinnedEnv } from "./env";

const root = join(import.meta.dir, "../..");
const checkout = process.argv[2];
if (!checkout || !existsSync(join(checkout, "tools"))) {
  console.error("Usage: bun run test/specs-e2e.ts <checkout of the specs repository>");
  process.exit(2);
}
const work = mkdtempSync("/tmp/fx-");
const specs = join(work, "specs-repo");
const name = process.env.FIGXIT_E2E_SHELL ?? "zsh";
const engine = `${process.execPath} run ${root}/engine/src/main.ts`;
const tmuxName = `figxit-specs-${process.pid}`;
const failures: string[] = [];

cpSync(join(resolve(checkout), "tools"), join(specs, "tools"), { recursive: true });
mkdirSync(join(work, ".ssh"));
writeFileSync(join(work, ".ssh/config"), "Host rehearsal-host\n");
writeFileSync(join(work, ".zshrc"), `PS1='> '\nsource ${root}/shell/zsh/figxit.zsh\n`);
writeFileSync(join(work, ".bashrc"), `HISTFILE=${work}/history\nPS1='> '\nsource ${root}/shell/bash/figxit.bash\n`);
const launch: Record<string, string[]> = {
  zsh: ["zsh", "-i"],
  bash: [existsSync("/opt/homebrew/bin/bash") ? "/opt/homebrew/bin/bash" : "bash", "--noprofile", "--rcfile", join(work, ".bashrc"), "-i"],
};

const mine = generateKeyPairSync("ed25519");
const other = generateKeyPairSync("ed25519");
let served: Uint8Array | null = null;
const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request) => {
  const tool = /^\/specs-(\w+)$/.exec(new URL(request.url).pathname)?.[1];
  if (tool) return new Response(Bun.file(join(work, `signed-${tool}`)));
  return served ? new Response(new Uint8Array(served)) : new Response("", { status: 503 });
} });
const env: Record<string, string | undefined> = {
  ...pinnedEnv(work),
  FIGXIT_UI: "inline",
  TMUX_TMPDIR: work,
  FIGXIT_AUTOSTART: "1",
  FIGXIT_SOCK: join(work, "e.sock"),
  FIGXIT_HELPER_SOCK: join(work, "h.sock"),
  FIGXIT_HISTORY_DB: join(work, "history.db"),
  FIGXIT_ENGINE: `${engine} daemon ${work}`,
  FIGXIT_BRIDGE: `${engine} bridge ${work}`,
  FIGXIT_SPECS_KEY: mine.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  FIGXIT_SPECS_URL: `http://127.0.0.1:${server.port}/specs`,
  TERM: "xterm-256color",
};
delete env.TMUX;
delete env.TMUX_PANE;

let released = 1_000;
const build = (key = mine.privateKey) => {
  const out = join(work, "signed");
  const pem = key.export({ format: "pem", type: "pkcs8" }).toString();
  const run = Bun.spawnSync([...engine.split(" "), "specs", "build", out, "--released", String(++released)], { cwd: specs, env: { ...env, FIGXIT_SPECS_SIGNING_KEY: pem }, stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(run.stderr.toString() || run.stdout.toString());
  return new Uint8Array(readFileSync(out));
};
const fetchSpecs = async () => {
  const run = Bun.spawn([...engine.split(" "), "update"], { env, stdout: "pipe", stderr: "pipe" });
  const text = (await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text()])).join("");
  await Bun.sleep(1200);
  return text;
};
const addCommand = (tool: string, command: string, about: string) => {
  const path = join(specs, "tools", tool, "generated.json");
  const spec = JSON.parse(readFileSync(path, "utf8"));
  spec.commands[command] = { about };
  writeFileSync(path, JSON.stringify(spec));
};

const tmux = (...args: string[]) => Bun.spawnSync(["tmux", "-L", tmuxName, "-f", "/dev/null", ...args], { env, stdout: "pipe", stderr: "pipe" });
const screen = () => tmux("capture-pane", "-p", "-t", "main").stdout.toString().trimEnd();
const keys = async (...args: string[]) => {
  tmux("send-keys", "-t", "main", ...args);
  await Bun.sleep(300);
};
const until = async (ok: () => boolean, ms = 8000) => {
  for (const stop = performance.now() + ms; !ok() && performance.now() < stop; ) await Bun.sleep(50);
  return ok();
};
const check = (what: string, ok: boolean) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `\n${screen()}\n----`}`);
  if (!ok) failures.push(what);
};
const shows = async (line: string, wanted: RegExp) => {
  await keys("C-u");
  await keys("-l", line);
  const ok = await until(() => wanted.test(screen()));
  if (ok && process.env.FIGXIT_E2E_SHOW) console.log(screen().split("\n").slice(-12).join("\n"));
  return ok;
};

console.log(name);
try {
  served = build();
  check("figxit update gets the specs", (await fetchSpecs()).includes("Specs updated"));
  tmux("new-session", "-d", "-s", "main", "-x", "90", "-y", "24", "-c", work, "env", "-u", "TMUX", "-u", "TMUX_PANE", ...launch[name]!);
  await Bun.sleep(1500);
  for (let tries = 0; tries < 20 && !(await Bun.file(join(work, "shells")).text().catch(() => "")).trim().startsWith("1"); tries++) await keys("", "Enter");

  check("gh lists its current commands", await shows("gh disc", /discussion\s+\S/));
  check("git lists its current commands", await shows("git maint", /maintenance\s+\S/));
  check("docker compose lists its current commands", await shows("docker compose publ", /publish\s+\S/));
  check("npm lists its current commands", await shows("npm sb", /sbom\s+\S/));
  check("cargo lists its current commands", await shows("cargo inf", /info\s+\S/));
  check("curl lists its options", await shows("curl --compr", /--compressed\s+\S/));
  check("ssh lists the hosts of ~/.ssh/config", await shows("ssh rehearsal", /rehearsal-host\s+SSH host/));

  for (const [tool, line, wanted] of [["aws", "aws ec2 describe-instances --instance-i", /--instance-ids\s+\S/], ["az", "az storage acc", /account\s+\S/], ["gcloud", "gcloud compute inst", /instances\s+\S/]] as const) {
    check(`${tool} offers its download`, await shows(`${tool} `, new RegExp(`Download ${tool} completions`)));
    await keys("Tab");
    check(`${tool} lists its commands once downloaded`, (await until(() => existsSync(join(work, `specs-${tool}`)))) && (await shows(line, wanted)));
  }

  addCommand("gh", "rehearse", "Added by the rehearsal");
  served = build();
  check("figxit update gets the change", (await fetchSpecs()).includes("Specs updated"));
  check("the open shell shows the new command", await shows("gh rehea", /rehearse\s+Added by the rehearsal/));

  addCommand("gh", "forged", "Signed by someone else");
  served = build(other.privateKey);
  check("a wrong signature is refused", (await fetchSpecs()).includes("the signature is wrong"));
  check("and the specs in use stay", await shows("gh rehea", /rehearse\s+Added by the rehearsal/));
  served = build().slice(0, -100);
  check("a cut file is refused", (await fetchSpecs()).includes("the signature is wrong"));
  check("and the specs in use stay after that", await shows("gh rehea", /rehearse\s+Added by the rehearsal/));
  server.stop(true);
  check("no network is reported", (await fetchSpecs()).includes("Specs not updated"));
  check("and the specs in use stay without a network", await shows("gh rehea", /rehearse\s+Added by the rehearsal/));
} finally {
  tmux("kill-server");
  server.stop(true);
  Bun.spawnSync(["pkill", "-f", `daemon ${work}`]);
  rmSync(work, { recursive: true, force: true });
}
console.log(failures.length ? `${failures.length} failed` : "all passed");
process.exit(failures.length ? 1 : 0);
