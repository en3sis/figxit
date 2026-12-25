import { createHash, createPublicKey, sign, verify, type KeyObject } from "node:crypto";
import { namesOf, type Built } from "./format";

const FORMAT = 2;
const READABLE = [1, 2];
const SIGNATURE = /^[A-Za-z0-9+/]{86}==$/;

export interface Separate {
  id: string;
  bytes: number;
}

interface Index {
  format: number;
  released: number;
  id?: string;
  separate?: Record<string, Separate>;
  tools: Record<string, [name: string, offset: number, length: number]>;
}

export interface SpecsFile {
  released: number;
  id?: string;
  separate: Record<string, Separate>;
  names: Set<string>;
  read: (name: string) => Built[];
}

export function split(spec: Built): Record<string, Built> {
  const { name, values, ask, match, os, commands = {}, ...root } = spec;
  const every = { name, ask, match, os };
  const parts: Record<string, Built> = {};
  const rows = Object.entries(commands).map(([key, command]) => {
    if (!command.commands && !command.options) return [key, command];
    const part = `${name}/${namesOf(key)[0]}`;
    const { commands: inside, options, ...row } = command;
    const text = JSON.stringify(command);
    const used = Object.entries(values ?? {}).filter(([value]) => text.includes(JSON.stringify(value)));
    parts[part] = { ...row, commands: inside, options, ...every, values: Object.fromEntries(used) };
    return [key, { ...row, like: part }];
  });
  return { [name]: { ...root, ...every, values, commands: Object.fromEntries(rows) }, ...parts };
}

export function packSeparate(released: number, spec: Built, key: KeyObject): { data: Uint8Array; separate: Separate } {
  const id = createHash("sha256").update(JSON.stringify(spec)).digest("hex").slice(0, 16);
  const data = pack(released, split(spec), key, { id });
  return { data, separate: { id, bytes: data.length } };
}

export function pack(released: number, specs: Record<string, Built>, key: KeyObject, about: Pick<Index, "id" | "separate"> = {}): Uint8Array {
  const tools: Index["tools"] = {};
  const parts: Uint8Array[] = [];
  let offset = 0;
  for (const [folder, spec] of Object.entries(specs).sort(([a], [b]) => (a < b ? -1 : 1))) {
    const data = Bun.gzipSync(JSON.stringify(spec), { level: 9 });
    tools[folder] = [folder.includes("/") ? folder : spec.name, offset, data.length];
    parts.push(data);
    offset += data.length;
  }
  const body = Buffer.concat([Buffer.from(`${JSON.stringify({ format: FORMAT, released, ...about, tools } satisfies Index)}\n`), ...parts]);
  return Buffer.concat([Buffer.from(`${sign(null, body, key).toString("base64")}\n`), body]);
}

export function publicKey(text: string): KeyObject {
  return createPublicKey({ key: Buffer.from(text, "base64"), format: "der", type: "spki" });
}

export function unpack(data: Uint8Array, key: KeyObject): SpecsFile {
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const line = bytes.indexOf(10);
  const signature = bytes.subarray(0, Math.max(line, 0)).toString("latin1");
  const body = bytes.subarray(line + 1);
  if (!SIGNATURE.test(signature) || !verify(null, body, key, Buffer.from(signature, "base64"))) throw new Error("the signature is wrong");
  const start = body.indexOf(10) + 1;
  const index = JSON.parse(body.subarray(0, start).toString()) as Index;
  if (!READABLE.includes(index.format)) throw new Error(`the format ${index.format} needs a newer Figxit`);
  const byName = new Map<string, [number, number][]>();
  for (const [name, offset, length] of Object.values(index.tools)) byName.set(name, [...(byName.get(name) ?? []), [offset, length]]);
  return {
    released: index.released,
    id: index.id,
    separate: index.separate ?? {},
    names: new Set(byName.keys()),
    read: (name) =>
      (byName.get(name) ?? []).map(([offset, length]) => JSON.parse(new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(body.subarray(start + offset, start + offset + length))))) as Built),
  };
}
