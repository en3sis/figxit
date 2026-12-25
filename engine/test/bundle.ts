import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SIGNING_KEY } from "../src/registry/origin";
import { pinnedEnv } from "./env";

const root = join(import.meta.dir, "../../dist/figxit");
const cli = join(root, "bin/figxit-engine");
const work = mkdtempSync("/tmp/fxa-");
const env = {
  ...pinnedEnv(work),
  FIGXIT_SOCK: join(work, "e.sock"),
  FIGXIT_HELPER_SOCK: join(work, "h.sock"),
  FIGXIT_SPECS_KEY: process.env.FIGXIT_SPECS_KEY ?? SIGNING_KEY,
} as Record<string, string>;
const failures: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : " -> " + JSON.stringify(detail)}`);
  if (!ok) failures.push(name);
};
const run = (...args: string[]) => {
  const result = Bun.spawnSync([cli, ...args], { env, stdout: "pipe", stderr: "pipe" });
  return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
};
writeFileSync(join(work, "stopped"), "");
try {
  const version = run("--version");
  check("--version prints the version", /^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?\n$/.test(version.out), version);
  check("no arguments prints help and does not start a daemon", run().out.startsWith("Usage:  figxit <command>"));
  check("an unknown command fails", run("nope").code === 2);
  check("init needs a known shell", run("init", "nope").code === 2);
  for (const shell of ["bash", "fish"]) {
    const lines = run("init", shell);
    check(`init ${shell} prints the adapter path`, lines.code === 0 && lines.out.includes(`shell/${shell}/figxit.${shell}`), lines);
  }

  const init = run("init", "zsh");
  check("init prints the install path", init.out.includes(`export FIGXIT_ROOT='${root}'`), init);
  const loaded = Bun.spawnSync(["zsh", "-ic", `eval "$(${cli} init zsh)"; print -r -- "$FIGXIT_ROOT|$+widgets[figxit-tab]|$(figxit --version)"`], {
    env: { ...env, ZDOTDIR: work },
    stdout: "pipe",
    stderr: "pipe",
  });
  check("the init lines load the adapter and the figxit command in zsh", loaded.stdout.toString().trim() === `${root}|1|${version.out.trim()}`, loaded.stdout.toString());

  const status = run("status");
  check("status counts the specs", /specs\s+\d{3}/.test(status.out), status);
} finally {
  rmSync(work, { recursive: true, force: true });
}

if (failures.length) {
  console.log(`\n${failures.length} failed`);
  process.exit(1);
}
console.log("\nall passed");
