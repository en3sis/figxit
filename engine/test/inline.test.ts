import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pinnedEnv } from "./env";
import { temp } from "./temp";
import { body, frame, grouped, typedAt, windowed, type Look, type Row } from "../src/inline";
import { background, brand, contrast, nearest256, palette, parseColors, plainPalette, themed } from "../src/palette";
import { chooseUi, hintsFrom, look } from "../src/render";
import { parseConfig, setSetting } from "../src/config";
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
    if (parts[0] === 7 || parts[0] === 44 || parts[0] === 48) this.back = true;
    if (codes === LOOK.palette.danger) this.red = true;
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

const LOOK: Look = { cols: 60, lines: 12, rows: 6, icons: "unicode", hints: true, palette: brand("true"), enter: "run" };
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
  test("draws the rows and the hint line right under the prompt, and puts the cursor back at the end of the line", () => {
    const screen = drawn(ROWS, 0, {}, ["$ git c", "old output"], [0, 7]);
    expect([screen.row, screen.col]).toEqual([0, 7]);
    expect(screen.text(0)).toBe("$ git c");
    expect(screen.text(1)).toMatch(/^  ⎇ checkout +Switch branches$/);
    expect(screen.text(4)).toMatch(/^  ✗ clean +Remove untracked files$/);
    expect(screen.text(5)).toBe("");
    expect(screen.text(6)).toMatch(/^  ↑↓ move  ·  tab insert  ·  enter run  ·  esc close +1\/4$/);
    expect(screen.text(6).length).toBe(LOOK.cols - 1 - 2);
    expect(screen.text(7)).toBe("");
  });

  test("at the bottom of the screen, earlier output scrolls up to make room", () => {
    const lines = Array.from({ length: 12 }, (_, at) => `line ${at}`);
    lines[11] = "$ git c";
    const screen = drawn(ROWS, 0, {}, lines, [11, 7]);
    expect(screen.text(0)).toBe("line 6");
    expect(screen.text(5)).toBe("$ git c");
    expect([screen.row, screen.col]).toEqual([5, 7]);
    expect(screen.text(6)).toContain("checkout");
    expect(screen.text(11)).toContain("esc close");
  });

  test("only the selected row has the background, and a production row is red and says Enter inserts", () => {
    const rows = [...ROWS.slice(0, 2), { label: "prod-db", detail: "Production", tint: CAUTION }];
    const screen = drawn(rows, 2, {}, ["$ x "], [0, 4]);
    const back = (row: number) => screen.cells[row]!.some((cell) => cell.back);
    expect([back(1), back(2), back(3)]).toEqual([false, false, true]);
    const name = (row: Cell[]) => row.slice(row.findIndex((cell, at) => row.slice(at, at + 7).map((c) => c.char).join("") === "prod-db")).slice(0, 7);
    const icon = (row: Cell[]) => row.find((cell) => cell.char.trim())!;
    expect(icon(screen.cells[3]!).red).toBe(true);
    expect(name(screen.cells[3]!).some((cell) => cell.red)).toBe(false);
    expect(screen.cells[1]!.some((cell) => cell.red)).toBe(false);
    expect(screen.text(5)).toContain("enter insert");
    const away = drawn(rows, 0, {}, ["$ x "], [0, 4]);
    expect(name(away.cells[3]!).every((cell) => cell.red)).toBe(true);
  });

  test("no row is highlighted when nothing is chosen, and the hint shows the count", () => {
    const screen = drawn(ROWS, -1, {}, ["$ git c"], [0, 7]);
    expect(screen.cells.some((row) => row.some((cell) => cell.back))).toBe(false);
    expect(screen.text(6)).toMatch(/close +4$/);
    expect(screen.text(6).length).toBe(LOOK.cols - 1 - 2);
  });

  test("a narrow terminal clips the rows inside the last column", () => {
    const rows = [{ label: "a-very-long-subcommand-name", detail: "and a description that does not fit at all", icon: "sf:folder.fill" }];
    const screen = drawn(rows, 0, { cols: 24 }, ["$ x"], [0, 3]);
    for (let row = 1; row <= 2; row++) expect(screen.cells[row]![23]!.char).toBe(" ");
    expect(screen.text(1)).toContain("…");
  });

  test("escape sequences in a label or detail reach the terminal as spaces", () => {
    const text = frame([{ label: "evil\x1b]0;title\x07name", detail: "\x1b[2Jgone" }], 0, { index: 0, total: 1 }, LOOK);
    expect(text).not.toContain("\x1b]");
    expect(text).not.toContain("\x1b[2J");
    expect(text).not.toContain("\x07");
  });

  test("on the Linux console the list uses only ASCII and the eight basic colors", () => {
    const text = frame(ROWS, 1, { index: 1, total: 4 }, { ...LOOK, icons: "ascii", palette: palette("auto", "basic", () => ({ selection: "#123456" })) });
    expect(text).toMatch(/^[\x00-\x7f]*$/);
    expect(text).toContain("\x1b[44;37m");
    expect(text).not.toMatch(/\x1b\[[0-9;]*[34]8;/);
  });

  test("the rows setting caps the rows, and the list scrolls inside a short terminal", () => {
    expect(drawn(ROWS, 0, { rows: 2 }, ["$"], [0, 1]).text(4)).toContain("esc close");
    const short = drawn(ROWS, 0, { lines: 6 }, ["$"], [0, 1]);
    expect(short.text(1)).toContain("checkout");
    expect(short.text(2)).toContain("commit");
    expect(short.text(3)).toBe("");
    expect(short.text(4)).toContain("esc close");
    expect(frame(ROWS, 0, { index: 0, total: 4 }, { ...LOOK, lines: 3 })).toBe("");
  });

  test("with hints off there is no hint line", () => {
    const screen = drawn(ROWS, 0, { hints: false }, ["$"], [0, 1]);
    expect(screen.text(4)).toContain("clean");
    expect(screen.text(5)).toBe("");
  });
});

