import type { HerdrTarget, TmuxTarget } from "./geometry";

export const SEP = "\x1f";

export interface Hello {
  pid: string;
  tmux: TmuxTarget | null;
  path: string;
  term: string;
  herdr: HerdrTarget | null;
  plain: boolean;
  hints: string[] | null;
}

export function parseHello(fields: string[]): Hello {
  const [, pid = "", tmuxSocket, tmuxPane, path = "", term = "", herdrPane, herdrSocket, herdrBin, plain] = fields;
  return {
    pid,
    tmux: tmuxSocket && tmuxPane ? { socket: tmuxSocket, pane: tmuxPane } : null,
    path,
    term,
    herdr: term === "herdr" && herdrPane && herdrSocket ? { pane: herdrPane, socket: herdrSocket, bin: herdrBin || "herdr" } : null,
    plain: !(tmuxSocket && tmuxPane) || plain === "1",
    hints: fields.length > 10 ? fields.slice(10) : null,
  };
}
