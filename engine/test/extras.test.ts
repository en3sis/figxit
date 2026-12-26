import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pinnedEnv } from "./env";
import { temp } from "./temp";

const root = join(import.meta.dir, "..");
const work = temp(mkdtempSync(join(tmpdir(), "figxit-extras-")));
let result: Record<string, any> = {};

beforeAll(async () => {
  for (const path of ["state", "earlier/gcloud"]) mkdirSync(join(work, path), { recursive: true });
  writeFileSync(join(work, "earlier/gcloud/sha256"), "0".repeat(64));
  writeFileSync(join(work, "earlier/gcloud/gcloud.js"), 'export default { name: "gcloud", subcommands: [{ name: "from-fig" }] };\n');
  writeFileSync(
    join(work, "run.ts"),
    `
import { generateKeyPairSync } from "node:crypto";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { addExtra, downloadable, extras, removeExtra, updateExtras } from "${root}/src/extras";
import { History } from "${root}/src/history";
import { pack, packSeparate, unpack } from "${root}/src/registry/file";
import { refreshSpecs } from "${root}/src/registry/store";
import { suggest } from "${root}/src/suggest";
const mine = generateKeyPairSync("ed25519");
const other = generateKeyPairSync("ed25519");
process.env.FIGXIT_SPECS_KEY = mine.publicKey.export({ format: "der", type: "spki" }).toString("base64");
const aws = (bucket: string) => ({
  name: "aws",
  values: { buckets: { choices: [bucket] } },
  options: { "--region": { inherited: true, args: [{ choices: ["eu-west-1"] }] } },
  commands: { s3: { about: "Storage", commands: { ls: { args: [{ values: "buckets" }] } } }, help: { about: "Show help" } },
});
const served = new Map<string, Uint8Array>();
let requests: string[] = [];
const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request) => {
  const path = new URL(request.url).pathname;
  requests.push(path);
  return served.has(path) ? new Response(served.get(path)) : new Response("", { status: 404 });
} });
process.env.FIGXIT_SPECS_URL = "http://127.0.0.1:" + server.port + "/specs";
const publish = async (released: number, bucket: string) => {
  const packed = { aws: packSeparate(released, aws(bucket), mine.privateKey), gcloud: packSeparate(released, { name: "gcloud", commands: { "from-ours": {} } }, mine.privateKey) };
  served.set("/specs", pack(released, {}, mine.privateKey, { separate: { aws: packed.aws.separate, gcloud: packed.gcloud.separate } }));
  served.set("/specs-aws", packed.aws.data);
  served.set("/specs-gcloud", packed.gcloud.data);
  await refreshSpecs(true);
  return packed;
};
const labels = async (line: string) => {
  await Bun.sleep(1100);
  const { now, more } = await suggest(line, line.length, "/", new History("/nonexistent"), 0);
  return ((more ? await more : now)?.items ?? []).filter((item) => !item.run).map((item) => item.label);
};
const states = () => extras().map((extra) => extra.name + ":" + extra.state);
const out: Record<string, unknown> = {};
const packed = await publish(100, "first");
out.parts = [...unpack(packed.aws.data, mine.publicKey).names];
out.offered = ["aws ", "aws s", "git "].map((line) => downloadable(line, line.length)?.name ?? null);
out.before = await labels("aws ");
served.set("/specs-aws", packSeparate(100, aws("forged"), other.privateKey).data);
out.forged = await addExtra("aws");
out.afterForged = states();
served.set("/specs-aws", packed.aws.data);
out.added = await addExtra("aws");
out.after = await labels("aws ");
out.nested = await labels("aws s3 ls ");
out.root = await labels("aws s3 ls --region ");
out.offeredAfter = downloadable("aws ", 4)?.name ?? null;
out.states = states();
await updateExtras();
out.gcloud = await labels("gcloud ");
out.earlierLeft = existsSync("${work}/earlier/gcloud");
await publish(200, "first");
requests = [];
await updateExtras();
out.unchanged = [...requests];
await publish(300, "second");
out.outdated = states();
await updateExtras();
out.changed = await labels("aws s3 ls ");
writeFileSync("${work}/state/specs-aws", "");
await Bun.sleep(1100);
out.noted = [states()[0], downloadable("aws ", 4)?.name ?? null];
requests = [];
await Promise.all([updateExtras(), updateExtras()]);
out.fetched = [...requests];
out.afterNote = await labels("aws s3 ls ");
out.removed = removeExtra("aws");
out.afterRemoval = await labels("aws ");
out.files = readdirSync("${work}/state").sort();
server.stop(true);
console.log(JSON.stringify(out));
`,
  );
  const run = Bun.spawn([process.execPath, join(work, "run.ts")], { env: { ...pinnedEnv(work), FIGXIT_SOCK: join(work, "state/engine.sock"), FIGXIT_EXTRAS_DIR: join(work, "earlier") }, stdout: "pipe" });
  result = JSON.parse(await new Response(run.stdout).text());
}, 30000);

afterAll(() => rmSync(work, { recursive: true, force: true }));

describe("extra completions", () => {
  test("offers a download only on the bare command, and only until it is installed", () => {
    expect(result.offered).toEqual(["aws", null, null]);
    expect(result.before).toEqual([]);
    expect(result.offeredAfter).toBeNull();
  });

  test("a download with a wrong signature is refused and installs nothing", () => {
    expect(result.forged).toBe("download failed: the signature is wrong");
    expect(result.afterForged).toEqual(["aws:missing", "gcloud:missing"]);
  });

  test("a downloaded extra loads in the running engine, one service at a time", () => {
    expect(result.added).toBeNull();
    expect(result.parts).toEqual(["aws", "aws/s3"]);
    expect(result.after).toEqual(["help", "s3"]);
    expect(result.nested).toEqual(["first"]);
    expect(result.root).toEqual(["eu-west-1"]);
    expect(result.states).toEqual(["aws:installed", "gcloud:missing"]);
  });

  test("an extra from an earlier Figxit is replaced by the current one", () => {
    expect(result.gcloud).toEqual(["from-ours"]);
    expect(result.earlierLeft).toBe(false);
  });

  test("a new version is downloaded only when that tool changed", () => {
    expect(result.unchanged).toEqual([]);
    expect(result.outdated).toEqual(["aws:outdated", "gcloud:installed"]);
    expect(result.changed).toEqual(["second"]);
  });

  test("an extra the installer noted is downloaded once, and offered until then", () => {
    expect(result.noted).toEqual(["aws:missing", "aws"]);
    expect(result.fetched).toEqual(["/specs-aws"]);
    expect(result.afterNote).toEqual(["second"]);
  });

  test("a removed extra lists nothing and leaves no file", () => {
    expect(result.removed).toBeNull();
    expect(result.afterRemoval).toEqual([]);
    expect(result.files).toEqual(["specs", "specs-gcloud", "specs.json"]);
  });
});
