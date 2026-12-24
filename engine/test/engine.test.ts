process.env.FIGXIT_SPECS = "off";
process.env.FIGXIT_SPECS_KEY = "";
process.env.FIGXIT_USER_SPECS = "/nonexistent/figxit-user-specs";
process.env.FIGXIT_USER_ALIASES = "/nonexistent/figxit-user-aliases";

import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { herdrUi, parseOrigin, parseShell, parseTmux, placeHerdr, placeInPane } from "../src/popup/geometry";
import { brandIcon, ICONS } from "../src/brands";
import { History } from "../src/history";
import { atuinDb, fileProblem, ownGroup, privateGroup, trusted, trustedPath } from "../src/paths";
import { makeTargets, parseMakefile, parseScripts, projectCandidates } from "../src/sources";
import { matchScore } from "../src/match";
import { secretLike } from "../src/secret-args";
import { suggest as suggestAsync, sameCommand } from "../src/suggest";
import { execute, expandAlias, fileCandidates, lookup, shellEnv, type GenContext } from "../src/generators";
import { parseEnv } from "../src/protocol";
import { aliasesFor, expandCommandWords, parseAliasFile, parseAliases, type Aliases } from "../src/aliases";
import { loadSpec, registerSpec, specCacheSize, toCandidate } from "../src/specs";
import { commandWords, historySegments, scan } from "../src/tokenize";
import { loadVersioned } from "../src/versioned";
import { CAUTION, verbOf } from "../src/verbs";
import { grouped } from "../src/inline";
import { pinnedEnv } from "./env";
import { temp } from "./temp";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

function project(files: Record<string, string>): string {
  const dir = temp(mkdtempSync(join(tmpdir(), "figxit-")));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
  return dir;
}

async function suggest(buffer: string, cursor: number, cwd: string, history: History, now: number, aliases?: Aliases) {
  const result = await suggestAsync(buffer, cursor, cwd, history, now, aliases);
  return result.more ? await result.more : result.now;
}

function recorded(lines: string[]): string[][] {
  return lines.flatMap(historySegments);
}

function historyOf(rows: [string, string, number?, number?][]): History {
  const history = new History();
  for (const [command, cwd, ageDays = 1, exit = 0] of rows) history.add(command, cwd, NOW - ageDays * DAY, exit);
  return history;
}

describe("reading the line", () => {
  test("splits words and tracks the open token", async () => {
    const result = scan("git checkout ma");
    expect(result.segments).toEqual([["git", "checkout"]]);
    expect(result.prefix).toBe("ma");
    expect(result.tokenStart).toBe(13);
  });

  test("a trailing space starts an empty token at the end", () => {
    const result = scan("make ");
    expect(result.segments).toEqual([["make"]]);
    expect(result.prefix).toBe("");
    expect(result.tokenStart).toBe(5);
  });

  test("separators start a new segment", () => {
    expect(scan("cd app && make de").segments.at(-1)).toEqual(["make"]);
    expect(scan("echo $(git sw").segments.at(-1)).toEqual(["git"]);
  });

  test("quotes keep spaces and report an open quote", () => {
    expect(scan('git commit -m "a b" ').segments).toEqual([["git", "commit", "-m", "a b"]]);
    expect(scan('git commit -m "a b').quoted).toBe(true);
  });

  test("VAR=value and sudo before a command are skipped", () => {
    expect(commandWords(["FOO=1", "sudo", "make", "dev"])).toEqual(["make", "dev"]);
  });

  test("a redirection and its target are not words of the command", () => {
    expect(scan("git >out checkout ma").segments).toEqual([["git", "checkout"]]);
    expect(scan("git 2>/dev/null checkout ma").segments).toEqual([["git", "checkout"]]);
    expect(scan("git > out checkout ma").segments).toEqual([["git", "checkout"]]);
    expect(scan("git checkout 2>> log <<< x >| y ma").segments).toEqual([["git", "checkout"]]);
    expect(scan('echo ">" a ').segments).toEqual([["echo", ">", "a"]]);
  });

  test("a redirection target being typed stays after its operator", () => {
    const result = scan("git log > ou");
    expect(result.segments).toEqual([["git", "log", ">"]]);
    expect(result.prefix).toBe("ou");
  });

  test("& in 2>&1, >&2 and &> does not end the command", () => {
    const result = scan("make 2>&1 de");
    expect(result.segments).toEqual([["make"]]);
    expect(result.prefix).toBe("de");
    expect(scan("make >&2 &>log &>> log de").segments).toEqual([["make"]]);
    expect(scan("make & de").segments).toEqual([["make"], []]);
  });

  test("a backtick starts a command, as $( does", () => {
    expect(scan("echo `git checkout ma").segments.at(-1)).toEqual(["git", "checkout"]);
  });

  test("a closing backtick goes back to the command around it", () => {
    const result = scan("kill `pgrep x` gi");
    expect(result.segments).toEqual([["pgrep", "x"], ["kill", "`pgrep x`"]]);
    expect(result.prefix).toBe("gi");
    expect(scan("echo a`date`b c").segments.at(-1)).toEqual(["echo", "a`date`b"]);
    expect(scan("git > `date` checkout ma").segments).toEqual([["date"], ["git", "checkout"]]);
  });

  test("a closed $( ) or <( ) goes back to the command around it, where it is one word", () => {
    const result = scan("echo $(date) gi");
    expect(result.segments).toEqual([["date"], ["echo", "$(date)"]]);
    expect(result.prefix).toBe("gi");
    expect(scan("echo $(git checkout ma").segments).toEqual([["echo"], ["git", "checkout"]]);
    expect(scan("echo a$(b $(c) d)e f").segments.at(-1)).toEqual(["echo", "a$(b $(c) d)e"]);
    expect(scan("echo $(cat `ls` x) `a $(b) c` f").segments.at(-1)).toEqual(["echo", "$(cat `ls` x)", "`a $(b) c`"]);
    expect(scan("echo $((1 + 2)) $( (cd a; pwd) ) f").segments.at(-1)).toEqual(["echo", "$((1 + 2))", "$( (cd a; pwd) )"]);
    expect(scan("diff <(sort a) 2>(tee b) f").segments.at(-1)).toEqual(["diff", "<(sort a)", "2>(tee b)"]);
    expect(scan("git > $(date) checkout >$(date) ma").segments.at(-1)).toEqual(["git", "checkout"]);
  });

  test("a subshell's parentheses still start and end a command", () => {
    expect(scan("(cd sub; gi").segments).toEqual([["cd", "sub"], []]);
    expect(scan("(cd sub) && gi").segments).toEqual([["cd", "sub"], []]);
    expect(scan("echo $(cd a; (pwd); gi").segments.at(-1)).toEqual([]);
    expect(scan("echo ((a)) b ").segments).toEqual([["echo"], ["a"], ["b"]]);
  });

  test("arithmetic in $(( )) stays in its word and starts no command", () => {
    expect(scan("echo $((1+2)) f").segments).toEqual([["echo", "$((1+2))"]]);
    expect(scan("x=$(( (a + b) * 2 | c & d )) f").segments).toEqual([["x=$(( (a + b) * 2 | c & d ))"]]);
    expect(scan("echo $(( 1<(2) > 3 )) f").segments).toEqual([["echo", "$(( 1<(2) > 3 ))"]]);
    expect(scan("echo $(( $(wc -l < f) + `date` )) f").segments).toEqual([["wc", "-l"], ["date"], ["echo", "$(( $(wc -l < f) + `date` ))"]]);
    expect(scan("echo $(( cou").quoted).toBe(true);
  });

  test("history records no command for arithmetic in $(( )), but does for a subshell in $( )", () => {
    expect(recorded(["echo $((count + 1))", "n=$(( $(wc -l < f) + 1 ))", "echo $((1+", "echo $( (cd a; pwd) )"])).toEqual([["echo", "$((count + 1))"], ["wc", "-l"], ["cd", "a"], ["pwd"], ["echo", "$( (cd a; pwd) )"]]);
  });

  test("zsh's >! forms and a heredoc operator on its own are redirections", () => {
    expect(scan("git >! out checkout ma").segments).toEqual([["git", "checkout"]]);
    expect(scan("git >>! out >&| both &>! all <> rw checkout ma").segments).toEqual([["git", "checkout"]]);
    expect(scan("cat << EOF -").segments).toEqual([["cat"]]);
    expect(scan("cat <<- EOF <<'END' -").segments).toEqual([["cat"]]);
  });

  test("options of sudo, time and command are skipped with their values", () => {
    expect(commandWords(["sudo", "-u", "root", "git", "checkout"])).toEqual(["git", "checkout"]);
    expect(commandWords(["sudo", "-E", "-H", "git"])).toEqual(["git"]);
    expect(commandWords(["sudo", "-r", "sysadm_r", "-t", "sysadm_t", "git"])).toEqual(["git"]);
    expect(commandWords(["sudo", "-Eu", "root", "git"])).toEqual(["git"]);
    expect(commandWords(["sudo", "-uroot", "FOO=1", "git"])).toEqual(["git"]);
    expect(commandWords(["sudo", "--", "git"])).toEqual(["git"]);
    expect(commandWords(["time", "-p", "git"])).toEqual(["git"]);
    expect(commandWords(["command", "-p", "git"])).toEqual(["git"]);
  });

  test("with no command after a wrapper's options, the words start at the wrapper", () => {
    expect(commandWords(["sudo", "-u"])).toEqual(["sudo", "-u"]);
    expect(commandWords(["sudo", "--edit", "notes.txt"])).toEqual(["sudo", "--edit", "notes.txt"]);
    expect(commandWords(["sudo", "--user"])).toEqual(["sudo", "--user"]);
    expect(commandWords(["sudo", "-e", "notes.txt"])).toEqual(["sudo", "-e", "notes.txt"]);
    expect(commandWords(["command", "-v", "git"])).toEqual(["command", "-v", "git"]);
    expect(commandWords(["env", "-S", "git status"])).toEqual(["env", "-S", "git status"]);
    expect(commandWords(["nice", "-n"])).toEqual(["nice", "-n"]);
    expect(commandWords(["FOO=1", "sudo", "-E", "env", "-i"])).toEqual(["env", "-i"]);
    expect(commandWords(["time"])).toEqual(["time"]);
    expect(recorded(["sudo -i", "env -u HOME"])).toEqual([["sudo", "-i"], ["env", "-u", "HOME"]]);
  });

  test("long sudo options are skipped with their values", () => {
    expect(commandWords(["sudo", "--user=root", "git"])).toEqual(["git"]);
    expect(commandWords(["sudo", "--group", "staff", "--login", "git"])).toEqual(["git"]);
    expect(commandWords(["sudo", "--preserve-env", "git"])).toEqual(["git"]);
    expect(commandWords(["sudo", "--preserve-env=PATH,HOME", "--", "git"])).toEqual(["git"]);
  });

  test("env with its options and NAME=value words, nohup, nice and exec before a command are skipped", () => {
    expect(commandWords(["env", "FOO=1", "BAR=2", "git", "checkout"])).toEqual(["git", "checkout"]);
    expect(commandWords(["env", "-i", "-u", "HOME", "PATH=/bin", "git"])).toEqual(["git"]);
    expect(commandWords(["env", "-iu", "HOME", "--unset=LANG", "--chdir", "/tmp", "git"])).toEqual(["git"]);
    expect(commandWords(["nohup", "git", "push"])).toEqual(["git", "push"]);
    expect(commandWords(["nohup", "--", "git"])).toEqual(["git"]);
    expect(commandWords(["nice", "-n", "10", "git"])).toEqual(["git"]);
    expect(commandWords(["nice", "-n10", "nohup", "git"])).toEqual(["git"]);
    expect(commandWords(["exec", "-a", "name", "-cl", "git"])).toEqual(["git"]);
    expect(commandWords(["sudo", "env", "FOO=1", "nice", "git"])).toEqual(["git"]);
  });

  test("an arithmetic command and a for (( )) loop start no command", () => {
    const result = scan("(( i++ )); gi");
    expect(result.segments).toEqual([[]]);
    expect(result.prefix).toBe("gi");
    expect(scan("for (( i = 0; i < 3; i++ )); do echo $i; done ").segments).toEqual([["for"], ["do", "echo", "$i"], ["done"]]);
    expect(scan("while (( (n + 1) * 2 > 0 )) && gi").segments).toEqual([["while"], []]);
    expect(scan("if (( $(wc -l < f) > 1 )); then gi").segments).toEqual([["wc", "-l"], ["if"], ["then"]]);
    expect(scan("(( i +").quoted).toBe(true);
  });

  test("history records no command for an arithmetic command or a for (( )) loop", () => {
    expect(recorded(["(( i++ ))", "for (( i = 0; i < 3; i++ )); do echo $i; done", "if (( n > 1 )); then make; fi"])).toEqual([["for"], ["echo", "$i"], ["done"], ["make"], ["fi"]]);
  });

  test("an unquoted # at the start of a word starts a comment until the end of the line", () => {
    expect(scan("git push # deploy now").segments).toEqual([["git", "push"]]);
    const open = scan("ls # no");
    expect([open.prefix, open.tokenStart, open.comment]).toEqual(["", 7, true]);
    expect(scan("echo a#b '#c' \\#d $# x ").segments).toEqual([["echo", "a#b", "#c", "#d", "$#", "x"]]);
    const next = scan("echo hi # it's\ngit sw");
    expect([next.segments, next.prefix, next.comment, next.quoted]).toEqual([[["echo", "hi"], ["git"]], "sw", false, false]);
    expect(scan("echo hi;# c").segments).toEqual([["echo", "hi"], []]);
  });

  test("history leaves out a comment", () => {
    expect(recorded(["git push # deploy now"])).toEqual([["git", "push"]]);
  });

  test("a # right after a parenthesis or inside arithmetic starts no comment, as in zsh's (#i) glob flag", () => {
    for (const line of ["ls (#i)*.jpg | git sw", "print -l *(#qN.) && git sw", "ls (ab)#.c | git sw", "echo $(( ##a )) && git sw"]) {
      const result = scan(line);
      expect({ line, comment: result.comment, last: result.segments[result.segments.length - 1], prefix: result.prefix }).toEqual({ line, comment: false, last: ["git"], prefix: "sw" });
    }
    expect(scan("( # c").comment).toBe(true);
  });

  test("zsh's =( ) goes back to the command around it, as <( ) does", () => {
    const result = scan("diff =(sort a) gi");
    expect(result.segments).toEqual([["sort", "a"], ["diff", "=(sort a)"]]);
    expect(result.prefix).toBe("gi");
    expect(scan("diff =(git checkout ma").segments).toEqual([["diff"], ["git", "checkout"]]);
    expect(scan("echo a=(b) c ").segments).toEqual([["echo", "a=(b)", "c"]]);
  });

  test("an array assignment NAME=( ) or NAME+=( ) is one word that starts no command", () => {
    expect(scan("arr=(a b c) ").segments).toEqual([["arr=(a b c)"]]);
    const result = scan("local -a opts=(-v \"x y\" $(pwd)) arr+=(d) && gi");
    expect(result.segments).toEqual([["pwd"], ["local", "-a", "opts=(-v \"x y\" $(pwd))", "arr+=(d)"], []]);
    expect(result.prefix).toBe("gi");
    expect(scan("arr=(a b").quoted).toBe(true);
    expect(commandWords(["arr+=(d)", "x+=1", "git", "checkout"])).toEqual(["git", "checkout"]);
  });

  test("history records no command from an array assignment, but does from a $( ) inside it", () => {
    expect(recorded(["arr=(a b c)", "arr+=(d)", "files=($(ls -1)); make"])).toEqual([["ls", "-1"], ["make"]]);
  });

});

describe("ranking", () => {
  test("a match at the start ranks above one inside the word, above scattered letters", () => {
    expect(matchScore("deploy", "de")).toBeGreaterThan(matchScore("redeploy", "de"));
    expect(matchScore("redeploy", "de")).toBeGreaterThan(matchScore("dev-seed", "dsd"));
    expect(matchScore("dev-seed", "dsd")).toBeGreaterThan(0);
    expect(matchScore("build", "x")).toBe(0);
    expect(matchScore("describe-instances", "instances")).toBeGreaterThan(
      matchScore("accept-reserved-instances-exchange-quote", "instances"),
    );
    expect(matchScore("redeploy-everything-now", "de")).toBeGreaterThan(matchScore("d-s-d", "dsd"));
    expect(matchScore("d-s-d", "dsd")).toBeGreaterThan(matchScore("dev-seed", "dsd"));
  });

  test("a name stored with decomposed accents matches the same letters typed composed", () => {
    expect(matchScore("Re\u0301sume\u0301.md", "R\u00e9s")).toBe(1);
    expect(matchScore("R\u00e9sum\u00e9.md", "Re\u0301s")).toBe(1);
    expect(matchScore("U\u0308bersicht.md", "\u00fcber")).toBe(0.9);
  });

  test("a name matches letters typed in another case under Unicode case folding, as macOS volumes compare names", () => {
    expect(matchScore("\u039b\u039f\u0393\u039f\u03a3.txt", "\u03bb\u03bf\u03b3\u03bf\u03c2")).toBe(0.9);
    expect(matchScore("\u03bb\u03cc\u03b3\u03bf\u03c2.txt", "\u039b\u038c\u0393\u039f\u03a3.")).toBe(0.9);
    expect(matchScore("\u03d0\u03d1\u03d5\u03d6\u03f0\u03f1\u03f5.txt", "\u03b2\u03b8\u03c6\u03c0\u03ba\u03c1\u03b5")).toBe(0.9);
    expect(matchScore("\u017ftatus-\u00b5s.log", "status-\u03bcs")).toBe(0.9);
    expect(matchScore("Stra\u00dfe.md", "strasse")).toBe(0.9);
    expect(matchScore("\ufb01nal.txt", "final")).toBe(0.9);
    expect(matchScore("\u1fb3.txt", "\u03b1\u03b9")).toBe(0.9);
    expect(matchScore("Stra\u00dfe.md", "Stra\u00df")).toBe(1);
  });

  test("a history command typed in another case under Unicode case folding is not listed next to the typed word", async () => {
    const history = historyOf([["Stra\u00dfe", "/"], ["Stra\u00dfe", "/"], ["strassen-tool", "/"], ["strassen-tool", "/"]]);
    expect(((await suggest("strasse", 7, "/", history, NOW))?.items ?? []).map((i) => i.label)).toEqual(["strassen-tool"]);
  });
});

test("history commands whose names differ only in case and run the same file show as one row", async () => {
  const bin = mkdtempSync(join(tmpdir(), "figxit-case-"));
  const saved = process.env.PATH;
  try {
    writeFileSync(join(bin, "qtool"), "#!/bin/sh\n", { mode: 0o755 });
    if (!existsSync(join(bin, "QTOOL"))) linkSync(join(bin, "qtool"), join(bin, "QTOOL"));
    writeFileSync(join(bin, "QTOOLX"), "#!/bin/sh\n", { mode: 0o755 });
    process.env.PATH = `${bin}:${saved}`;
    const history = historyOf([["qtool a", "/"], ["qtool b", "/"], ["QTOOL a", "/"], ["QTOOL b", "/"], ["qtoolx", "/"], ["qtoolx", "/"], ["QTOOLX", "/"], ["QTOOLX", "/"]]);
    const labels = ((await suggest("qt", 2, "/", history, NOW))?.items ?? []).map((i) => i.label).sort();
    expect(labels.filter((label) => label.toLowerCase() === "qtool")).toHaveLength(1);
    expect(labels.filter((label) => label.toLowerCase() === "qtoolx").length).toBe(existsSync(join(bin, "qtoolx")) ? 1 : 2);
    expect(sameCommand("ls", "cat", "/bin")).toBe(false);
  } finally {
    process.env.PATH = saved;
    rmSync(bin, { recursive: true, force: true });
  }
});


test("a fully typed command lists itself and the longer commands, or nothing when there are none", async () => {
  const bin = temp(mkdtempSync(join(tmpdir(), "figxit-typed-")));
  for (const name of ["qzsh", "qls", "qlsof"]) writeFileSync(join(bin, name), "#!/bin/sh\n", { mode: 0o755 });
  const saved = process.env.PATH;
  process.env.PATH = `${bin}:${saved}`;
  try {
    const history = historyOf(["exec qzsh", "exec qzsh", "qls a", "qls b", "qlsof -i", "qlsof -n"].map((line) => [line, "/"] as [string, string]));
    expect((await suggest("exec qzsh", 9, "/", history, NOW))?.items).toBeUndefined();
    const ls = await suggest("qls", 3, "/", history, NOW);
    expect(ls?.items.map((item) => item.label)).toEqual(["qls", "qlsof"]);
    expect(ls?.items[0]?.run).toBe(true);
  } finally {
    process.env.PATH = saved;
  }
});

