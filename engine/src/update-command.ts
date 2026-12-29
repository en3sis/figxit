import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { version } from "../package.json";
import { settings } from "./config";
import { updateExtras } from "./extras";
import { helperMissing } from "./lifecycle";
import { helperPath, ownRoot } from "./paths";
import { refreshSpecs, specsVersion } from "./registry/store";
import * as say from "./say";
import { drawn, header, nerdSteps, pressed, spin, stepLine, stepTones, versionChange } from "./steps";
import { availableUpdate, download, type Install, install, keepSeen, listed, missingHelper, readState, releaseBases, upgradeCommand, writeState } from "./update";

export function whatChanged(): string {
  return `See what changed. Run ${say.command("figxit changelog")}`;
}

function progress(text: string) {
  if (process.stdout.isTTY) process.stdout.write(`\r\x1b[K${text}`);
}

async function place(base: string, quiet: boolean, env: Record<string, string> = {}): Promise<number> {
  const [script, sums] = await Promise.all([download(`${base}/get.sh`), download(`${base}/SHA256SUMS`)]);
  if (!listed(sums, script, "get.sh")) throw new Error("get.sh does not match SHA256SUMS");
  const dir = mkdtempSync(join(tmpdir(), "figxit-update-"));
  try {
    writeFileSync(join(dir, "get.sh"), script);
    return await Bun.spawn(["sh", join(dir, "get.sh")], { stdio: [quiet ? "ignore" : "inherit", "inherit", "inherit"], env: { ...process.env, ...env, FIGXIT_BASE_URL: base, FIGXIT_UPDATING: "1" } }).exited;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function updateDrawn(kind: Install): Promise<number> {
  try {
    const refreshing = refreshSpecs(true).then(async (found) => (await updateExtras(), found));
    const found = await spin("Checking for updates", availableUpdate(releaseBases()));
    const repair = found || kind !== "own" ? null : await missingHelper(releaseBases());
    header(found ? versionChange(found.version) : `v${version}`);
    const specs = await spin("Specs", refreshing);
    if (specs.error) console.log(stepLine("problem", "Specs", specs.error));
    else if (specsVersion()) console.log(stepLine("done", "Specs", specsVersion().split(" ").at(-1)!));
    const release = found ?? repair;
    if (!release) {
      console.log(stepLine("done", "Figxit", "up to date"));
      const root = ownRoot();
      if (root && settings().ui.value === "ide" && !existsSync(helperPath(root))) say.problem(helperMissing(root));
      return 0;
    }
    if (kind !== "own") {
      console.log(`\n  Run ${say.command(upgradeCommand(kind))}`);
      return 0;
    }
    keepSeen();
    if (repair) say.note("  Adding IDE-style");
    const ignore = () => {};
    process.on("SIGINT", ignore);
    const code = await place(release.base, false, { FIGXIT_TONES: stepTones(), FIGXIT_ICONS: nerdSteps() ? "nerd" : "plain" });
    process.off("SIGINT", ignore);
    if (code !== 0 || repair) return code;
    console.log(`\n  Updated to v${release.version}\n`);
    if (process.stdin.isTTY && (await pressed("c", "see what changed"))) await Bun.spawn([join(ownRoot()!, "bin/figxit-engine"), "changelog"], { stdio: ["inherit", "inherit", "inherit"] }).exited;
    return 0;
  } catch (error) {
    say.fail("figxit update", error instanceof Error ? error.message : String(error));
    return 1;
  }
}

export async function update(args: string[]): Promise<number> {
  const kind = install();
  if (args.length === 0 && drawn()) return updateDrawn(kind);
  try {
    const shown = !args.includes("--check") && !args.includes("--background");
    if (shown) progress("Checking for updates");
    const specs = shown ? await refreshSpecs(true, undefined, undefined, () => progress("Downloading specs")) : {};
    if (shown) await updateExtras();
    const looking = availableUpdate(releaseBases());
    const waiting = await looking.catch(() => null);
    if (shown) progress("");
    if (specs.error && !waiting) say.problem(`Specs not updated: ${specs.error}`);
    else if (shown && !specs.error && specsVersion()) say.done(`${specs.released ? "Specs updated" : "Specs up to date"} · ${specsVersion()}`);
    const found = await looking;
    if (args.includes("--check")) {
      if (found && !(args.includes("--scheduled") && settings().updates.value === "off")) console.log(found.version);
      return 0;
    }
    const repair = found || kind !== "own" ? null : await missingHelper(releaseBases());
    const release = found ?? repair;
    if (!release) {
      say.done(`Figxit up to date · v${version}`);
      const root = ownRoot();
      if (root && settings().ui.value === "ide" && !existsSync(helperPath(root))) say.problem(helperMissing(root));
      return 0;
    }
    const { version: latest, base } = release;
    if (kind !== "own") {
      console.log(`Figxit v${latest} is out. Run ${say.command(upgradeCommand(kind))}`);
      return 0;
    }
    keepSeen();
    console.log(repair ? `Installing Figxit v${version} again, to add IDE-style` : `Updating Figxit v${version} to v${latest}`);
    const quiet = args.includes("--background");
    const code = await place(base, quiet);
    if (code === 0 && quiet) writeState({ ...readState(), updated: latest, updatedAt: Date.now() });
    if (code === 0 && !quiet && !repair) console.log(whatChanged());
    return code;
  } catch (error) {
    say.fail("figxit update", error instanceof Error ? error.message : String(error));
    return 1;
  }
}
