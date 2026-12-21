import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fontHint, nerdAvailable, nerdFontInstalled } from "../src/fonts";
import { iconsRow } from "../src/doctor";
import { temp } from "./temp";

const folderWith = (...names: string[]) => {
  const dir = temp(mkdtempSync(join(tmpdir(), "figxit-fonts-")));
  for (const name of names) writeFileSync(join(dir, name), "");
  return dir;
};

test("Ghostty, kitty and WezTerm have Nerd icons built in, also as the client of tmux and over SSH", () => {
  for (const names of [["xterm-ghostty"], ["xterm-kitty"], ["xterm-256color", "WezTerm"], ["tmux-256color", "tmux", "xterm-ghostty "]]) expect(nerdAvailable(names, false, () => false)).toBe(true);
  expect(nerdAvailable(["xterm-ghostty"], true, () => false)).toBe(true);
});

test("a Nerd Font file in a font folder counts, a plain font does not", () => {
  const none = () => "";
  expect(nerdFontInstalled({ dirs: [folderWith("FiraCodeNerdFont-Regular.ttf")], families: none })).toBe(true);
  expect(nerdFontInstalled({ dirs: [folderWith("JetBrainsMonoNFM-Regular.ttf")], families: none })).toBe(true);
  expect(nerdFontInstalled({ dirs: [folderWith("Menlo.ttc", "Inconsolata-Regular.ttf"), "/nonexistent"], families: none })).toBe(false);
});

test("a Nerd Font family listed by fc-list counts", () => {
  expect(nerdFontInstalled({ dirs: [], families: () => "DejaVu Sans\nSymbols Nerd Font Mono\n" })).toBe(true);
  expect(nerdFontInstalled({ dirs: [], families: () => "DejaVu Sans\nNoto Sans\n" })).toBe(false);
});

test("with no such terminal and no font, or over SSH where the font is on the other machine, icons are simple symbols", () => {
  expect(nerdAvailable(["xterm-256color", "Apple_Terminal"], false, () => false)).toBe(false);
  expect(nerdAvailable(["xterm-256color"], true, () => true)).toBe(false);
  expect(nerdAvailable(["xterm-256color"], false, () => true)).toBe(true);
});

test("the font hint names a way to install one on each platform", () => {
  expect(fontHint("darwin", true)).toEqual(["No Nerd Font found. Install one on the computer you connect from"]);
  expect(fontHint("darwin", false)).toEqual(["No Nerd Font found", "brew install --cask font-symbols-only-nerd-font"]);
  expect(fontHint("linux", false)[1]).toStartWith("curl -fsSLo ~/.local/share/fonts/SymbolsNerdFontMono-Regular.ttf --create-dirs https://");
});

test("doctor names the icon set the list uses, and the font command when Nerd icons have no font", () => {
  expect(iconsRow(true, { value: "auto", source: "default" }, false)).toEqual([true, "icons", "nerd"]);
  expect(iconsRow(false, { value: "auto", source: "default" }, false)).toEqual([true, "icons", "unicode · no Nerd Font found"]);
  expect(iconsRow(true, { value: "auto", source: "default" }, true)[2]).toBe("ascii");
  const missing = iconsRow(false, { value: "nerd", source: "user" }, false);
  expect(missing[0]).toBe(false);
  expect(missing[2]).toBe("nerd · no Nerd Font found");
});

