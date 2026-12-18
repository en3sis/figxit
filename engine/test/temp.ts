import { afterAll } from "bun:test";
import { rmSync } from "node:fs";

const made: string[] = [];

afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

export function temp(dir: string): string {
  made.push(dir);
  return dir;
}