describe("files in a folder", () => {
  registerSpec("view", { name: "view", args: { name: "file", template: "filepaths" } });
  const work = mkdtempSync(join(tmpdir(), "figxit-files-"));
  afterAll(() => rmSync(work, { recursive: true, force: true }));

  const folder = (names: string[], folders: string[] = []) => {
    const dir = mkdtempSync(join(work, "f"));
    for (const name of names) writeFileSync(join(dir, name), "");
    for (const name of folders) mkdirSync(join(dir, name));
    return dir;
  };
  const rows = async (buffer: string, cwd: string) => {
    const found = await suggest(buffer, buffer.length, cwd, historyOf([]), NOW);
    return (found?.items ?? []).map((i) => (i.run ? `run ${i.label}` : i.label));
  };
  const caseless = existsSync(join(folder(["README.md"]), "readme.md"));

  test("a folder with more than 300 matching entries lists every name that starts with the typed letters", async () => {
    const targets = Array.from({ length: 30 }, (_, i) => `zeta-${String(i).padStart(2, "0")}.txt`);
    const scattered = Array.from({ length: 1000 }, (_, i) => `${String(i).padStart(4, "0")}-z-e-t.txt`);
    const cwd = folder([...scattered.slice(0, 500), ...targets, ...scattered.slice(500), "zebra.txt"]);
    expect((await rows("view zet", cwd)).sort()).toEqual(targets);
    expect(await rows("view zeb", cwd)).toEqual(["zebra.txt"]);
  });

  test("on a slow machine, matching stops at the time limit, but not before 5,000 entries", () => {
    const cwd = folder(Array.from({ length: 5050 }, (_, i) => `n${i}`));
    const order = readdirSync(cwd);
    const listed = (name: string) => fileCandidates(name, cwd, false, matchScore).some((c) => c.label === name);
    let now = 0;
    const clock = spyOn(Date, "now").mockImplementation(() => (now += 1000));
    try {
      expect([listed(order[0]!), listed(order[4999]!), listed(order[5000]!)]).toEqual([true, true, false]);
    } finally {
      clock.mockRestore();
    }
    expect(listed(order[5000]!)).toBe(true);
  }, 30000);

  test("with a folder typed before the name, the cap keeps names that hold the typed letters before scattered matches", () => {
    const cwd = folder([]);
    mkdirSync(join(cwd, "sub"));
    const inside = Array.from({ length: 20 }, (_, i) => `archive-of-zeta-${String(i).padStart(2, "0")}.txt`);
    for (const name of [...inside, ...Array.from({ length: 1000 }, (_, i) => `z-e-t-${i}`)]) writeFileSync(join(cwd, "sub", name), "");
    const labels = fileCandidates("sub/zet", cwd, false, matchScore).map((c) => c.label);
    expect(inside.map((name) => `sub/${name}`).filter((label) => !labels.includes(label))).toEqual([]);
  });

  test("a fully typed name in a folder with more than 300 entries selects nothing, so Enter takes it as typed", async () => {
    const logs = Array.from({ length: 100 }, (_, i) => [`svc${i}.log`, `svc${i}.log.1`]).flat();
    const cwd = folder([...logs, ...Array.from({ length: 800 }, (_, i) => `a${i}`)]);
    const wrong: string[] = [];
    for (let i = 0; i < 100; i++) {
      const first = (await rows(`view svc${i}.log`, cwd))[0];
      if (first !== `run svc${i}.log`) wrong.push(`svc${i}.log: ${first}`);
    }
    expect(wrong).toEqual([]);
  });

  test("a command that reads files lists files before folders, also before folders from history", async () => {
    registerSpec("copy", { name: "copy", args: { name: "path", template: ["filepaths", "folders"] } });
    const cwd = folder(["notes.md", "a.txt"], ["docs", "src"]);
    const history = historyOf([
      ["view docs", cwd],
      ["view docs", cwd],
      ["view docs", cwd],
    ]);
    const labels = async (buffer: string) => ((await suggest(buffer, buffer.length, cwd, history, NOW))?.items ?? []).map((i) => i.label);
    expect(await labels("view ")).toEqual(["a.txt", "notes.md", "docs/", "src/"]);
    expect(await labels("copy ")).toEqual(["docs/", "src/", "a.txt", "notes.md"]);
  });

  test("files-first and folders-first in the config change the order for the commands they name", async () => {
    registerSpec("copy", { name: "copy", args: { name: "path", template: ["filepaths", "folders"] } });
    const cwd = folder(["a.txt"], ["docs"]);
    const config = join(work, "order-config");
    const before = process.env.FIGXIT_CONFIG;
    process.env.FIGXIT_CONFIG = config;
    try {
      writeFileSync(config, "files-first = copy\nfolders-first = view\n");
      expect(await rows("copy ", cwd)).toEqual(["a.txt", "docs/"]);
      expect(await rows("view ", cwd)).toEqual(["docs/", "a.txt"]);
    } finally {
      if (before === undefined) delete process.env.FIGXIT_CONFIG;
      else process.env.FIGXIT_CONFIG = before;
    }
  });

  test("an existing folder typed without the slash has Run first when a longer name starts the same", async () => {
    const cwd = folder([], ["docs", "docs-old"]);
    expect(await rows("view docs", cwd)).toEqual(["run docs", "docs-old/", "docs/"]);
  });

  test.skipIf(!caseless)("a name typed in another case than on disk has Run first when a longer name starts the same", async () => {
    const cwd = folder(["README.md", "readme.md.orig"], ["Documents", "documents-old"]);
    expect((await rows("view readme.md", cwd))[0]).toBe("run readme.md");
    expect((await rows("view documents", cwd))[0]).toBe("run documents");
  });

  test("a name typed in another case than on disk, with no other name like it: its row is picked and inserts the name on disk", async () => {
    const cwd = folder(["README.md", "Übersicht.md"], ["Desktop"]);
    const items = async (buffer: string) =>
      ((await suggest(buffer, buffer.length, cwd, historyOf([]), NOW))?.items ?? []).map((i) => [i.label, i.insert, i.run === true, i.pick === true]);
    expect(await items("view desktop")).toEqual([["Desktop/", "Desktop/", false, true]]);
    expect(await items("view readme.md")).toEqual([["README.md", "README.md ", false, true]]);
    expect(await items("view übersicht.md")).toEqual([["Übersicht.md", "Übersicht.md ", false, true]]);
  });

  const folding = existsSync(join(folder(["ΛΟΓΟΣ.txt"]), "λογος.txt"));

  test.skipIf(!folding)("a name typed with Unicode case folding: its row is picked, and Run comes first when a longer name starts the same", async () => {
    const alone = folder(["ΛΟΓΟΣ.txt", "Straße.md", "ﬁnal.txt"]);
    const items = async (buffer: string) =>
      ((await suggest(buffer, buffer.length, alone, historyOf([]), NOW))?.items ?? []).map((i) => [i.label, i.insert, i.run === true, i.pick === true]);
    expect(await items("view λογος.txt")).toEqual([["ΛΟΓΟΣ.txt", "ΛΟΓΟΣ.txt ", false, true]]);
    expect(await items("view strasse.md")).toEqual([["Straße.md", "Straße.md ", false, true]]);
    expect(await items("view final.txt")).toEqual([["ﬁnal.txt", "ﬁnal.txt ", false, true]]);
    const siblings = folder(["ΛΟΓΟΣ.txt", "ΛΟΓΟΣ.txt.bak", "Straße.md", "Strasse.md.orig"]);
    expect(await rows("view λογος.txt", siblings)).toEqual(["run λογος.txt", "ΛΟΓΟΣ.txt", "ΛΟΓΟΣ.txt.bak"]);
    const [first, ...rest] = await rows("view strasse.md", siblings);
    expect([first, rest.sort()]).toEqual(["run strasse.md", ["Strasse.md.orig", "Straße.md"]]);
  });

  test("a name stored with decomposed accents is listed for letters typed composed", async () => {
    const cwd = folder(["Re\u0301sume\u0301.md", "R\u00e9ponse.md"]);
    const result = (await suggest("view R\u00e9s", 8, cwd, historyOf([]), NOW))!;
    expect(result.items.map((i) => i.label)).toEqual(["Re\u0301sume\u0301.md"]);
    expect(result.items[0]!.insert).toBe("Re\u0301sume\u0301.md ");
    expect((await rows("view R\u00e9", cwd)).map((label) => label.normalize("NFC")).sort()).toEqual(["R\u00e9ponse.md", "R\u00e9sum\u00e9.md"]);
  });

  test("a name typed composed has Run first when it is stored decomposed", async () => {
    const cwd = folder(["U\u0308bersicht.md", "\u00dcbersicht.md.bak"]);
    expect(await rows("view \u00dcbersicht.md", cwd)).toEqual(["run \u00dcbersicht.md", "\u00dcbersicht.md.bak"]);
  });

  test("a row that matches only by scattered letters is neither picked nor likely", async () => {
    const cwd = folder(["api.1.gz"]);
    const history = historyOf([["view api.1.gz", cwd], ["view api.1.gz", cwd]]);
    const flags = async (buffer: string) =>
      ((await suggest(buffer, buffer.length, cwd, history, NOW))?.items ?? []).map((i) => [i.label, i.pick === true, i.likely === true]);
    expect(await flags("view agz")).toEqual([["api.1.gz", false, false]]);
    expect(await flags("view pi.1")).toEqual([["api.1.gz", false, false]]);
    expect(await flags("view AP")).toEqual([["api.1.gz", true, true]]);
  });
});

describe("redirections and wrapper options", () => {
  registerSpec("scm", {
    name: "scm",
    subcommands: [{ name: "checkout", args: { name: "branch", suggestions: ["main", "maint", "dev"] } }],
  });
  const rows = async (buffer: string, cwd: string) =>
    ((await suggest(buffer, buffer.length, cwd, historyOf([]), NOW))?.items ?? []).map((i) => i.label);

  test("a redirection before or after the subcommand keeps the list", async () => {
    for (const line of ["scm checkout ma", "scm >out checkout ma", "scm 2>/dev/null checkout ma", "scm > out checkout ma", "scm checkout 2>&1 ma"]) {
      expect({ line, rows: (await rows(line, "/")).sort() }).toEqual({ line, rows: ["main", "maint"] });
    }
    const cwd = project({ Makefile: "build:\ndeploy:\ndev:\n" });
    expect(await rows("make 2>&1 de", cwd)).toEqual(["deploy", "dev"]);
  });

  test("the target of a redirection is not offered the command's values", async () => {
    expect(await rows("scm checkout > ma", "/")).toEqual([]);
  });

  test("a command after sudo, time or command options and after a backtick keeps the list", async () => {
    for (const line of ["sudo -u root scm checkout ma", "sudo -E scm checkout ma", "time -p scm checkout ma", "command -p scm checkout ma", "echo `scm checkout ma"]) {
      expect({ line, rows: (await rows(line, "/")).sort() }).toEqual({ line, rows: ["main", "maint"] });
    }
    expect((await rows("sudo -u root scm checkout ", "/")).sort()).toEqual(["dev", "main", "maint"]);
    expect(await rows("sudo -u ro", "/")).toEqual([]);
  });

  test("a word after a closed backtick is not offered commands", async () => {
    const history = historyOf([["git status", "/"], ["git status", "/"], ["git status", "/"]]);
    const labels = async (buffer: string) => ((await suggest(buffer, buffer.length, "/", history, NOW))?.items ?? []).map((i) => i.label);
    expect(await labels("kill `pgrep x`; gi")).toContain("git");
    expect(await labels("kill `pgrep x` gi")).toEqual([]);
  });

  test("a word after a closed $( ) or <( ) is not offered commands", async () => {
    const history = historyOf([["git status", "/"], ["git status", "/"], ["git status", "/"]]);
    const labels = async (buffer: string) => ((await suggest(buffer, buffer.length, "/", history, NOW))?.items ?? []).map((i) => i.label);
    expect(await labels("echo $(date); gi")).toContain("git");
    expect(await labels("(cd /tmp) && gi")).toContain("git");
    expect(await labels("echo $(date) gi")).toEqual([]);
    expect(await labels("diff <(sort a) gi")).toEqual([]);
    expect((await rows("echo $(scm checkout ma", "/")).sort()).toEqual(["main", "maint"]);
  });

  test("a word inside $(( )) and arithmetic from history are not offered as commands", async () => {
    const history = historyOf([["echo $((count + 1))", "/"], ["echo $((count + 1))", "/"], ["git status", "/"], ["git status", "/"], ["git status", "/"]]);
    const labels = async (buffer: string) => ((await suggest(buffer, buffer.length, "/", history, NOW))?.items ?? []).map((i) => i.label);
    expect(await labels("cou")).toEqual([]);
    expect(await labels("echo $(( gi")).toEqual([]);
    expect(await labels("echo $((1+2)) gi")).toEqual([]);
    expect(await labels("echo $(( $(gi")).toContain("git");
  });

  test("zsh's >! and a heredoc keep the list", async () => {
    for (const line of ["scm >! out checkout ma", "scm << EOF checkout ma", "scm <<- EOF checkout ma"]) {
      expect({ line, rows: (await rows(line, "/")).sort() }).toEqual({ line, rows: ["main", "maint"] });
    }
  });

  test("a command after env, nohup, nice, exec or a long sudo option keeps the list", async () => {
    const lines = [
      "env FOO=1 scm checkout ma",
      "env -i PATH=/bin scm checkout ma",
      "nohup scm checkout ma",
      "nice -n 5 scm checkout ma",
      "exec -a x scm checkout ma",
      "sudo --user=root scm checkout ma",
      "sudo --group staff --preserve-env scm checkout ma",
      "sudo -l scm checkout ma",
      "sudo --list scm checkout ma",
    ];
    for (const line of lines) {
      expect({ line, rows: (await rows(line, "/")).sort() }).toEqual({ line, rows: ["main", "maint"] });
    }
    expect(await rows("sudo --user ro", "/")).toEqual([]);
  });

  test("an arithmetic command is not offered commands, and history records none from it", async () => {
    const history = historyOf([
      ["(( i++ ))", "/"],
      ["(( i++ ))", "/"],
      ["for (( i = 0; i < 3; i++ )); do echo; done", "/"],
      ["git status", "/"],
      ["git status", "/"],
      ["git status", "/"],
    ]);
    const labels = async (buffer: string) => ((await suggest(buffer, buffer.length, "/", history, NOW))?.items ?? []).map((i) => i.label);
    expect(await labels("i")).toEqual([]);
    expect(await labels("(( gi")).toEqual([]);
    expect(await labels("(( i++ )) && gi")).toContain("git");
  });

  test("no rows inside a comment", async () => {
    registerSpec("each", { name: "each", args: { name: "file", template: "filepaths", isVariadic: true } });
    const cwd = project({ "notes.txt": "" });
    expect(await rows("each no", cwd)).toEqual(["notes.txt"]);
    expect(await rows("each # no", cwd)).toEqual([]);
    expect(await rows("each a.txt # ", cwd)).toEqual([]);
  });

  test("a word after a closed =( ) is not offered commands", async () => {
    const history = historyOf([["git status", "/"], ["git status", "/"], ["git status", "/"]]);
    const labels = async (buffer: string) => ((await suggest(buffer, buffer.length, "/", history, NOW))?.items ?? []).map((i) => i.label);
    expect(await labels("diff =(sort a) gi")).toEqual([]);
    expect(await labels("diff =(sort a); gi")).toContain("git");
  });

  test("a word inside an array assignment is not offered commands, and history records none from it", async () => {
    const history = historyOf([["arr=(alpha b)", "/"], ["arr=(alpha b)", "/"], ["git status", "/"], ["git status", "/"], ["git status", "/"]]);
    const labels = async (buffer: string) => ((await suggest(buffer, buffer.length, "/", history, NOW))?.items ?? []).map((i) => i.label);
    expect(await labels("al")).toEqual([]);
    expect(await labels("arr=(gi")).toEqual([]);
    expect(await labels("arr=(a b); gi")).toContain("git");
    expect(await labels("files=($(gi")).toContain("git");
  });

  test("a zsh glob flag such as (#i) keeps the list after it", async () => {
    expect((await rows("ls (#i)*.jpg | scm checkout ma", "/")).sort()).toEqual(["main", "maint"]);
    expect((await rows("print -l *(#qN) && scm checkout ma", "/")).sort()).toEqual(["main", "maint"]);
  });

  test("a wrapper's own spec answers while its options and their values are typed", async () => {
    registerSpec("env", {
      name: "env",
      options: [{ name: ["-i", "-"] }, { name: "-u", args: { name: "name", suggestions: ["HOME", "PATH"] } }, { name: "-P", args: { name: "altpath", template: "folders" } }],
    });
    const cwd = project({ "notes.txt": "" });
    mkdirSync(join(cwd, "bin"));
    expect(await rows("env -", cwd)).toEqual(expect.arrayContaining(["-u", "-P"]));
    expect(await rows("env -i -u ", cwd)).toEqual(["HOME", "PATH"]);
    expect(await rows("env -u P", cwd)).toEqual(["PATH"]);
    expect(await rows("env -P ", cwd)).toEqual(["bin/"]);
    const history = historyOf([["git status", "/"], ["git status", "/"], ["git status", "/"]]);
    const labels = async (buffer: string) => ((await suggest(buffer, buffer.length, "/", history, NOW))?.items ?? []).map((i) => i.label);
    expect(await labels("env -i gi")).toContain("git");
    expect(await labels("sudo -u root gi")).toContain("git");
  });
});

describe("Makefile and package.json", () => {
  test("reads the targets and their help text", () => {
    const targets = parseMakefile("VAR := 1\n.PHONY: dev\ndev: deps ## Start the stack\n\techo hi\nbuild:\n%.o: %.c\n");
    expect(targets.map((t) => t.label)).toEqual(["dev", "build"]);
    expect(targets[0]!.detail).toBe("Start the stack");
    expect(targets[1]!.detail).toBe("make target");
  });

  test("reads double-colon rules, one row per target", () => {
    const targets = parseMakefile("clean:: ## Remove build files\n\techo clean 1\nclean::\n\techo clean 2\ndist :: build ## Pack the release\nA ::= 1\nB :::= 2\nC::=3\n");
    expect(targets.map((t) => t.label)).toEqual(["clean", "dist"]);
    expect(targets.map((t) => t.detail)).toEqual(["Remove build files", "Pack the release"]);
  });

  test("reads the targets of included makefiles where they are included", () => {
    const files: Record<string, string> = { "a.mk": "##@ Release\nrelease: ## Publish\n", "b.mk": "deploy:\n" };
    const targets = parseMakefile("##@ Build\nbuild:\n-include a.mk\ninclude b.mk missing.mk # local\nsinclude $(HOME)/x.mk *.mk\nlint:\n", (name) => files[name] ?? null);
    expect(targets.map((t) => t.label)).toEqual(["build", "release", "deploy", "lint"]);
    expect(targets.map((t) => t.detail)).toEqual(["", "Publish", "make target", ""]);
    expect(targets.map((t) => t.group)).toEqual(["Build", "Release", undefined, "Build"]);
  });

  test("follows includes from the Makefile folder and sees when they change", () => {
    const dir = project({ Makefile: "dev:\n-include internal/local.mk\n-include later.mk\n" });
    mkdirSync(join(dir, "internal"));
    writeFileSync(join(dir, "internal/local.mk"), "release: ## [prod] Publish\ninclude internal/local.mk\n");
    const path = join(dir, "Makefile");
    expect(makeTargets(path).map((t) => t.label)).toEqual(["dev", "release"]);
    writeFileSync(join(dir, "internal/local.mk"), "release:\nr2:\n");
    utimesSync(join(dir, "internal/local.mk"), new Date(), new Date(Date.now() + 5000));
    expect(makeTargets(path).map((t) => t.label)).toEqual(["dev", "release", "r2"]);
    writeFileSync(join(dir, "later.mk"), "stats:\n");
    expect(makeTargets(path).map((t) => t.label)).toEqual(["dev", "release", "r2", "stats"]);
  });

  test("does not read a Makefile or package.json that is not a regular file", () => {
    const dir = temp(mkdtempSync(join(tmpdir(), "figxit-fifo-")));
    Bun.spawnSync(["mkfifo", join(dir, "Makefile"), join(dir, "package.json")]);
    const sources = join(import.meta.dir, "../src/sources");
    for (const words of [["make"], ["npm", "run"]]) {
      const code = `import { projectCandidates } from ${JSON.stringify(sources)}; console.log(JSON.stringify(projectCandidates(${JSON.stringify(words)}, "", ${JSON.stringify(dir)})))`;
      const read = Bun.spawnSync([process.execPath, "-e", code], { timeout: 5000 });
      expect({ words, out: read.stdout.toString().trim() }).toEqual({ words, out: '{"candidates":[],"authoritative":true}' });
    }
  }, 15000);

  test("puts the ##@ section in the group, not in the help text", () => {
    const targets = parseMakefile("##@ Build\nbuild: ## Build the project\ninstall:\n##@ Tests\ntest-e2e: deps ## Run the e2e tests\n");
    expect(targets.map((t) => t.detail)).toEqual(["Build the project", "", "Run the e2e tests"]);
    expect(targets.map((t) => t.group)).toEqual(["Build", "Build", "Tests"]);
  });

  test("finds the verb in a target or script name", () => {
    expect(["dev", "start", "serve", "dev-infra", "docker-up"].map(verbOf)).toEqual(["run", "run", "run", "run", "run"]);
    expect(["dev-down", "prod-down", "stop"].map(verbOf)).toEqual(["stop", "stop", "stop"]);
    expect(["test:e2e", "lint:fix", "db:migrate", "deploy-all", "prod-reset", "build:docs", "docs:build"].map(verbOf)).toEqual([
      "test",
      "check",
      "data",
      "release",
      "clean",
      "build",
      "docs",
    ]);
    expect(verbOf("prod")).toBeNull();
  });

  test("reads package.json scripts, and nothing from a broken file", () => {
    expect(parseScripts('{"scripts":{"dev":"vite","lint":"eslint ."}}').map((s) => s.label)).toEqual(["dev", "lint"]);
    expect(parseScripts("not json")).toEqual([]);
  });

  test("a command named like an Object.prototype member has no project rows and no brand icon", () => {
    const cwd = project({ "package.json": '{"scripts":{"dev":"vite"}}' });
    for (const name of Object.getOwnPropertyNames(Object.prototype)) {
      expect({ name, rows: projectCandidates([name], "", cwd), icon: brandIcon(name) }).toEqual({ name, rows: { candidates: [], authoritative: false }, icon: null });
    }
  });
});

