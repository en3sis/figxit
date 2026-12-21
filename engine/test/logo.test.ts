import { expect, test } from "bun:test";
import { inflateSync } from "node:zlib";
import { frame, type Look } from "../src/inline";
import { graphicsFor, pictureLogo } from "../src/logo";
import { brand, plainPalette } from "../src/palette";

const LIGHT = brand("true", "light", true);
const LOOK: Look = { cols: 80, lines: 12, rows: 6, icons: "unicode", hints: true, palette: LIGHT, enter: "run" };
const ROWS = [{ label: "ls", detail: "command" }, { label: "lsof", detail: "command" }];
const visible = (text: string) => text.replace(/\x1b_[^\x1b]*\x1b\\|\x1b\][^\x07]*\x07|\x1b\[[0-9;?]*[A-Za-z]/g, "");

test("the logo is a picture in Ghostty, kitty and iTerm2 with truecolor, and in tmux only on Ghostty or kitty with passthrough on", () => {
  expect(graphicsFor("ghostty", "xterm-ghostty", "", true)).toBe("kitty");
  expect(graphicsFor("", "xterm-kitty", "", true)).toBe("kitty");
  expect(graphicsFor("iTerm.app", "xterm-256color", "", true)).toBe("iterm");
  expect(graphicsFor("ghostty", "xterm-ghostty", "", false)).toBe("");
  expect(graphicsFor("Apple_Terminal", "xterm-256color", "", true)).toBe("");
  expect(graphicsFor("WezTerm", "xterm-256color", "", true)).toBe("");
  expect(graphicsFor("tmux", "tmux-256color", "xterm-ghostty xterm-ghostty passthrough=on", true)).toBe("kitty-tmux");
  expect(graphicsFor("tmux", "tmux-256color", "xterm-ghostty xterm-ghostty passthrough=off", true)).toBe("");
  expect(graphicsFor("tmux", "tmux-256color", "xterm-256color iTerm2 passthrough=on", true)).toBe("");
});

test("in tmux the picture is sent through passthrough, and the placeholder cells stay plain text", () => {
  const text = pictureLogo("kitty-tmux", LIGHT.badge, LIGHT.logo);
  expect(text).toStartWith("\x1bPtmux;\x1b\x1b_Ga=T,U=1,");
  expect(text).toContain("\x1b\x1b\\\x1b\\\x1b[38;2;31;46;61m\u{10EEEE}");
});

test("in Ghostty and kitty the logo is sent once per frame and shown in 2 placeholder cells, so it redraws and clears like text", () => {
  const text = pictureLogo("kitty", LIGHT.badge, LIGHT.logo);
  expect(text).toStartWith("\x1b_Ga=T,U=1,q=2,f=32,o=z,s=48,v=48,i=2043453,c=2,r=1,m=0;");
  const pixels = inflateSync(Buffer.from(/;([^\x1b]*)\x1b\\/.exec(text)![1]!, "base64"));
  expect(pixels.length).toBe(48 * 48 * 4);
  expect([...pixels.subarray((24 * 48 + 18) * 4, (24 * 48 + 18) * 4 + 4)]).toEqual([255, 255, 255, 255]);
  expect([...pixels.subarray((14 * 48 + 32) * 4, (14 * 48 + 32) * 4 + 4)]).toEqual([127, 170, 255, 255]);
  expect(text).toContain("\x1b[38;2;31;46;61m\u{10EEEE}\u0305\u0305\u{10EEEE}\u0305\u030D");
});

test("in iTerm2 the logo is a PNG that fills its 2 cells and 1 row edge to edge, on the badge color, because iTerm2 shows the window background wherever the picture leaves a gap", () => {
  const text = pictureLogo("iterm", LIGHT.badge, LIGHT.logo);
  expect(text).toStartWith("\x1b]1337;File=inline=1;width=2;height=1;preserveAspectRatio=0;");
  const data = Buffer.from(text.slice(text.indexOf(":") + 1, -1), "base64");
  expect([...data.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  expect([data.readUInt32BE(16), data.readUInt32BE(20)]).toEqual([58, 48]);
  const rows = inflateSync(data.subarray(data.indexOf("IDAT") + 4));
  expect([...rows.subarray(1, 5)]).toEqual([23, 100, 255, 255]);
});

test("with a picture the footer keeps its width, and with ASCII icons or one-tone colors it falls back to ❯≡", () => {
  const foot = (look: Look) => frame(ROWS, 0, { index: 0, total: 2 }, look).split("\r").find((line) => visible(line).includes("1/2"))!;
  const drawn = foot({ ...LOOK, graphics: "kitty" });
  expect(visible(drawn).replace(/\u{10EEEE}[\u0305\u030D]{2}/gu, "#")).toStartWith("   ## FIGXIT   1/2");
  expect(visible(foot({ ...LOOK, graphics: "" }))).toStartWith("   ❯≡ FIGXIT   1/2");
  expect(visible(foot({ ...LOOK, graphics: "kitty", icons: "ascii" }))).toStartWith("   >= FIGXIT   1/2");
  expect(visible(foot({ ...LOOK, graphics: "kitty", palette: brand("basic") }))).toStartWith("   ❯≡ FIGXIT   1/2");
});

test("the Terminal theme draws the picture in the terminal's own text and background colors, and falls back to ❯≡ when the terminal doesn't say them", () => {
  const foot = (look: Look) => visible(frame(ROWS, 0, { index: 0, total: 2 }, look).split("\r").find((line) => visible(line).includes("1/2"))!);
  const told = plainPalette("true", "light", true, "", "rgb:f3f3/f4f4/f8f8 rgb:2020/2121/2424");
  expect(told.badge).toBe("1;48;2;32;33;36;38;2;243;244;248");
  expect(foot({ ...LOOK, graphics: "kitty", palette: told }).replace(/\u{10EEEE}[\u0305\u030D]{2}/gu, "#")).toStartWith("   ## FIGXIT   1/2");
  expect(foot({ ...LOOK, graphics: "kitty", palette: plainPalette("true", "light", true) })).toStartWith("   ❯≡ FIGXIT   1/2");
});