describe("the list a session uses", () => {
  const user = { value: "popup", source: "user" as const };
  const fallback = { value: "inline", source: "default" as const };
  const hints = (fields: string[]) => hintsFrom(fields);

  test("inline is the Linux default, and a shell without inline support keeps the popup", () => {
    expect(chooseUi(hints(["1", "", "", "1", "xterm-256color"]), fallback, "linux")).toEqual({ ui: "inline", reason: "the default" });
    expect(chooseUi(hints(["1", "", "", "", "xterm-256color"]), fallback, "darwin")).toEqual({ ui: "inline", reason: "the default" });
    expect(chooseUi(hints(["", "", "", "1", "xterm"]), fallback, "linux").ui).toBe("popup");
  });

  test("FIGXIT_UI wins over the config file, and FIGXIT_UI=popup falls back only when there is no display", () => {
    expect(chooseUi(hints(["1", "inline", "", "1", "xterm"]), user, "linux")).toEqual({ ui: "inline", reason: "set by FIGXIT_UI" });
    expect(chooseUi(hints(["1", "popup", "", "1", "xterm"]), fallback, "linux").ui).toBe("popup");
    expect(chooseUi(hints(["1", "popup", "", "1", "linux"]), fallback, "linux").ui).toBe("popup");
    expect(chooseUi(hints(["1", "popup", "", "", "xterm"]), fallback, "linux")).toEqual({ ui: "inline", reason: "IDE-style is set by FIGXIT_UI, but this session has no graphical desktop" });
    expect(chooseUi(hints(["1", "popup", "1", "1", "xterm"]), fallback, "linux").reason).toContain("over SSH");
    expect(chooseUi(hints(["1", "popup", "1", "", "xterm"]), fallback, "darwin").ui).toBe("popup");
  });

  test("a popup that can't be placed falls back to inline, and says why", () => {
    expect(chooseUi(hints(["1", "", "1", "1", "xterm"]), user, "linux").reason).toContain("over SSH");
    expect(chooseUi(hints(["1", "", "", "", "xterm"]), user, "linux").reason).toContain("no graphical desktop");
    expect(chooseUi(hints(["1", "", "", "1", "linux"]), user, "linux").reason).toContain("Linux console");
    expect(chooseUi(hints(["1", "", "1", "", "xterm"]), user, "linux").ui).toBe("inline");
  });

  test("on macOS, ui = popup keeps the app popup, even over SSH", () => {
    expect(chooseUi(hints(["1", "", "1", "", "xterm"]), user, "darwin").ui).toBe("popup");
  });
});

