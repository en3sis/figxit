import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bullet, parseChangelog, unseen } from "../src/changelog";
import { keepSeen } from "../src/update";

const cli = join(import.meta.dir, "../src/main.ts");
const text = "# Changelog\n\n## 1.2.0\n\n- Faster list\n- New `x` key\n\n## v1.1.0\n\n- Fish support\n\n## 1.0.0\n\n- First release\n";
const entries = parseChangelog(text);

test("the changelog reads each version with its lines, newest first", () => {
  expect(entries).toEqual([
    { version: "1.2.0", lines: ["Faster list", "New `x` key"] },
    { version: "1.1.0", lines: ["Fish support"] },
    { version: "1.0.0", lines: ["First release"] },
  ]);
});

test("the changelog shipped in the repo has a version with lines at the top", () => {
  const shipped = parseChangelog(readFileSync(join(import.meta.dir, "../../CHANGELOG.md"), "utf8"));
  expect(shipped.length).toBeGreaterThan(0);
  expect(shipped.every((entry) => entry.lines.length > 0)).toBe(true);
});

test("changelog shows the versions after the one last seen, else the latest", () => {
  expect(unseen(entries, "1.0.0", false).map((entry) => entry.version)).toEqual(["1.2.0", "1.1.0"]);
  expect(unseen(entries, "1.2.0", false).map((entry) => entry.version)).toEqual(["1.2.0"]);
  expect(unseen(entries, null, false).map((entry) => entry.version)).toEqual(["1.2.0"]);
  expect(unseen(entries, "1.2.0", true)).toHaveLength(3);
});

test("a long line wraps under its own text, and code marks are dropped", () => {
  expect(bullet("Run `figxit setup` to choose", 16)).toBe("- Run figxit\n  setup to\n  choose");
  expect(bullet("Run `figxit setup` to choose", 0)).toBe("- Run figxit setup to choose");
});

test("figxit changelog prints the latest version, remembers it, and --all prints every version", () => {
  const home = mkdtempSync(join(tmpdir(), "figxit-changelog-"));
  try {
    const env = { ...process.env, HOME: home, FIGXIT_SOCK: join(home, "engine.sock"), FIGXIT_CONFIG: join(home, "config"), NO_COLOR: "1" };
    const run = (...args: string[]) => Bun.spawnSync([process.execPath, cli, "changelog", ...args], { env, stdout: "pipe", stderr: "pipe" });
    const shipped = parseChangelog(readFileSync(join(import.meta.dir, "../../CHANGELOG.md"), "utf8"));
    const first = run();
    expect(first.exitCode).toBe(0);
    expect(first.stdout.toString()).toStartWith(`v${shipped[0]!.version}\n- `);
    expect(first.stdout.toString()).not.toContain("`");
    expect(readFileSync(join(home, "changelog-seen"), "utf8")).toBe(shipped[0]!.version);
    expect(run("--all").stdout.toString().split("\n").filter((line) => /^v\d/.test(line))).toHaveLength(shipped.length);
    expect(run("--everything").exitCode).toBe(2);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("after figxit update from a version, figxit changelog shows every version since it", () => {
  const home = mkdtempSync(join(tmpdir(), "figxit-changelog-"));
  try {
    const seen = join(home, "changelog-seen");
    keepSeen("0.0.1", seen);
    keepSeen("0.0.2", seen);
    expect(readFileSync(seen, "utf8")).toBe("0.0.1");
    const env = { ...process.env, HOME: home, FIGXIT_SOCK: join(home, "engine.sock"), FIGXIT_CONFIG: join(home, "config"), NO_COLOR: "1" };
    const output = Bun.spawnSync([process.execPath, cli, "changelog"], { env, stdout: "pipe" }).stdout.toString();
    const shipped = parseChangelog(readFileSync(join(import.meta.dir, "../../CHANGELOG.md"), "utf8"));
    expect(output.split("\n").filter((line) => /^v\d/.test(line))).toEqual(shipped.map((entry) => `v${entry.version}`));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