describe("suggest", () => {
  test("make targets are ranked by history in this directory", async () => {
    const cwd = project({ Makefile: "admin-url:\nbuild:\ndeploy:\ndev:\n" });
    const history = historyOf([
      ["make dev", cwd, 1],
      ["make dev", cwd, 2],
      ["make build", cwd, 3],
      ["make deploy", "/elsewhere", 1],
      ["make ghost", cwd, 1],
    ]);
    const result = (await suggest("make ", 5, cwd, history, NOW))!;
    expect(result.items.map((i) => i.label)).toEqual(["dev", "build", "deploy", "admin-url"]);
    expect(result.remove).toBe(0);
  });

  test("a row is likely when history has it in this directory or more than one time", async () => {
    const cwd = project({ Makefile: "admin-url:\nbuild:\ndeploy:\ndev:\n" });
    const history = historyOf([
      ["make dev", cwd, 1],
      ["make deploy", "/elsewhere", 1],
      ["make build", "/elsewhere", 1],
      ["make build", "/elsewhere", 2],
    ]);
    const result = (await suggest("make ", 5, cwd, history, NOW))!;
    expect(result.items.filter((i) => i.likely).map((i) => i.label).sort()).toEqual(["build", "dev"]);
  });

  test("a target typed in full gets the Run row on top and stays in its group", async () => {
    const cwd = project({ Makefile: "help:\n##@ Site\nsite: ## Serve the site\nsite-build: ## Build the site\n" });
    const result = (await suggest("make site", 9, cwd, historyOf([]), NOW))!;
    expect(grouped(result.items).map((i) => [i.label, i.detail, i.group, Boolean(i.run)])).toEqual([
      ["site", "Run", undefined, true],
      ["site", "Serve the site", "Site", false],
      ["site-build", "Build the site", "Site", false],
    ]);
  });

  test("the typed letters filter the list and are replaced on accept", async () => {
    const cwd = project({ Makefile: "build:\ndeploy:\ndev:\n" });
    const result = (await suggest("make de", 7, cwd, historyOf([]), NOW))!;
    expect(result.items.map((i) => i.label)).toEqual(["deploy", "dev"]);
    expect(result.remove).toBe(2);
    expect(result.tokenStart).toBe(5);
  });

  test("history supplies subcommands when no source knows the command", async () => {
    const history = historyOf([
      ["docker compose up -d", "/a", 1],
      ["docker compose up", "/b", 2],
      ["docker compose logs -f", "/a", 3],
      ["docker ps", "/a", 1],
    ]);
    const result = (await suggest("docker compose ", 15, "/c", history, NOW))!;
    expect(result.items.map((i) => i.label)).toEqual(["up", "logs"]);
  });

  test("flags appear only after a dash", async () => {
    const history = historyOf([
      ["ls -la", "/a"],
      ["ls src", "/a"],
    ]);
    expect((await suggest("ls ", 3, "/b", history, NOW))!.items.map((i) => i.label)).toEqual(["src"]);
    expect((await suggest("ls -", 4, "/b", history, NOW))!.items.map((i) => i.label)).toEqual(["-la"]);
  });

  test("paths from other directories are dropped", async () => {
    const history = historyOf([
      ["cat ./notes.md", "/a"],
      ["cat ./local.md", "/here"],
    ]);
    expect((await suggest("cat ", 4, "/here", history, NOW))!.items.map((i) => i.label)).toEqual(["./local.md"]);
  });

  test("command position needs a prefix and two uses", async () => {
    const history = historyOf([
      ["make dev", "/a"],
      ["make build", "/a"],
      ["mkae dev", "/a", 1, 127],
      ["mysql", "/a"],
      ["tmux a", "/a"],
      ["tmux ls", "/a"],
      ["rm x", "/a"],
      ["rm y", "/a"],
    ]);
    expect(await suggest("", 0, "/a", history, NOW)).toBeNull();
    expect((await suggest("m", 1, "/a", history, NOW))!.items.map((i) => i.label)).toEqual(["make"]);
  });

  test("no suggestions in an open quote or in the middle of a word", async () => {
    const history = historyOf([["git commit -m fix", "/a"]]);
    expect(await suggest('git commit -m "fi', 17, "/a", history, NOW)).toBeNull();
    expect(await suggest("git commit", 5, "/a", history, NOW)).toBeNull();
  });
});

describe("project targets", () => {
  test("make lists its targets after -j flags, and nothing after a target", async () => {
    const cwd = project({ Makefile: "build:\ndev:\n" });
    const first = (await suggest("make ", 5, cwd, historyOf([]), NOW))!;
    expect(first.items.map((i) => i.label)).toEqual(["build", "dev"]);
    expect(await suggest("make build ", 11, cwd, historyOf([]), NOW)).toBeNull();
    const flagged = (await suggest("make -j4 ", 9, cwd, historyOf([]), NOW))!;
    expect(flagged.items.map((i) => i.label)).toEqual(["build", "dev"]);
    const jobs = (await suggest("make -j 4 ", 10, cwd, historyOf([]), NOW))!;
    expect(jobs.items.map((i) => i.label)).toEqual(["build", "dev"]);
  });
});

describe("matching", () => {
  registerSpec("qcargo", { name: "qcargo", subcommands: [{ name: "build" }, { name: "run" }] });
  registerSpec("qcat", { name: "qcat", args: { name: "file", template: "filepaths" } });
  registerSpec("qls", { name: "qls", description: "List directory contents", args: { name: "path", template: "filepaths" } });
  registerSpec("qlsof", { name: "qlsof", description: "List open files" });
  registerSpec("pick", { name: "pick", subcommands: [{ name: "rewatch" }, { name: "build-watch" }, { name: "w-a-t" }] });
  const cwd = project({ "notes.txt": "" });
  mkdirSync(join(cwd, "src"));
  const ran = historyOf(["qcat notes.txt", "qcat notes.txt", "qcargo build", "qcargo build", "qcargo-watch", "qcargo-watch", "qcago build", "qcago build", "qls src", "qls src", "qlsof -i", "qlsof -i"].map((line) => [line, cwd] as [string, string]));
  const runs = (name: string) => ["qcat", "qcargo", "qcargo-watch", "qls", "qlsof"].includes(name);
  const listed = async (line: string) => {
    const result = await suggestAsync(line, line.length, cwd, ran, NOW, undefined, undefined, runs);
    return result.more ? await result.more : result.now;
  };
  const labelsOf = async (line: string) => (await listed(line))?.items.map((i) => i.label) ?? [];

  test("typing qca never lists a word from history that is not a command", async () => {
    expect((await labelsOf("qca")).sort()).toEqual(["qcargo", "qcargo-watch", "qcat"]);
  });

  test("typing cargo in full offers to run it, then its subcommands, and never lists cat", async () => {
    expect(await labelsOf("qcargo")).toEqual(["qcargo", "build", "run"]);
  });

  test("ls typed in full offers to run it first, then the other commands, and its files after the space", async () => {
    const before = await listed("qls");
    expect(before?.items.map((i) => [i.label, i.detail, Boolean(i.run)])).toEqual([["qls", "Run", true], ["qlsof", "", false]]);
    expect((await labelsOf("qls ")).sort()).toEqual(["notes.txt", "src/"]);
  });

  test("names that contain the letters show only when none start with them, and loose matches only when nothing else matches", async () => {
    expect(await labelsOf("pick re")).toEqual(["rewatch"]);
    expect(await labelsOf("pick wat")).toEqual(["build-watch", "rewatch"]);
    expect((await labelsOf("pick wt")).sort()).toEqual(["build-watch", "rewatch", "w-a-t"]);
  });

  test("a command that was never run shows from its first letters when it is installed", async () => {
    registerSpec("vqmake", { name: "vqmake" });
    registerSpec("vqmissing", { name: "vqmissing" });
    const labels = async (line: string) => {
      const found = await suggestAsync(line, line.length, cwd, historyOf([]), NOW, undefined, undefined, (name) => name === "vqmake");
      return (found.now?.items ?? []).map((i) => i.label);
    };
    expect(await labels("vq")).toEqual(["vqmake"]);
    expect(await labels("sudo vqm")).toEqual(["vqmake"]);
    expect(await labels("vqmis")).toEqual([]);
  });

  test("Enter runs a short command, alias or shell keyword typed in full, not the longer name that starts with it", async () => {
    registerSpec("vsh", { name: "vsh" });
    registerSpec("fifi", { name: "fifi" });
    const history = historyOf([["fifi", cwd], ["fifi", cwd]]);
    const first = async (line: string, installed: string[], aliases?: Aliases) => {
      const found = await suggestAsync(line, line.length, cwd, history, NOW, aliases, undefined, (name) => installed.includes(name));
      return (found.now?.items ?? []).map((i) => [i.label, i.run === true]);
    };
    expect(await first("vs", ["vs", "vsh"])).toEqual([["vs", true], ["vsh", false]]);
    expect(await first("vs", ["vsh"], new Map([["vs", "ls -la"]]))).toEqual([["vs", true], ["vsh", false]]);
    expect(await first("fi", ["fifi"])).toEqual([["fi", true], ["fifi", false]]);
    expect(await first("vs", ["vsh"])).toEqual([["vsh", false]]);
    expect(await first("vs", ["vs"])).toEqual([]);
  });

  test("make lists no targets in a folder without a Makefile", async () => {
    registerSpec("make", { name: "make", args: { name: "target", generators: { custom: async () => [{ name: "GNUmakefile" }] } } });
    const found = await suggestAsync("make ", 5, project({ "a.txt": "" }), historyOf([]), NOW);
    expect((found.more ? await found.more : found.now)?.items ?? []).toEqual([]);
  });

  test("commands used as often: the shorter name comes first", async () => {
    expect(await labelsOf("qcar")).toEqual(["qcargo", "qcargo-watch"]);
  });
});

test("cd lists each folder once, as the folder with its slash, after it was used from history", async () => {
  registerSpec("cd2", { name: "cd2", args: { name: "dir", template: "folders" } });
  const cwd = project({});
  mkdirSync(join(cwd, "docs"));
  mkdirSync(join(cwd, "src"));
  const history = historyOf([["cd2 docs", cwd], ["cd2 docs", cwd], ["cd2 src/", cwd]]);
  const items = (await suggest("cd2 ", 4, cwd, history, NOW))?.items ?? [];
  expect(items.map((i) => i.label).filter((label) => label !== "../").sort()).toEqual(["docs/", "src/"]);
  expect(items.find((i) => i.label === "docs/")?.likely).toBe(true);
});

describe("lists stay current between keys", () => {
  test("a file added to the folder shows on the next key", async () => {
    registerSpec("peek2", { name: "peek2", args: { name: "file", template: "filepaths" } });
    const cwd = project({ "alpha.txt": "" });
    const labels = async () => (await suggest("peek2 a", 7, cwd, historyOf([]), NOW))?.items.map((i) => i.label);
    expect(await labels()).toEqual(["alpha.txt"]);
    writeFileSync(join(cwd, "apple.txt"), "");
    expect(await labels()).toEqual(["alpha.txt", "apple.txt"]);
  });

  test("a command run twice shows as a first word on the next key", async () => {
    const cwd = project({});
    const history = historyOf([["qzz build", cwd], ["qzz build", cwd]]);
    expect((await suggest("qz", 2, cwd, history, NOW))?.items.map((i) => i.label)).toEqual(["qzz"]);
    history.add("qzy run", cwd, NOW - 1000, 0);
    history.add("qzy run", cwd, NOW - 500, 0);
    expect((await suggest("qz", 2, cwd, history, NOW))?.items.map((i) => i.label).sort()).toEqual(["qzy", "qzz"]);
  });
});

describe("commands", () => {
  test("shell keywords are not commands, and the command after them counts", async () => {
    const cwd = project({});
    const loop = "for f in a b; do deploytool push; done";
    const history = historyOf([
      [loop, cwd, 1],
      [loop, cwd, 2],
      ["if deploytool check; then deploytool push; fi", cwd, 3],
      ["dig example.com", cwd, 4],
      ["dig example.com", cwd, 5],
    ]);
    const result = await suggest("d", 1, cwd, history, NOW);
    expect(result?.items.map((i) => i.label).sort()).toEqual(["deploytool", "dig"]);
    expect(result?.items.every((i) => i.pick)).toBe(true);
    const next = await suggest("deploytool ", 11, cwd, history, NOW);
    expect(next?.items.map((i) => i.label).sort()).toEqual(["check", "push"]);
  });

  test("a complete command selects nothing and lists the longer names", async () => {
    const cwd = project({});
    const history = historyOf([
      ["ls", cwd, 1],
      ["ls", cwd, 2],
      ["lsof -i", cwd, 3],
      ["lsof -i", cwd, 4],
    ]);
    const partial = await suggest("l", 1, cwd, history, NOW);
    expect(partial?.items.map((i) => i.label).sort()).toEqual(["ls", "lsof"]);
    const complete = await suggest("ls", 2, cwd, history, NOW);
    expect(complete?.items.map((i) => i.label)).toEqual(["ls", "lsof"]);
    expect(complete?.items[0]?.run).toBe(true);
  });

  test("hidden files appear after a dot and one more letter, and a bare dot shows nothing", async () => {
    const cwd = project({ ".DS_Store": "", ".env": "", "notes.txt": "" });
    registerSpec("open-in", { name: "open-in", args: { name: "path", template: "filepaths" } });
    const labelsOf = async (line: string) => (await suggest(line, line.length, cwd, historyOf([]), NOW))?.items.map((i) => i.label) ?? [];
    expect(await labelsOf("open-in ")).toEqual(["notes.txt"]);
    expect(await labelsOf("open-in .")).toEqual([]);
    expect(await labelsOf("open-in .e")).toEqual([".env"]);
  });

  test("a first word that differs from a command only by case is not listed", async () => {
    const cwd = project({});
    registerSpec("lsx", { name: "lsx" });
    const result = await suggest("ls", 2, cwd, historyOf([["LS", cwd], ["LS", cwd], ["lsx", cwd], ["lsx", cwd]]), NOW);
    expect(result?.items.map((i) => i.label)).toEqual(["lsx"]);
  });

  test("a complete subcommand gets a run row first, then the longer names", async () => {
    registerSpec("box", {
      name: "box",
      subcommands: [
        { name: "ps" },
        { name: "psql" },
        { name: "pause" },
        { name: ["compose", "cps"] },
        { name: "exec", args: { name: "container" } },
        { name: "prune", isDangerous: true },
      ],
    });
    const partial = await suggest("box p", 5, "/", historyOf([]), NOW);
    expect(partial?.items.map((i) => i.label).sort()).toEqual(["pause", "prune", "ps", "psql"]);
    expect(partial?.items.every((i) => i.pick && !i.run)).toBe(true);
    const complete = await suggest("box ps", 6, "/", historyOf([]), NOW);
    expect(complete?.items.map((i) => [i.label, i.run === true])).toEqual([["ps", true], ["psql", false]]);
    const alias = await suggest("box cps", 7, "/", historyOf([]), NOW);
    expect(alias?.items).toBeUndefined();
    expect(await suggest("box exec", 8, "/", historyOf([]), NOW)).toBeNull();
    expect(await suggest("box prune", 9, "/", historyOf([]), NOW)).toBeNull();
  });

  test("a word that is the alias of a subcommand with a required argument still lists the longer names", async () => {
    registerSpec("pkg", {
      name: "pkg",
      subcommands: [
        { name: ["uninstall", "r", "rm"], args: { name: "package" } },
        { name: ["run-script", "run"], args: { name: "script" } },
        { name: "restart" },
      ],
    });
    const short = await suggest("pkg r", 5, "/", historyOf([]), NOW);
    expect(short?.items.map((i) => [i.label, i.run === true])).toEqual([["restart", false], ["run-script", false]]);
    expect(await suggest("pkg run", 7, "/", historyOf([]), NOW)).toBeNull();
  });
});

