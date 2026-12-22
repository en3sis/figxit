import { findOption, nodes, type Spec } from "./specs";

interface Password {
  option: string;
  values?: string;
}

const SECRET =
  /(key|token|secret|passwd|password|pass|pwd|pw|auth|bearer|credential)s?(?![a-z])[\w.-]*[=:]|:\/\/[^\/@\s]+:[^@\s]+@|^-u[^\s:]+:.|^(gh[pousr]_|github_pat_|sk-|xox[abprs]-|AKIA|eyJ)|^[A-Za-z0-9+_=-]{32,}$/i;
const SECRET_FLAG = /^(-[pua]|--?(password|passwd|passphrase|pass|token|secret|key|apikey|api-key|auth|bearer|user))$/i;
const SECRET_ARG = /pass|secret|token/i;
const PASSWORDS: Record<string, Password> = {
  "7z": { option: "-p" },
  mariadb: { option: "-p", values: "DPSehu" },
  "mariadb-admin": { option: "-p", values: "PSchiuw" },
  "mariadb-dump": { option: "-p", values: "DPSThjruw" },
  mysqladmin: { option: "-p", values: "PSchiuw" },
  mysqldump: { option: "-p", values: "DPSThjruw" },
  sshpass: { option: "-p", values: "Pdf" },
  zip: { option: "-P" },
};

function passwordOf(command: string | undefined): Password | undefined {
  return command !== undefined && Object.hasOwn(PASSWORDS, command) ? PASSWORDS[command] : undefined;
}

function takesSecret(path: Spec[], command: string | undefined, option: string): boolean {
  if (passwordOf(command)?.option === option) return true;
  return nodes(findOption(path, option)?.args).some((arg) => SECRET_ARG.test(arg.name ?? ""));
}

function takesValue(path: Spec[], command: string | undefined, letter: string): boolean {
  const option = findOption(path, `-${letter}`);
  if (option) return nodes(option.args).length > 0;
  const values = passwordOf(command)?.values;
  return values === undefined || values.includes(letter);
}

export function secretCheck(previous: string | undefined, path: Spec[], command: string | undefined): (token: string) => boolean {
  const letters = new Map<string, "secret" | "value" | "flag">();
  const letterOf = (letter: string) => {
    let kind = letters.get(letter);
    if (kind === undefined) {
      kind = takesSecret(path, command, `-${letter}`) ? "secret" : takesValue(path, command, letter) ? "value" : "flag";
      letters.set(letter, kind);
    }
    return kind;
  };
  const secretEnd = (word: string) => {
    if (!/^-[^-]/.test(word)) return -1;
    for (let i = 1; i < word.length; i++) {
      const kind = letterOf(word[i]!);
      if (kind === "secret") return i + 1;
      if (kind === "value") return -1;
    }
    return -1;
  };
  let afterSecret: boolean | undefined;
  return (token) => {
    if (SECRET.test(token)) return true;
    afterSecret ??=
      previous !== undefined && (SECRET_FLAG.test(previous) || takesSecret(path, command, previous) || secretEnd(previous) === previous.length);
    if (afterSecret) return true;
    const end = secretEnd(token);
    return end > 0 && end < token.length;
  };
}

export function secretLike(token: string, previous?: string, path: Spec[] = [], command?: string): boolean {
  return secretCheck(previous, path, command)(token);
}
