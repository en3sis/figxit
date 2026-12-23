import { join } from "node:path";

const dropped = (name: string) => /^(FIGXIT|GIT)_/.test(name) || ["HISTFILE", "BASH_ENV", "ENV", "XDG_DATA_DIRS", "MAKEFILES"].includes(name);

export const SOME_DISPLAY: Record<string, string> = process.env.WAYLAND_DISPLAY || process.env.DISPLAY ? {} : { WAYLAND_DISPLAY: "figxit-test" };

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
    FIGXIT_UI: "popup",
    ...SOME_DISPLAY,
    FIGXIT_THEME: "en3sis",
    FIGXIT_BASE_URL: "http://127.0.0.1:9",
    FIGXIT_SPECS_URL: "http://127.0.0.1:9",
    FIGXIT_SPECS_KEY: "",
    FIGXIT_EARLIER_APP: join(work, "no-earlier-app"),
    FIGXIT_OLD_APPS: join(work, "no-old-app"),
    FIGXIT_CONFIG: join(work, "figxit-config"),
    FIGXIT_SYSTEM_CONFIG: join(work, "figxit-system-config"),
  };
}
