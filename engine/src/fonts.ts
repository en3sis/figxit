import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface FontSources {
  dirs: string[];
  families(): string;
}

const NERD_NAME = /nerd ?font|NF[MP]?([-_. ]|$)/i;

export function nerdTerminal(...names: string[]): boolean {
  return names.some((name) => /ghostty|kitty|wezterm/i.test(name));
}

export function fontSources(platform = process.platform, home = homedir()): FontSources {
  return {
    dirs: platform === "darwin" ? [join(home, "Library/Fonts"), "/Library/Fonts"] : [],
    families() {
      const fc = Bun.which("fc-list", { PATH: `${process.env.PATH ?? ""}:/opt/homebrew/bin:/usr/local/bin:/usr/bin` });
      if (!fc) return "";
      try {
        const out = Bun.spawnSync([fc, ":", "family"], { stdout: "pipe", stderr: "ignore", timeout: 1500 });
        return out.exitCode === 0 ? out.stdout.toString() : "";
      } catch {
        return "";
      }
    },
  };
}

export function nerdFontInstalled(sources: FontSources): boolean {
  for (const dir of sources.dirs) {
    try {
      if (readdirSync(dir).some((name) => NERD_NAME.test(name))) return true;
    } catch {}
  }
  return /nerd/i.test(sources.families());
}

let cached: { at: number; found: boolean } | null = null;

export function nerdFontHere(now = Date.now()): boolean {
  if (!cached || now - cached.at > 1_800_000) cached = { at: now, found: nerdFontInstalled(fontSources()) };
  return cached.found;
}

export function nerdAvailable(terminals: string[], ssh: boolean, installed: () => boolean = nerdFontHere): boolean {
  return nerdTerminal(...terminals) || (!ssh && installed());
}

export function fontHint(platform = process.platform, ssh = overSsh()): string {
  if (ssh) return "Nerd icons need a Nerd Font in the terminal you connect from. Install one on that machine and pick it in the terminal.";
  return platform === "darwin"
    ? "Nerd icons need a Nerd Font. Install one with brew install --cask font-symbols-only-nerd-font, then restart the terminal."
    : "Nerd icons need a Nerd Font. Install your distribution's Nerd Fonts package or a font from github.com/ryanoasis/nerd-fonts/releases, then restart the terminal.";
}

export function shellTerminals(env: Record<string, string | undefined> = process.env): string[] {
  const names = [env.TERM ?? "", env.TERM_PROGRAM ?? ""];
  if (env.KITTY_WINDOW_ID) names.push("kitty");
  if (env.WEZTERM_PANE) names.push("wezterm");
  if (env.GHOSTTY_RESOURCES_DIR) names.push("ghostty");
  if (env.TMUX) {
    const tmux = Bun.which("tmux");
    if (tmux) {
      try {
        names.push(Bun.spawnSync([tmux, "display", "-p", "#{client_termname} #{client_termtype}"], { stdout: "pipe", stderr: "ignore", timeout: 1000 }).stdout.toString());
      } catch {}
    }
  }
  return names;
}

export function overSsh(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.SSH_CONNECTION || env.SSH_TTY);
}
