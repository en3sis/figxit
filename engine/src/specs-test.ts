import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { History } from "./history";
import { compile } from "./registry/compile";
import type { Built, Case } from "./registry/format";
import { trySpec } from "./specs";
import { suggest } from "./suggest";

export async function failuresOf(spec: Built, tests: Case[]): Promise<string[]> {
  const cwd = mkdtempSync(join(tmpdir(), "figxit-test-"));
  const failures: string[] = [];
  try {
    for (const test of tests) {
      trySpec(spec.name, compile(spec, spec.checked, test.with ?? {}));
      const result = await suggest(test.type, test.type.length, cwd, new History());
      const rows = ((result.more ? await result.more : result.now)?.items ?? []).filter((row) => !row.run);
      const names = new Set(rows.flatMap((row) => [row.label, ...(row.aliases ?? [])]));
      const missing = (test.show ?? []).filter((name) => !names.has(name));
      const extra = (test.hide ?? []).filter((name) => names.has(name));
      if (missing.length) failures.push(`"${test.type}" does not show ${missing.join(", ")}`);
      if (extra.length) failures.push(`"${test.type}" shows ${extra.join(", ")}`);
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
  return failures;
}
