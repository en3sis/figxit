import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pinnedEnv } from "./env";

const work = mkdtempSync(join(tmpdir(), "figxit-env-"));
const developer = join(work, "developer");
const fish = Bun.which("fish");

afterAll(() => rmSync(work, { recursive: true, force: true }));

function withExported(variables: Record<string, string>): Record<string, string | undefined> {
  const saved = Object.fromEntries(Object.keys(variables).map((name) => [name, process.env[name]]));
  Object.assign(process.env, variables);
  try {
    return pinnedEnv(join(work, "home"));
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

describe("pinned test environment", () => {
  for (const [name, variables, files, command] of [
    ["zsh reads no .zshenv from an exported ZDOTDIR", { ZDOTDIR: join(developer, "zsh") }, { "zsh/.zshenv": "echo from-developer" }, ["zsh", "-c", "true"]],
    ["bash reads no exported BASH_ENV", { BASH_ENV: join(developer, "bash-env") }, { "bash-env": "echo from-developer" }, ["bash", "-c", "true"]],
    ["sh reads no exported ENV", { ENV: join(developer, "env") }, { env: "echo from-developer" }, ["sh", "-i", "-c", "true"]],
    [
      "readline reads no exported INPUTRC",
      { INPUTRC: join(developer, "inputrc") },
      { inputrc: "set bell-style visible" },
      ["bash", "--norc", "--noprofile", "-i", "-c", "bind -v | sed -n 's/^set bell-style visible$/from-developer/p'"],
    ],
    [
      "git reads no exported GIT_CONFIG_GLOBAL or GIT_TEMPLATE_DIR",
      { GIT_CONFIG_GLOBAL: join(developer, "gitconfig"), GIT_TEMPLATE_DIR: join(developer, "git-template") },
      { gitconfig: "[user]\n\tname = from-developer", "git-template/description": "from-developer" },
      ["sh", "-c", `git config --global user.name; git init -q ${join(work, "repo")} && cat ${join(work, "repo/.git/description")}`],
    ],
    [
      "git init makes the test repository, not one at an exported GIT_DIR",
      { GIT_DIR: join(developer, "repository") },
      {},
      ["sh", "-c", `git init -q ${join(work, "project")} && test -d ${join(work, "project/.git")} || echo from-developer`],
    ],
    [
      "make reads no exported MAKEFILES",
      { MAKEFILES: join(developer, "extra.mk") },
      { "extra.mk": "from-developer:" },
      ["sh", "-c", "make -qp -f /dev/null 2>/dev/null | sed -n '/^from-developer:/p'"],
    ],
  ] as const) {
    test(name, () => {
      for (const [file, text] of Object.entries(files)) {
        mkdirSync(dirname(join(developer, file)), { recursive: true });
        writeFileSync(join(developer, file), `${text}\n`);
      }
      const run = Bun.spawnSync([...command], { cwd: work, env: withExported(variables), stdin: "ignore", stdout: "pipe", stderr: "ignore" });
      expect(run.exitCode).toBe(0);
      expect(run.stdout.toString()).not.toContain("from-developer");
    });
  }

  test.skipIf(!fish)("fish reads no config, data or vendor folder from exported XDG variables", () => {
    const variables = { XDG_CONFIG_HOME: join(developer, "config"), XDG_DATA_HOME: join(developer, "data"), XDG_DATA_DIRS: join(developer, "share") };
    for (const file of ["config/fish/config.fish", "data/fish/vendor_conf.d/a.fish", "share/fish/vendor_conf.d/a.fish"]) {
      mkdirSync(dirname(join(developer, file)), { recursive: true });
      writeFileSync(join(developer, file), `echo from-developer ${file}\n`);
    }
    const run = Bun.spawnSync([fish!, "-c", "true"], { cwd: work, env: withExported(variables), stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    expect(run.exitCode).toBe(0);
    expect(run.stdout.toString()).not.toContain("from-developer");
  });
});
