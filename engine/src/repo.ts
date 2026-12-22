import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const ROOT_MISS_MS = 5000;
const rootCache = new Map<string, { root: string | null; at: number }>();

export function repoRoot(cwd: string, now = Date.now()): string | null {
  const hit = rootCache.get(cwd);
  if (hit && (hit.root !== null || now - hit.at < ROOT_MISS_MS)) return hit.root;
  const top = dirname(homedir());
  let dir = cwd;
  let root: string | null = null;
  while (dir !== top) {
    if (existsSync(join(dir, ".git"))) {
      root = dir;
      break;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  rootCache.set(cwd, { root, at: now });
  return root;
}
