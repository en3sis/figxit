const TOKEN =
  /(^|[^\w-])(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|glpat-[\w-]{20,}|sk-[\w-]{20,}|xox[abprs]-[\w-]{10,}|AKIA[0-9A-Z]{16}|npm_[A-Za-z0-9]{30,}|eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]+)/;
const NAME = "[A-Za-z_]*(?:KEY|TOKEN|SECRET|PASS|PASSWD|PASSWORD|AUTH|CREDENTIAL)[A-Za-z0-9_]*";
const ASSIGNED = new RegExp(`(^|[\\s;&|(])${NAME}=\\S`, "i");
const FISH_SET = new RegExp(`(^|[\\s;&|(])set\\s+(-\\w+\\s+)*${NAME}\\s+\\S`, "i");
const FLAG = /(^|\s)--?(password|passwd|pass|passphrase|token|secret|api-?key|apikey|access-key|secret-key|auth-token|client-secret)(=|\s+)\S/i;
const ATTACHED = /(^|[\s;&|(])(mysql|mariadb|mysqldump|mysqladmin|mariadb-dump|mariadb-admin)\s([^;&|]*\s)?-p\S/;
const SSHPASS = /(^|[\s;&|(])sshpass\s+(-\w+\s+)*-p\s*\S/;
const USER = /\s(-u|--user)(\s+|=)?['"]?[^\s:'"]+:[^\s'"]+/;
const HEADER = /\b(authorization|x-api-key|x-auth-token|private-token)\s*:\s*\S/i;
const URL_USER = /:\/\/[^\/@\s:]+:[^@\s\/]+@/;

const RULES = [TOKEN, ASSIGNED, FISH_SET, FLAG, ATTACHED, SSHPASS, USER, HEADER, URL_USER];

export function secret(line: string): boolean {
  return RULES.some((rule) => rule.test(line));
}

export function matcher(pattern: string): (line: string) => boolean {
  const text = pattern.trim();
  if (/^".+"$/s.test(text)) return (line) => line === text.slice(1, -1);
  const program = /^([^*]*\S)\s+\*$/.exec(text)?.[1];
  if (program) return (line) => line === program || line.startsWith(`${program} `);
  if (!text.includes("*")) return (line) => line.includes(text);
  const body = text.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*");
  const rule = new RegExp(`^${body}$`, "s");
  return (line) => rule.test(line);
}

export function literal(command: string): string | null {
  return /[,#\n]/.test(command) ? null : `"${command}"`;
}

export function ignoreList(value: string): ((line: string) => boolean)[] {
  return value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map(matcher);
}

const MAX_LINE = 4096;

export function storable(line: string, ignored: ((line: string) => boolean)[] = []): boolean {
  if (line === "" || line.startsWith(" ") || line.trim() === "") return false;
  if (Buffer.byteLength(line) > MAX_LINE) return false;
  if (secret(line)) return false;
  return !ignored.some((test) => test(line));
}
