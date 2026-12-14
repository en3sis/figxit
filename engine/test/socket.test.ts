import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Socket } from "bun";
import { writer } from "../src/socket";

describe("socket writer", () => {
  test("closes the socket once more than 1 MiB waits for a reader that does not read", async () => {
    const work = mkdtempSync("/tmp/fx");
    let peer: Socket<unknown> | undefined;
    let closed = false;
    const server = Bun.listen({ unix: join(work, "s.sock"), socket: { open: (socket) => void (peer = socket), data() {}, close: () => void (closed = true) } });
    const reader = await Bun.connect({ unix: join(work, "s.sock"), socket: { data() {} } });
    reader.pause();
    for (const stop = Date.now() + 8000; !peer && Date.now() < stop; await Bun.sleep(10));
    const out = writer(peer!);
    out.write("x".repeat(1 << 20));
    expect(closed).toBe(false);
    out.write("x".repeat(1 << 20));
    expect(closed).toBe(true);
    reader.end();
    server.stop(true);
    rmSync(work, { recursive: true, force: true });
  }, 20000);

  test("leaves the socket alone while the reader is behind, and sends every queued line in order as it drains", () => {
    let room = 8192;
    let calls = 0;
    let got = "";
    const out = writer({
      write(data: Uint8Array) {
        calls++;
        const sent = Math.min(room, data.length);
        room -= sent;
        got += Buffer.from(data.subarray(0, sent)).toString();
        return sent;
      },
      terminate() {},
    });
    const lines = Array.from({ length: 3000 }, (_, i) => `${String(i).padStart(99, ".")}\n`);
    for (const text of lines.slice(0, 1000)) out.write(text);
    expect(got).toBe(lines.join("").slice(0, 8192));
    const behind = calls;
    for (const text of lines.slice(1000, 2000)) out.write(text);
    expect(calls).toBe(behind);
    for (const text of lines.slice(2000)) {
      room = 150;
      out.flush();
      out.write(text);
    }
    room = Infinity;
    out.flush();
    expect(got).toBe(lines.join(""));
  });
});
