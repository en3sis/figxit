export async function until(done: () => boolean, ms = 10000): Promise<boolean> {
  for (const stop = performance.now() + ms; !done(); await Bun.sleep(10)) {
    if (performance.now() > stop) return false;
  }
  return true;
}

export async function poll<T>(find: () => T | undefined, ms = 8000): Promise<T | undefined> {
  for (const stop = Date.now() + ms; Date.now() < stop; await Bun.sleep(10)) {
    const found = find();
    if (found !== undefined) return found;
  }
  return undefined;
}