describe("the config file", () => {
  test("reads key = value lines, skips comments, unknown keys and bad values", () => {
    expect(parseConfig("# figxit\nui = popup\nrows=9 # more\nicons = emoji\ncolor = red\nhints = off\n")).toEqual({ ui: "popup", rows: "9", hints: "off" });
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
    expect(run("get", "ui").out).toBe("popup");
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
      expect(get({})).toMatch(/^ui = inline +default$/);
      writeFileSync(join(fresh, "dev.figxit.helper.plist"), "");
      const earlier = get({ FIGXIT_EARLIER_APP: join(fresh, "dev.figxit.helper.plist") });
      if (process.platform === "darwin") expect(earlier).toMatch(/^ui = popup +kept from the Figxit app you used before$/);
      else expect(earlier).toMatch(/^ui = inline +default$/);
      writeFileSync(join(fresh, "figxit-config"), "ui = inline\n");
      expect(get({ FIGXIT_EARLIER_APP: join(fresh, "dev.figxit.helper.plist") })).toMatch(/^ui = inline +set in /);
    } finally {
      rmSync(fresh, { recursive: true, force: true });
    }
  });

  test("a bad value is refused and changes nothing", () => {
    const before = readFileSync(join(work, "config"), "utf8");
    expect(run("set", "rows", "0")).toMatchObject({ code: 1, err: "figxit config: rows takes a number from 1 to 20" });
    expect(run("set", "theme", "pink").code).toBe(1);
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
  const sgrOf = (cells: Cell[]) => cells.find((cell) => cell.char.trim())?.attr ?? "";

  test("an Omarchy colors.toml colors the selected row and the hint line in truecolor", () => {
    const screen = drawn(ROWS, 0, { palette: themed(parseColors(COLORS), "true") }, ["$ git c"], [0, 7]);
    expect(sgrOf(screen.cells[1]!)).toStartWith("[48;2;69;71;90;38;2;255;255;255]");
    expect(sgrOf(screen.cells[2]!)).toBe("[38;2;205;214;244]");
    expect(sgrOf(screen.cells[6]!)).toBe("[38;2;205;214;244]");
    expect(screen.cells[6]!.find((cell) => cell.char === "m")?.attr).toBe("[38;2;127;132;156]");
  });

  test("without truecolor the theme falls back to the nearest 256-color index", () => {
    const colors = themed(parseColors(COLORS), "256");
    expect(colors.select).toBe(`48;5;${nearest256("#45475a")};38;5;231`);
    expect(colors.dim).toBe(`38;5;${nearest256("#7f849c")}`);
  });

  test("the en3sis palette fills the selected row blue with white text, and keeps hints dim", () => {
    expect(brand("true")).toMatchObject({ select: "48;2;23;100;255;38;2;255;255;255", dim: "2" });
    expect(brand("256").select).toBe("48;5;27;38;5;231");
  });

  test("a theme without a selection color still highlights the selected row", () => {
    expect(themed({ foreground: "#cdd6f4" }, "256").select).toBe(brand("256").select);
  });

  test("auto uses the Omarchy theme when there is one, en3sis uses the brand, terminal uses only reverse video and dim", () => {
    const omarchy = () => parseColors(COLORS);
    expect(palette("auto", "true", omarchy).select).toContain("48;2;69;71;90");
    expect(palette("auto", "true", () => null)).toEqual(brand("true"));
    expect(palette("en3sis", "true", omarchy)).toEqual(brand("true"));
    expect(palette("terminal", "true", omarchy)).toEqual(plainPalette());
  });
});

describe("the tinted panel", () => {
  const TOKYO = 'selection = "#292e42"\nforeground = "#a9b1d6"\ndark_foreground = "#565f89"\nbright_foreground = "#c0caf5"\nlighter_background = "#24283b"\nred = "#f7768e"\n';
  const rowsOf = (colors: ReturnType<typeof palette>) => frame(ROWS.slice(0, 2), 1, { index: 1, total: 2 }, { ...LOOK, palette: colors }).split("\x1b[1B\r").slice(1);
  const ends = (row: string, back: string) => {
    expect(row).toEndWith(`\x1b[${back}m${" ".repeat(row.length - row.lastIndexOf(`\x1b[${back}m`) - back.length - 3 - 7)}\x1b[K\x1b[0m`);
    expect(Bun.stringWidth(row.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b[78]/g, ""))).toBe(LOOK.cols - 1);
  };

  for (const [name, colors, panel, select, dim] of [
    ["en3sis on a light terminal", palette("en3sis", "true", () => null, "light", true), "48;2;243;244;248", "48;2;23;100;255;38;2;255;255;255", "2"],
    ["en3sis on a dark terminal", palette("en3sis", "true", () => null, "dark", true), "48;2;22;24;29", "48;2;23;100;255;38;2;255;255;255", "2"],
    ["Omarchy", palette("auto", "true", () => parseColors(TOKYO), "", true), "48;2;36;40;59", "48;2;41;46;66;38;2;192;202;245", null],
  ] as const) {
    test(`${name}: rows and the hint line sit on the panel to the last column, and the selected row keeps its band`, () => {
      expect(colors.panel).toBe(panel);
      const [plainRow, selectedRow, blank, hint] = rowsOf(colors);
      expect(blank).toBe(`\x1b[${panel}m\x1b[0m\x1b[${panel}m${" ".repeat(LOOK.cols - 1)}\x1b[K\x1b[0m`);
      expect(plainRow).toStartWith(`\x1b[${panel}m`);
      ends(plainRow!, panel);
      expect(selectedRow).toStartWith(`\x1b[${select}m`);
      ends(selectedRow!, select);
      expect(hint).toStartWith(`\x1b[${panel}m  \x1b[0m\x1b[${panel}m${colors.text ? `\x1b[${colors.text}m` : ""}↑↓\x1b[0m\x1b[${panel}m\x1b[${dim ?? colors.dim}m move`);
      expect(hint).toContain(`\x1b[${panel}m`);
      expect(hint!.replace(/\x1b\[J\x1b8\x1b\[\?7h$/, "")).toEndWith("\x1b[K\x1b[0m");
    });
  }

  test("Omarchy descriptions on the panel are lifted to 4.5:1 contrast", () => {
    const colors = themed(parseColors(TOKYO), "true", true);
    const [r, g, b] = colors.dim.split(";").slice(2).map(Number);
    const hex = `#${[r, g, b].map((part) => part!.toString(16).padStart(2, "0")).join("")}`;
    expect(contrast("#565f89", "#24283b")).toBeLessThan(4.5);
    expect(contrast(hex, "#24283b")).toBeGreaterThanOrEqual(4.5);
    expect(themed(parseColors(TOKYO), "true", false).dim).toBe("38;2;86;95;137");
  });

  test("no tint for the terminal theme, an unknown background, panel = none, or 8 colors", () => {
    expect(palette("terminal", "true", () => parseColors(TOKYO), "dark", true).panel).toBe("");
    expect(palette("en3sis", "true", () => null, "", true).panel).toBe("");
    expect(palette("en3sis", "true", () => null, "dark", false).panel).toBe("");
    expect(palette("auto", "true", () => parseColors(TOKYO), "", false).panel).toBe("");
    expect(palette("en3sis", "basic", () => null, "dark", true).panel).toBe("");
    expect(palette("en3sis", "256", () => null, "dark", true).panel).toBe(`48;5;${nearest256("#16181d")}`);
    const [plainRow] = frame(ROWS.slice(0, 2), 1, { index: 1, total: 2 }, { ...LOOK, palette: palette("en3sis", "true", () => null, "", true) }).split("\x1b[1B\r").slice(1);
    expect(plainRow).not.toContain("\x1b[48;");
  });

  test("COLORFGBG tells a light terminal from a dark one", () => {
    expect([background("15;0"), background("0;15"), background("0;default;15"), background("7;8"), background("default;default"), background("")]).toEqual(["dark", "light", "light", "dark", "", ""]);
  });
});

const GROUPED: Row[] = [
  { label: "dev", detail: "Start the dev server", icon: "sf:play.fill", group: "Develop" },
  { label: "test", detail: "Run the tests", icon: "sf:checkmark.circle.fill", group: "Develop" },
  { label: "lint", detail: "Check the code", icon: "sf:wand.and.stars", group: "Develop" },
  { label: "release", detail: "Publish a release", icon: "sf:paperplane.fill", group: "Deploy", tint: CAUTION },
  { label: "stage", detail: "Deploy to staging", icon: "sf:paperplane.fill", group: "Deploy" },
];
const TOKYO_FULL = 'accent = "#7aa2f7"\nbackground = "#1a1b26"\nselection = "#292e42"\nforeground = "#a9b1d6"\ndark_foreground = "#565f89"\nbright_foreground = "#c0caf5"\nlighter_background = "#24283b"\nred = "#f7768e"\n';
const strip = (text: string) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");

function listOf(items: Row[], selected: number, extra: Partial<Look>, typed?: string, top = 0) {
  const all = { ...LOOK, ...extra };
  const view = windowed(items, selected, top, all.rows);
  return body(view.lines, view.selected, { index: selected, total: items.length, typed }, all);
}

describe("the two layouts", () => {
  const themes = {
    "en3sis light": (tint: boolean) => palette("en3sis", "true", () => null, "light", tint),
    Omarchy: (tint: boolean) => palette("auto", "true", () => parseColors(TOKYO_FULL), "", tint),
  };
  for (const [name, colors] of Object.entries(themes)) {
    test(`panel, ${name}: SGR snapshot`, () => {
      expect(listOf(GROUPED, 1, { layout: "panel", palette: colors(true) })).toMatchSnapshot();
    });
    test(`gutter, ${name}: SGR snapshot`, () => {
      expect(listOf(GROUPED, 1, { layout: "gutter", palette: colors(false) }, "t")).toMatchSnapshot();
    });
  }

  test("panel keeps the padding, a blank line before the footer and the counter on the right", () => {
    const lines = listOf(GROUPED, 0, { layout: "panel", palette: themes["en3sis light"](true) }).map(strip);
    expect(lines.slice(0, 3)).toEqual([expect.stringMatching(/^    Develop +$/), expect.stringMatching(/^  ▶ dev +Start the dev server +$/), expect.stringMatching(/^  ✓ test/)]);
    expect(lines.at(-2)!.trim()).toBe("");
    expect(lines.at(-1)).toMatch(/^  ↑↓ move  ·  tab insert  ·  enter run  ·  esc close +1\/5  $/);
  });

  test("gutter: one left edge, the accent bar only on the selected row, on a light accent band with bold text", () => {
    const colors = themes["en3sis light"](false);
    expect(colors.band).toBe("48;2;232;240;255");
    expect(palette("en3sis", "true", () => null, "dark", false).band).toBe("48;2;22;39;74");
    expect(palette("en3sis", "true", () => null, "", false).band).toBe("");
    const lines = listOf(GROUPED, 1, { layout: "gutter", palette: colors });
    const text = lines.map(strip);
    expect(text[0]).toMatch(/^Develop *$/);
    expect(lines[0]).toStartWith(`\x1b[1;${colors.accent}mDevelop`);
    expect(text[1]).toMatch(/^  ▶ dev +Start the dev server$/);
    expect(text[2]).toMatch(/^▌ ✓ test +Run the tests +$/);
    expect(text[4]).toMatch(/^Deploy *$/);
    expect(text[5]).toMatch(/^  ➤ release/);
    expect(text.at(-1)).toMatch(/^figxit 2\/5 ── /);
    expect(text[1]!.indexOf("Start")).toBe(text[2]!.indexOf("Run"));
    expect(lines[2]).toStartWith(`\x1b[0m\x1b[${colors.band}m\x1b[${colors.accent}m▌\x1b[0m\x1b[${colors.band}m\x1b[1m `);
    expect(Bun.stringWidth(text[2]!)).toBe(LOOK.cols - 1);
    expect(lines.filter((_, at) => at !== 2).join("")).not.toContain("\x1b[48;");
    const production = listOf(GROUPED, 3, { layout: "gutter", palette: colors })[5]!;
    expect(production).toStartWith(`\x1b[0m\x1b[${colors.band}m\x1b[${colors.danger}m▌`);
    expect(production).toContain(`\x1b[${colors.band}m\x1b[1m release`);
    const unknown = listOf(GROUPED, 1, { layout: "gutter", palette: palette("en3sis", "true", () => null, "", false) })[2]!;
    expect(unknown).toStartWith(`\x1b[0m\x1b[${colors.accent}m▌\x1b[0m\x1b[1m `);
    expect(unknown).not.toContain("\x1b[48;");
  });

  test("gutter on Omarchy mixes the accent into the background for the band, and uses the accent for the bar and headers", () => {
    const colors = themes.Omarchy(false);
    expect(colors.band).toBe("48;2;45;54;80");
    const lines = listOf(GROUPED, 0, { layout: "gutter", palette: colors });
    expect(lines[0]).toStartWith("\x1b[1;38;2;122;162;247mDevelop");
    expect(lines[1]).toStartWith(`\x1b[0m\x1b[48;2;45;54;80m\x1b[38;2;122;162;247m▌`);
    expect(themed(parseColors('accent = "#7aa2f7"\n'), "true").band).toBe("");
  });

  test("gutter: the closing line is the count, a short rule and the hints, no wider than the list", () => {
    const colors = themes["en3sis light"](false);
    const wide = listOf(GROUPED, 1, { layout: "gutter", palette: colors, cols: 100 }).at(-1)!;
    expect(strip(wide)).toBe("figxit 2/5 ── ↑↓ move · tab insert · enter run · esc close");
    expect(wide).toContain(`\x1b[0m\x1b[${colors.dim}m move`);
    const narrow = strip(listOf(GROUPED, 1, { layout: "gutter", palette: colors, cols: 55 }).at(-1)!);
    expect(narrow).toBe("figxit 2/5 ── tab · enter · esc");
    expect(strip(listOf(GROUPED, 1, { layout: "gutter", palette: colors, cols: 30 }).at(-1)!)).toBe("figxit 2/5 ──");
  });

  test("gutter puts a note on its own muted line above the closing line", () => {
    const colors = themes["en3sis light"](false);
    const all = { ...LOOK, layout: "gutter" as const, palette: colors, cols: 100 };
    const view = windowed(ROWS, 0, 0, 6);
    const lines = body(view.lines, view.selected, { index: 0, total: 4, note: "m is not installed" }, all);
    expect(lines.at(-2)).toBe(`\x1b[${colors.dim}mm is not installed\x1b[0m\x1b[K`);
    expect(strip(lines.at(-1)!)).toBe("figxit 1/4 ── ↑↓ move · tab insert · enter run · esc close");
  });

  test("gutter on the Linux console stays ASCII", () => {
    const lines = listOf(GROUPED, 0, { layout: "gutter", icons: "ascii", palette: palette("auto", "basic", () => null) });
    expect(lines.join("")).toMatch(/^[\x00-\x7f]*$/);
    expect(strip(lines[1]!)).toMatch(/^\| > dev/);
    expect(strip(lines.at(-1)!)).toBe("figxit 1/5 -- tab . enter . esc");
  });

  test("gutter highlights the typed letters in the accent color, on the band too", () => {
    const colors = themes["en3sis light"](false);
    const attrOf = (line: string, char: string) => line.split(char)[0]!.match(/\x1b\[([0-9;]*)m$/)?.[1];
    const plainRow = listOf(GROUPED, 0, { layout: "gutter", palette: colors }, "rel")[5]!;
    expect(strip(plainRow)).toMatch(/^  ➤ release/);
    expect(attrOf(plainRow, "r")).toBe(`1;${colors.accent}`);
    expect(plainRow).toContain(`\x1b[1;${colors.accent}me\x1b[0m`);
    expect(plainRow).toContain(`\x1b[1;${colors.accent}ml\x1b[0m`);
    expect(plainRow).not.toContain(`\x1b[1;${colors.accent}ma`);
    const band = listOf(GROUPED, 3, { layout: "gutter", palette: colors }, "rel")[5]!;
    expect(band).toContain(`\x1b[1;${colors.accent}mr\x1b[0m\x1b[${colors.band}m\x1b[1m`);
    expect(listOf(GROUPED, 0, { layout: "panel", palette: colors }, "rel").join("")).not.toContain(`\x1b[1;${colors.accent}m`);
  });

  test("the typed letters are found as a prefix, inside the name, or spread out", () => {
    expect([...typedAt("release", "rel")]).toEqual([0, 1, 2]);
    expect([...typedAt("pre-release", "rel")]).toEqual([4, 5, 6]);
    expect([...typedAt("Release", "RL")]).toEqual([0, 2]);
    expect([...typedAt("dev", "x")]).toEqual([]);
    expect([...typedAt("dev", "")]).toEqual([]);
  });

  test("the layout setting is read again for the next list, without a restart", () => {
    const work = temp(mkdtempSync("/tmp/fx"));
    const before = process.env.FIGXIT_CONFIG;
    process.env.FIGXIT_CONFIG = join(work, "config");
    try {
      expect(look(80, 24, "xterm-256color").layout).toBe("panel");
      setSetting("layout", "gutter");
      expect(look(80, 24, "xterm-256color").layout).toBe("gutter");
      setSetting("layout", "panel");
      expect(look(80, 24, "xterm-256color").layout).toBe("panel");
    } finally {
      if (before === undefined) delete process.env.FIGXIT_CONFIG;
      else process.env.FIGXIT_CONFIG = before;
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
    expect(strip(listOf(GROUPED, 2, {}).at(-1)!)).toMatch(/3\/5$/);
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
    expect([screen.text(1), screen.text(2), screen.text(3)].map((line) => line.trim().split(/\s+/).slice(0, 2).join(" "))).toEqual(["Deploy", "➤ release", "➤ stage"]);
  });
});
