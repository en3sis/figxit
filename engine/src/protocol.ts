export interface TmuxTarget {
  socket: string;
  pane: string;
}

export interface HerdrTarget {
  bin: string;
  socket: string;
  pane: string;
}

export const SEP = "\x1f";

export function parseEnv(fields: string[]): Record<string, string> {
  const env: Record<string, string> = {};
  for (const field of fields) {
    const at = field.indexOf("=");
    const name = field.slice(0, at);
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) env[name] = field.slice(at + 1);
  }
  return env;
}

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
