import { readFileSync } from "node:fs";

const VERSION_FILE = "/System/Library/CoreServices/SystemVersion.plist";

let version: string | undefined;

export function macosVersion(): string {
  if (version !== undefined) return version;
  try {
    version = /<key>ProductVersion<\/key>\s*<string>([\d.]+)<\/string>/.exec(readFileSync(VERSION_FILE, "utf8"))?.[1] ?? "";
  } catch {
    version = "";
  }
  return version;
}
