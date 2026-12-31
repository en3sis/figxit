import { existsSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { settings } from "./config";
import { accent } from "./palette";
import { ENGINE_SOCK, HELPER_SOCK } from "./paths";
import { SEP } from "./protocol";
import { request, type Writer } from "./socket";
import { depth, type Hints } from "./ui";
import { DAY, type Notice } from "./update";

interface Reader {
  socket: Writer;
  hints: Hints | null;
  inline: boolean;
  noticeShown: string | null;
}

const HOUR = 60 * 60 * 1000;
const STYLE_ASKED = join(dirname(ENGINE_SOCK), "style-asked");
const ACCESS_ASKED = join(dirname(ENGINE_SOCK), "access-asked");
const SPLIT_SEEN = join(dirname(HELPER_SOCK), "split-pane");
const EDITOR_SEEN = join(dirname(HELPER_SOCK), "editor-tree");
const EDITORS_ASKED = join(dirname(ENGINE_SOCK), "editors-asked");

function daily(marker: string, now: number): boolean {
  const shown = statSync(marker, { throwIfNoEntry: false })?.mtimeMs;
  if (shown !== undefined && now - shown < DAY && now >= shown) return false;
  try {
    writeFileSync(marker, "");
  } catch {}
  return true;
}

function chooseStyle(now: number): Notice | null {
  if (settings().ui.source !== "earlier" || !daily(STYLE_ASKED, now)) return null;
  return { key: "choose style", text: "the list can now open under the prompt", command: "figxit config" };
}

function askEditors(s: Reader, now: number): Notice | null {
  if (process.platform !== "darwin" || s.inline || !existsSync(EDITOR_SEEN) || settings()["editor-terminals"].value === "on" || !daily(EDITORS_ASKED, now)) return null;
  return { key: "editors", text: "IDE-style can't find VS Code and Cursor terminals", command: "figxit config set editor-terminals on" };
}

let access = { at: -Infinity, trusted: true };

async function askAccess(s: Reader, now: number): Promise<Notice | null> {
  if (process.platform !== "darwin" || s.inline || !existsSync(SPLIT_SEEN)) return null;
  if (now - access.at > HOUR) {
    const probe = (await request(HELPER_SOCK, { cmd: "probe" }, 300)).reply;
    access = { at: now, trusted: probe ? Boolean(probe.axTrusted) : true };
  }
  if (access.trusted || !daily(ACCESS_ASKED, now)) return null;
  return { key: "access", text: "IDE-style needs Accessibility to find this terminal's text", command: "figxit access" };
}

function say(s: Reader, found: Notice) {
  if (!s.hints || s.noticeShown === found.key) return;
  s.noticeShown = found.key;
  const all = settings();
  const level = depth(s.hints.term, s.hints.colorterm);
  const bright = accent(all.theme.value, level);
  const sgr = (codes: string, text: string) => (codes ? `\x1b[${codes}m${text}\x1b[0m` : text);
  s.socket.write(`M${SEP}${sgr("1", "figxit:")} ${found.text}. Run ${sgr(bright, found.command)}\n`);
}

let crashed = false;

export function noteCrash() {
  crashed = true;
}

function crash(): Notice | null {
  if (!crashed) return null;
  crashed = false;
  return { key: "crash", text: "the engine crashed and restarted", command: "figxit status" };
}

export function announce(s: Reader) {
  if (!s.hints?.inline) return;
  const now = Date.now();
  const found = crash() ?? chooseStyle(now) ?? askEditors(s, now);
  if (found) return say(s, found);
  void askAccess(s, now).then((asked) => asked && say(s, asked));
}
