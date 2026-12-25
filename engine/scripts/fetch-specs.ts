import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { publicKey, unpack } from "../src/registry/file";
import { downloadUrl, SIGNING_KEY } from "../src/registry/origin";

const out = process.argv[2];
if (!out) {
  console.error("Usage: bun run scripts/fetch-specs.ts <file>");
  process.exit(2);
}

async function latest(): Promise<Uint8Array> {
  const response = await fetch(downloadUrl(), { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.bytes();
}

try {
  const own = process.env.FIGXIT_SPECS_FILE;
  const data = own ? readFileSync(own) : await latest();
  const { names, released } = unpack(data, publicKey(process.env.FIGXIT_SPECS_KEY ?? SIGNING_KEY));
  mkdirSync(dirname(resolve(out)), { recursive: true });
  writeFileSync(out, data);
  console.log(`specs of ${new Date(released * 1000).toISOString().slice(0, 10)}, ${names.size} tools`);
} catch (error) {
  console.error(`No specs for the build: ${(error as Error).message}`);
  process.exit(1);
}
