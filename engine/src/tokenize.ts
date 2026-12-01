export interface Scan {
  segments: string[][];
  prefix: string;
  tokenStart: number;
  quoted: boolean;
  comment: boolean;
}

const SEPARATORS = new Set([";", "|", "&", "(", ")", "\n"]);
const REDIRECT = /^(\d*(<<-|<<<|<<|<>|<&|<|>>?&?[|!]?)|&>>?[|!]?)/;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;
export const WRAPPERS = new Set(["sudo", "command", "noglob", "nocorrect", "time", "env", "nohup", "nice", "exec", "do", "then", "else", "elif", "if", "while", "until", "!", "{"]);
// Options of the macOS and Linux versions. Only Linux has sudo -N, -r and -t (with their long forms)
// and the long options of GNU env.
const WRAPPER_OPTIONS = new Map([
  ["sudo", "ABbC:D:Eg:Hh:iklNnPp:R:r:SsT:t:U:u: askpass background bell chdir: chroot: close-from: command-timeout: group: host: list login no-update non-interactive other-user: preserve-env preserve-groups prompt: reset-timestamp role: set-home shell stdin type: user:"],
  ["time", "p"],
  ["command", "p"],
  ["env", "0C:iP:u:v chdir: debug ignore-environment null unset:"],
  ["nohup", ""],
  ["nice", "n:"],
  ["exec", "a:cl"],
]);
const KEYWORDS = new Set(["do", "then", "else", "elif", "if", "while", "until", "!", "{"]);
export const RESERVED = new Set(["done", "fi", "esac", "for", "in", "case", "select", "function", "}", "[[", "]]"]);

export function scan(text: string): Scan {
  const segments: string[][] = [[]];
  let current = "";
  let start = text.length;
  let inToken = false;
  let quote = "";
  let target = false;
  let comment = false;
  const frames: { at: number; words: string[]; word: string; start: number; target: boolean; paren: boolean; arith: boolean; groups: number }[] = [];

  const open = (index: number) => {
    if (!inToken) {
      inToken = true;
      start = index;
    }
  };
  const close = (end: number) => {
    if (inToken && !frames[frames.length - 1]?.arith) {
      const words = segments[segments.length - 1]!;
      const raw = text.slice(start, end);
      const redirect = REDIRECT.exec(raw)?.[0];
      if (target) {
        words.pop();
        target = false;
      } else if (redirect === raw) {
        words.push(current);
        target = true;
      } else if (redirect === undefined || raw[redirect.length] === "(") {
        words.push(current);
      }
    }
    current = "";
    inToken = false;
  };
  const enter = (at: number, paren: boolean, arith = false) => {
    frames.push({ at, words: segments[segments.length - 1]!, word: current, start: inToken ? start : at, target, paren, arith, groups: 0 });
    current = "";
    inToken = false;
    target = false;
    segments.push([]);
  };
  const leave = (end: number) => {
    close(end);
    const frame = frames.pop()!;
    if (frame.arith) segments.pop();
    segments.splice(segments.indexOf(frame.words), 1);
    segments.push(frame.words);
    target = frame.target;
    if (text[frame.at] === "(" && text[frame.at - 1] !== "=") return;
    current = frame.word + text.slice(frame.at, end + 1);
    start = frame.start;
    inToken = true;
  };

  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === quote) quote = "";
      else if (c === "\\" && quote === '"' && i + 1 < text.length) current += text[++i];
      else current += c;
      continue;
    }
    if (c === "\\" && i + 1 < text.length) {
      open(i);
      current += text[++i];
      continue;
    }
    if (c === "'" || c === '"') {
      open(i);
      quote = c;
      continue;
    }
    if (c === " " || c === "\t") {
      close(i);
      continue;
    }
    const frame = frames[frames.length - 1];
    if (c === "#" && !inToken && text[i - 1] !== "(" && text[i - 1] !== ")" && !frame?.arith) {
      const end = text.indexOf("\n", i);
      if (end < 0) {
        comment = true;
        break;
      }
      i = end - 1;
      continue;
    }
    if (c === "`") {
      if (frame && !frame.paren) leave(i);
      else enter(i, false);
      continue;
    }
    if ((c === "$" || ((c === "<" || c === ">" || (c === "=" && !inToken)) && !frame?.arith)) && text[i + 1] === "(") {
      enter(i, true, c === "$" && text[i + 2] === "(");
      i++;
      continue;
    }
    if (c === "(" && inToken && ASSIGNMENT.exec(text.slice(start, i))?.[0].length === i - start) {
      enter(i, true, true);
      continue;
    }
    if (c === "(" && text[i + 1] === "(" && segments[segments.length - 1]!.every((word) => KEYWORDS.has(word) || word === "for")) {
      enter(i, true, true);
      continue;
    }
    if (c === ")" && frame?.paren) {
      if (frame.groups === 0) {
        leave(i);
        continue;
      }
      frame.groups--;
    }
    if (c === "(" && frame?.paren) frame.groups++;
    const joined = (c === "&" && (text[i - 1] === ">" || text[i - 1] === "<" || text[i + 1] === ">")) || (c === "|" && (text[i - 1] === ">" || text.slice(i - 2, i) === ">&"));
    if (SEPARATORS.has(c) && !joined) {
      close(i);
      target = false;
      if (segments[segments.length - 1]!.length > 0) segments.push([]);
      continue;
    }
    open(i);
    current += c;
  }

  return {
    segments,
    prefix: inToken ? current : "",
    tokenStart: inToken ? start : text.length,
    quoted: quote !== "" || frames[frames.length - 1]?.arith === true,
    comment,
  };
}

export function commandWords(words: string[]): string[] {
  let index = 0;
  while (index < words.length && (ASSIGNMENT.test(words[index]!) || WRAPPERS.has(words[index]!))) {
    const wrapper = index;
    const options = WRAPPER_OPTIONS.get(words[index++]!);
    if (options === undefined) continue;
    index = skipOptions(words, index, options);
    if (index === words.length || words[index]!.startsWith("-")) return words.slice(wrapper);
  }
  return index === 0 ? words : words.slice(index);
}

function skipOptions(words: string[], index: number, options: string): number {
  const [short = "", ...long] = options.split(" ");
  while (words[index]?.startsWith("-")) {
    const word = words[index]!;
    if (word === "--") return index + 1;
    let next = index + 1;
    if (word.startsWith("--")) {
      const name = word.slice(2).split("=")[0]!;
      const value = long.includes(`${name}:`);
      if (!value && !long.includes(name)) return index;
      if (value && !word.includes("=")) next++;
    } else {
      for (let i = 1; i < word.length; i++) {
        const at = short.indexOf(word[i]!);
        if (at < 0 || word[i] === ":") return index;
        if (short[at + 1] === ":") {
          if (i === word.length - 1) next++;
          break;
        }
      }
    }
    if (word.length === 1 || next > words.length) return index;
    index = next;
  }
  return index;
}

export function historySegments(command: string): string[][] {
  const result = scan(command);
  if (result.quoted) return [];
  const segments = result.segments.map((words) => words.slice());
  if (result.prefix !== "") segments[segments.length - 1]!.push(result.prefix);
  return segments.map(commandWords).filter((words) => words.length > 0);
}

export function keyword(word: string): boolean {
  return KEYWORDS.has(word) || RESERVED.has(word);
}
