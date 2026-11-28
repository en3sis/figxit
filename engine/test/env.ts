import { join } from "node:path";

// Besides FIGXIT_*, these make bash, sh, fish, git and make read the developer's files even when HOME is the work folder.
const dropped = (name: string) => /^(FIGXIT|GIT)_/.test(name) || ["BASH_ENV", "ENV", "XDG_DATA_DIRS", "MAKEFILES"].includes(name);

export function pinnedEnv(work: string): Record<string, string | undefined> {
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !dropped(name))),
    HOME: work,
    ZDOTDIR: work,
    INPUTRC: "/dev/null",
    XDG_CONFIG_HOME: join(work, "config"),
    XDG_DATA_HOME: join(work, "data"),
    LC_ALL: "en_US.UTF-8",
    FIGXIT_USER_SPECS: join(work, "user-specs"),
    FIGXIT_USER_ALIASES: join(work, "user-aliases"),
    FIGXIT_EXTRAS_DIR: join(work, "extras"),
    FIGXIT_ATUIN_DB: join(work, "none.db"),
  };
}