describe("values from commands", () => {
  const left = (marker: string) => Bun.spawnSync(["pgrep", "-f", marker]).stdout.toString().trim();
  const names = (value: unknown[] | undefined) => value?.map((item) => (item as { name: string }).name);
  const rows = (count: number) => async () => Array.from({ length: count }, (_, index) => ({ name: `row${index}` }));
  const context = (cwd: string): GenContext => ({ tokens: ["fill", ""], cwd, prefix: "", plain: true });

  for (const [index, [name, script]] of [
    ["a pipeline", "sleep SECONDS | cat"],
    ["a child left running in the background", "sleep SECONDS & echo started"],
    ["a command that ignores SIGTERM", "trap '' TERM; sleep SECONDS; echo done"],
  ].entries()) {
    test(`${name} past its timeout: nothing comes back, and every process it started stops`, async () => {
      const marker = `sleep 30.${process.pid}${index}`;
      try {
        const started = Date.now();
        const result = await Promise.race([execute(script!.replace("sleep SECONDS", marker), "/", 200), Bun.sleep(3000).then(() => null)]);
        expect(Date.now() - started).toBeLessThan(1000);
        expect(result?.stdout).toBe("");
        for (const stop = Date.now() + 2000; left(marker) && Date.now() < stop; ) await Bun.sleep(20);
        expect(left(marker)).toBe("");
      } finally {
        Bun.spawnSync(["pkill", "-9", "-f", marker]);
      }
    }, 10000);
  }

  test("a generator still running when its time is up starts no more commands", async () => {
    const late = join(temp(mkdtempSync(join(tmpdir(), "figxit-"))), "late");
    let asked: Promise<unknown> | undefined;
    registerSpec("slowfill", {
      name: "slowfill",
      args: {
        name: "value",
        generators: {
          custom: async (_tokens: string[], run: (input: unknown) => Promise<unknown>) => {
            await Bun.sleep(2700);
            asked = run({ command: "touch", args: [late] });
            await asked;
            return [{ name: "late" }];
          },
        },
      },
    });
    expect(await suggest("slowfill ", 9, "/", historyOf([]), NOW)).toBeNull();
    for (const stop = Date.now() + 2000; !asked && Date.now() < stop; ) await Bun.sleep(10);
    expect(asked).toBeDefined();
    await asked;
    expect(existsSync(late)).toBe(false);
  }, 10000);

  for (const [name, code, value] of [
    ["a custom generator", 'await lookup({ custom: async () => [{ name: "a" }] }, ctx).refresh', [{ name: "a" }]],
    ["a script generator", 'await lookup({ script: ["echo", "a"], splitOn: "\\n" }, ctx).refresh', [{ name: "a" }]],
    ["an alias from a function", 'await expandAlias(() => "git status", "g", "/")', ["git", "status"]],
  ] as const) {
    test(`once ${name} returns, a short-lived process exits without waiting out its time limit`, async () => {
      const work = mkdtempSync(join(tmpdir(), "figxit-exit-"));
      try {
        writeFileSync(
          join(work, "run.ts"),
          `
import { expandAlias, lookup } from "${join(import.meta.dir, "../src/generators")}";
const ctx = { tokens: ["fill", ""], cwd: "/", prefix: "", plain: true };
console.log(JSON.stringify([${code}, Date.now()]));
`,
        );
        const proc = Bun.spawn([process.execPath, join(work, "run.ts")], { env: pinnedEnv(work), stdout: "pipe", stderr: "ignore" });
        const [result, returned] = JSON.parse(await new Response(proc.stdout).text());
        await proc.exited;
        expect(result).toEqual(value);
        expect(Date.now() - returned).toBeLessThan(500);
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    }, 10000);
  }

  test("a command that prints more than 2 MB is stopped, and its output is cut at the last full line", async () => {
    const { stdout } = await execute(["sh", "-c", "yes 0123456789abcdef | head -c 50000000"], "/", 5000);
    expect(stdout.length).toBeLessThanOrEqual(2_000_000);
    expect(stdout.length).toBeGreaterThan(1_000_000);
    expect([...new Set(stdout.split("\n"))]).toEqual(["0123456789abcdef"]);
  }, 10000);

  test("a generator runs with the variables and PATH of the shell you type in, and lists differ between shells with different values", async () => {
    const bin = mkdtempSync(join(tmpdir(), "fx-env-"));
    writeFileSync(join(bin, "ctx"), "#!/bin/sh\necho \"$KUBECONFIG\"\n");
    chmodSync(join(bin, "ctx"), 0o755);
    const generator = { script: ["ctx"], splitOn: "\n" };
    const ctx = context(bin);
    const inShell = (kubeconfig: string) =>
      shellEnv.run({ vars: parseEnv([`PATH=${bin}:/usr/bin:/bin`, `KUBECONFIG=${kubeconfig}`, "1BAD=x"]), id: kubeconfig }, () => lookup(generator, ctx, NOW + 40 * DAY).refresh);
    expect(names(await inShell("/a/config"))).toEqual(["/a/config"]);
    expect(names(await inShell("/b/config"))).toEqual(["/b/config"]);
    rmSync(bin, { recursive: true });
  });

  test("an expired list shows its last rows while it runs again, unless the spec asks for max-age", async () => {
    let runs = 0;
    const counted = async () => [{ name: `run-${++runs}` }];
    const plain = { custom: counted };
    const maxAge = { cache: { strategy: "max-age", ttl: 10 }, custom: counted };
    const stale = { cache: { strategy: "stale-while-revalidate", ttl: 10 }, custom: counted };
    const ttlOnly = { cache: { ttl: 10 }, custom: counted };
    const ctx = context("/stale");
    const at = NOW + 20 * DAY;
    for (const generator of [plain, maxAge, stale, ttlOnly]) await lookup(generator, ctx, at).refresh;
    const later = [lookup(plain, ctx, at + 3500), lookup(maxAge, ctx, at + 500), lookup(stale, ctx, at + 500), lookup(ttlOnly, ctx, at + 500)];
    expect(later.map((found) => names(found.value))).toEqual([["run-1"], undefined, ["run-3"], ["run-4"]]);
    expect(later.every((found) => found.refresh)).toBe(true);
    await Promise.all(later.map((found) => found.refresh));
  });

  test("a list whose command failed is asked for again after 10 seconds, an empty one only after its cache time", async () => {
    const list = (command: string) => ({ cache: { ttl: 300_000 }, custom: async (_: string[], run: any) => (await run({ command, args: [] }), []) });
    const ctx = context("/");
    const at = NOW + 30 * DAY;
    const asksAgain = async (command: string, after: number) => {
      const generator = list(command);
      await lookup(generator, ctx, at).refresh;
      const { refresh } = lookup(generator, ctx, at + after);
      await refresh;
      return refresh !== undefined;
    };
    expect(await asksAgain("false", 5_000)).toBe(false);
    expect(await asksAgain("false", 15_000)).toBe(true);
    expect(await asksAgain("true", 200_000)).toBe(false);
  });

  test("a list stays fresh for its cache time counted from when its command finished", async () => {
    const slow = { cache: { ttl: 1000 }, custom: async () => (await Bun.sleep(300), [{ name: "done" }]) };
    const ctx = context("/slow");
    const at = NOW + 25 * DAY;
    await lookup(slow, ctx, at).refresh;
    const later = lookup(slow, ctx, at + 1200);
    expect(names(later.value)).toEqual(["done"]);
    expect(later.refresh).toBeUndefined();
    await later.refresh;
  });

  test("the cache keeps 20,000 rows of a list and 50,000 rows in all, and the oldest list leaves first", async () => {
    const big = { cache: { ttl: DAY }, custom: rows(100_000) };
    const kept = { cache: { ttl: DAY }, custom: rows(20_000) };
    const at = NOW + 30 * DAY;
    expect((await lookup(big, context("/big"), at).refresh)?.length).toBe(20_000);
    for (let i = 0; i < 2; i++) await lookup(kept, context(`/fill${i}`), at).refresh;
    const first = lookup(big, context("/big"), at + 100);
    expect(first.value).toBeUndefined();
    expect(lookup(kept, context("/fill1"), at + 100).value?.length).toBe(20_000);
    await first.refresh;
  });

  test("a long list sorted by name still completes the names at its end", async () => {
    const packages = ["fizsh", ...Array.from({ length: 9000 }, (_, index) => `pkg${index}`), "zsh"];
    registerSpec("longfill", { name: "longfill", args: { name: "package", generators: { custom: async () => packages.map((name) => ({ name })) } } });
    const labels = async (line: string) => (await suggest(line, line.length, "/", historyOf([]), NOW))?.items.map((item) => item.label);
    expect(await labels("longfill zs")).toEqual(["zsh"]);
  });

  test("an expired list leaves the cache before lists still in their cache time", async () => {
    const kept = { cache: { ttl: DAY }, custom: rows(5000) };
    const brief = { cache: { strategy: "max-age", ttl: 10 }, custom: rows(5000) };
    const at = NOW + 35 * DAY;
    await lookup(kept, context("/first"), at).refresh;
    await lookup(brief, context("/brief"), at).refresh;
    for (let i = 0; i < 9; i++) await lookup(kept, context(`/more${i}`), at + 100).refresh;
    expect(lookup(kept, context("/first"), at + 200).value?.length).toBe(5000);
    const gone = lookup(brief, context("/brief"), at + 200);
    expect(gone.value).toBeUndefined();
    await gone.refresh;
  });

  test("a repeating argument whose lookup waits for a pause opens no list until a letter is typed", async () => {
    const cwd = project({});
    let runs = 0;
    registerSpec("fetchpkg", {
      name: "fetchpkg",
      args: {
        name: "package",
        isVariadic: true,
        debounce: true,
        generators: {
          custom: async () => {
            runs++;
            return [{ name: "left-pad" }];
          },
        },
      },
    });
    const history = historyOf([["fetchpkg alpha beta", cwd]]);
    expect(await suggest("fetchpkg alpha ", 15, cwd, history, NOW)).toBeNull();
    expect((await suggest("fetchpkg alpha b", 16, cwd, history, NOW))?.items.map((i) => i.label)).toEqual(["beta"]);
    expect(runs).toBe(0);
  });

  test("yarn create, degit, deno upgrade and mgnl search reach only hosts the README names", async () => {
    const work = mkdtempSync(join(tmpdir(), "figxit-net-"));
    const root = join(import.meta.dir, "..");
    try {
      writeFileSync(join(work, "curl"), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$FX_CALLS"\n');
      chmodSync(join(work, "curl"), 0o755);
      writeFileSync(
        join(work, "run.ts"),
        `
import { History } from "${root}/src/history";
import { suggest } from "${root}/src/suggest";
for (const line of ["yarn create acme", "degit acme/", "deno upgrade --version ", "mgnl search acme@"]) await (await suggest(line, line.length, "${work}", new History())).more;
`,
      );
      const proxy = "http://127.0.0.1:9";
      const env = { ...pinnedEnv(work), PATH: `${work}:${process.env.PATH}`, FX_CALLS: join(work, "calls"), ALL_PROXY: proxy, HTTPS_PROXY: proxy, HTTP_PROXY: proxy };
      await Bun.spawn([process.execPath, join(work, "run.ts")], { env, stdout: "ignore", stderr: "ignore" }).exited;
      const calls = existsSync(join(work, "calls")) ? readFileSync(join(work, "calls"), "utf8") : "";
      const urls = (calls.match(/https:\/\/\S+/g) ?? []).sort();
      expect(urls).toEqual([
        "https://api.github.com/users/acme/repos",
        "https://api.npms.io/v2/search?q=create-acme&size=20",
        "https://cdn.deno.land/deno/meta/versions.json",
        "https://registry.npmjs.org/acme",
      ]);
      const privacy = readFileSync(join(root, "../README.md"), "utf8").split("\n## Privacy\n")[1]!.split("\n## ")[0]!;
      for (const url of urls) expect(privacy).toContain(new URL(url).host);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }, 20000);
});

describe("aliases", () => {
  const labels = (list: { items: { label: string }[] } | null) => list?.items.map((i) => i.label).sort() ?? [];

  test("a user alias completes like the subcommand it stands for", async () => {
    const aliases: Record<string, string> = { co: "checkout", amend: "commit --amend", run: "!sh -c true", self: "self", ping: "pong", pong: "ping" };
    registerSpec("vcs", {
      name: "vcs",
      subcommands: [
        { name: "checkout", args: { name: "branch", suggestions: ["main", "dev"] } },
        { name: "commit", options: [{ name: "--amend" }, { name: "--all" }] },
      ],
      args: {
        name: "alias",
        isOptional: true,
        parserDirectives: {
          alias: async (token: string) => {
            if (!(token in aliases)) throw new Error("not an alias");
            return `${aliases[token]}\n`;
          },
        },
      },
    });
    expect(labels(await suggest("vcs co ", 7, "/", historyOf([]), NOW))).toEqual(["dev", "main"]);
    expect(labels(await suggest("vcs co m", 8, "/", historyOf([]), NOW))).toEqual(["main"]);
    expect(labels(await suggest("vcs amend -", 11, "/", historyOf([]), NOW))).toEqual(["--all"]);
    expect(await suggest("vcs run ", 8, "/", historyOf([]), NOW)).toBeNull();
    expect(await suggest("vcs nope ", 9, "/", historyOf([]), NOW)).toBeNull();
    expect(await suggest("vcs self ", 9, "/", historyOf([]), NOW)).toBeNull();
    expect(await suggest("vcs ping ", 9, "/", historyOf([]), NOW)).toBeNull();
  });

  test("the alias directive runs its command in the current directory", async () => {
    const repo = temp(mkdtempSync(join(tmpdir(), "figxit-git-")));
    const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: repo, env: pinnedEnv(repo), stdout: "ignore", stderr: "ignore" });
    git("init", "-q");
    git("config", "alias.figxit-test-sw", "checkout");
    registerSpec("gitish", {
      name: "gitish",
      subcommands: [{ name: "checkout", args: { name: "branch", suggestions: ["main"] } }],
      args: {
        name: "alias",
        isOptional: true,
        parserDirectives: {
          alias: async (token: string, run: (input: unknown) => Promise<{ stdout: string; status: number }>) => {
            const { stdout, status } = await run({ command: "git", args: ["config", "--get", `alias.${token}`] });
            if (status !== 0) throw new Error("Failed parsing alias");
            return stdout;
          },
        },
      },
    });
    expect(labels(await suggest("gitish figxit-test-sw ", 22, repo, historyOf([]), NOW))).toEqual(["main"]);
    expect(await suggest("gitish figxit-test-sw ", 22, tmpdir(), historyOf([]), NOW)).toBeNull();
  });

  test("branch rows show an icon and a word per kind, drop origin/HEAD, keep one row per name and put the current branch last", async () => {
    const repo = temp(mkdtempSync(join(tmpdir(), "figxit-git-")));
    const git = (...args: string[]) => Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, env: pinnedEnv(repo), stdout: "ignore", stderr: "ignore" });
    git("init", "-q", "-b", "main");
    git("commit", "-q", "--allow-empty", "-m", "one");
    git("branch", "feature");
    git("checkout", "-q", "-b", "work");
    const rows = [
      { name: "work", description: "Current branch", icon: "fig://icon?type=git", priority: 75 },
      { name: "main", description: "Remote branch", icon: "fig://icon?type=git", priority: 75 },
      { name: "HEAD", description: "Remote branch", icon: "fig://icon?type=git", priority: 75 },
      { name: "only-remote", description: "Remote branch", icon: "fig://icon?type=git", priority: 75 },
      { name: "feature", description: "Branch", icon: "fig://icon?type=git", priority: 75 },
      { name: "main", description: "Branch", icon: "fig://icon?type=git", priority: 75 },
    ];
    registerSpec("vcsb", { name: "vcsb", subcommands: [{ name: "checkout", args: { name: "branch", generators: { script: ["true"], postProcess: () => rows } } }] });
    const items = (await suggest("vcsb checkout ", 14, repo, historyOf([]), NOW))!.items;
    expect(items.map((item) => [item.label, item.icon, item.detail])).toEqual([
      ["feature", ICONS.branch.icon, "Branch"],
      ["main", ICONS.branch.icon, "Branch"],
      ["only-remote", ICONS.remote.icon, "Remote branch"],
      ["work", ICONS.current.icon, "Current branch"],
    ]);
  });

  test("an alias given as text needs no command", async () => {
    registerSpec("fixed", {
      name: "fixed",
      subcommands: [{ name: "push", options: [{ name: "--force" }] }],
      args: { name: "alias", isOptional: true, parserDirectives: { alias: "push" } },
    });
    expect(labels(await suggest("fixed p -", 9, "/", historyOf([]), NOW))).toEqual(["--force"]);
  });

  test("a slow alias lookup gives up after its timeout", async () => {
    const slow = () => new Promise<string>((resolve) => setTimeout(() => resolve("checkout"), 5000));
    const started = Date.now();
    expect(await expandAlias(slow, "co", "/")).toBeNull();
    expect(Date.now() - started).toBeLessThan(2000);
  });

  test("alias lookups are cached for a short time, in a bounded cache", async () => {
    let calls = 0;
    const counted = async (token: string) => {
      calls++;
      return `expanded-${token}`;
    };
    expect(await expandAlias(counted, "a", "/", NOW)).toEqual(["expanded-a"]);
    expect(await expandAlias(counted, "a", "/", NOW + 1000)).toEqual(["expanded-a"]);
    expect(calls).toBe(1);
    expect(await expandAlias(counted, "a", "/", NOW + 4000)).toEqual(["expanded-a"]);
    expect(calls).toBe(2);
    for (let i = 0; i < 300; i++) await expandAlias(counted, `w${i}`, "/", NOW + 4000);
    calls = 0;
    await expandAlias(counted, "a", "/", NOW + 4000);
    expect(calls).toBe(1);
  });

  test("gh aliases are read from the YAML that gh alias list prints", async () => {
    registerSpec("gh", {
      name: "gh",
      args: {
        name: "alias",
        isOptional: true,
        parserDirectives: {
          alias: async (token: string, run: (input: unknown) => Promise<{ stdout: string }>) => {
            const { stdout } = await run({ command: "gh", args: ["alias", "list"] });
            const line = stdout.split("\n").find((row) => row.startsWith(`${token}:\t`));
            if (!line) throw new Error("Failed to parse alias");
            return line.slice(token.length + 1).trim();
          },
        },
      },
    });
    const alias = (await loadSpec("gh"))!.args.parserDirectives.alias;
    const run = async () => ({ stdout: "co: pr checkout\nold:\tpr view\nprs: '!gh pr list'\n" });
    expect(await alias("co", run)).toBe("pr checkout");
    expect(await alias("old", run)).toBe("pr view");
    expect(await alias("prs", run)).toBe("'!gh pr list'");
    await expect(alias("nope", run)).rejects.toThrow();
  });
});

describe("the repository around a folder", () => {
  test("a folder outside any repository is looked up again only after 5 s, and the look goes no higher than the home folder", () => {
    const dir = mkdtempSync(join(tmpdir(), "figxit-root-"));
    const home = join(dir, "home");
    mkdirSync(join(home, "a/b"), { recursive: true });
    mkdirSync(join(home, "c"));
    const repo = join(import.meta.dir, "../src/repo");
    const code = `
import { mkdirSync } from "node:fs";
import { repoRoot } from ${JSON.stringify(repo)};
const cwd = ${JSON.stringify(join(home, "a/b"))};
const seen = [repoRoot(cwd, 1000)];
mkdirSync(${JSON.stringify(join(home, "a/.git"))});
seen.push(repoRoot(cwd, 5000), repoRoot(cwd, 6001));
mkdirSync(${JSON.stringify(join(dir, ".git"))});
seen.push(repoRoot(${JSON.stringify(join(home, "c"))}, 1000));
console.log(JSON.stringify(seen));`;
    const run = Bun.spawnSync([process.execPath, "-e", code], { env: { ...process.env, HOME: home }, timeout: 5000 });
    expect(JSON.parse(run.stdout.toString())).toEqual([null, null, join(home, "a"), null]);
    rmSync(dir, { recursive: true, force: true });
  }, 15000);
});

describe("kubectl patch", () => {
  const patchedKubectl = async () => {
    registerSpec("kubectl", {
      name: "kubectl",
      options: [{ name: ["-n", "--namespace"], args: { name: "namespace" } }],
      subcommands: [
        { name: "get", args: [{ name: "TYPE" }, { name: "Resource" }] },
        { name: "logs", args: [{ name: "TYPE" }] },
      ],
    });
    return (await loadSpec("kubectl"))!;
  };

  test("namespaces, contexts and resources follow the -n and connection flags", async () => {
    const patched = await patchedKubectl();
    expect(patched.options.find((o: any) => o.name.includes("-n")).isPersistent).toBe(true);
    expect(patched.options.some((o: any) => o.name === "--context")).toBe(true);
    expect(patched.options.some((o: any) => o.name === "--kubeconfig")).toBe(true);

    const getSub = patched.subcommands.find((s: any) => s.name === "get");
    expect(getSub.args[0].suggestions.find((s: any) => [s.name].flat().includes("po")).name).toEqual(["pods", "po"]);
    expect(getSub.args[1].isVariadic).toBe(true);

    const nsCmd = patched.options.find((o: any) => o.name.includes("-n")).args.generators.script(["kubectl", "-n", ""]);
    expect(nsCmd).toEqual(["kubectl", "get", "namespaces", "-o", "name"]);

    const resCmd = getSub.args[1].generators.script(["kubectl", "-n", "kube-system", "get", "pods", ""]);
    expect(resCmd).toEqual(["kubectl", "-n", "kube-system", "get", "pods", "-o", "name"]);

    const resCmdAfter = getSub.args[1].generators.script(["kubectl", "get", "pods", "-n", "staging", ""]);
    expect(resCmdAfter).toEqual(["kubectl", "-n", "staging", "get", "pods", "-o", "name"]);

    const slashCmd = getSub.args[0].generators.script(["kubectl", "get", "pod/"]);
    expect(slashCmd).toEqual(["kubectl", "get", "pod", "-o", "name"]);

    const logsSub = patched.subcommands.find((s: any) => s.name === "logs");
    const logsCmd = logsSub.args[0].generators.script(["kubectl", "-n", "kube-system", "logs", ""]);
    expect(logsCmd).toEqual(["kubectl", "-n", "kube-system", "get", "pods", "-o", "name"]);
  });

  test("the value of a logs option is not read as a resource type", async () => {
    const logs = (await patchedKubectl()).subcommands.find((s: any) => s.name === "logs").args[0].generators;
    for (const flag of ["--tail", "--since", "--since-time", "--limit-bytes"]) {
      expect(logs.script(["kubectl", "logs", flag, "10", ""])).toEqual(["kubectl", "get", "pods", "-o", "name"]);
    }
  });

  test("-n in a group of short flags, or with the namespace attached, is read like -n NAME", async () => {
    const patched = await patchedKubectl();
    const pods = patched.subcommands.find((s: any) => s.name === "logs").args[0].generators;
    const resources = patched.subcommands.find((s: any) => s.name === "get").args[1].generators;
    expect(pods.script(["kubectl", "logs", "-fn", "kube-system", ""])).toEqual(["kubectl", "-n", "kube-system", "get", "pods", "-o", "name"]);
    expect(pods.script(["kubectl", "logs", "-nkube-system", ""])).toEqual(["kubectl", "-nkube-system", "get", "pods", "-o", "name"]);
    expect(pods.script(["kubectl", "logs", "-pfnkube-system", ""])).toEqual(["kubectl", "-nkube-system", "get", "pods", "-o", "name"]);
    expect(resources.script(["kubectl", "get", "pods", "-wn", "staging", ""])).toEqual(["kubectl", "-n", "staging", "get", "pods", "-o", "name"]);
    expect(resources.script(["kubectl", "get", "pods", "-lapp=web", ""])).toEqual(["kubectl", "-lapp=web", "get", "pods", "-o", "name"]);
  });

  test("the letters or the word after a flag that takes a value are its value, not a namespace or a resource type", async () => {
    const patched = await patchedKubectl();
    const pods = patched.subcommands.find((s: any) => s.name === "logs").args[0].generators;
    const resources = patched.subcommands.find((s: any) => s.name === "get").args[1].generators;
    expect(resources.script(["kubectl", "get", "pods", "-oname", ""])).toEqual(["kubectl", "get", "pods", "-o", "name"]);
    expect(resources.script(["kubectl", "get", "-fn", "pods", ""])).toEqual(["kubectl", "get", "pods", "-o", "name"]);
    expect(pods.script(["kubectl", "logs", "-cnginx", ""])).toEqual(["kubectl", "get", "pods", "-o", "name"]);
    expect(pods.script(["kubectl", "logs", "-fc", "nginx", ""])).toEqual(["kubectl", "get", "pods", "-o", "name"]);
  });
});

