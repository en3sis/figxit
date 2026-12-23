import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { version } from "../package.json";
import { settings } from "./config";
import { refreshSpecs } from "./registry/store";
import * as say from "./say";
import { availableUpdate, download, install, keepSeen, listed, missingHelper, readState, releaseBases, upgradeCommand, writeState } from "./update";

export function whatChanged(): string {
  return `See what changed. Run ${say.command("figxit changelog")}`;
}

export async function update(args: string[]): Promise<number> {
  const kind = install();
  try {
    if (!args.includes("--check") && !args.includes("--background")) {
      const specs = await refreshSpecs(true);
      if (specs.error) say.problem(`Specs not updated: ${specs.error}`);
      else if (specs.released) say.done("Specs updated");
    }
    const found = await availableUpdate(releaseBases());
    if (args.includes("--check")) {
      if (found && !(args.includes("--scheduled") && settings().updates.value === "off")) console.log(found.version);
      return 0;
    }
    const repair = found || kind !== "own" ? null : await missingHelper(releaseBases());
    const release = found ?? repair;
    if (!release) {
      console.log(`Figxit v${version} is up to date`);
      return 0;
    }
    const { version: latest, base } = release;
    if (kind !== "own") {
      console.log(`Figxit v${latest} is out. Run ${say.command(upgradeCommand(kind))}`);
      return 0;
    }
    keepSeen();
    console.log(repair ? `Installing Figxit v${version} again, to add IDE-style` : `Updating Figxit v${version} to v${latest}`);
    const [script, sums] = await Promise.all([download(`${base}/get.sh`), download(`${base}/SHA256SUMS`)]);
    if (!listed(sums, script, "get.sh")) throw new Error("get.sh does not match SHA256SUMS");
    const dir = mkdtempSync(join(tmpdir(), "figxit-update-"));
    try {
      writeFileSync(join(dir, "get.sh"), script);
      const quiet = args.includes("--background");
      const run = Bun.spawn(["sh", join(dir, "get.sh")], { stdio: [quiet ? "ignore" : "inherit", "inherit", "inherit"], env: { ...process.env, FIGXIT_BASE_URL: base, FIGXIT_UPDATING: "1" } });
      const code = await run.exited;
      if (code === 0 && quiet) writeState({ ...readState(), updated: latest, updatedAt: Date.now() });
      if (code === 0 && !quiet && !repair) console.log(whatChanged());
      return code;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (error) {
    say.fail("figxit update", error instanceof Error ? error.message : String(error));
    return 1;
  }
}
