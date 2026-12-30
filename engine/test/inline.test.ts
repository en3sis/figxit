import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pinnedEnv } from "./env";
import { temp } from "./temp";
import { body, capacity, fit, footer, frame, glyph, grouped, longestName, preview, previewStyle, windowed, type Look, type Row } from "../src/inline";
import { background, brand, contrast, nearest256, palette, parseColors, plainPalette, themed } from "../src/palette";
import { chooseUi, hintsFrom, look } from "../src/ui";
import { updateMark } from "../src/update-mark";
import { parseConfig, setSetting } from "../src/config";
import { typedAt } from "../src/row";
import { parseMakefile } from "../src/sources";
import { CAUTION } from "../src/verbs";

interface Cell {
  char: string;
  back: boolean;
  red: boolean;
  attr?: string;
}

class Screen {
  cells: Cell[][];
  row: number;
  col: number;
  saved: [number, number] = [0, 0];
  wrap = true;
  synced = false;
  back = false;
  red = false;
  attr = "";

  constructor(
    public lines: number,
    public cols: number,
    text: string[],
    cursor: [number, number],
  ) {
    this.cells = Array.from({ length: lines }, (_, at) => this.blank(text[at] ?? ""));
    [this.row, this.col] = cursor;
  }

  blank(text = ""): Cell[] {
    return Array.from({ length: this.cols }, (_, at) => ({ char: text[at] ?? " ", back: false, red: false }));
  }

  down() {
    if (this.row < this.lines - 1) this.row++;
    else {
      this.cells.shift();
      this.cells.push(this.blank());
    }
  }

  sgr(codes: string) {
    if (!codes || codes === "0") {
      this.back = this.red = false;
      this.attr = "";
      return;
    }
    this.attr += `[${codes}]`;
    const parts = codes.split(";").map(Number);
    for (let at = 0; at < parts.length; at++) {
      const part = parts[at]!;
      if (part === 7 || part === 44 || part === 48) this.back = true;
      if (part === 31) this.red = true;
      if (part === 38 || part === 48) at += parts[at + 1] === 2 ? 4 : 2;
    }
  }