describe("shell command aliases", () => {
  test("reads the alias file a shell writes: name=value lines, and abbr lines from fish", () => {
    const text = [
      "k=kubectl",
      "ll=ls -l",
      "busy=kubectl exec -it busy --",
      "q=echo 'hi'",
      "eq=a=b",
      "none=",
      "abbr -a -- gco 'git checkout'",
      "abbr -a -- d docker",
      "abbr -a --position anywhere -- L '| less'",
      "abbr -a --function last_history_item -- !!",
    ].join("\n");
    expect(parseAliases(text)).toEqual(
      new Map([
        ["k", "kubectl"],
        ["ll", "ls -l"],
        ["busy", "kubectl exec -it busy --"],
        ["q", "echo 'hi'"],
        ["eq", "a=b"],
        ["none", ""],
        ["gco", "git checkout"],
        ["d", "docker"],
      ]),
    );
  });

  test("reads the user alias file in the forms alias prints in zsh, bash and fish", () => {
    const text = [
      "# work",
      "k=kubectl",
      "ll='ls -l'",
      "  alias gs='git status'",
      "alias q='echo '\\''hi'\\'''",
      "alias ff 'fzf --preview cat'",
      "abbr -a -- gco 'git checkout'",
      "kd=kubectl -n dev",
      "alias -g G='| grep'",
      "not an alias",
    ].join("\n");
    expect(parseAliasFile(text)).toEqual(
      new Map([
        ["k", "kubectl"],
        ["ll", "ls -l"],
        ["gs", "git status"],
        ["q", "echo 'hi'"],
        ["ff", "fzf --preview cat"],
        ["gco", "git checkout"],
        ["kd", "kubectl -n dev"],
      ]),
    );
  });

  test("the user alias file wins over the shell's aliases, and edits apply right away", () => {
    const dir = mkdtempSync(join(tmpdir(), "figxit-aliases-"));
    const file = join(dir, "aliases");
    const saved = process.env.FIGXIT_USER_ALIASES;
    process.env.FIGXIT_USER_ALIASES = file;
    try {
      const shell = new Map([
        ["k", "kubectl"],
        ["g", "git"],
      ]);
      writeFileSync(file, "k=kubecolor\n");
      expect([aliasesFor(shell).get("k"), aliasesFor(shell).get("g")]).toEqual(["kubecolor", "git"]);
      writeFileSync(file, "k=kubectl -n dev\n");
      expect(aliasesFor(shell).get("k")).toBe("kubectl -n dev");
      chmodSync(file, 0o666);
      expect(aliasesFor(shell).get("k")).toBe("kubectl");
    } finally {
      process.env.FIGXIT_USER_ALIASES = saved;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the user alias file is ignored when a folder above it is writable by others", () => {
    const dir = mkdtempSync(join(tmpdir(), "figxit-aliases-"));
    mkdirSync(join(dir, "figxit"), { mode: 0o755 });
    const file = join(dir, "figxit/aliases");
    writeFileSync(file, "k=kubecolor\n", { mode: 0o644 });
    const saved = process.env.FIGXIT_USER_ALIASES;
    process.env.FIGXIT_USER_ALIASES = file;
    try {
      const shell = new Map([["k", "kubectl"]]);
      expect(aliasesFor(shell).get("k")).toBe("kubecolor");
      chmodSync(dir, 0o777);
      expect(aliasesFor(shell).get("k")).toBe("kubectl");
    } finally {
      process.env.FIGXIT_USER_ALIASES = saved;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an alias expands to the words it stands for, through other aliases", () => {
    const aliases = new Map([
      ["k", "kubectl"],
      ["kgp", "k get pods"],
      ["busy", "kubectl exec -it busy --"],
      ["ls", "ls -G"],
      ["kc", "KUBECONFIG=~/other sudo kubectl"],
      ["ping", "pong"],
      ["pong", "ping"],
      ["both", "make; make test"],
      ["none", ""],
    ]);
    const expand = (...words: string[]) => expandCommandWords(words, aliases);
    expect(expand("k", "get", "pods")).toEqual(["kubectl", "get", "pods"]);
    expect(expand("kgp", "-n", "kube-system")).toEqual(["kubectl", "get", "pods", "-n", "kube-system"]);
    expect(expand("busy")).toEqual(["kubectl", "exec", "-it", "busy", "--"]);
    expect(expand("ls", "-l")).toEqual(["ls", "-G", "-l"]);
    expect(expand("kc", "get")).toEqual(["kubectl", "get"]);
    expect(expand("ping")).toEqual(["ping"]);
    expect(expand("both")).toEqual(["both"]);
    expect(expand("none", "x")).toEqual(["x"]);
    expect(expand("nope", "foo")).toEqual(["nope", "foo"]);
  });

  test("an alias to a wrapper with no command keeps the name typed", () => {
    const aliases = new Map([["_", "sudo "], ["se", "sudo -E"]]);
    const expand = (...words: string[]) => expandCommandWords(words, aliases);
    expect(expand("_")).toEqual(["_"]);
    expect(expand("se")).toEqual(["se"]);
    expect(expand("se", "git")).toEqual(["git"]);
  });

  test("an alias completes like the command it stands for", async () => {
    registerSpec("kubectl", {
      name: "kubectl",
      subcommands: [{ name: "get", args: [{ name: "TYPE", suggestions: ["pods", "services"] }] }],
    });
    const aliases = new Map([["k", "kubectl"]]);
    const labels = (await suggest("k get ", 6, "/", historyOf([]), NOW, aliases))?.items.map((i) => i.label) ?? [];
    expect(labels).toContain("pods");
    expect(labels).toContain("services");
    expect(labels).toContain("deployments");
  });

  test("an alias to a wrapper with no spec still completes like the name typed", async () => {
    registerSpec("fxtool", { name: "fxtool", subcommands: [{ name: "start" }, { name: "stop" }] });
    const aliases = new Map([["fxtool", "~/bin/fxtool-wrapper --verbose"]]);
    const labels = (await suggest("fxtool ", 7, "/", historyOf([]), NOW, aliases))?.items.map((i) => i.label) ?? [];
    expect(labels).toContain("start");
    expect(labels).toContain("stop");
  });
});

describe("a command that is not installed", () => {
  registerSpec("fxmissing", { name: "fxmissing", subcommands: [{ name: "start" }, { name: "stop" }] });
  registerSpec("uname", { name: "uname", subcommands: [{ name: "start" }] });
  const noteOf = async (buffer: string, installed?: (command: string) => boolean, aliases?: Aliases) => {
    const result = await suggestAsync(buffer, buffer.length, "/", historyOf([]), NOW, aliases, undefined, installed);
    const list = result.more ? await result.more : result.now;
    return { note: list?.note, labels: list?.items.map((i) => i.label) ?? [] };
  };

  test("still lists its subcommands, with a note that it is not installed", async () => {
    expect(await noteOf("fxmissing ", () => false)).toEqual({ note: "fxmissing isn't installed. Options come from its spec.", labels: ["start", "stop"] });
    expect((await noteOf("fxmissing st", () => false)).note).toBe("fxmissing isn't installed. Options come from its spec.");
    expect((await noteOf("fxmissing", () => false)).note).toBeUndefined();
    expect((await noteOf("sudo fxmissing ", () => false)).note).toBe("fxmissing isn't installed. Options come from its spec.");
  });

  test("typed in full, shows no subcommands before the shell has reported its commands", async () => {
    expect(await noteOf("fxmissing")).toEqual({ note: undefined, labels: [] });
    expect((await noteOf("uname")).labels).toEqual(["uname", "start"]);
  });

  test("an alias names the command it stands for", async () => {
    const aliases = new Map([["fm", "fxmissing"]]);
    expect((await noteOf("fm ", (name) => name === "fm", aliases)).note).toBe("fxmissing isn't installed. Options come from its spec.");
  });

  test("no note when the command is installed, or when the shell has not said what is", async () => {
    expect((await noteOf("fxmissing ", (name) => name === "fxmissing")).note).toBeUndefined();
    expect((await noteOf("fxmissing ")).note).toBeUndefined();
  });

  test("no note on a list of command names", async () => {
    expect((await noteOf("fxmis", () => false)).note).toBeUndefined();
  });
});

describe("figxit specs", () => {
  const withPath = async (path: string, work: () => Promise<void>) => {
    const saved = process.env.PATH;
    process.env.PATH = path;
    try {
      await work();
    } finally {
      process.env.PATH = saved;
    }
  };

  test("z lists zoxide folders in zoxide's order for the words typed", async () => {
    const bin = temp(mkdtempSync(join(tmpdir(), "figxit-bin-")));
    const cwd = temp(mkdtempSync(join(tmpdir(), "figxit-z-")));
    const home = homedir();
    writeFileSync(
      join(bin, "zoxide"),
      `#!/bin/sh\necho "$@" > "${bin}/args"\nprintf '%s\\n' "${home}/b/zeta" "${home}/a/My Notes" /opt/alpha\n`,
      { mode: 0o755 },
    );
    await withPath(`${bin}:${process.env.PATH}`, async () => {
      const list = await suggest("z ze", 4, cwd, historyOf([["z zebra", cwd]]), NOW);
      const folders = list?.items.filter((item) => item.label !== "zebra") ?? [];
      expect(folders.map((item) => item.icon)).toEqual([ICONS.best.icon, ICONS.jump.icon, ICONS.jump.icon]);
      expect(folders.map((item) => item.label)).toEqual(["~/b/zeta", "~/a/My Notes", "/opt/alpha"]);
      expect(folders.map((item) => item.insert)).toEqual(["~/b/zeta ", "~/a/My\\ Notes ", "/opt/alpha "]);
      expect(readFileSync(join(bin, "args"), "utf8").trim()).toBe(`query --list --exclude ${cwd} -- ze`);
      await suggest("z zeb", 5, cwd, historyOf([]), NOW);
      expect(readFileSync(join(bin, "args"), "utf8").trim()).toBe(`query --list --exclude ${cwd} -- zeb`);
      await suggest("z proj ze", 9, cwd, historyOf([]), NOW);
      expect(readFileSync(join(bin, "args"), "utf8").trim()).toBe(`query --list --exclude ${cwd} -- proj ze`);
    });
  });

  test("z shows nothing when zoxide is not installed", async () => {
    const cwd = temp(mkdtempSync(join(tmpdir(), "figxit-z-")));
    await withPath(temp(mkdtempSync(join(tmpdir(), "figxit-bin-"))), async () => {
      expect(await suggest("z ze", 4, cwd, historyOf([]), NOW)).toBeNull();
    });
  });
});

describe("caution colour", () => {
  const red = (items: { label: string; tint?: string }[]) => items.filter((i) => i.tint === "D70015").map((i) => i.label).sort();

  test("a generated name in capitals or with prod gets the red tile", async () => {
    registerSpec("hop", {
      name: "hop",
      args: {
        name: "host",
        generators: [
          { custom: async () => ["PROD", "DB-EU_1", "api-prod", "kara", "A", "Mixed", "product"].map((name) => ({ name })) },
        ],
      },
    });
    const result = await suggest("hop ", 4, "/", historyOf([]), NOW);
    expect(red(result!.items)).toEqual(["DB-EU_1", "PROD", "api-prod"]);
  });

  test("make targets: capitals, prod in the name, or a tag in the help text", () => {
    const targets = parseMakefile(
      "dev: ## Start\nDEPLOY: ## Ship\ndeploy-prod: ## Ship\nrelease: ## [prod] Publish the app\nreset: ## [danger] Drop the data\nproduct: ## List\n",
    );
    expect(red(targets)).toEqual(["DEPLOY", "deploy-prod", "release", "reset"]);
    expect(targets.find((t) => t.label === "release")?.detail).toBe("Publish the app");
  });

  test("package scripts: capitals or prod in the name", () => {
    const scripts = parseScripts(JSON.stringify({ scripts: { dev: "vite", "deploy:prod": "x", "build:production": "x", MIGRATE: "x", "live-reload": "x" } }));
    expect(red(scripts)).toEqual(["MIGRATE", "build:production", "deploy:prod"]);
  });
});

describe("safety", () => {
  test("secrets from history are not suggested", async () => {
    const cwd = project({});
    const history = historyOf([
      ["export API_KEY=abc123", cwd, 1],
      ["export NODE_ENV=production", cwd, 2],
      ["deploytool --token hunter2", cwd, 3],
      ["deploytool --region eu-west", cwd, 4],
      ["gh auth ghp_abcdefghijklmnopqrstuv", cwd, 5],
    ]);
    const exported = await suggest("export ", 7, cwd, history, NOW);
    expect(exported?.items.some((i) => i.pick)).toBe(false);
    expect(exported?.items.map((i) => i.label)).toEqual(["NODE_ENV=production"]);
    expect(await suggest("deploytool --token ", 19, cwd, history, NOW)).toBeNull();
    const region = await suggest("deploytool --region ", 20, cwd, history, NOW);
    expect(region?.items.map((i) => i.label)).toEqual(["eu-west"]);
    expect(secretLike("ghp_abcdefghijklmnopqrstuv")).toBe(true);
    expect(secretLike("feature-login")).toBe(false);
    expect(secretLike("hunter2", "-p")).toBe(true);
    expect(secretLike("postgres://app:hunter2@db.local/app")).toBe(true);
    expect(secretLike("DB_PASS=hunter2")).toBe(true);
    expect(secretLike("--author=sam")).toBe(false);
    expect(secretLike("keyboard=us")).toBe(false);
  });

  test("a password attached to its option or after a token option is not suggested, other values are", async () => {
    registerSpec("mysql", {
      name: "mysql",
      options: [
        { name: ["-p", "--password"], args: { name: "password" } },
        { name: ["-P", "--port"], args: { name: "port_num" } },
        { name: ["-u", "--user"], args: { name: "user_name" } },
      ],
    });
    registerSpec("vercel", { name: "vercel", options: [{ name: ["-t", "--token"], args: { name: "auth token" } }] });
    registerSpec("flyctl", { name: "flyctl", options: [{ name: ["-t", "--access-token"], args: { name: "access-token" } }] });
    const cwd = project({});
    const history = historyOf([
      ["mysql -u root -pS3cretValue shop", cwd, 1],
      ["mysql -pS3cretValue -u root shop", cwd, 2],
      ["mysql -P3307 -u root shop", cwd, 3],
      ["vercel -t AbCdEf123456GhIjKl789012 deploy", cwd, 4],
      ["flyctl --access-token AbCdEf123456GhIjKl789012 deploy", cwd, 5],
      ["patch -p1 -i fix.diff", "/elsewhere", 6],
    ]);
    const labels = async (line: string) => ((await suggest(line, line.length, cwd, history, NOW))?.items ?? []).map((i) => i.label);
    expect(await labels("mysql -u root -p")).not.toContain("-pS3cretValue");
    expect(await labels("mysql -u root -")).not.toContain("-pS3cretValue");
    const options = await labels("mysql -");
    expect(options).not.toContain("-pS3cretValue");
    expect(options).toContain("-P3307");
    expect(await labels("vercel -t ")).toEqual([]);
    expect(await labels("flyctl --access-token ")).toEqual([]);
    expect(await labels("patch -p")).toEqual(["-p1"]);
  });

  test("a user and password after -u and a value after --passphrase are not suggested", async () => {
    const cwd = project({});
    const history = historyOf([
      ["curl -uadmin:S3cretValue https://example.com", cwd, 1],
      ["gpg --passphrase S3cretValue -d notes.gpg", cwd, 2],
      ["git status -uno", cwd, 3],
    ]);
    const labels = async (line: string) => ((await suggest(line, line.length, cwd, history, NOW))?.items ?? []).map((i) => i.label);
    expect(await labels("curl -")).toEqual([]);
    expect(await labels("gpg --passphrase ")).toEqual([]);
    expect(await labels("git status -")).toEqual(["-uno"]);
    expect(secretLike("-uadmin:S3cretValue")).toBe(true);
    expect(secretLike("S3cretValue", "--passphrase")).toBe(true);
    expect(secretLike("-uno")).toBe(false);
  });

  test("a password attached to -p or -P is not suggested for database, sshpass and archive tools, their other options are", async () => {
    registerSpec("zip", { name: "zip", options: [{ name: "-r" }, { name: "-e" }, { name: "-s", args: { name: "split size" } }, { name: "-9" }] });
    const cwd = project({});
    const history = historyOf([
      ["mysqldump -uroot -pS3cretValue shop", cwd, 1],
      ["mysqldump -P3307 --password=S3cretValue shop", cwd, 2],
      ["mysqladmin -uroot -pS3cretValue status", cwd, 3],
      ["mariadb -hdb.local -pS3cretValue shop", cwd, 4],
      ["mariadb -uprod --password=S3cretValue shop", cwd, 5],
      ["mariadb-dump -pS3cretValue shop", cwd, 6],
      ["mariadb-admin -i5 -pS3cretValue status", cwd, 7],
      ["sshpass -pS3cretValue ssh host", cwd, 8],
      ["sshpass -Ppassphrase -f pw.txt ssh host", cwd, 9],
      ["7z a -pS3cretValue out.7z notes.txt", cwd, 10],
      ["7z x -oprojects out.7z", cwd, 11],
      ["zip -PS3cretValue out.zip notes.txt", cwd, 12],
      ["zip -s100m out.zip disk.img", cwd, 13],
    ]);
    const labels = async (line: string) => ((await suggest(line, line.length, cwd, history, NOW))?.items ?? []).map((i) => i.label);
    expect(await labels("mysqldump -")).toEqual(["-uroot", "-P3307"]);
    expect(await labels("mysqldump -uroot -")).toEqual([]);
    expect(await labels("mysqldump -P3307 -")).toEqual([]);
    expect(await labels("mysqladmin -")).toEqual(["-uroot"]);
    expect(await labels("mysqladmin -uroot -")).toEqual([]);
    expect(await labels("mariadb -")).toEqual(["-hdb.local", "-uprod"]);
    expect(await labels("mariadb -hdb.local -")).toEqual([]);
    expect(await labels("mariadb -uprod -")).toEqual([]);
    expect(await labels("mariadb-dump -")).toEqual([]);
    expect(await labels("mariadb-admin -")).toEqual(["-i5"]);
    expect(await labels("mariadb-admin -i5 -")).toEqual([]);
    expect(await labels("sshpass -")).toEqual(["-Ppassphrase"]);
    expect(await labels("7z a -")).toEqual([]);
    expect(await labels("7z x -")).toEqual(["-oprojects"]);
    const zip = await labels("zip -");
    expect(zip).not.toContain("-PS3cretValue");
    expect(zip).toContain("-s100m");
  });

  test("the password check reads a spec's options only for a history word it checks, and once per key", async () => {
    registerSpec("pwt", { name: "pwt", subcommands: [{ name: "ok" }], get options() { throw new Error("broken spec"); } } as never);
    expect(((await suggest("pwt ", 4, project({}), historyOf([]), NOW))?.items ?? []).map((i) => i.label)).toEqual(["ok"]);
    let reads = 0;
    const options = [{ name: ["-l", "--selector"], args: { name: "selector" } }, { name: ["-o", "--output"], args: { name: "format" } }, { name: "-w" }];
    registerSpec("podctl", {
      name: "podctl",
      subcommands: [
        {
          name: "get",
          get options() {
            reads++;
            return options;
          },
        },
      ],
    });
    const cwd = project({});
    const lookups = async (count: number) => {
      const history = historyOf(Array.from({ length: count }, (_, i): [string, string] => [`podctl get -${"low"[i % 3]}x${i}`, cwd]));
      reads = 0;
      const labels = ((await suggest("podctl get -", 12, cwd, history, NOW))?.items ?? []).map((i) => i.label);
      return { reads, labels };
    };
    const few = await lookups(3);
    expect(few.labels).toEqual(expect.arrayContaining(["-lx0", "-ox1", "-wx2"]));
    const many = await lookups(300);
    expect(many.labels.filter((label) => /^-[low]x\d+$/.test(label)).length).toBeGreaterThan(3);
    expect(many.reads).toBe(few.reads);
  });

  test("a password at the end of a group of short options is not suggested, a value of another option in the group is", async () => {
    registerSpec("ssh-keygen", {
      name: "ssh-keygen",
      options: [
        { name: "-q" },
        { name: "-N", args: { name: "new_passphrase" } },
        { name: "-t", args: { name: "dsa | ecdsa | ed25519 | rsa" } },
        { name: "-f", args: { name: "output_keyfile" } },
      ],
    });
    registerSpec("zip", { name: "zip", options: [{ name: "-r" }, { name: "-e" }, { name: "-s", args: { name: "split size" } }, { name: "-9" }] });
    const cwd = project({});
    const history = historyOf([
      ["ssh-keygen -qNS3cretValue -f key", cwd, 1],
      ["ssh-keygen -qN S3cretValue -f key", cwd, 2],
      ["ssh-keygen -qted25519 -f key", cwd, 3],
      ["mysqldump -vpS3cretValue shop", cwd, 4],
      ["mysqldump -vrpart.sql shop", cwd, 5],
      ["sshpass -vpS3cretValue ssh host", cwd, 6],
      ["sshpass -vp S3cretValue ssh host", cwd, 7],
      ["zip -rPS3cretValue out.zip docs", cwd, 8],
      ["zip -rP S3cretValue out.zip docs", cwd, 9],
      ["mkdir -pv build/out", cwd, 10],
    ]);
    const labels = async (line: string) => ((await suggest(line, line.length, cwd, history, NOW))?.items ?? []).map((i) => i.label);
    const keygen = await labels("ssh-keygen -");
    expect(keygen).not.toContain("-qNS3cretValue");
    expect(keygen).toContain("-qted25519");
    expect(await labels("ssh-keygen -qN ")).toEqual([]);
    expect(await labels("mysqldump -")).toEqual(["-vrpart.sql"]);
    expect(await labels("sshpass -")).toEqual(["-vp"]);
    expect(await labels("sshpass -vp ")).toEqual([]);
    const zip = await labels("zip -");
    expect(zip).not.toContain("-rPS3cretValue");
    expect(zip).toContain("-rP");
    expect(await labels("zip -rP ")).toEqual([]);
    expect(await labels("mkdir -")).toEqual(["-pv"]);
    expect(secretLike("-vpS3cretValue", undefined, [], "constructor")).toBe(false);
    const malformed = { name: "fxpass", options: [{ name: "-o", args: [null] }, { name: "-p", args: { name: "password" } }] } as never;
    expect(secretLike("-opS3cretValue", undefined, [malformed], "fxpass")).toBe(true);
  });

  test("history words with spaces or shell syntax are not suggested", async () => {
    const cwd = project({});
    const history = historyOf([
      ["notes add 'fix login bug'", cwd, 1],
      ["notes add 'a|b'", cwd, 2],
      ["notes add plain", cwd, 3],
    ]);
    const result = await suggest("notes add ", 10, cwd, history, NOW);
    expect(result?.items.map((i) => i.label)).toEqual(["plain"]);
  });

  test("a word with a space or shell syntax stops shell strings and interpreters, not argument lists", async () => {
    const forms: [string, unknown][] = [
      ["x-text", "echo ok"],
      ["x-list", ["echo", "ok"]],
      ["x-object", { command: "echo", args: ["ok"] }],
      ["x-shell", ["sh", "-c", "echo ok"]],
      ["x-path", { command: "/bin/bash", args: ["-c", "echo ok"] }],
    ];
    registerSpec("probe", {
      name: "probe",
      args: {
        name: "item",
        isVariadic: true,
        generators: [
          {
            custom: async (_tokens: string[], exec: (input: unknown) => Promise<{ stdout: string }>) => {
              const ran = await Promise.all(forms.map(async ([name, input]) => ((await exec(input)).stdout ? name : "")));
              return ran.filter(Boolean).map((name) => ({ name }));
            },
          },
          { script: (tokens: string[]) => `echo x-script-${tokens.length}`, splitOn: "\n" },
          { script: ["echo", "x-argv"], splitOn: "\n" },
        ],
      },
    });
    const ran = async (buffer: string) =>
      ((await suggest(buffer, buffer.length, "/", historyOf([]), NOW))?.items ?? []).map((i) => i.label).sort();
    expect(await ran("probe a x")).toEqual(["x-argv", "x-list", "x-object", "x-path", "x-script-3", "x-shell", "x-text"]);
    expect(await ran('probe "a b" x')).toEqual(["x-argv", "x-list", "x-object"]);
    expect(await ran('probe "$(touch x)" x')).toEqual(["x-argv", "x-list", "x-object"]);
    expect(await ran('probe "a; b" x')).toEqual(["x-argv", "x-list", "x-object"]);
    expect(await ran('probe "c d" x')).toEqual(["x-argv", "x-list", "x-object"]);
    expect((await ran("probe c d x")).length).toBe(7);
  });

  test("no list opens for the next value of a repeating argument until a letter is typed", async () => {
    const cwd = project({ "README.md": "", "notes.txt": "" });
    registerSpec("show", { name: "show", args: { name: "file", isVariadic: true, template: "filepaths" } });
    const first = await suggest("show ", 5, cwd, historyOf([]), NOW);
    expect(first?.items.map((i) => i.label).sort()).toEqual(["README.md", "notes.txt"]);
    expect(await suggest("show README.md ", 15, cwd, historyOf([]), NOW)).toBeNull();
    const typed = await suggest("show README.md n", 16, cwd, historyOf([]), NOW);
    expect(typed?.items.map((i) => i.label)).toEqual(["notes.txt"]);
  });

  test("the list opens for the next value of a repeating argument that a generator fills", async () => {
    registerSpec("stage", {
      name: "stage",
      args: {
        name: "file",
        isVariadic: true,
        generators: {
          custom: async (tokens: string[]) => ["a.txt", "b.txt"].filter((name) => !tokens.includes(name)).map((name) => ({ name })),
        },
      },
    });
    const next = await suggest("stage a.txt ", 12, "/", historyOf([]), NOW);
    expect(next?.items.map((i) => i.label)).toEqual(["b.txt"]);
    registerSpec("pick", { name: "pick", args: { name: "file", isVariadic: true, generators: { template: "filepaths" } } });
    const cwd = project({ "README.md": "", "notes.txt": "" });
    expect(await suggest("pick README.md ", 15, cwd, historyOf([]), NOW)).toBeNull();
  });
});

describe("specs", () => {
  let customRuns = 0;
  registerSpec("tool", {
    name: "tool",
    subcommands: [
      {
        name: ["checkout", "co"],
        description: "Switch branch",
        args: {
          name: "branch",
          generators: [
            {
              custom: async () => {
                customRuns++;
                return [{ name: "main" }, { name: "feature-x", icon: "fig://icon?type=git" }];
              },
            },
          ],
        },
      },
      {
        name: "run",
        description: "Run a script",
        options: [
          { name: ["-e", "--env"], description: "Environment", args: { name: "env", suggestions: ["prod", "staging"] } },
          { name: "--watch" },
          { name: "--tag", requiresSeparator: true, args: { name: "tag" } },
          { name: "-v", isRepeatable: true },
        ],
        args: { name: "files", isVariadic: true, template: "filepaths" },
      },
      { name: "old", deprecated: true },
      { name: "secret", hidden: true },
      { name: "top", priority: 90, description: "High priority" },
    ],
    options: [{ name: "--verbose", isPersistent: true }, { name: "--root-only" }],
  });

  registerSpec("walk", {
    name: "walk",
    args: {
      name: "folder",
      generators: {
        trigger: "/",
        getQueryTerm: (token: string) => token.slice(token.lastIndexOf("/") + 1),
        custom: async (tokens: string[]) =>
          (tokens[tokens.length - 1]!.includes("/") ? ["c/", "my dir/", ".git/", "../"] : ["b/", "x y/"]).map((name) => ({
            name,
            type: "folder",
            insertValue: name,
          })),
      },
    },
  });

  const labels = async (buffer: string, cwd = "/here", history = historyOf([])) =>
    ((await suggest(buffer, buffer.length, cwd, history, NOW))?.items ?? []).map((i) => i.label);

  test("lists subcommands by priority and hides deprecated and hidden ones", async () => {
    expect(await labels("tool ")).toEqual(["top", "checkout", "run"]);
  });

  test("matches a subcommand by its alias", async () => {
    expect(await labels("tool c")).toEqual(["checkout"]);
    expect(await labels("tool co")).toEqual([]);
  });

  test("a dash lists the options of the subcommand and persistent ones", async () => {
    expect((await labels("tool run -")).sort()).toEqual(["--tag", "--verbose", "--watch", "-e", "-v"]);
    expect((await labels("tool run --e"))[0]).toBe("--env");
  });

  test("a lone - or -- leaves every option neither picked nor likely, one more letter picks it", async () => {
    const history = historyOf([["tool run --watch", "/here"], ["tool run --watch", "/here"]]);
    const flags = async (buffer: string) =>
      ((await suggest(buffer, buffer.length, "/here", history, NOW))?.items ?? []).map((i) => [i.label, i.pick === true, i.likely === true]);
    for (const buffer of ["tool run -", "tool run --"]) {
      const rows = await flags(buffer);
      expect(rows.map((row) => row[0])).toContain("--watch");
      expect({ buffer, rows: rows.filter((row) => row[1] || row[2]) }).toEqual({ buffer, rows: [] });
    }
    expect(await flags("tool run --w")).toEqual([["--watch", true, true]]);
  });

  test("used options are hidden unless they repeat", async () => {
    const after = await labels("tool run --watch -v -");
    expect(after).not.toContain("--watch");
    expect(after).toContain("-v");
  });

  test("an option with a separator inserts no space", async () => {
    const result = (await suggest("tool run --ta", 13, "/here", historyOf([]), NOW))!;
    expect(result.items[0]!.insert).toBe("--tag=");
  });

  test("an option argument limits the list to its suggestions", async () => {
    expect((await labels("tool run -e ")).sort()).toEqual(["prod", "staging"]);
  });

  test("a file template lists the directory and keeps folders open", async () => {
    const cwd = project({ "a.txt": "", "b c.txt": "" });
    await Bun.$`mkdir ${cwd}/sub`;
    const result = (await suggest("tool run -e prod ", 17, cwd, historyOf([]), NOW))!;
    const byLabel = new Map(result.items.map((i) => [i.label, i.insert]));
    expect([...byLabel.keys()].sort()).toEqual(["a.txt", "b c.txt", "sub/"]);
    expect(byLabel.get("sub/")).toBe("sub/");
    expect(byLabel.get("b c.txt")).toBe("b\\ c.txt ");
  });

  test("a generator that lists one path segment keeps the folders before it", async () => {
    const top = (await suggest("walk ", 5, "/seg", historyOf([]), NOW))!;
    expect(top.items.map((i) => [i.label, i.insert])).toEqual([
      ["b/", "b/"],
      ["x y/", "x\\ y/"],
    ]);
    const result = (await suggest("walk b/", 7, "/seg", historyOf([]), NOW))!;
    expect(result.items.map((i) => [i.label, i.insert])).toEqual([
      ["b/", undefined],
      ["b/c/", "b/c/"],
      ["b/my dir/", "b/my\\ dir/"],
    ]);
    expect(result.items.map((i) => i.run === true)).toEqual([true, false, false]);
    expect(result.remove).toBe(2);
    expect(await labels("walk ../", "/seg")).toEqual(["../", "../../", "../c/", "../my dir/"]);
    expect(await labels("walk b/c", "/seg")).toEqual(["b/c/", "b/c/c/", "b/c/my dir/"]);
    expect(await labels("walk b/.", "/seg")).toEqual([]);
    expect(await labels("walk b/.g", "/seg")).toEqual(["b/.git/"]);
  });

  test("figxit completes its own commands", async () => {
    expect(await labels("figxit ")).toContain("status");
    expect(await labels("figxit init ")).toEqual(["bash", "fish", "zsh"]);
  });

  test("the name of a folder with no slash lists Run and the folders in it", async () => {
    const rows = async (buffer: string, cwd: string) =>
      ((await suggest(buffer, buffer.length, cwd, historyOf([]), NOW))?.items ?? []).map((i) => (i.run ? `run ${i.label}` : i.label));
    expect(await rows("walk b", "/seg")).toEqual(["run b/", "b/c/", "b/my dir/"]);
    const cwd = project({ "subway.txt": "" });
    await Bun.$`mkdir -p ${cwd}/sub/deep ${cwd}/empty`;
    expect(await rows("tool run su", cwd)).toEqual(["subway.txt", "sub/"]);
    expect(await rows("tool run sub", cwd)).toEqual(["run sub/", "subway.txt", "sub/deep/"]);
    expect(await rows("tool run empty", cwd)).toEqual(["empty/"]);
    const result = (await suggest("tool run sub", 12, cwd, historyOf([]), NOW))!;
    expect(result.remove).toBe(3);
    expect(result.items[2]!.insert).toBe("sub/deep/");
  });

  test("values from a command arrive after the first rows, and the command runs once", async () => {
    const first = await suggestAsync("tool checkout ", 14, "/gen", historyOf([]), NOW);
    expect(first.now).toBeNull();
    expect((await first.more)!.items.map((i) => i.label).sort()).toEqual(["feature-x", "main"]);
    const second = await suggestAsync("tool checkout f", 15, "/gen", historyOf([]), NOW + 100);
    expect(second.now!.items.map((i) => i.label)).toEqual(["feature-x"]);
    expect(second.more).toBeNull();
    expect(customRuns).toBe(1);
  });

  test("history never adds a row to a command's subcommands, it only orders them", async () => {
    const history = historyOf([
      ["tool deploy", "/elsewhere"],
      ["tool ship", "/here"],
      ["tool ship", "/here"],
    ]);
    const result = await labels("tool ", "/here", history);
    expect(result).not.toContain("ship");
    expect(result).not.toContain("deploy");
  });

  test("a value a command takes from history shows when it was used in another folder, and ranks first when used here", async () => {
    registerSpec("remote", { name: "remote", args: { name: "host", generators: [{ template: "history" }] } });
    const history = historyOf([
      ["remote far-box", "/elsewhere"],
      ["remote far-box", "/elsewhere"],
      ["remote near-box", "/here"],
      ["remote ./notes.txt", "/elsewhere"],
    ]);
    expect(await labels("remote ", "/here", history)).toEqual(["near-box", "far-box"]);
  });

  test("a host from history looks like the other hosts: same icon and description, and red when its name says production", async () => {
    registerSpec("reach", { name: "reach", args: { name: "user@hostname", generators: [{ custom: async () => [{ name: "listed", description: "SSH host" }] }, { template: "history" }] } });
    const history = historyOf([["reach typed", "/here"], ["reach typed-prod", "/here"]]);
    const items = (await suggest("reach ", 6, "/here", history, NOW))!.items;
    const row = (label: string) => items.find((item) => item.label === label);
    for (const label of ["listed", "typed", "typed-prod"]) expect(row(label)).toMatchObject({ icon: ICONS.host.icon, detail: "SSH host" });
    expect(row("typed")!.tint).toBe(ICONS.host.tint);
    expect(row("typed-prod")!.tint).toBe(CAUTION);
  });

  test("sudo, env and time complete the command after them, ranked by its history", async () => {
    const history = historyOf([
      ["sudo tool run", "/here"],
      ["env FOO=1 tool run", "/here"],
      ["time tool run", "/here"],
    ]);
    for (const wrapper of ["sudo", "env FOO=1", "time"]) expect((await labels(`${wrapper} tool `, "/here", history))[0]).toBe("run");
  });

  test("history raises a subcommand through its alias", async () => {
    const history = historyOf([
      ["tool co main", "/here"],
      ["tool co main", "/here"],
    ]);
    expect((await labels("tool ", "/here", history))[0]).toBe("checkout");
  });

  test("command words without a spec are not kept in memory", async () => {
    const before = specCacheSize();
    await Promise.all(Array.from({ length: 10_000 }, (_, i) => loadSpec(`nosuch${i}`)));
    await Promise.all(Array.from({ length: 1_000 }, (_, i) => loadSpec(`V${i}=x`)));
    expect(specCacheSize()).toBeLessThanOrEqual(before);
  });

  test("a spec name or versioned spec path with a . or .. segment loads nothing", async () => {
    const extras = temp(mkdtempSync(join(tmpdir(), "figxit-extras-")));
    mkdirSync(join(extras, "aws"));
    writeFileSync(join(extras, "aws/sha256"), "0".repeat(64));
    mkdirSync(join(extras, "outside"));
    writeFileSync(join(extras, "outside/marker.js"), 'export default { name: "marker" };\n');
    const saved = process.env.FIGXIT_EXTRAS_DIR;
    process.env.FIGXIT_EXTRAS_DIR = extras;
    try {
      expect(await loadSpec("aws/../../outside/marker")).toBeNull();
      expect(await loadSpec("aws/./../../outside/marker")).toBeNull();
    } finally {
      if (saved === undefined) delete process.env.FIGXIT_EXTRAS_DIR;
      else process.env.FIGXIT_EXTRAS_DIR = saved;
    }
    const specs = temp(mkdtempSync(join(tmpdir(), "figxit-versioned-")));
    mkdirSync(join(specs, "climb"));
    mkdirSync(join(specs, "other"));
    writeFileSync(join(specs, "climb/index.js"), 'export default async () => ({ versionedSpecPath: "climb/../other/1.0.0" });\n');
    writeFileSync(join(specs, "other/1.0.0.js"), 'export default { name: "other" };\n');
    expect(await loadVersioned("climb", specs, () => {})).toBeNull();
  });
});

describe("atuin history", () => {
  test("the database is found where atuin keeps it", () => {
    const home = temp(mkdtempSync(join(tmpdir(), "figxit-home-")));
    const make = (path: string, body = "") => {
      mkdirSync(join(home, path, ".."), { recursive: true });
      writeFileSync(join(home, path), body);
    };
    expect(atuinDb({}, home)).toBeNull();
    make(".local/share/atuin/history.db");
    expect(atuinDb({}, home)).toBe(join(home, ".local/share/atuin/history.db"));
    make(".atuin/data/history.db");
    expect(atuinDb({}, home)).toBe(join(home, ".atuin/data/history.db"));
    make("custom/history.db");
    make(".atuin/config.toml", '# db_path = "~/nope.db"\ndb_path = "~/custom/history.db"\n');
    expect(atuinDb({}, home)).toBe(join(home, "custom/history.db"));
    expect(atuinDb({ FIGXIT_ATUIN_DB: join(home, ".local/share/atuin/history.db") }, home)).toBe(
      join(home, ".local/share/atuin/history.db"),
    );
    expect(atuinDb({ FIGXIT_ATUIN_DB: join(home, "missing.db") }, home)).toBeNull();
  });
});

describe("tmux position", () => {
  const pad = (term: string) => (term.includes("ghostty") ? { x: 10, y: 2 } : { x: 0, y: 0 });

  test("adds the pane offset and keeps the cell size", () => {
    expect(parseTmux("0 1 7 20 200 52 17 37 on bottom xterm-ghostty\n", pad)).toEqual({
      cols: 200,
      rows: 52,
      col: 7,
      row: 21,
      padX: 10,
      padY: 2,
      cellPxW: 17,
      cellPxH: 37,
    });
  });

  test("a status line at the top moves the row down", () => {
    expect(parseTmux("0 0 3 4 80 24 0 0 on top xterm-256color", pad)!.row).toBe(5);
    expect(parseTmux("0 0 3 4 80 24 0 0 2 top xterm-256color", pad)!.row).toBe(6);
  });
});

describe("tmux pane kept between words", () => {
  const pad = () => ({ x: 0, y: 0 });
  const origin = parseOrigin("100 1 7 20 200 52 17 37 on top xterm-ghostty 100 50\n", pad)!;

  test("adds the cursor the shell reports in the pane", () => {
    const cursor = parseShell(["4", "9", "100", "50"], { x: 0, y: 0 })!;
    expect(placeInPane(origin, cursor)).toMatchObject({ cols: 200, rows: 52, col: 108, row: 5, cellPxW: 17, cellPxH: 37 });
  });

  test("a pane of another size needs a new origin", () => {
    const cursor = parseShell(["4", "9", "80", "50"], { x: 0, y: 0 })!;
    expect(placeInPane(origin, cursor)).toBeNull();
  });

  test("keeps the pid of the client tmux names, and none for a detached session", () => {
    expect(parseOrigin("100 1 7 20 200 52 17 37 on top xterm-ghostty 100 50 4321\n", pad)?.client).toBe(4321);
    expect(parseOrigin("0 0 8 0     on bottom  80 24 \n", pad)?.client).toBeUndefined();
  });
});

describe("herdr panes", () => {
  const defaults = { borders: "auto", outer: true, bottom: false };
  const reply = (panes: [string, number, number, number, number][], zoomed = false) =>
    JSON.stringify({
      result: {
        layout: {
          area: { x: 0, y: 0, width: 134, height: 49 },
          zoomed,
          panes: panes.map(([pane_id, x, y, width, height]) => ({ pane_id, rect: { x, y, width, height } })),
        },
      },
    });
  const cursor = parseShell(["5", "3", "133", "49", "32", "16"], { x: 0, y: 0 })!;
  const split = reply([
    ["w1:p1", 0, 0, 67, 25],
    ["w1:p3", 67, 0, 67, 25],
    ["w1:p2", 0, 25, 134, 24],
  ]);

  test("a lone pane has no border and sits at the start of the area", () => {
    expect(placeHerdr(cursor, reply([["w1:p1", 0, 0, 134, 49]]), "w1:p1", defaults)).toEqual({
      ...cursor,
      cols: 134,
      rows: 49,
      col: 2,
      row: 4,
      right: true,
    });
  });

  test("a pane in a split is moved past its rect and its border", () => {
    const right = placeHerdr(cursor, split, "w1:p3", defaults)!;
    expect([right.col, right.row]).toEqual([70, 5]);
    const below = placeHerdr(cursor, split, "w1:p2", defaults)!;
    expect([below.col, below.row]).toEqual([3, 30]);
  });

  test("without outer borders only the inner edges have a border", () => {
    const ui = { ...defaults, outer: false };
    const first = placeHerdr(cursor, split, "w1:p1", ui)!;
    expect([first.col, first.row]).toEqual([2, 4]);
    const below = placeHerdr(cursor, split, "w1:p2", ui)!;
    expect([below.col, below.row]).toEqual([2, 30]);
  });

  test("no borders when they are off, a border on a lone pane when always", () => {
    const off = placeHerdr(cursor, split, "w1:p3", { ...defaults, borders: "off" })!;
    expect([off.col, off.row]).toEqual([69, 4]);
    const always = placeHerdr(cursor, reply([["w1:p1", 0, 0, 134, 49]]), "w1:p1", { ...defaults, borders: "always" })!;
    expect([always.col, always.row]).toEqual([3, 5]);
  });

  test("a zoomed pane fills the area", () => {
    const zoomed = placeHerdr(cursor, reply([["w1:p1", 0, 0, 67, 25], ["w1:p2", 0, 25, 134, 24]], true), "w1:p2", defaults)!;
    expect([zoomed.col, zoomed.row]).toEqual([3, 5]);
  });

  test("a tab bar at the bottom adds a row under the area", () => {
    expect(placeHerdr(cursor, split, "w1:p1", { ...defaults, bottom: true })!.rows).toBe(50);
  });

  test("an unknown pane or a broken reply places nothing", () => {
    expect(placeHerdr(cursor, split, "w9:p9", defaults)).toBeNull();
    expect(placeHerdr(cursor, "not json", "w1:p1", defaults)).toBeNull();
    expect(placeHerdr(cursor, "{}", "w1:p1", defaults)).toBeNull();
  });

  test("reads the pane and tab bar settings from the herdr config", () => {
    const dir = project({ "config.toml": '[ui]\npane_borders = "Off"\npane_outer_borders = false\ntab_bar_position = "bottom"\n' });
    expect(herdrUi(join(dir, "config.toml"))).toEqual({ borders: "off", outer: false, bottom: true });
    expect(herdrUi(join(dir, "missing.toml"))).toEqual(defaults);
  });
});

describe("cursor report from the shell", () => {
  const pad = { x: 4, y: 2 };

  test("turns the 1-based cursor report into a 0-based cell and keeps the cell size as height then width", () => {
    expect(parseShell(["12", "8", "120", "30", "34", "16"], pad)).toEqual({
      cols: 120,
      rows: 30,
      col: 7,
      row: 11,
      cellPxW: 16,
      cellPxH: 34,
      padX: 4,
      padY: 2,
      pane: true,
    });
  });

  test("derives the cell size from the text area when the terminal reports no cell size", () => {
    const grid = parseShell(["1", "1", "100", "40", "", "", "1360", "1650"], pad)!;
    expect([grid.cellPxW, grid.cellPxH]).toEqual([16.5, 34]);
    expect(parseShell(["1", "1", "100", "40", "34", "16", "1400", "1700"], pad)!.cellPxW).toBe(16);
    const points = parseShell(["1", "1", "120", "35", "21.0", "8.5", "777", "987"], pad)!;
    expect([points.cellPxW, points.cellPxH]).toEqual([8.5, 21]);
  });

  test("sends no cell size when the terminal reports none", () => {
    const grid = parseShell(["3", "1", "80", "24", ""], pad)!;
    expect(grid.cellPxW).toBeUndefined();
    expect(grid.cellPxH).toBeUndefined();
    expect([grid.row, grid.col]).toEqual([2, 0]);
  });

  test("rejects an empty or broken report", () => {
    expect(parseShell([], pad)).toBeNull();
    expect(parseShell(["", "", "80", "24"], pad)).toBeNull();
    expect(parseShell(["5", "x", "80", "24"], pad)).toBeNull();
    expect(parseShell(["0", "3", "80", "24"], pad)).toBeNull();
  });
});

describe("user specs in ~/.config/figxit/specs", () => {
  async function withUserSpecs(run: (dir: string) => Promise<void>) {
    const dir = temp(mkdtempSync(join(tmpdir(), "figxit-user-specs-")));
    const saved = process.env.FIGXIT_USER_SPECS;
    process.env.FIGXIT_USER_SPECS = dir;
    try {
      await run(dir);
    } finally {
      process.env.FIGXIT_USER_SPECS = saved;
    }
  }
  const spec = (body: string) => `export default ${body};\n`;
  const subcommands = async (name: string) => ((await loadSpec(name))?.subcommands ?? []).map((s: any) => s.name);

  test("a file named after the command loads without an index and wins over a bundled spec", async () => {
    await withUserSpecs(async (dir) => {
      registerSpec("tool-a", { name: "tool-a", subcommands: [{ name: "bundled" }] });
      writeFileSync(join(dir, "tool-a.js"), spec('{ name: "tool-a", subcommands: [{ name: "mine" }] }'));
      writeFileSync(join(dir, "tool-b.js"), spec('{ name: "tool-b", subcommands: [{ name: "only" }] }'));
      expect(await subcommands("tool-a")).toEqual(["mine"]);
      expect(await subcommands("tool-b")).toEqual(["only"]);
      const result = await suggest("tool-b ", 7, project({}), historyOf([]), NOW);
      expect(result?.items.map((i) => i.label)).toEqual(["only"]);
    });
  });

  test("adding, editing and removing a file takes effect without a restart", async () => {
    await withUserSpecs(async (dir) => {
      const file = join(dir, "tool-c.js");
      registerSpec("tool-c", { name: "tool-c", subcommands: [{ name: "bundled" }] });
      expect(await subcommands("tool-c")).toEqual(["bundled"]);
      writeFileSync(file, spec('{ name: "tool-c", subcommands: [{ name: "first" }] }'));
      utimesSync(file, new Date(NOW), new Date(NOW));
      expect(await subcommands("tool-c")).toEqual(["first"]);
      writeFileSync(file, spec('{ name: "tool-c", subcommands: [{ name: "second" }] }'));
      utimesSync(file, new Date(NOW + DAY), new Date(NOW + DAY));
      expect(await subcommands("tool-c")).toEqual(["second"]);
      rmSync(file);
      expect(await subcommands("tool-c")).toEqual(["bundled"]);
    });
  });

  test("nested spec paths load, paths that climb out of the folder do not", async () => {
    await withUserSpecs(async (dir) => {
      mkdirSync(join(dir, "tool-d"));
      writeFileSync(join(dir, "tool-d/plugin.js"), spec('{ name: "plugin", subcommands: [{ name: "nested" }] }'));
      writeFileSync(join(dir, "escape.js"), spec('{ name: "escape" }'));
      expect(await subcommands("tool-d/plugin")).toEqual(["nested"]);
      expect(await loadSpec("tool-d/../escape")).toBeNull();
    });
  });

  test("a broken or world-writable file falls back to the bundled spec", async () => {
    await withUserSpecs(async (dir) => {
      registerSpec("tool-e", { name: "tool-e", subcommands: [{ name: "bundled" }] });
      registerSpec("tool-f", { name: "tool-f", subcommands: [{ name: "bundled" }] });
      writeFileSync(join(dir, "tool-e.js"), "export default {{ not javascript");
      writeFileSync(join(dir, "tool-f.js"), spec('{ name: "tool-f", subcommands: [{ name: "planted" }] }'));
      chmodSync(join(dir, "tool-f.js"), 0o666);
      expect(await subcommands("tool-e")).toEqual(["bundled"]);
      expect(await subcommands("tool-f")).toEqual(["bundled"]);
    });
  });

  test("a spec in a folder others can write falls back to the bundled spec", async () => {
    await withUserSpecs(async (dir) => {
      mkdirSync(join(dir, "tool-h"), { mode: 0o755 });
      registerSpec("tool-h/plugin", { name: "plugin", subcommands: [{ name: "bundled" }] });
      writeFileSync(join(dir, "tool-h/plugin.js"), spec('{ name: "plugin", subcommands: [{ name: "planted" }] }'), { mode: 0o644 });
      expect(await subcommands("tool-h/plugin")).toEqual(["planted"]);
      chmodSync(join(dir, "tool-h"), 0o777);
      expect(await subcommands("tool-h/plugin")).toEqual(["bundled"]);
    });
  });

  test.skipIf(process.platform !== "darwin")("a spec in a folder whose ACL lets others write falls back to the bundled spec", async () => {
    await withUserSpecs(async (dir) => {
      mkdirSync(join(dir, "tool-i"), { mode: 0o755 });
      registerSpec("tool-i/plugin", { name: "plugin", subcommands: [{ name: "bundled" }] });
      writeFileSync(join(dir, "tool-i/plugin.js"), spec('{ name: "plugin", subcommands: [{ name: "planted" }] }'), { mode: 0o644 });
      expect(await subcommands("tool-i/plugin")).toEqual(["planted"]);
      Bun.spawnSync(["/bin/chmod", "+a", "everyone allow add_file,delete_child", join(dir, "tool-i")]);
      expect(await subcommands("tool-i/plugin")).toEqual(["bundled"]);
    });
  });

  test.skipIf(process.platform !== "darwin")("a skipped spec's reason names an ACL that lets others write, and an ACL for the owner is fine", () => {
    const home = mkdtempSync(join(tmpdir(), "figxit-acl-"));
    const folder = join(home, ".config/figxit/specs/tool");
    mkdirSync(folder, { recursive: true, mode: 0o755 });
    const file = join(folder, "plugin.js");
    writeFileSync(file, "", { mode: 0o644 });
    const acl = (path: string, ...entries: string[]) => {
      Bun.spawnSync(["/bin/chmod", "-N", path]);
      for (const entry of entries) Bun.spawnSync(["/bin/chmod", "+a", entry, path]);
    };
    try {
      acl(folder, "everyone allow add_file,delete_child");
      expect(fileProblem(file, home)).toBe(`${realpathSync(folder)} has an ACL that can let others write to it`);
      acl(folder);
      for (const entry of ["group:staff allow append", "everyone allow write", "everyone allow writesecurity"]) {
        acl(file, entry);
        expect({ entry, problem: fileProblem(file, home) }).toEqual({ entry, problem: `${realpathSync(file)} has an ACL that can let others write to it` });
      }
      acl(file, `user:${userInfo().username} allow write,append`, "everyone deny write", "everyone allow read");
      expect(fileProblem(file, home)).toBeNull();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a skipped spec's reason names what others can write", () => {
    const home = mkdtempSync(join(tmpdir(), "figxit-why-"));
    const folder = join(home, ".config/figxit/specs/tool");
    mkdirSync(folder, { recursive: true, mode: 0o755 });
    const file = join(folder, "plugin.js");
    writeFileSync(file, "", { mode: 0o644 });
    try {
      expect(fileProblem(file, home)).toBeNull();
      chmodSync(folder, 0o777);
      expect(fileProblem(file, home)).toBe(`${realpathSync(folder)} is writable by everyone`);
      chmodSync(folder, 0o755);
      chmodSync(file, 0o666);
      expect(fileProblem(file, home)).toBe(`${realpathSync(file)} is writable by everyone`);
      chmodSync(file, 0o664);
      if (!ownGroup(statSync(file).gid)) expect(fileProblem(file, home)).toMatch(/ is writable by group \S+$/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("every folder between a spec and $HOME is checked", () => {
    const home = temp(mkdtempSync(join(tmpdir(), "figxit-home-")));
    const folders = [".config", ".config/figxit", ".config/figxit/specs", ".config/figxit/specs/tool"];
    for (const folder of folders) mkdirSync(join(home, folder), { mode: 0o755 });
    const file = join(home, ".config/figxit/specs/tool/plugin.js");
    writeFileSync(file, "");
    expect(trustedPath(file, home)).toBe(realpathSync(file));
    for (const folder of folders) {
      chmodSync(join(home, folder), 0o777);
      expect(trustedPath(file, home)).toBeNull();
      chmodSync(join(home, folder), 0o755);
    }
  });

  test("outside $HOME, the folders above the spec are checked up to the ones that lead to $HOME", () => {
    const base = temp(mkdtempSync(join(tmpdir(), "figxit-outside-")));
    const home = join(base, "home");
    const specs = join(base, "config/figxit/specs");
    mkdirSync(home);
    mkdirSync(specs, { recursive: true, mode: 0o755 });
    const file = join(specs, "tool.js");
    writeFileSync(file, "");
    expect(trustedPath(file, home)).toBe(realpathSync(file));
    chmodSync(join(base, "config"), 0o777);
    expect(trustedPath(file, home)).toBeNull();
  });

  test("the folders a symlinked spec really lives in are checked too", () => {
    const base = temp(mkdtempSync(join(tmpdir(), "figxit-links-")));
    const home = join(base, "home");
    const shared = join(base, "shared");
    mkdirSync(join(home, ".config"), { recursive: true, mode: 0o755 });
    mkdirSync(join(shared, "figxit/specs"), { recursive: true, mode: 0o755 });
    symlinkSync(join(shared, "figxit"), join(home, ".config/figxit"));
    const file = join(home, ".config/figxit/specs/tool.js");
    writeFileSync(file, "");
    expect(trustedPath(file, home)).toBe(realpathSync(file));
    chmodSync(shared, 0o777);
    expect(trustedPath(file, home)).toBeNull();
    chmodSync(shared, 0o755);
    const open = join(base, "open");
    mkdirSync(open);
    chmodSync(open, 0o777);
    writeFileSync(join(open, "linked.js"), "");
    symlinkSync(join(open, "linked.js"), join(home, ".config/figxit/specs/linked.js"));
    expect(trustedPath(join(home, ".config/figxit/specs/linked.js"), home)).toBeNull();
  });

  test("every link on the way to a spec is followed, and the folder each link sits in is checked", () => {
    const home = temp(mkdtempSync(join(tmpdir(), "figxit-hops-")));
    for (const folder of [".config/r", "x", "p/q/specs", "p/r"]) mkdirSync(join(home, folder), { recursive: true, mode: 0o755 });
    symlinkSync(join(home, "p/q"), join(home, "x/y"));
    symlinkSync(join(home, "x/y"), join(home, ".config/figxit"));
    const file = join(home, ".config/figxit/specs/tool.js");
    writeFileSync(file, "");
    expect(trustedPath(file, home)).toBe(realpathSync(file));
    chmodSync(join(home, "x"), 0o777);
    expect(trustedPath(file, home)).toBeNull();
    chmodSync(join(home, "x"), 0o755);
    for (const folder of [".config/r", "p/r"]) writeFileSync(join(home, folder, "up.js"), "");
    symlinkSync("../../r/up.js", join(home, "p/q/specs/up.js"));
    expect(trustedPath(join(home, ".config/figxit/specs/up.js"), home)).toBe(realpathSync(join(home, ".config/figxit/specs/up.js")));
    chmodSync(join(home, "p/r"), 0o777);
    expect(trustedPath(join(home, ".config/figxit/specs/up.js"), home)).toBeNull();
    symlinkSync("loop-b.js", join(home, "p/q/specs/loop-a.js"));
    symlinkSync("loop-a.js", join(home, "p/q/specs/loop-b.js"));
    expect(trustedPath(join(home, ".config/figxit/specs/loop-a.js"), home)).toBeNull();
  });

  test("a .. in a link target climbs from where the link before it leads, as the OS does", () => {
    const home = temp(mkdtempSync(join(tmpdir(), "figxit-dots-")));
    const specs = join(home, ".config/figxit/specs");
    mkdirSync(specs, { recursive: true, mode: 0o755 });
    mkdirSync(join(home, "open/deep"), { recursive: true, mode: 0o755 });
    writeFileSync(join(specs, "tool-real.js"), "");
    writeFileSync(join(home, "open/tool-real.js"), "");
    symlinkSync(join(home, "open/deep"), join(specs, "deep"));
    symlinkSync("deep/../tool-real.js", join(specs, "tool.js"));
    expect(trustedPath(join(specs, "tool.js"), home)).toBe(realpathSync(join(home, "open/tool-real.js")));
    chmodSync(join(home, "open"), 0o777);
    expect(trustedPath(join(specs, "tool.js"), home)).toBeNull();
  });

  test("a link the OS can't follow is not followed either", () => {
    const specs = temp(mkdtempSync(join(tmpdir(), "figxit-notdir-")));
    writeFileSync(join(specs, "plain.js"), "");
    symlinkSync("plain.js", join(specs, "linked.js"));
    symlinkSync("plain.js/", join(specs, "slash.js"));
    symlinkSync("plain.js/../plain.js", join(specs, "dots.js"));
    expect(trustedPath(join(specs, "linked.js"), specs)).toBe(realpathSync(join(specs, "plain.js")));
    expect(trustedPath(join(specs, "slash.js"), specs)).toBeNull();
    expect(trustedPath(join(specs, "dots.js"), specs)).toBeNull();
  });

  test.skipIf(!ownGroup(userInfo().gid))("a group-writable file in the user's own group loads", async () => {
    await withUserSpecs(async (dir) => {
      registerSpec("tool-g", { name: "tool-g", subcommands: [{ name: "bundled" }] });
      const file = join(dir, "tool-g.js");
      writeFileSync(file, spec('{ name: "tool-g", subcommands: [{ name: "planted" }] }'));
      chmodSync(file, 0o664);
      expect(await subcommands("tool-g")).toEqual(["planted"]);
    });
  });

  const setfacl = Bun.which("setfacl");
  test.skipIf(!setfacl || !ownGroup(userInfo().gid))("a file in the user's own group that an ACL lets someone else write is not trusted", () => {
    const dir = temp(mkdtempSync(join(tmpdir(), "figxit-acl-")));
    const other = `u:${userInfo().uid + 1}:rw`;
    const file = join(dir, "spec.js");
    writeFileSync(file, "");
    chmodSync(file, 0o664);
    expect(trusted(statSync(file), file)).toBe(true);
    expect(Bun.spawnSync([setfacl!, "-m", other, file]).exitCode).toBe(0);
    expect(trusted(statSync(file), file)).toBe(false);
    const folder = join(dir, "inherits");
    mkdirSync(folder, { mode: 0o755 });
    expect(Bun.spawnSync([setfacl!, "-d", "-m", other, folder]).exitCode).toBe(0);
    const inherited = join(folder, "spec.js");
    writeFileSync(inherited, "");
    expect(trusted(statSync(inherited), inherited)).toBe(false);
  });

  test.skipIf(!ownGroup(userInfo().gid))("a file in the user's own group whose ACL can't be read is not trusted", () => {
    const file = join(temp(mkdtempSync(join(tmpdir(), "figxit-gone-"))), "spec.js");
    writeFileSync(file, "");
    chmodSync(file, 0o664);
    const stat = statSync(file);
    expect(trusted(stat, file)).toBe(true);
    rmSync(file);
    expect(trusted(stat, file)).toBe(false);
  });

  test("a group-writable file is trusted only when the group is the user's own", () => {
    const me = { username: "me", gid: 1000 };
    const passwd = "root:x:0:0::/root:/bin/bash\nme:x:1000:1000::/home/me:/bin/bash\n";
    expect(privateGroup(1000, me, "root:x:0:\nme:x:1000:\n", passwd)).toBe(true);
    expect(privateGroup(1000, me, "me:x:1000:me\n", passwd)).toBe(true);
    expect(privateGroup(1000, me, "me:x:1000:guest\n", passwd)).toBe(false);
    expect(privateGroup(1000, me, "me:x:1000:\n", `${passwd}guest:x:1001:1000::/home/guest:/bin/sh\n`)).toBe(false);
    expect(privateGroup(1000, me, "me:x:1000:\nshared:x:1000:alice\n", passwd)).toBe(false);
    expect(privateGroup(1000, me, "me:x:1000:\nshared:x:01000:alice\n", passwd)).toBe(false);
    expect(privateGroup(1000, me, "me:x:1000:\n", `${passwd}guest:x:1001:01000::/home/guest:/bin/sh\n`)).toBe(false);
    expect(privateGroup(1000, me, "dev:x:1000:\n", passwd)).toBe(false);
    expect(privateGroup(1000, me, "", passwd)).toBe(false);
    expect(privateGroup(100, me, "users:x:100:\n", passwd)).toBe(false);
    expect(privateGroup(20, { username: "me", gid: 20 }, "staff:*:20:root\n", "")).toBe(false);
  });

  test("the group is checked again when /etc/group or /etc/passwd changes", () => {
    const dir = temp(mkdtempSync(join(tmpdir(), "figxit-accounts-")));
    const { username, uid, gid } = userInfo();
    const group = join(dir, "group");
    const passwd = join(dir, "passwd");
    writeFileSync(group, `${username}:x:${gid}:\n`);
    writeFileSync(passwd, `${username}:x:${uid}:${gid}::/home/${username}:/bin/sh\n`);
    utimesSync(group, new Date(NOW), new Date(NOW));
    expect(ownGroup(gid, group, passwd)).toBe(true);
    writeFileSync(group, `${username}:x:${gid}:guest\n`);
    utimesSync(group, new Date(NOW + DAY), new Date(NOW + DAY));
    expect(ownGroup(gid, group, passwd)).toBe(false);
    writeFileSync(group, `${username}:x:${gid}:\n`);
    utimesSync(group, new Date(NOW), new Date(NOW));
    expect(ownGroup(gid, group, passwd)).toBe(true);
    writeFileSync(passwd, `${username}:x:${uid}:${gid}::/home/${username}:/bin/sh\nguest:x:${uid + 1}:${gid}::/:/bin/sh\n`);
    expect(ownGroup(gid, group, passwd)).toBe(false);
  });

  test("a /etc/group replaced by one of the same size and mtime is read again", () => {
    const dir = temp(mkdtempSync(join(tmpdir(), "figxit-accounts-")));
    const { username, uid, gid } = userInfo();
    const group = join(dir, "group");
    const passwd = join(dir, "passwd");
    const next = join(dir, "group.next");
    writeFileSync(group, `${username}:x:${gid}:${username}\n`);
    writeFileSync(passwd, `${username}:x:${uid}:${gid}::/home/${username}:/bin/sh\n`);
    utimesSync(group, new Date(NOW), new Date(NOW));
    expect(ownGroup(gid, group, passwd)).toBe(true);
    writeFileSync(next, `${username}:x:${gid}:${"g".repeat(username.length)}\n`);
    utimesSync(next, new Date(NOW), new Date(NOW));
    renameSync(next, group);
    expect(ownGroup(gid, group, passwd)).toBe(false);
  });
});

describe("subcommand rows", () => {
  test("a subcommand's icon follows its verb, and a row with no description repeats nothing", async () => {
    registerSpec("vc", { name: "vc", subcommands: [{ name: "add" }, { name: "pull" }, { name: "log" }, { name: "commit" }, { name: "frob" }] });
    const items = (await suggest("vc ", 3, "/a", historyOf([]), NOW))!.items;
    expect(Object.fromEntries(items.map((item) => [item.label, item.icon]))).toEqual({
      add: "sf:plus.circle.fill",
      pull: "sf:arrow.down.circle.fill",
      log: "sf:info.circle.fill",
      commit: "sf:bookmark.fill",
      frob: "sf:terminal.fill",
    });
    expect(items.map((item) => item.detail)).toEqual(["", "", "", "", ""]);
  });
});

describe("one-letter options", () => {
  test("a typed option never lists or picks the same letter in the other case", async () => {
    registerSpec("casetool", {
      name: "casetool",
      options: [
        { name: "-C", args: { name: "path" } },
        { name: "-c", args: { name: "name=value" } },
        { name: ["-R", "--recursive"] },
      ],
    });
    for (const line of ["casetool -c", "casetool -C", "casetool -r"]) {
      const result = await suggest(line, line.length, "/a", historyOf([]), NOW);
      const items = result?.items ?? [];
      expect(items.filter((item) => item.pick && !item.run).map((item) => item.label)).toEqual([]);
      expect(items.map((item) => item.label)).not.toContain(line.endsWith("c") ? "-C" : "-c");
    }
    const all = await suggest("casetool -", 10, "/a", historyOf([]), NOW);
    expect(all?.items.map((item) => item.label).sort()).toEqual(["-C", "-R", "-c"]);
  });
});

describe("option values after =", () => {
  const labels = async (buffer: string) => (await suggest(buffer, buffer.length, "/a", historyOf([]), NOW))?.items.map((i) => i.label);

  test("--opt= completes the option's values and keeps --opt= in front", async () => {
    registerSpec("eqtool", {
      name: "eqtool",
      options: [
        { name: ["-c", "--color"], args: { name: "when", suggestions: ["auto", "always", "never"] } },
        { name: "--quiet" },
      ],
    });
    expect(await labels("eqtool --color=")).toEqual(["--color=always", "--color=auto", "--color=never"]);
    expect(await labels("eqtool --color=al")).toEqual(["--color=always"]);
    expect(await labels("eqtool -c=n")).toEqual(["-c=never"]);
    const item = (await suggest("eqtool --color=al", 17, "/a", historyOf([]), NOW))!;
    expect(item.items[0]!.insert).toBe("--color=always ");
    expect(item.remove).toBe("--color=al".length);
    expect(await labels("eqtool --color ")).toEqual(["always", "auto", "never"]);
    expect(await labels("eqtool --quiet=")).toBeUndefined();
  });

  test("bat --style= lists the style components, one comma-separated part at a time", async () => {
    registerSpec("bat", { name: "bat", options: [{ name: "--style", description: "Display a list of supported themes" }] });
    const styles = await labels("bat --style=");
    expect(styles).toContain("--style=numbers");
    expect(styles).toContain("--style=header-filesize");
    expect(styles).toHaveLength(12);
    expect(await labels("bat --style=gr")).toEqual(["--style=grid"]);
    const listed = await labels("bat --style=numbers,");
    expect(listed).toContain("--style=numbers,grid");
    expect(listed).not.toContain("--style=numbers,numbers");
    expect(await labels("bat --style ")).toContain("numbers");
  });
});

describe("a group of short flags", () => {
  registerSpec("pack", {
    name: "pack",
    options: [
      { name: ["-x", "--extract"] },
      { name: ["-z", "--gzip"] },
      { name: ["-v", "--verbose"] },
      { name: ["-f", "--file"], args: { name: "archive", template: "filepaths" } },
    ],
    args: { name: "member", isOptional: true, isVariadic: true, suggestions: ["all-members"] },
  });
  registerSpec("note", {
    name: "note",
    options: [
      { name: ["-a", "--all"] },
      { name: ["-m", "--message"], args: { name: "message", suggestions: ["fix typo"] } },
      { name: ["-v", "--verbose"] },
      { name: ["-u", "--untracked"], args: { name: "mode", isOptional: true, suggestions: ["no", "all"] } },
      { name: ["-n", "--no-verify"] },
      { name: ["-o", "--only"] },
      { name: "--" },
    ],
    args: { name: "pathspec", isOptional: true, isVariadic: true, template: "filepaths" },
  });
  registerSpec("scan", {
    name: "scan",
    options: [{ name: "-name", args: { name: "pattern", suggestions: ["notes"] } }, { name: "-n" }, { name: "-a" }, { name: "-m" }, { name: "-e" }],
    args: { name: "path", suggestions: ["here"] },
  });
  registerSpec("seek", {
    name: "seek",
    parserDirectives: { flagsArePosixNoncompliant: true },
    options: [
      { name: "-name", args: { name: "pattern", suggestions: ["notes"] } },
      { name: "-a" },
      { name: "-n", args: { name: "count", suggestions: ["5"] } },
    ],
    subcommands: [
      { name: "deep", options: [{ name: "-a" }, { name: "-n", args: { name: "count", suggestions: ["5"] } }], args: { name: "path", suggestions: ["here"] } },
      { name: "loose", parserDirectives: { flagsArePosixNoncompliant: false }, options: [{ name: "-a" }, { name: "-n", args: { name: "count", suggestions: ["5"] } }] },
    ],
    args: { name: "path", suggestions: ["here"] },
  });
  registerSpec("seal", {
    name: "seal",
    options: [
      { name: ["-a", "--armor"] },
      { name: ["-o", "--output"], args: { name: "file", template: "filepaths" } },
      { name: ["-r", "--recipient"], args: { name: "name", suggestions: ["alice"] } },
    ],
    subcommands: [{ name: ["-e", "--encrypt"] }, { name: ["-s", "--sign"] }],
  });
  registerSpec("nulgrp", {
    name: "nulgrp",
    options: [{ name: "-o", args: [null] }, { name: "-x", args: { name: "value", suggestions: ["xval"] } }],
    args: { name: "path", suggestions: ["here"] },
  } as any);

  const labels = async (buffer: string, cwd = "/a") => ((await suggest(buffer, buffer.length, cwd, historyOf([]), NOW))?.items ?? []).map((i) => i.label);

  test("a flag that takes no value, in a group, leaves the value to the next flag: nulgrp -ox lists the values of -x", async () => {
    expect(await labels("nulgrp -ox ")).toEqual(["xval"]);
    expect(await labels("nulgrp -o ")).toEqual(["here"]);
  });

  test("the last flag of the group takes the next word: pack -xzf lists files, then the members", async () => {
    const cwd = project({ "a.tgz": "" });
    expect(await labels("pack -xzf ", cwd)).toEqual(["a.tgz"]);
    expect(await labels("pack -vxzf ", cwd)).toEqual(["a.tgz"]);
    expect(await labels("pack -xzf a.tgz ", cwd)).toEqual(["all-members"]);
  });

  test("note -am lists the message values and no files", async () => {
    const cwd = project({ "a.txt": "" });
    expect(await labels("note -am ", cwd)).toEqual(["fix typo"]);
    expect(await labels("note -vam ", cwd)).toEqual(["fix typo"]);
  });

  test("every flag of the group and its long name count as used", async () => {
    expect((await labels("pack -xz -")).sort()).toEqual(["-f", "-v"]);
    expect((await labels("pack -xz --")).sort()).toEqual(["--file", "--verbose"]);
  });

  test("a flag that takes a value takes the rest of the word: pack -fa.tgz and note -uno leave nothing pending", async () => {
    const cwd = project({ "a.tgz": "" });
    expect(await labels("pack -fa.tgz ", cwd)).toEqual(["all-members"]);
    expect(await labels("pack -xfa.tgz ", cwd)).toEqual(["all-members"]);
    expect((await labels("pack -xfa.tgz -")).sort()).toEqual(["-v", "-z"]);
    expect((await labels("note -uno -")).sort()).toEqual(["--", "-a", "-m", "-n", "-o", "-v"]);
  });

  test("a group with a letter that names no option stays one unknown word", async () => {
    const cwd = project({ "a.txt": "" });
    expect(await labels("note -aq ", cwd)).toEqual(["a.txt"]);
    expect(await labels("note -aq -")).toContain("-a");
    expect(await labels("note -a- -")).toContain("-m");
  });

  test("a group of more than 64 flags stays one unknown word, but the value after the flags may be longer", async () => {
    const cwd = project({ "a.tgz": "" });
    expect(await labels(`pack -${"x".repeat(63)}f `, cwd)).toEqual(["a.tgz"]);
    expect(await labels(`pack -${"x".repeat(64)}f `, cwd)).toEqual(["all-members"]);
    expect((await labels(`pack -xf${"a".repeat(200)} -`)).sort()).toEqual(["-v", "-z"]);
  });

  test("a word of a million flag letters stays one word and costs about as much as a million letters that name no option", async () => {
    const plain = `pack -${"q".repeat(1_000_000)} `;
    const flags = `pack -${"x".repeat(1_000_000)} `;
    let start = performance.now();
    expect(await labels(plain)).toEqual(["all-members"]);
    const plainMs = performance.now() - start;
    start = performance.now();
    expect(await labels(flags)).toEqual(["all-members"]);
    expect(performance.now() - start).toBeLessThan(plainMs * 2 + 250);
  }, 20000);

  test("a single-dash option with a longer name wins over the flags it spells: scan -name", async () => {
    expect(await labels("scan -name ")).toEqual(["notes"]);
    expect((await labels("scan -name x -")).sort()).toEqual(["-a", "-e", "-m", "-n"]);
  });

  test("a spec that turns off flag grouping keeps -abc whole, also in subcommands with no settings of their own", async () => {
    expect(await labels("seek -name ")).toEqual(["notes"]);
    expect(await labels("seek -an ")).toEqual(["deep", "here", "loose"]);
    expect(await labels("seek deep -an ")).toEqual(["here"]);
    expect(await labels("seek deep -an -")).toContain("-a");
    expect(await labels("seek loose -an ")).toEqual(["5"]);
  });

  test("after a subcommand named like an option, such as seal -e, the group reads the command's own options", async () => {
    const cwd = project({ "a.txt": "" });
    expect(await labels("seal -e -o ", cwd)).toEqual(["a.txt"]);
    expect(await labels("seal -e -ao ", cwd)).toEqual(["a.txt"]);
    expect(await labels("seal --encrypt -ar ")).toEqual(["alice"]);
    expect(await labels("seal -s -ao a.txt -")).toEqual(["-r"]);
  });
});

describe("Omarchy", () => {
  const omarchy = (() => {
    const bin = project({
      omarchy: [
        "#!/bin/bash",
        'GROUP_DESCRIPTIONS[theme]="Theme management"',
        'GROUP_DESCRIPTIONS[bar]="Bar layout"',
        "cat <<'EOF'",
        "Omarchy command center",
        "",
        "Common commands:",
        "  omarchy theme list          List available themes",
        "",
        "Discovery:",
        "  omarchy commands            List all commands",
        "EOF",
        "cat <<'EOF'",
        "  omarchy commands [--all] [--json]",
        "",
        "Options:",
        "  --all       Include hidden commands",
        "EOF",
      ].join("\n"),
      "omarchy-theme-set": "#!/bin/bash\n\n# omarchy:summary=Apply an Omarchy theme.\n# omarchy:args=<theme-name>\n",
      "omarchy-theme-list": "#!/bin/bash\n\n# omarchy:summary=List available themes\n# omarchy:args=[--folders]\nprintf 'nord\\ntokyo-night\\n'\n",
      "omarchy-theme-remove": "#!/bin/bash\n# omarchy:summary=Remove a theme\n# omarchy:args=[theme-name]\n",
      "omarchy-theme-color": "#!/bin/bash\n# omarchy:summary=Print a color\n# omarchy:hidden=true\n# omarchy:args=(--all | --raw)\n",
      "omarchy-font-set": "#!/bin/bash\n# omarchy:summary=Set the font\n# omarchy:args=<font-name>\n",
      "omarchy-font-list": "#!/bin/bash\n# omarchy:summary=List fonts\nprintf 'JetBrainsMono Nerd Font\\n'\n",
      "omarchy-system": "#!/bin/bash\n# omarchy:summary=System controls\n# omarchy:args=<logout|reboot>\n# omarchy:aliases=omarchy logout | omarchy reboot\n",
      "omarchy-capture-screenshot": "#!/bin/bash\n# omarchy:summary=Take a screenshot\n# omarchy:args=[smart|region] [copy|save]\n# omarchy:aliases=omarchy screenshot\n",
      "omarchy-menu-share": "#!/bin/bash\n# omarchy:summary=Share files\n# omarchy:group=share\n# omarchy:name=\n# omarchy:args=<clipboard|file> [path...]\n",
      "omarchy-snapshot": "#!/bin/bash\n# omarchy:summary=Manage snapshots\n# omarchy:args=<create|boot NUMBER|restore [NUMBER|backup|--cancel]>\n",
      "omarchy-osd": "#!/bin/bash\n# omarchy:summary=Show the display\n# omarchy:args=[-i|--icon <icon>] [--size=<small|large>] [--print|--quiet]\n",
      "omarchy-bar": [
        "#!/bin/bash",
        "# omarchy:summary=Configure the bar",
        "# omarchy:subcommand=reset \u2014 Return to the built-in bar",
        "# omarchy:subcommand=on|off [--json] \u2014 Show or hide the bar",
        "# omarchy:subcommand=put <id> [placement] \u2014 Put a widget on the bar",
        "cat <<USAGE",
        "Usage: omarchy bar <command> [args...]",
        "",
        "Placement:",
        "  --section <section>                  Target section: left, center or right",
        "USAGE",
      ].join("\n"),
      "omarchy-native-bridge": "#!/usr/bin/python3\n\"\"\"Bridge.\"\"\"\n",
    });
    for (const name of readdirSync(bin)) chmodSync(join(bin, name), 0o755);
    return bin;
  })();
  const vars = { PATH: `${omarchy}:/usr/bin:/bin` };
  const list = (line: string) => shellEnv.run({ vars, id: omarchy }, () => suggest(line, line.length, "/", new History(), NOW));
  const labels = async (line: string) => (await list(line))?.items.map((item) => item.label) ?? [];
  const row = async (line: string, label: string) => (await list(line))?.items.find((item) => item.label === label);

  test("omarchy lists the groups and aliases of the installed Omarchy, common ones first", async () => {
    expect(await labels("omarchy ")).toEqual(["theme", "bar", "capture", "commands", "font", "logout", "menu", "native", "osd", "reboot", "screenshot", "share", "snapshot", "system"]);
    expect((await row("omarchy ", "theme"))?.detail).toBe("Theme management");
  });

  test("a group lists its commands with Omarchy's descriptions, without the hidden ones", async () => {
    expect(await labels("omarchy theme ")).toEqual(["list", "remove", "set"]);
    expect((await row("omarchy theme ", "set"))?.detail).toBe("Apply an Omarchy theme");
    expect((await row("omarchy native ", "bridge"))?.detail).toBe("");
  });

  test("a hidden command typed in full still completes its options", async () => {
    expect(await labels("omarchy theme color --")).toEqual(["--all", "--help", "--raw"]);
  });

  test("theme and font names come from what is installed, with spaces escaped", async () => {
    expect(await labels("omarchy theme set ")).toEqual(["nord", "tokyo-night"]);
    expect((await row("omarchy font set ", "JetBrainsMono Nerd Font"))?.insert).toBe("JetBrainsMono\\ Nerd\\ Font ");
  });

  test("fixed values show in the place they belong", async () => {
    expect(await labels("omarchy screenshot ")).toEqual(["region", "smart"]);
    expect((await row("omarchy screenshot ", "region"))?.detail).toBe("");
    expect(await labels("omarchy capture screenshot smart ")).toEqual(["copy", "save"]);
    expect(await labels("omarchy snapshot ")).toEqual(["boot", "create", "restore"]);
    expect(await labels("omarchy snapshot restore ")).toEqual(["backup"]);
    expect(await labels("omarchy snapshot restore --c")).toEqual(["--cancel"]);
  });

  test("options show once with their short name, and different options stay apart", async () => {
    expect(await labels("omarchy osd -")).toEqual(["--help", "--icon", "--print", "--quiet", "--size"]);
    expect(await labels("omarchy osd -i x -")).toEqual(["--help", "--print", "--quiet", "--size"]);
    expect(await labels("omarchy osd --size=")).toEqual(["--size=large", "--size=small"]);
  });

  test("a command's own subcommands and the options in its usage text show", async () => {
    expect(await labels("omarchy bar ")).toEqual(["off", "on", "put", "reset"]);
    expect(await labels("omarchy bar off --j")).toEqual(["--json"]);
    expect((await row("omarchy bar put clock --", "--section"))?.detail).toBe("Target section");
    expect((await row("omarchy commands --", "--all"))?.detail).toBe("Include hidden commands");
  });

  test("Enter doesn't run a destructive command from the list", async () => {
    expect((await row("omarchy theme ", "remove"))?.hold).toBe(true);
    expect((await row("omarchy ", "reboot"))?.hold).toBe(true);
    expect((await row("omarchy system ", "reboot"))?.hold).toBe(true);
    expect((await row("omarchy theme ", "list"))?.hold).toBeUndefined();
  });

  test("omarchy- lists the installed programs, and each completes its own arguments", async () => {
    expect(await labels("omarchy-t")).toEqual(["omarchy-theme-set", "omarchy-theme-list", "omarchy-theme-remove"]);
    expect(await labels("omarchy-theme-set ")).toEqual(["nord", "tokyo-night"]);
  });

  test("a command added by an Omarchy update shows without a restart", async () => {
    await labels("omarchy theme ");
    writeFileSync(join(omarchy, "omarchy-theme-next"), "#!/bin/bash\n# omarchy:summary=Go to the next theme\n");
    chmodSync(join(omarchy, "omarchy-theme-next"), 0o755);
    utimesSync(omarchy, new Date(NOW), new Date(NOW));
    expect(await labels("omarchy theme ")).toContain("next");
  });

  test("nothing shows where Omarchy isn't installed", async () => {
    expect(await shellEnv.run({ vars: { PATH: "/usr/bin:/bin" }, id: "none" }, () => suggest("omarchy ", 8, "/", new History(), NOW))).toBeNull();
  });
});

test("a tool keeps its own color, and the rows under it are gray, since red marks production", async () => {
  const gray = ICONS.command.tint;
  expect(brandIcon("git")!.tint).toBe("F03C2E");
  expect([ICONS.branch, ICONS.remote, ICONS.current].map((icon) => icon.tint)).toEqual([gray, gray, gray]);
  const used = historyOf([["rails frobnicate", "/p"]]);
  expect((await suggest("rails frob", 10, "/p", used, NOW))?.items[0]).toMatchObject({ label: "frobnicate", icon: "brand:rubyonrails", tint: gray });
});

test("figxit config set ui offers only its two values, not one from history that no longer exists", async () => {
  const used = historyOf([["figxit config set ui popup", "/p"], ["figxit config set history-ignore vault", "/p"]]);
  const labels = async (line: string) => ((await suggest(line, line.length, "/p", used, NOW))?.items ?? []).map((item) => item.label);
  expect((await labels("figxit config set ui ")).sort()).toEqual(["ide", "inline"]);
  expect(await labels("figxit config set history-ignore ")).toEqual(["vault"]);
});

test("a git alias shows the icon of the command it stands for", () => {
  const icon = (description: string) => toCandidate({ name: "co", description }, ICONS.file, "alias")?.icon;
  expect(icon("Alias for 'checkout -b'")).toBe("sf:arrow.triangle.branch");
  expect(icon("Alias for '!deploy.sh'")).toBe(ICONS.file.icon);
});
