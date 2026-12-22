import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { temp } from "./temp";

test("the engine opens one connection to the helper when two messages go out at once", async () => {
  const work = temp(mkdtempSync("/tmp/fx"));
  let connections = 0;
  let told = "";
  const server = Bun.listen({
    unix: join(work, "h.sock"),
    socket: { open: () => void connections++, data: (_socket, chunk) => void (told += chunk.toString()) },
  });
  const script = `
    const { Helper } = await import(${JSON.stringify(join(import.meta.dir, "../src/popup/helper.ts"))});
    const helper = new Helper();
    await Promise.all([helper.sendIfConnected({ cmd: "hide" }), helper.send({ cmd: "probe" })]);
    await Bun.sleep(200);
    process.exit(0);
  `;
  const engine = Bun.spawn([process.execPath, "-e", script], { env: { ...process.env, HOME: work, FIGXIT_HELPER_SOCK: join(work, "h.sock"), FIGXIT_SOCK: join(work, "e.sock") } });
  expect(await engine.exited).toBe(0);
  server.stop(true);
  expect(told.trim().split("\n").sort()).toEqual(['{"cmd":"hide"}', '{"cmd":"probe"}']);
  expect(connections).toBe(1);
});
