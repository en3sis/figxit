import { expect, test } from "bun:test";
import { keyTable, shellKeys, validKeys } from "../src/keys";

test("keys you set take their key away from the defaults, and Escape always closes", () => {
  expect(keyTable({ next: "tab,down", previous: "shift-tab,up" })).toEqual({ next: ["tab", "down"], previous: ["shift-tab", "up"], insert: [], run: ["enter"], close: ["escape"], update: ["ctrl-o"] });
  expect(keyTable({ next: "ctrl-j,down", close: "ctrl-g" })).toEqual({ next: ["ctrl-j", "down"], previous: ["up"], insert: ["tab"], run: ["enter"], close: ["ctrl-g", "escape"], update: ["ctrl-o"] });
});

test("key names are checked: named keys and ctrl letters the terminal and Figxit leave free", () => {
  expect(validKeys("next", "ctrl-n, Down")).toBe(true);
  expect(validKeys("next", "ctrl-x")).toBe(false);
  expect(validKeys("next", "alt-j")).toBe(false);
  expect(validKeys("next", "tab,tab")).toBe(false);
  expect(validKeys("close", "escape,ctrl-g")).toBe(true);
  expect(validKeys("next", "")).toBe(false);
});

test("each shell gets its own key notation", () => {
  const table = keyTable({ next: "ctrl-n,down", previous: "ctrl-p,up" });
  expect(shellKeys("bash", table)).toBe("declare -gA _figxit_nav=(['\\C-n']='move down' ['\\e[B']='move down' ['\\eOB']='move down' ['\\C-p']='move up' ['\\e[A']='move up' ['\\eOA']='move up' ['\\C-i']='tab' ['\\C-m']='enter' ['\\C-j']='enter' ['\\C-o']='offer')");
  expect(shellKeys("fish", table)).toBe("set -g _figxit_keys ctrl-n down ctrl-p up tab ctrl-i enter ctrl-m ctrl-j escape\nset -g _figxit_handlers 'move down' 'move down' 'move up' 'move up' 'tab' 'tab' 'enter' 'enter' 'enter' 'esc'");
  expect(shellKeys("bash", keyTable({ next: "ctrl-j" }))).toContain("['\\C-j']='move down'");
  expect(shellKeys("bash", keyTable({ next: "ctrl-j" }))).not.toContain("['\\C-j']='enter'");
  expect(shellKeys("zsh", table)).toStartWith("typeset -gA _figxit_keys=($'\\x0e' figxit-down $'\\e[B' figxit-down");
});
