import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

interface FontSources {
  dirs: string[];
  families(): string;
}

const NERD_NAME = /nerd ?font|NF[MP]?([-_. ]|$)/i;

function nerdTerminal(...names: string[]): boolean {
  return names.some((name) => /ghostty|kitty|wezterm/i.test(name));
}

function fontSources(platform = process.platform, home = homedir()): FontSources {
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

function nerdFontHere(now = Date.now()): boolean {
  if (!cached || now - cached.at > 1_800_000) cached = { at: now, found: nerdFontInstalled(fontSources()) };
  return cached.found;
}

export function nerdAvailable(terminals: string[], ssh: boolean, installed: () => boolean = nerdFontHere): boolean {
  return nerdTerminal(...terminals) || (!ssh && installed());
}

export function highGlyphsOnly(terminals: string[]): boolean {
  return terminals.includes("Apple_Terminal");
}

const LINUX_FONT = "https://raw.githubusercontent.com/ryanoasis/nerd-fonts/v3.5.1/patched-fonts/NerdFontsSymbolsOnly/SymbolsNerdFontMono-Regular.ttf";

export function fontCommand(platform = process.platform, ssh = overSsh()): string | undefined {
  if (ssh) return undefined;
  if (platform === "darwin") return "brew install --cask font-symbols-only-nerd-font";
  if (platform === "linux") return `curl -fsSLo ~/.local/share/fonts/SymbolsNerdFontMono-Regular.ttf --create-dirs ${LINUX_FONT} && fc-cache -f ~/.local/share/fonts`;
  return undefined;
}

export function fontHint(platform = process.platform, ssh = overSsh()): [string, string?] {
  if (ssh) return ["No Nerd Font found. Install one on the computer you connect from"];
  const command = fontCommand(platform, ssh);
  return command ? ["No Nerd Font found", command] : ["No Nerd Font found. Get one at github.com/ryanoasis/nerd-fonts/releases"];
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
