import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { version } from "../package.json";

export const RELEASES = "https://github.com/en3sis/figxit/releases/latest/download";

export function newer(latest: string, current: string): boolean {
  const parts = (text: string) => text.trim().replace(/^v/, "").split(".").map(Number);
  const [a, b] = [parts(latest), parts(current)];
  for (let i = 0; i < 3; i++) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0);
    if (difference) return difference > 0;
  }
  return false;
}

async function download(url: string): Promise<string> {
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`could not download ${url} (${response.status})`);
  return response.text();
}

export async function availableUpdate(base: string, current = version): Promise<string | null> {
  const latest = (await download(`${base}/version`)).trim();
  if (!/^\d+\.\d+\.\d+$/.test(latest)) throw new Error(`${base}/version does not hold a version`);
  return newer(latest, current) ? latest : null;
}

export async function update(args: string[]): Promise<number> {
  if (process.platform === "darwin") {
    console.log("On macOS, Figxit updates itself. Choose Check for Updates… in the menu bar.");
    return 0;
  }
  const base = process.env.FIGXIT_BASE_URL ?? RELEASES;
  try {
    const latest = await availableUpdate(base);
    if (args.includes("--check")) {
      if (latest) console.log(latest);
      return 0;
    }
    if (!latest) {
      console.log(`Figxit ${version} is the latest version.`);
      return 0;
    }
    console.log(`Updating Figxit ${version} to ${latest}`);
    const [script, sums] = await Promise.all([download(`${base}/get.sh`), download(`${base}/SHA256SUMS`)]);
    const digest = new Bun.CryptoHasher("sha256").update(script).digest("hex");
    if (!sums.split("\n").includes(`${digest}  get.sh`)) throw new Error("get.sh does not match SHA256SUMS");
    const dir = mkdtempSync(join(tmpdir(), "figxit-update-"));
    try {
      writeFileSync(join(dir, "get.sh"), script);
      const run = Bun.spawn(["sh", join(dir, "get.sh")], { stdio: ["inherit", "inherit", "inherit"], env: { ...process.env, FIGXIT_BASE_URL: base } });
      return await run.exited;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (error) {
    console.error(`figxit: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}