  write(data: string) {
    const parts = data.match(/\x1b\[[?]?[0-9;]*[A-Za-z]|\x1b[78D]|\r|[^\x1b\r]/gu) ?? [];
    expect(parts.join("")).toBe(data);
    for (const part of parts) {
      const csi = /^\x1b\[([?]?)([0-9;]*)([A-Za-z])$/.exec(part);
      if (part === "\x1bD") this.down();
      else if (part === "\x1b7") this.saved = [this.row, this.col];
      else if (part === "\x1b8") [this.row, this.col] = this.saved;
      else if (part === "\r") this.col = 0;
      else if (csi) {
        const [, private_, args, final] = csi;
        const n = Number(args) || 1;
        if (private_ && args === "7") this.wrap = final === "h";
        else if (private_ && args === "2026") this.synced = final === "h";
        else if (final === "A") this.row = Math.max(0, this.row - n);
        else if (final === "B") this.row = Math.min(this.lines - 1, this.row + n);
        else if (final === "K") for (let c = this.col; c < this.cols; c++) this.cells[this.row]![c] = { char: " ", back: false, red: false };
        else if (final === "J") {
          for (let c = this.col; c < this.cols; c++) this.cells[this.row]![c] = { char: " ", back: false, red: false };
          for (let r = this.row + 1; r < this.lines; r++) this.cells[r] = this.blank();
        } else if (final === "m") this.sgr(args!);
        else throw new Error(`unexpected ${JSON.stringify(part)}`);
      } else {
        expect(this.wrap).toBe(false);
        const width = Bun.stringWidth(part);
        if (this.col + width > this.cols) continue;
        this.cells[this.row]![this.col] = { char: part, back: this.back, red: this.red, attr: this.attr };
        for (let extra = 1; extra < width; extra++) this.cells[this.row]![this.col + extra] = { char: "", back: this.back, red: this.red, attr: this.attr };
        this.col += width;
      }
    }
  }

  text(row: number): string {
    return this.cells[row]!.map((cell) => cell.char).join("").trimEnd();
  }
}

const LOOK: Look = { cols: 60, lines: 12, rows: 6, style: "plain", icons: "unicode", hints: true, palette: brand("true"), enter: "run" };
const ROWS: Row[] = [
  { label: "checkout", detail: "Switch branches", icon: "sf:arrow.triangle.branch" },
  { label: "commit", detail: "Record changes", icon: "sf:checkmark.circle.fill" },
  { label: "cherry-pick", detail: "Apply a commit", icon: "sf:arrow.triangle.branch" },
  { label: "clean", detail: "Remove untracked files", icon: "sf:trash.fill" },
];

function drawn(rows: Row[], selected: number, look: Partial<Look>, lines: string[], cursor: [number, number]) {
  const all = { ...LOOK, ...look };
  const screen = new Screen(all.lines, all.cols, lines, cursor);
  screen.write(frame(rows, selected, { index: selected, total: rows.length }, all));
  return screen;
}

describe("the inline list", () => {
  test("draws the rows and the footer right under the prompt, and puts the cursor back at the end of the line", () => {
    const screen = drawn(ROWS, 0, {}, ["$ git c", "old output"], [0, 7]);
    expect([screen.row, screen.col]).toEqual([0, 7]);
    expect(screen.text(0)).toBe("$ git c");
    expect(screen.text(1)).toBe("");
    expect(screen.text(2)).toMatch(/^ › \*  checkout +Switch branches +enter run$/);
    expect(screen.text(5)).toMatch(/^   ×  clean +Remove untracked files$/);
    expect(screen.text(6)).toBe("");
    expect(screen.text(7)).toMatch(/^   tab insert   esc close +1\/4$/);
    expect(screen.text(8)).toBe("");
  });

  test("at the bottom of the screen, earlier output scrolls up to make room", () => {
    const lines = Array.from({ length: 12 }, (_, at) => `line ${at}`);
    lines[11] = "$ git c";
    const screen = drawn(ROWS, 0, {}, lines, [11, 7]);
    expect(screen.text(0)).toBe("line 7");
    expect(screen.text(4)).toBe("$ git c");
    expect([screen.row, screen.col]).toEqual([4, 7]);
    expect(screen.text(6)).toContain("checkout");
    expect(screen.text(11)).toContain("esc close");
  });

  test("the prompt line never gets a background, and the panel covers the list to the last column", () => {
    const screen = drawn(ROWS, 1, { palette: brand("true", "light", true) }, ["$ git c"], [0, 7]);
    expect(screen.cells[0]!.some((cell) => cell.back)).toBe(false);
    for (let row = 1; row <= 8; row++) expect(screen.cells[row]!.slice(0, LOOK.cols).every((cell) => cell.back)).toBe(true);
    expect(screen.text(1)).toBe("");
    expect(screen.text(6)).toBe("");
    expect(screen.text(8)).toBe("");
    expect(screen.cells[9]!.some((cell) => cell.back)).toBe(false);
  });

  test("a production row is red and ends in enter insert", () => {
    const rows = [...ROWS.slice(0, 2), { label: "prod-db", detail: "Production", tint: CAUTION }];
    const screen = drawn(rows, 2, {}, ["$ x "], [0, 4]);
    const cells = screen.cells[4]!;
    const name = cells.slice(6, 13);
    expect(name.map((cell) => cell.char).join("")).toBe("prod-db");
    expect(cells[3]!.red && name.every((cell) => cell.red)).toBe(true);
    expect(screen.text(4)).toMatch(/enter insert$/);
    expect(screen.text(6)).not.toContain("enter");
    expect(screen.cells[2]!.some((cell) => cell.red)).toBe(false);
  });

  test("no row is marked when nothing is chosen, and the footer shows the count", () => {
    const text = frame(ROWS, -1, { index: -1, total: 4 }, LOOK);
    expect(text).not.toContain("›");
    expect(drawn(ROWS, -1, {}, ["$ git c"], [0, 7]).text(7)).toMatch(/esc close +4$/);
  });

  test("a narrow terminal clips the rows inside the last column and keeps the count", () => {
    const rows = [{ label: "a-very-long-subcommand-name", detail: "and a description that does not fit at all", icon: "sf:folder.fill" }];
    const screen = drawn(rows, 0, { cols: 24 }, ["$ x"], [0, 3]);
    for (let row = 1; row <= 5; row++) expect(screen.cells[row]![23]!.char).toBe(" ");
    expect(screen.text(2)).toContain("…");
    expect(screen.text(4)).toMatch(/^ +1\/1$/);
  });

  test("each frame is one synchronized update that draws over the old rows and erases only below the last one", () => {
    const text = frame(ROWS, 0, { index: 0, total: 4 }, { ...LOOK, palette: brand("true", "light", true) });
    expect(text).toStartWith("\x1b[?2026h");
    expect(text).toEndWith("\x1b[K\x1b[0m\x1b8\x1b[?7h\x1b[?2026l");
    expect(text.split("\x1b[J")).toHaveLength(2);
    expect(text.indexOf("\x1b[J")).toBeGreaterThan(text.indexOf("Switch branches"));
    expect(text.indexOf("\x1b[J")).toBe(text.lastIndexOf("\x1b[1B\r") + "\x1b[1B\r".length);
  });

  test("a shorter list drawn over a longer one leaves no old rows, and the last cell of the bottom row keeps the panel", () => {
    const look = { ...LOOK, palette: brand("true", "light", true) };
    const screen = new Screen(look.lines, look.cols, ["$ git c"], [0, 7]);
    screen.write(frame(ROWS, 0, { index: 0, total: 4 }, look));
    const tall = screen.cells.findLastIndex((row) => row.some((cell) => cell.char !== " "));
    screen.write(frame(ROWS.slice(0, 1), 0, { index: 0, total: 1 }, look));
    const short = screen.cells.findLastIndex((row) => row.some((cell) => cell.char !== " "));
    expect(short).toBeLessThan(tall);
    for (let row = short + 1; row < look.lines; row++) expect(screen.text(row)).toBe("");
    expect(screen.cells[short]![look.cols - 1]!.back).toBe(true);
    expect(screen.synced).toBe(false);
  });

  test("escape sequences in a label or detail reach the terminal as spaces", () => {
    const text = frame([{ label: "evil\x1b]0;title\x07name", detail: "\x1b[2Jgone" }], 0, { index: 0, total: 1 }, LOOK);
    expect(text).not.toContain("\x1b]");
    expect(text).not.toContain("\x1b[2J");
    expect(text).not.toContain("\x07");
  });

  test("on the Linux console the list uses only ASCII and the eight basic colors", () => {
    const text = frame(ROWS, 1, { index: 1, total: 4 }, { ...LOOK, icons: "ascii", palette: palette({ theme: "auto", depth: "basic" }, () => ({ selection: "#123456" })) });
    expect(text).toMatch(/^[\x00-\x7f]*$/);
    expect(text).toContain("\x1b[1;34m>");
    expect(text).not.toMatch(/\x1b\[[0-9;]*[34]8;/);
  });

  test("the rows setting caps the rows, and the list fits inside a short terminal", () => {
    expect(drawn(ROWS, 0, { rows: 2 }, ["$"], [0, 1]).text(5)).toContain("esc close");
    const short = drawn(ROWS, 0, { lines: 6 }, ["$"], [0, 1]);
    expect(short.text(0)).toBe("$");
    expect(short.text(1)).toContain("checkout");
    expect(short.text(2)).toContain("commit");
    expect(short.text(3)).toContain("esc close");
    expect(frame(ROWS, 0, { index: 0, total: 4 }, { ...LOOK, lines: 3 })).toBe("");
  });

  const footOf = (extra: Partial<Look>) => drawn(ROWS, 0, { cols: 80, ...extra }, ["$"], [0, 1]).text(7).trim().replace(/ {4,}/, " | ");

  test("the footer keys follow the icon set: Nerd key symbols in Nerd mode, words otherwise", () => {
    expect(footOf({ icons: "nerd" })).toBe("\u{f0312} insert   esc close | 1/4");
    expect(footOf({ icons: "unicode" })).toBe("tab insert   esc close | 1/4");
    expect(footOf({ icons: "ascii" })).toBe("tab insert   esc close | 1/4");
  });

  test("the footer names the keys you bound, and leaves out an action with no key", () => {
    const keys = { next: ["tab", "down"], previous: ["shift-tab", "up"], insert: [], run: ["enter"], close: ["escape"], update: ["ctrl-o"] } as Look["keys"];
    expect(footOf({ keys })).toBe("tab next   shift-tab previous   esc close | 1/4");
  });

  test("with hints off there is no footer", () => {
    const screen = drawn(ROWS, 0, { hints: false }, ["$"], [0, 1]);
    expect(screen.text(5)).toContain("clean");
    expect(screen.text(6)).toBe("");
    expect(screen.text(7)).toBe("");
  });

  test("the list takes up to half the terminal, at least 8 rows, never more than rows - 4, and a set rows value wins", () => {
    const work = temp(mkdtempSync("/tmp/fx"));
    const before = process.env.FIGXIT_CONFIG;
    process.env.FIGXIT_CONFIG = join(work, "config");
    try {
      expect(look(80, 24, "xterm-256color").rows).toBe(12);
      expect(look(80, 50, "xterm-256color").rows).toBe(25);
      expect(look(80, 10, "xterm-256color").rows).toBe(8);
      expect(capacity(look(80, 10, "xterm-256color"))).toBe(5);
      expect(capacity(look(80, 7, "xterm-256color"))).toBe(3);
      setSetting("rows", "5");
      expect(look(80, 50, "xterm-256color").rows).toBe(5);
      setSetting("rows", "auto");
      expect(look(80, 50, "xterm-256color").rows).toBe(25);
    } finally {
      if (before === undefined) delete process.env.FIGXIT_CONFIG;
      else process.env.FIGXIT_CONFIG = before;
    }
  });

  test("left unset, icons are Nerd glyphs when a Nerd Font is available and simple symbols when not, and a set value wins", () => {
    const work = temp(mkdtempSync("/tmp/fx"));
    const before = process.env.FIGXIT_CONFIG;
    process.env.FIGXIT_CONFIG = join(work, "config");
    try {
      const none = () => false;
      expect(look(80, 24, "xterm-ghostty", "", "", "", [], false, none).icons).toBe("nerd");
      expect(look(80, 24, "tmux-256color", "", "", "", ["tmux", "xterm-ghostty "], false, none).icons).toBe("nerd");
      expect(look(80, 24, "xterm-256color", "", "", "", ["Apple_Terminal"], false, none).icons).toBe("unicode");
      expect(look(80, 24, "xterm-256color", "", "", "", ["Apple_Terminal"], false, () => true).icons).toBe("nerd");
      expect(look(80, 24, "xterm-256color", "", "", "", [], true, () => true).icons).toBe("unicode");
      expect(look(80, 24, "linux", "", "", "", [], false, () => true).icons).toBe("ascii");
      setSetting("icons", "none");
      expect(look(80, 24, "xterm-ghostty")).toMatchObject({ icons: "nerd", bare: true });
      setSetting("icons", "unicode");
      expect(look(80, 24, "xterm-ghostty").icons).toBe("unicode");
    } finally {
      if (before === undefined) delete process.env.FIGXIT_CONFIG;
      else process.env.FIGXIT_CONFIG = before;
    }
  });

  test("with Symbols icons the list uses only characters every default macOS and Linux monospace font has", () => {
    const everyFont = new Set([..."‹›«»•×·…◊─│┌┐└┘"]);
    const kinds = ["sf:terminal.fill", "brand:git", "sf:play.fill", "sf:checkmark.circle.fill", "sf:stop.fill", "sf:trash.fill", "sf:hammer.fill", "sf:checklist", "sf:arrow.down.circle.fill", "sf:paperplane.fill", "sf:gearshape.2.fill", "sf:folder.fill", "sf:doc.fill", "sf:scope", "sf:clock.arrow.circlepath", "sf:arrow.triangle.branch", "sf:cloud.fill", "sf:cylinder.fill", "sf:flag.fill", "sf:tag.fill", "sf:book.fill", "sf:questionmark.circle.fill", "sf:plus.circle.fill", "sf:info.circle.fill", "sf:bookmark.fill", "sf:arrowshape.turn.up.right.fill", "sf:unknown"];
    const rows: Row[] = [...kinds.map((icon, at) => ({ label: `row${at}`, detail: "kind", icon })), { label: "~/a/very/long/path/that/does/not/fit/in/the/row/at/all/anymore/really", detail: "folder", icon: "sf:folder.fill" }];
    const keys = { next: ["down"], previous: ["up"], insert: ["tab"], run: ["enter"], close: ["escape"], update: ["ctrl-o"] } as Look["keys"];
    const drawn = (["plain", "card"] as const).flatMap((style) => [false, true].flatMap((moved) =>
      [{ state: "available" as const, version: "2.1.0" }, undefined].map((update) =>
        frame(rows, 0, { index: 0, total: rows.length, update }, { ...LOOK, lines: 60, rows: 40, cols: 48, style, keys: moved ? { ...keys!, next: ["right"], previous: ["left"] } : keys }),
      ),
    ));
    const outside = [...new Set([...drawn.join("").replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b[78D]/g, "")])].filter((char) => char.charCodeAt(0) > 0x7e && !everyFont.has(char));
    expect(outside).toEqual([]);
  });

  test("each verb and kind has one glyph per icon set, one cell wide, and a prompt sign for any other command", () => {
    const icons = ["sf:play.fill", "sf:checkmark.circle.fill", "sf:stop.fill", "sf:trash.fill", "sf:hammer.fill", "sf:checklist", "sf:arrow.down.circle.fill", "sf:paperplane.fill", "sf:gearshape.2.fill", "sf:folder.fill", "sf:doc.fill", "sf:scope", "sf:clock.arrow.circlepath", "sf:arrow.triangle.branch", "sf:greaterthan.square.fill", "sf:bookmark.fill", "sf:checkmark", "sf:display", "sf:terminal.fill", "brand:git"];
    expect(icons.map((icon) => glyph(icon, "unicode")).join("")).toBe(">+××#~v^*/•◊«*$o+@$$");
    expect(icons.map((icon) => glyph(icon, "ascii")).join("")).toBe(">+xx#~v^*/-oh*$o+@$$");
    expect(icons.map((icon) => glyph(icon, "nerd").codePointAt(0)!.toString(16)).join(" ")).toBe("f0f1b f0096 f0425 f0a7a f01a7 f140c f0120 f14df f08bb f024b f0214 f04ce f02da f062c f018d f0718 f012c f0379 f07b7 f07b7");
    for (const set of ["unicode", "nerd", "ascii"] as const) for (const icon of icons) expect(Bun.stringWidth(glyph(icon, set))).toBe(1);
  });
});

describe("file and folder icons", () => {
  const nerd = (icon: string, label: string) => glyph(icon, "nerd", label).codePointAt(0)!.toString(16);

  test("in Nerd mode a file gets its type's icon by name, then by extension, else the plain file icon", () => {
    expect(nerd("sf:doc.fill", "Makefile")).toBe("e779");
    expect(nerd("sf:doc.fill", "package.json")).toBe("e71e");
    expect(nerd("sf:doc.fill", "src/main.ts")).toBe("e628");
    expect(nerd("sf:doc.fill", "notes.final.md")).toBe("f48a");
    expect(nerd("sf:doc.fill", "unknown.zzz")).toBe("f0214");
    expect(glyph("sf:doc.fill", "unicode", "Makefile")).toBe("•");
  });

  test("well-known folders get their own icon, in ls and z lists alike", () => {
    expect(nerd("sf:folder.fill", "Downloads/")).toBe("f024d");
    expect(nerd("sf:folder.fill", "node_modules/")).toBe("e718");
    expect(nerd("sf:arrowshape.turn.up.right.fill", "~/Documents")).toBe("f0c82");
    expect(nerd("sf:folder.fill", "engine/")).toBe("f024b");
  });

  test("every icon in the file table is one cell wide", () => {
    const table = JSON.parse(readFileSync(join(import.meta.dir, "../src/filetypes.json"), "utf8"));
    for (const map of [table.folders, table.names, table.extensions]) for (const hex of Object.values(map) as string[]) expect(Bun.stringWidth(String.fromCodePoint(parseInt(hex, 16)))).toBe(1);
  });

  const ITEMS: Row[] = [{ label: "docs/", icon: "sf:folder.fill" }, { label: "Makefile", icon: "sf:doc.fill" }, { label: "notes.md", icon: "sf:doc.fill" }];

  test("en3sis draws folder icons and names in its blue, and file icons stay muted", () => {
    const LIGHT = brand("true", "light", true);
    const lines = listOf(ITEMS, -1, { palette: LIGHT, cols: 60 });
    expect(LIGHT.folder).toBe("38;2;23;100;255");
    expect(lines[1]).toContain(`\x1b[${LIGHT.folder}m/`);
    expect(lines[1]).toContain(`\x1b[1;${LIGHT.folder}md`);
    expect(lines[2]).toContain(`\x1b[${LIGHT.dim}m•`);
  });

  test("Omarchy folders take the theme's blue, color4", () => {
    const colors = themed(parseColors('accent = "#ff9e64"\ncolor4 = "#7aa2f7"\nforeground = "#c0caf5"\n'), "true");
    expect(colors.folder).toBe("38;2;122;162;247");
    expect(themed(parseColors('accent = "#ff9e64"\n'), "true").folder).toBe("38;2;255;158;100");
  });

  test("the terminal theme uses ANSI blue for folders, and LS_COLORS for folders and file types when it is set", () => {
    expect(plainPalette("true", "light", true).folder).toBe("34");
    const ls = plainPalette("true", "light", true, "di=01;34;42:*.md=38;5;184:*Makefile=33:*.ts=0");
    expect(ls.folder).toBe("1;34");
    const lines = listOf(ITEMS, -1, { palette: ls, cols: 60 });
    expect(lines[1]).toContain("\x1b[1;34m/");
    expect(lines[2]).toContain("\x1b[33m•");
    expect(lines[3]).toContain("\x1b[38;5;184m•");
    expect(lines[3]).toContain("\x1b[48;5;255m\x1b[1mn");
  });

  test("typed letters on a folder name stay in the folder color, bold and underlined", () => {
    const LIGHT = brand("true", "light", true);
    const line = listOf(ITEMS, 0, { palette: LIGHT, cols: 60 }, "do")[1]!;
    expect(line).toContain(`\x1b[1;4;${LIGHT.folder}mdo\x1b`);
    expect(line).toContain(`\x1b[1;${LIGHT.folder}mc`);
  });
});

describe("the list a session uses", () => {
  const user = { value: "popup", source: "user" as const };
  const fallback = { value: "inline", source: "default" as const };
  const hints = (fields: string[]) => hintsFrom(fields);

  test("inline is the Linux default, and a shell without inline support keeps the popup", () => {
    expect(chooseUi(hints(["1", "", "", "1", "xterm-256color"]), fallback, "linux")).toEqual({ ui: "inline", reason: "the default" });
    expect(chooseUi(hints(["1", "", "", "", "xterm-256color"]), fallback, "darwin")).toEqual({ ui: "inline", reason: "the default" });
    expect(chooseUi(hints(["", "", "", "1", "xterm"]), fallback, "linux").ui).toBe("ide");
  });

  test("FIGXIT_UI wins over the config file, FIGXIT_UI=popup still means ide, and ide falls back only when there is no display", () => {
    expect(chooseUi(hints(["1", "inline", "", "1", "xterm"]), user, "linux")).toEqual({ ui: "inline", reason: "set by FIGXIT_UI" });
    expect(chooseUi(hints(["1", "popup", "", "1", "xterm"]), fallback, "linux").ui).toBe("ide");
    expect(chooseUi(hints(["1", "ide", "", "1", "linux"]), fallback, "linux").ui).toBe("ide");
    expect(chooseUi(hints(["1", "ide", "", "", "xterm"]), fallback, "linux")).toEqual({ ui: "inline", reason: "IDE-style is set by FIGXIT_UI, but this session has no graphical desktop" });
    expect(chooseUi(hints(["1", "ide", "1", "1", "xterm"]), fallback, "linux").reason).toContain("over SSH");
    expect(chooseUi(hints(["1", "ide", "1", "", "xterm"]), fallback, "darwin").ui).toBe("ide");
  });

  test("a popup that can't be placed falls back to inline, and says why", () => {
    expect(chooseUi(hints(["1", "", "1", "1", "xterm"]), user, "linux").reason).toContain("over SSH");
    expect(chooseUi(hints(["1", "", "", "", "xterm"]), user, "linux").reason).toContain("no graphical desktop");
    expect(chooseUi(hints(["1", "", "", "1", "linux"]), user, "linux").reason).toContain("Linux console");
    expect(chooseUi(hints(["1", "", "1", "", "xterm"]), user, "linux").ui).toBe("inline");
  });

  test("on macOS, ui = ide keeps the IDE-style list, even over SSH", () => {
    expect(chooseUi(hints(["1", "", "1", "", "xterm"]), user, "darwin").ui).toBe("ide");
  });
});

describe("the config file", () => {
  test("reads key = value lines, skips comments, unknown keys and bad values, and reads ui = popup as ide", () => {
    expect(parseConfig("# figxit\nui = popup\nrows=9 # more\nicons = emoji\ncolor = red\nhints = off\n")).toEqual({ ui: "ide", rows: "9", hints: "off" });
    expect(parseConfig("rows = 0\nrows = 99")).toEqual({});
  });
});

describe("figxit config", () => {
  const work = temp(mkdtempSync("/tmp/fx"));
  const env = { ...pinnedEnv(work), FIGXIT_SOCK: join(work, "e.sock"), FIGXIT_CONFIG: join(work, "config"), FIGXIT_SYSTEM_CONFIG: join(work, "system") };
  const run = (...args: string[]) => {
    const out = Bun.spawnSync([process.execPath, join(import.meta.dir, "../src/main.ts"), "config", ...args], { env });
    return { code: out.exitCode, out: out.stdout.toString().trim(), err: out.stderr.toString().trim() };
  };

  test("the user file wins over the system file, and set keeps the other lines", () => {
    writeFileSync(join(work, "system"), "ui = popup\nrows = 9\n");
    writeFileSync(join(work, "config"), "# mine\nrows = 4\n");
    expect(run("get", "ui").out).toBe("ide");
    expect(run("get", "rows").out).toBe("4");
    expect(run("set", "ui", "inline").code).toBe(0);
    expect(readFileSync(join(work, "config"), "utf8")).toBe("# mine\nrows = 4\nui = inline\n");
    expect(run("get", "ui").out).toBe("inline");
  });

  test("on macOS an install that used the Figxit app keeps the popup, and a fresh one starts inline", () => {
    const fresh = mkdtempSync("/tmp/fx");
    const get = (extra: Record<string, string>) =>
      Bun.spawnSync([process.execPath, join(import.meta.dir, "../src/main.ts"), "config", "list"], { env: { ...pinnedEnv(fresh), FIGXIT_SOCK: join(fresh, "e.sock"), ...extra } }).stdout.toString().split("\n").find((row) => row.startsWith("ui "));
    try {
      expect(get({})).toMatch(/^ui +inline +default$/);
      writeFileSync(join(fresh, "dev.figxit.helper.plist"), "");
      const earlier = get({ FIGXIT_EARLIER_APP: join(fresh, "dev.figxit.helper.plist") });
      if (process.platform === "darwin") expect(earlier).toMatch(/^ui +ide \(IDE-style\) +old Figxit app$/);
      else expect(earlier).toMatch(/^ui +inline +default$/);
      writeFileSync(join(fresh, "figxit-config"), "ui = inline\n");
      expect(get({ FIGXIT_EARLIER_APP: join(fresh, "dev.figxit.helper.plist") })).toMatch(/^ui +inline +~/);
    } finally {
      rmSync(fresh, { recursive: true, force: true });
    }
  });

  test("config list shows preview, on by default, and set preview off is kept", () => {
    expect(run("list").out).toMatch(/^preview +on +default$/m);
    expect(run("set", "preview", "off").code).toBe(0);
    expect(run("get", "preview").out).toBe("off");
    expect(run("set", "preview", "maybe").code).not.toBe(0);
    expect(run("set", "preview", "on").code).toBe(0);
  });

  test("a bad value is refused and changes nothing", () => {
    const before = readFileSync(join(work, "config"), "utf8");
    expect(run("set", "rows", "0")).toMatchObject({ code: 2, err: "figxit config: rows must be auto or a number from 1 to 50" });
    expect(run("set", "theme", "pink").code).toBe(2);
    expect(readFileSync(join(work, "config"), "utf8")).toBe(before);
  });

  test("enter falls back to the old enter-inserts file, and the config file wins over it", () => {
    expect(run("get", "enter").out).toBe("run");
    writeFileSync(join(work, "enter-inserts"), "");
    expect(run("get", "enter").out).toBe("insert");
    run("set", "enter", "run");
    expect(run("get", "enter").out).toBe("run");
  });
});

describe("the colors of the inline list", () => {
  const COLORS = 'accent = "#89b4fa"\nselection = "#45475a"\nforeground = "#cdd6f4"\nbright_foreground = "#ffffff"\ndark_foreground = "#7f849c"\nred = "#f38ba8"\nmode = "dark"\n';

  test("en3sis is drawn like an Omarchy theme: surface-muted panel, accent band, a blue FIGXIT badge and logo bars in a lighter blue", () => {
    expect(brand("true", "light", true)).toMatchObject({ panel: "48;2;243;244;248", band: "48;2;217;227;249", accent: "38;2;23;100;255", badge: "1;48;2;23;100;255;38;2;255;255;255", logo: "38;2;127;170;255", dim: "38;2;103;105;108", danger: "38;2;217;45;32" });
    expect(brand("true", "dark", true)).toMatchObject({ panel: "48;2;22;24;29", band: "48;2;33;47;74", accent: "38;2;77;139;255", dim: "38;2;162;163;165", danger: "38;2;255;107;94" });
    expect(brand("256", "light").badge).toBe("1;48;5;27;38;5;231");
  });

  test("Omarchy: lighter_background panel, the accent mixed 20% into it for the band, and the badge text in the theme background", () => {
    const colors = palette({ theme: "auto", depth: "true", tint: true }, () => parseColors(TOKYO_FULL));
    expect(colors).toMatchObject({ panel: "48;2;36;40;59", band: "48;2;53;64;97", accent: "38;2;122;162;247", badge: "1;48;2;122;162;247;38;2;26;27;38", text: "38;2;169;177;214", danger: "38;2;247;118;142" });
  });

  test("Omarchy takes muted from color8 and red from color1 when the theme has them", () => {
    const colors = themed(parseColors(TOKYO_FULL + 'color8 = "#414868"\ncolor1 = "#ff0000"\n'), "true");
    expect(colors.danger).toBe("38;2;255;0;0");
    expect(colors.dim).toBe("38;2;65;72;104");
  });

  test("without truecolor the theme falls back to the nearest 256-color index", () => {
    const colors = themed(parseColors(COLORS), "256");
    expect(colors.select).toBe(`48;5;${nearest256("#45475a")};38;5;231`);
    expect(colors.dim).toBe(`38;5;${nearest256("#7f849c")}`);
  });

  test("a theme without a selection color still highlights the selected row in setup", () => {
    expect(themed({ foreground: "#cdd6f4" }, "256").select).toBe(brand("256").select);
  });

  test("auto uses the Omarchy theme when there is one, en3sis uses the brand, terminal uses only reverse video and dim", () => {
    const omarchy = () => parseColors(COLORS);
    expect(palette({ theme: "auto", depth: "true" }, omarchy).accent).toBe("38;2;137;180;250");
    expect(palette({ theme: "auto", depth: "true" }, () => null)).toEqual(brand("true"));
    expect(palette({ theme: "en3sis", depth: "true" }, omarchy)).toEqual(brand("true"));
    expect(palette({ theme: "terminal", depth: "true" }, omarchy)).toEqual(plainPalette());
  });

  test("Omarchy descriptions on the panel are lifted to 4.5:1 contrast", () => {
    const colors = themed(parseColors(TOKYO_FULL), "true", true);
    const [r, g, b] = colors.dim.split(";").slice(2).map(Number);
    const hex = `#${[r, g, b].map((part) => part!.toString(16).padStart(2, "0")).join("")}`;
    expect(contrast("#565f89", "#24283b")).toBeLessThan(4.5);
    expect(contrast(hex, "#24283b")).toBeGreaterThanOrEqual(4.5);
    expect(themed(parseColors(TOKYO_FULL), "true", false).dim).toBe("38;2;86;95;137");
  });

  test("no panel or band for an unknown background or 8 colors, 256-color grays for the terminal theme, and panel = none drops only the panel", () => {
    expect(palette({ theme: "terminal", depth: "true", background: "dark", tint: true }, () => parseColors(TOKYO_FULL))).toMatchObject({ panel: "48;5;235", band: "48;5;237", accent: "34", faint: "90", danger: "31" });
    expect(palette({ theme: "terminal", depth: "true", background: "light", tint: true }, () => null)).toMatchObject({ panel: "48;5;255", band: "48;5;253" });
    expect(palette({ theme: "terminal", depth: "true", tint: true }, () => null)).toMatchObject({ panel: "", band: "", accent: "34", dim: "2" });
    expect(palette({ theme: "en3sis", depth: "true", tint: true }, () => null)).toMatchObject({ accent: "34", danger: "31", badge: "1;7" });
    expect(palette({ theme: "en3sis", depth: "true", tint: true }, () => null)).toMatchObject({ panel: "", band: "" });
    expect(palette({ theme: "en3sis", depth: "basic", background: "dark", tint: true }, () => null)).toMatchObject({ panel: "", band: "" });
    expect(palette({ theme: "en3sis", depth: "true", background: "dark" }, () => null)).toMatchObject({ panel: "", band: "48;2;33;47;74" });
    expect(palette({ theme: "auto", depth: "true" }, () => parseColors(TOKYO_FULL)).panel).toBe("");
    expect(palette({ theme: "en3sis", depth: "256", background: "dark", tint: true }, () => null).panel).toBe(`48;5;${nearest256("#16181d")}`);
  });

  test("COLORFGBG tells a light terminal from a dark one", () => {
    expect([background("15;0"), background("0;15"), background("0;default;15"), background("7;8"), background("default;default"), background("")]).toEqual(["dark", "light", "light", "dark", "", ""]);
  });

  test("without COLORFGBG the terminal's OSC 11 reply tells light from dark", () => {
    expect([background("", "rgb:f3f3/f4f4/f8f8"), background("", "rgb:16/18/1d"), background("", "rgba:fff/fff/fff/ffff"), background("", "rgb:2c2c/3030/3939"), background("", "garbage"), background("", "")]).toEqual(["light", "dark", "light", "dark", "", ""]);
    expect(background("15;0", "rgb:ffff/ffff/ffff")).toBe("dark");
    expect(hintsFrom(["1", "inline", "", "", "xterm-ghostty", "truecolor", "", "rgb:f3f3/f4f4/f8f8"]).shade).toBe("rgb:f3f3/f4f4/f8f8");
  });
});

const TOKYO_FULL = 'accent = "#7aa2f7"\nbackground = "#1a1b26"\nselection = "#292e42"\nforeground = "#a9b1d6"\ndark_foreground = "#565f89"\nbright_foreground = "#c0caf5"\nlighter_background = "#24283b"\nred = "#f7768e"\n';
const GROUPED: Row[] = [
  { label: "dev", detail: "Start the dev server", icon: "sf:play.fill", group: "Develop" },
  { label: "test", detail: "Run the tests", icon: "sf:checkmark.circle.fill", group: "Develop" },
  { label: "lint", detail: "Check the code", icon: "sf:checklist", group: "Develop" },
  { label: "release", detail: "Publish a release", icon: "sf:paperplane.fill", group: "Deploy", tint: CAUTION },
  { label: "stage", detail: "Deploy to staging", icon: "sf:paperplane.fill", group: "Deploy" },
];
const strip = (text: string) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");

function listOf(items: Row[], selected: number, extra: Partial<Look>, typed?: string, top = 0) {
  const all = { ...LOOK, ...extra };
  const view = windowed(items, selected, top, all.rows);
  return body(view.lines, view.selected, { index: selected, total: items.length, typed }, all);
}

describe("the design", () => {
  const LIGHT = brand("true", "light", true);
  const OMARCHY = palette({ theme: "auto", depth: "true", tint: true }, () => parseColors(TOKYO_FULL));

  for (const [name, colors] of [["en3sis light", LIGHT], ["Omarchy", OMARCHY]] as const) {
    test(`${name}: SGR snapshot`, () => {
      expect(listOf(GROUPED, 1, { palette: colors, cols: 80 }, "t")).toMatchSnapshot();
    });
  }

  test("Plain: the icon, 2 spaces, the name column, 3 spaces, the description, with group titles and a rule to the edge", () => {
    const text = listOf(GROUPED, 1, { palette: LIGHT, cols: 80 }).map(strip);
    expect(text[0]!.trim()).toBe("");
    expect(text[1]).toMatch(/^   DEVELOP ─+   $/);
    expect(Bun.stringWidth(text[1]!)).toBe(80);
    expect(text[2]!.trimEnd()).toBe("   >  dev       Start the dev server");
    expect(text[3]!.trimEnd()).toMatch(/^   \+  test      Run the tests {39}enter run$/);
    expect(text[5]).toMatch(/^   DEPLOY ─+   $/);
    expect(text[6]!.trimEnd()).toBe("   ^  release   Publish a release");
    expect(text.at(-2)).toMatch(/^   tab insert   esc close +2\/5   $/);
    expect(text.at(-1)!.trim()).toBe("");
  });

  test("with no icons, names start where the icons were, in both designs, and a production row says prod", () => {
    const lines = listOf(GROUPED, 1, { palette: LIGHT, cols: 80, bare: true });
    const text = lines.map((line) => strip(line).trimEnd());
    expect(text.slice(1, 7)).toEqual(["   DEVELOP " + "─".repeat(66), "   dev       Start the dev server", `   test      Run the tests${" ".repeat(42)}enter run`, "   lint      Check the code", "   DEPLOY " + "─".repeat(67), "   release   Publish a release  prod"]);
    expect(lines[3]).toContain(`\x1b[${LIGHT.band}m`);
    expect(lines[6]).toContain(`\x1b[${LIGHT.danger}m  prod`);
    const card = listOf(GROUPED, 1, { palette: LIGHT, cols: 80, bare: true, style: "card" }).map(strip);
    expect(card[3]).toMatch(/^│  test      Run the tests +enter run │$/);
    expect(card[6]).toMatch(/^│  release   Publish a release  prod +│$/);
    for (const line of card) expect(Bun.stringWidth(line)).toBe(80);
  });

  test("Card: a frame with the command and the count on top and the keys at the bottom, and a band inside the frame", () => {
    const draw = (extra: Partial<Look>) => {
      const all = { ...LOOK, palette: LIGHT, cols: 60, style: "card" as const, ...extra };
      const view = windowed(GROUPED, 1, 0, all.rows);
      return body(view.lines, view.selected, { index: 1, total: 5, title: "make" }, all);
    };
    const text = draw({}).map(strip);
    expect(text[0]).toMatch(/^┌─ make ─+ 2\/5 ─┐$/);
    expect(text[1]).toMatch(/^│  DEVELOP ─+  │$/);
    expect(text[3]).toMatch(/^│  \+  test      Run the tests +enter run │$/);
    expect(text.at(-1)).toMatch(/^└─+ tab insert   esc close ─┘$/);
    for (const line of text) expect(Bun.stringWidth(line)).toBe(60);
    expect(draw({ icons: "nerd" }).map(strip)[0]).toMatch(/^╭─ make ─+ 2\/5 ─╮$/);
    expect(draw({ icons: "ascii" }).map(strip).at(-1)).toMatch(/^\+-+ tab insert   esc close -\+$/);
    expect(draw({ hints: false }).map(strip).at(-1)).toMatch(/^└─+┘$/);
    expect(draw({})[3]).toContain(`\x1b[${LIGHT.band}m`);
  });

  test("on a wide terminal the list stops at 160 columns", () => {
    for (const style of ["plain", "card"] as const) for (const line of listOf(GROUPED, 1, { palette: LIGHT, cols: 200, style }).map(strip)) if (line.trim()) expect(Bun.stringWidth(line)).toBe(160);
  });

  test("a name past the column is cut, and the selected row shows it whole with its description after it", () => {
    const rows = [{ label: "x".repeat(30), detail: "d".repeat(100), icon: "sf:play.fill" }, { label: "y", detail: "short" }];
    const text = listOf(rows, 0, { palette: LIGHT, cols: 60 }).map(strip);
    expect(text[1]).toMatch(new RegExp(`^   >  ${"x".repeat(30)}   d{17}…   $`));
    expect(text[2]).toMatch(/^   \$  y {23}   short +$/);
    const other = listOf(rows, 1, { palette: LIGHT, cols: 60 }).map(strip);
    expect(other[1]).toMatch(/^   >  x{23}…   d{23,}…   $/);
    expect(other[1]!.indexOf("d")).toBe(other[2]!.indexOf("short"));
    const narrow = listOf(rows, 0, { palette: LIGHT, cols: 46 }).map(strip);
    expect(narrow[1]).toMatch(new RegExp(`^   >  ${"x".repeat(30)} +$`));
    expect(narrow[1]).not.toContain("d");
  });

  test("descriptions start in the same column while the list scrolls", () => {
    const rows = ["add", "am", "cherry-pick", "mv", "rm", "gc"].map((label) => ({ label, detail: "about it" }));
    const starts = rows.map((_, at) => {
      const view = windowed(rows, at, Math.min(at, 4), 2);
      const lines = body(view.lines, view.selected, { index: at, total: rows.length, longest: longestName(rows) }, { ...LOOK, cols: 80, rows: 2 });
      return lines.map(strip).filter((line) => line.includes("about it")).map((line) => line.indexOf("about it"));
    });
    expect(new Set(starts.flat()).size).toBe(1);
  });

  test("a path wider than the row keeps its last folders whole and loses its start", () => {
    expect(fit("~/Documents/Projects/figxit", 22, false)).toBe("~/Doc…/Projects/figxit");
    expect(fit("~/Documents/Projects/figxit", 40, false)).toBe("~/Documents/Projects/figxit");
    expect(fit("~/a/very-long-folder-name-that-will-not-fit", 20, false)).toBe("very-long-…l-not-fit");
    expect(fit("engine/node_modules/@withfig/autocomplete/", 30, false)).toBe("engine…/@withfig/autocomplete/");
    expect(fit("a-plain-long-name", 10, false)).toBe("a-plain-l…");
    const text = listOf([{ label: "~/Documents/Projects/figxit/.claude/worktrees/v2-layouts-a02f85/engine/node_modules/@withfig/autocomplete", icon: "sf:scope" }], 0, { palette: LIGHT, cols: 80 }).map(strip);
    expect(text[1]).toMatch(/^   ◊  .*…\/.*@withfig\/autocomplete {3}$/);
  });

  test("names are bold on every row, and the selected one has a band, an accent icon and its description in ink", () => {
    const lines = listOf(GROUPED, 1, { palette: LIGHT, cols: 80 });
    const back = `\x1b[0m\x1b[${LIGHT.band}m`;
    expect(lines[3]).toContain(`${back}\x1b[${LIGHT.accent}m+`);
    expect(lines[3]).toContain(`${back}\x1b[1mt`);
    expect(lines[3]).toContain(`${back}Run the tests`);
    expect(lines[2]).toContain("\x1b[1mdev");
    expect(lines[2]).toContain(`\x1b[${LIGHT.dim}m>`);
    expect(lines[2]).toContain(`\x1b[${LIGHT.dim}mStart the dev server`);
    expect(lines[2]).not.toContain(LIGHT.band);
  });

  test("the band has round ends with a Nerd Font and square ends without one", () => {
    const ends = `\x1b[${LIGHT.band.replace("48;", "38;")}m`;
    const nerd = listOf(GROUPED, 1, { palette: LIGHT, cols: 80, icons: "nerd" })[3]!;
    expect(nerd).toContain(`${ends}\ue0b6`);
    expect(nerd).toContain(`\x1b[${LIGHT.act.replace("48;", "38;")}m\ue0b4`);
    expect(Bun.stringWidth(strip(nerd))).toBe(80);
    expect(listOf(GROUPED, 1, { palette: LIGHT, cols: 80 })[3]).not.toMatch(/[\ue0b6\ue0b4]/);
    expect(listOf(GROUPED, 1, { palette: LIGHT, cols: 80, icons: "nerd", style: "card" }).join("")).not.toMatch(/[\ue0b6\ue0b4]/);
  });

  test("in Terminal, a Nerd list uses no character from U+E000 to U+F8FF, which Terminal shows as a boxed ?", () => {
    expect(look(80, 24, "xterm-256color", "", "", "", ["Apple_Terminal"]).highGlyphs).toBe(true);
    expect(look(80, 24, "xterm-256color", "", "", "", ["iTerm.app"]).highGlyphs).toBe(false);
    const rows: Row[] = [{ label: "Makefile", detail: "File", icon: "sf:doc.fill" }, { label: "node_modules/", icon: "sf:folder.fill" }, { label: "Downloads/", icon: "sf:folder.fill" }];
    const drawn = (extra: Partial<Look>) => frame(rows, 0, { index: 0, total: 3, update: { state: "available", version: "2.1.0" } }, { ...LOOK, palette: LIGHT, cols: 110, icons: "nerd", ...extra });
    expect(drawn({})).toMatch(/[\ue000-\uf8ff]/);
    const terminal = drawn({ highGlyphs: true });
    expect(terminal).not.toMatch(/[\ue000-\uf8ff]/);
    for (const icon of ["\u{f0214}", "\u{f024b}", "\u{f024d}", "\u{f0311} run"]) expect(terminal).toContain(icon);
    expect(Bun.stringWidth(strip(listOf(rows, 0, { palette: LIGHT, cols: 80, icons: "nerd", highGlyphs: true })[1]!))).toBe(80);
  });

  test("the selected row ends in what Enter does, in a stronger color, and no other row has it", () => {
    const rows: Row[] = [{ label: "dev", detail: "Start", run: true }, { label: "docs", detail: "Write" }, { label: "ship", detail: "Deploy", tint: CAUTION }, { label: "ship-all", detail: "Deploy", tint: CAUTION, run: true }];
    const row = (at: number, extra: Partial<Look> = {}) => listOf(rows, at, { palette: LIGHT, cols: 60, rows: 10, ...extra }).slice(1, 5);
    expect(row(0)[0]).toContain(`\x1b[${LIGHT.act}m\x1b[1m enter run `);
    expect(row(2)[2]).toContain(`\x1b[${LIGHT.warn}m\x1b[1m enter insert `);
    expect(row(3)[3]).toContain(" enter close ");
    expect(row(0, { enter: "insert" })[0]).toContain(" enter run ");
    expect(row(1, { enter: "insert" })[1]).toContain(" enter insert ");
    const keys = { next: ["down"], previous: ["up"], insert: ["tab"], run: ["ctrl-y"], close: ["escape"], update: ["ctrl-o"] } as Look["keys"];
    expect(row(0, { keys })[0]).toContain(" ctrl-y run ");
    expect(row(1).filter((line) => line.includes("enter"))).toHaveLength(1);
    expect(row(-1).join("")).not.toContain("enter");
    expect(row(0, { hints: false }).join("")).not.toContain("enter");
  });

  test("a row too narrow for the action leaves it in the footer, and its description is cut before the action", () => {
    const rows: Row[] = [{ label: "test", detail: "Run every test in the repository and report the ones that fail" }];
    const wide = listOf(rows, 0, { palette: LIGHT, cols: 60 }).map(strip);
    expect(wide[1]).toMatch(/…   +enter run  +$/);
    const narrow = listOf(rows, 0, { palette: LIGHT, cols: 34 }).map(strip);
    expect(narrow[1]).not.toContain("enter");
    expect(narrow.at(-2)).toContain("enter");
    for (const line of [...wide, ...narrow.slice(0, 3)]) expect([60, 34]).toContain(Bun.stringWidth(line));
  });

  test("typed letters are accent and bold, on the band too", () => {
    const lines = listOf(GROUPED, 1, { palette: LIGHT, cols: 80 }, "t");
    expect(lines[3]).toContain(`\x1b[0m\x1b[${LIGHT.band}m\x1b[1;${LIGHT.accent}mt`);
    expect(lines[4]).toContain(`\x1b[0m\x1b[${LIGHT.panel}m\x1b[1;${LIGHT.accent}mt`);
  });

  test("typed letters on a production row stay red and are underlined", () => {
    const row = listOf(GROUPED, 1, { palette: LIGHT, cols: 80 }, "re").find((line) => strip(line).includes("release"))!;
    expect(row).toContain(`\x1b[1;4;${LIGHT.danger}mre\x1b`);
    expect(row).not.toContain(`\x1b[1;${LIGHT.accent}m`);
  });

  test("the note is a muted row of its own above the footer", () => {
    const all = { ...LOOK, palette: LIGHT, cols: 80 };
    const view = windowed(ROWS, 0, 0, 6);
    const lines = body(view.lines, view.selected, { index: 0, total: 4, note: "m isn't installed. Options come from its spec." }, all);
    expect(lines.at(-3)).toContain(`\x1b[${LIGHT.dim}mm isn't installed. Options come from its spec.`);
    expect(strip(lines.at(-2)!)).toContain("1/4");
  });

  test("with an unknown background there is no panel or band, and a caret and bold mark the selection", () => {
    const colors = brand("true");
    const lines = listOf(GROUPED, 1, { palette: colors, cols: 80 });
    expect(lines.join("")).not.toContain("\x1b[48;");
    expect(strip(lines[3]!)).toStartWith(" › +  test");
    expect(lines[3]).toContain(`\x1b[1;${colors.accent}m›`);
    expect(lines[3]).toContain("\x1b[1mt");
  });

  test("a config file that still has layout is read without an error, and config list leaves it out", () => {
    expect(parseConfig("layout = gutter\nrows = 4\n")).toEqual({ rows: "4" });
  });

  test("the typed letters are found as a prefix, inside the name, or spread out", () => {
    expect([...typedAt("release", "rel")]).toEqual([0, 1, 2]);
    expect([...typedAt("pre-release", "rel")]).toEqual([4, 5, 6]);
    expect([...typedAt("Release", "RL")]).toEqual([0, 2]);
    expect([...typedAt("dev", "x")]).toEqual([]);
    expect([...typedAt("dev", "")]).toEqual([]);
  });

});

describe("every theme and mode", () => {
  const MAKEFILE = "##@ Develop\ndev: ## Start the dev server\ntest: ## Run the tests\n##@ Deploy\nrelease: ## [prod] Publish a release\nstage: ## Deploy to staging\n";
  const items = grouped(parseMakefile(MAKEFILE));
  const release = items.findIndex((item) => item.label === "release");
  const modes: [string, ReturnType<typeof brand>, string][] = [
    ["en3sis light", palette({ theme: "en3sis", depth: "true", background: "light", tint: true }, () => null), "38;2;217;45;32"],
    ["en3sis dark", palette({ theme: "en3sis", depth: "true", background: "dark", tint: true }, () => null), "38;2;255;107;94"],
    ["Omarchy", palette({ theme: "auto", depth: "true", tint: true }, () => parseColors(TOKYO_FULL)), "38;2;247;118;142"],
    ["terminal", palette({ theme: "terminal", depth: "true", background: "dark", tint: true }, () => null), "31"],
    ["panel none", palette({ theme: "en3sis", depth: "true", background: "light" }, () => null), "38;2;217;45;32"],
    ["unknown background", palette({ theme: "en3sis", depth: "true", tint: true }, () => null), "31"],
    ["256 colors", palette({ theme: "en3sis", depth: "256", background: "dark", tint: true }, () => null), `38;5;${nearest256("#ff6b5e")}`],
    ["8 colors", palette({ theme: "auto", depth: "basic", background: "dark", tint: true }, () => parseColors(TOKYO_FULL)), "31"],
  ];

  for (const [name, colors, red] of modes) {
    test(`${name}: group headers, red production rows and enter insert`, () => {
      expect(colors.danger).toBe(red);
      const look = { palette: colors, cols: 80, rows: 10 };
      const other = listOf(items, 0, look);
      const text = other.map(strip);
      expect(text.some((line) => /^   DEVELOP ─+ *$/.test(line))).toBe(true);
      expect(text.some((line) => /^   DEPLOY ─+ *$/.test(line))).toBe(true);
      const row = other.find((line) => strip(line).includes("release"))!;
      expect(strip(row)).not.toContain("[prod]");
      expect(row).toContain(`\x1b[${red}m^`);
      expect(row).toContain(`\x1b[1;${red}mr`);
      expect(text.some((line) => line.includes("enter insert"))).toBe(false);
      const chosen = listOf(items, release, look);
      const selected = chosen.find((line) => strip(line).includes("release"))!;
      expect(selected).toContain(`\x1b[${red}m^`);
      expect(selected).toContain(`\x1b[1;${red}mr`);
      expect(chosen.map(strip).some((line) => line.includes("enter insert"))).toBe(true);
    });
  }
});

describe("the same at every width", () => {
  const MAKEFILE = "##@ Develop\ndev: ## Start the dev server, watch every file in the project, reload the browser on change and keep the logs of every request in a file\ntest: ## Run the tests\n##@ Deploy\nrelease: ## [prod] Publish a release\nstage: ## Deploy to staging\nlint: ## Check the code\n";
  const items = grouped(parseMakefile(MAKEFILE));
  const release = items.findIndex((item) => item.label === "release");
  const modes = [brand("true", "light", true), palette({ theme: "auto", depth: "true", tint: true }, () => parseColors(TOKYO_FULL)), palette({ theme: "terminal", depth: "256", background: "dark", tint: true }, () => null), brand("basic")];

  for (const cols of [40, 60, 80, 120]) {
    test(`${cols} columns: descriptions end in … 3 columns before the edge, and names are bold`, () => {
      for (const colors of modes) {
        const lines = listOf(items, release, { palette: colors, cols, rows: 10 });
        const text = lines.map(strip);
        const dev = text.find((line) => line.includes(" dev "))!;
        expect(dev.trimEnd()).toEndWith("…");
        expect(Bun.stringWidth(dev.trimEnd())).toBe(cols - 3);
        const row = lines.find((line) => strip(line).includes("release"))!;
        expect(row).toContain(`\x1b[${["1", colors.danger].join(";")}mr`);
      }
    });
  }

  test("footer keys are ink and never bold, actions and the count are muted", () => {
    const LIGHT = brand("true", "light", true);
    for (const cols of [50, 80]) {
      const foot = listOf(items, 0, { palette: LIGHT, cols, rows: 10 }).at(-2)!;
      expect(foot).toContain(`\x1b[0m\x1b[${LIGHT.panel}mtab`);
      expect(foot).toContain(`\x1b[${LIGHT.dim}m insert`);
      expect(foot).toContain(`\x1b[${LIGHT.dim}m1/${items.length}`);
      expect(foot).not.toMatch(/\x1b\[1[;m]/);
    }
  });

  test("the short footer names enter insert on a production row too narrow to say it", () => {
    const rows = [{ label: "release", detail: "Publish", tint: CAUTION }, { label: "stage", detail: "Stage" }];
    const foot = (selected: number) => strip(listOf(rows, selected, { palette: brand("true"), cols: 40, rows: 10 }).at(-1)!).trim().replace(/ {4,}/, " | ");
    expect(foot(0)).toBe("enter insert   esc close | 1/2");
    expect(foot(1)).toBe("tab insert   esc close | 2/2");
    expect(strip(listOf(rows, 0, { cols: 80 }).at(-1)!)).not.toContain("insert");
  });

  test("the count counts rows only: the last of five reads 5/5", () => {
    expect(strip(listOf(GROUPED, 4, { palette: brand("true"), cols: 80, rows: 10 }).at(-1)!)).toContain(" 5/5 ");
  });
});

describe("cell by cell at 90 columns", () => {
  const MAKEFILE = "help: ## List the commands\n##@ Develop\ndev: ## Run the engine from source, with reload. Builds and opens the helper only when ui = popup\ntest: ## Run the unit tests\n##@ Release\nbuild: ## Build dist/Figxit.app. Signed with SIGN_ID from .env, or ad hoc\nrelease: ## [prod] Publish a signed release to GitHub\n";
  const items = grouped(parseMakefile(MAKEFILE));
  const release = items.findIndex((item) => item.label === "release");
  const LIGHT = brand("true", "light", true);

  function backs(line: string, width: number): string[] {
    const cells: string[] = [];
    let back = "";
    for (let at = 0; at < line.length; ) {
      const found = /^\x1b\[([0-9;]*)([mK])/.exec(line.slice(at));
      if (found) {
        at += found[0].length;
        if (found[2] === "K") {
          while (cells.length < width) cells.push(back);
          continue;
        }
        const parts = found[1]!.split(";").map(Number);
        for (let i = 0; i < parts.length; i++) {
          if (parts[i] === 0 || found[1] === "") back = "";
          if (parts[i] === 7) back = "reverse";
          if (parts[i] === 48) {
            back = parts.slice(i, i + 5).join(";");
            i += 4;
          } else if (parts[i] === 38) i += parts[i + 1] === 2 ? 4 : 2;
        }
        continue;
      }
      const char = String.fromCodePoint(line.codePointAt(at)!);
      at += char.length;
      for (let size = Bun.stringWidth(char); size > 0; size--) cells.push(back);
    }
    return cells.slice(0, width);
  }

  test("every cell from the empty row above to the empty row below has the panel, except the band", () => {
    const lines = listOf(items, release, { palette: LIGHT, cols: 90, rows: 12, lines: 30 });
    expect(lines.length).toBe(items.length + 2 + 4);
    for (const line of lines) {
      const cells = backs(line, 90);
      expect(cells).toHaveLength(90);
      const text = strip(line);
      const band = text.includes("release");
      cells.forEach((back, at) => {
        expect([at, back]).toEqual([at, !band || at < 1 || at >= 88 ? LIGHT.panel : at >= 74 ? LIGHT.warn : LIGHT.band]);
      });
    }
  });
});

describe("group headers", () => {
  const labels = (view: { lines: Row[] }) => view.lines.map((row) => (row.heading ? `# ${row.label}` : row.label));

  test("rows keep their groups together, ungrouped rows first, groups in the order they first appear", () => {
    const mixed = [GROUPED[3]!, GROUPED[0]!, { label: "loose" }, GROUPED[4]!, GROUPED[1]!];
    expect(grouped(mixed).map((row) => row.label)).toEqual(["loose", "release", "stage", "dev", "test"]);
    expect(grouped(ROWS)).toBe(ROWS);
  });

  test("arrows land only on rows, and the counter counts only rows", () => {
    for (let at = 0; at < GROUPED.length; at++) {
      const view = windowed(GROUPED, at, 0, 6);
      expect(view.lines[view.selected]).toBe(GROUPED[at]!);
      expect(view.lines[view.selected]!.heading).toBeUndefined();
    }
    expect(strip(listOf(GROUPED, 2, {}).at(-1)!)).toContain(" 3/5 ");
  });

  test("a header goes away when filtering empties its group", () => {
    expect(labels(windowed(GROUPED.slice(0, 2), 0, 0, 6))).toEqual(["# Develop", "dev", "test"]);
    expect(labels(windowed(GROUPED.slice(3), 0, 0, 6))).toEqual(["# Deploy", "release", "stage"]);
  });

  test("header lines count against rows, and the current group's header stays on top when scrolling", () => {
    expect(labels(windowed(GROUPED, 0, 0, 4))).toEqual(["# Develop", "dev", "test", "lint"]);
    const lint = windowed(GROUPED, 2, 0, 3);
    expect(labels(lint)).toEqual(["# Develop", "test", "lint"]);
    const release = windowed(GROUPED, 3, lint.top, 3);
    expect(labels(release)).toEqual(["# Deploy", "release", "stage"]);
    const stage = windowed(GROUPED, 4, release.top, 3);
    expect(labels(stage)).toEqual(["# Deploy", "release", "stage"]);
    const back = windowed(GROUPED, 1, stage.top, 3);
    expect(labels(back)).toEqual(["# Develop", "test", "lint"]);
    for (const view of [lint, release, stage, back]) expect(view.lines.length).toBeLessThanOrEqual(3);
    const screen = drawn(windowed(GROUPED, 4, 0, 3).lines, 2, { rows: 3 }, ["$ make "], [0, 7]);
    expect([screen.text(2), screen.text(3), screen.text(4)].map((line) => line.trim().split(/\s+/).slice(0, 3).join(" "))).toEqual(["DEPLOY " + "─".repeat(47), "^ release Publish", "› ^ stage"]);
  });
});

describe("the preview after the cursor", () => {
  test("is the rest of the selected name when it starts with the typed word", () => {
    expect(preview({ label: "release" }, "re")).toBe("lease");
    expect(preview({ label: "checkout", insert: "checkout " }, "ch")).toBe("eckout");
    expect(preview({ label: "release" }, "")).toBe("release");
  });

  test("is empty for a fuzzy match, a whole name or a run row", () => {
    expect(preview({ label: "release" }, "rl")).toBe("");
    expect(preview({ label: "release" }, "release")).toBe("");
    expect(preview({ label: "rerun", run: true }, "re")).toBe("");
    expect(preview(undefined, "re")).toBe("");
  });

  test("uses the muted color of the theme, and fg=8 without one", () => {
    expect(previewStyle(brand("true", "light", true).dim)).toBe("fg=#67696c");
    expect(previewStyle(brand("256", "dark", true).dim)).toBe(`fg=${nearest256("#a2a3a5")}`);
    expect(previewStyle(brand("basic").dim)).toBe("fg=8");
    expect(previewStyle(palette({ theme: "terminal", depth: "true", background: "dark", tint: true }, () => null).dim)).toBe("fg=8");
  });
});

describe("the update in the footer", () => {
  const LIGHT = brand("true", "light", true);
  const at = (width: number, update: { state: "available" | "updated"; version: string } | null, caution = false, icons: Look["icons"] = "unicode") =>
    footer({ ...LOOK, palette: LIGHT, icons }, { index: 0, total: 5, update }, caution, width);
  const text = (line: string) => line.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").trim().replace(/ {4,}/, " | ");
  const AVAILABLE = { state: "available" as const, version: "2.1.0" };
  const UPDATED = { state: "updated" as const, version: "2.1.0" };

  test("an available update shows a box, the version and 'available' before the count, in the accent", () => {
    const line = at(110, AVAILABLE);
    expect(text(line)).toBe("enter run   tab insert   esc close   ctrl-o update | v2.1.0 available  1/5");
    expect(line).toContain(`\x1b[${LIGHT.accent}mv2.1.0 available`);
    expect(text(at(110, AVAILABLE, false, "nerd"))).toContain("\ued75 v2.1.0 available");
    expect(text(at(110, AVAILABLE, false, "ascii"))).toContain("v2.1.0 available  1/5");
  });

  test("after an automatic update the footer says 'updated to' the version, muted", () => {
    const line = at(110, UPDATED);
    expect(text(line)).toBe("enter run   tab insert   esc close   ctrl-o changelog | updated to v2.1.0  1/5");
    expect(line).toContain(`\x1b[${LIGHT.dim}mupdated to v2.1.0`);
  });

  test("on narrow terminals the hints shorten first, then the box and version stay alone", () => {
    expect(text(at(70, AVAILABLE))).toBe("enter run   tab insert   esc close   ctrl-o update   v2.1.0  1/5");
    expect(text(at(54, AVAILABLE))).toBe("enter   tab   esc   ctrl-o update | v2.1.0  1/5");
    expect(text(at(30, AVAILABLE))).toBe("v2.1.0  1/5");
    expect(text(at(30, UPDATED))).toBe("v2.1.0  1/5");
  });

  test("on a selected production row 'enter insert' outranks the update, and stays alone at 28 columns", () => {
    expect(text(at(36, AVAILABLE, true))).toBe("enter insert | v2.1.0  1/5");
    expect(text(at(28, AVAILABLE, true))).toBe("enter insert | 1/5");
    expect(text(at(28, null, true))).toBe("enter insert | 1/5");
  });

  test("an update shows only when it is newer, 'updated' only for 3 list opens on the day it was applied, and nothing with updates off", () => {
    const now = 1_800_000_000_000;
    expect(updateMark({ latest: "2.1.0" }, "notify", 0, now, "2.0.0")).toEqual({ state: "available", version: "2.1.0" });
    expect(updateMark({ latest: "2.1.0" }, "auto", 0, now, "2.1.0")).toBeNull();
    expect(updateMark({ latest: "2.1.0" }, "off", 0, now, "2.0.0")).toBeNull();
    const applied = { latest: "2.1.0", updated: "2.1.0", updatedAt: now - 1000 };
    expect(updateMark(applied, "auto", 2, now, "2.1.0")).toEqual({ state: "updated", version: "2.1.0" });
    expect(updateMark(applied, "auto", 3, now, "2.1.0")).toBeNull();
    expect(updateMark({ ...applied, updatedAt: now - 2 * 86_400_000 }, "auto", 0, now, "2.1.0")).toBeNull();
  });
});
