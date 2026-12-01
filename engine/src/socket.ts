import type { Socket } from "bun";

const LIMIT = 1 << 20;

export interface Writer {
  write(text: string): void;
  flush(): void;
}

export function writer(socket: Pick<Socket<unknown>, "write" | "terminate">): Writer {
  let pending: Buffer[] = [];
  let size = 0;

  function flush() {
    while (pending.length > 0) {
      const head = pending[0]!;
      const sent = socket.write(head);
      if (sent < 0) {
        pending = [];
        size = 0;
        return;
      }
      size -= sent;
      if (sent < head.length) {
        pending[0] = head.subarray(sent);
        return;
      }
      pending = pending.length > 1 ? [Buffer.concat(pending.slice(1), size)] : [];
    }
  }

  return {
    write(text) {
      const data = Buffer.from(text);
      pending.push(data);
      size += data.length;
      if (pending.length === 1) flush();
      if (size <= LIMIT) return;
      pending = [];
      size = 0;
      socket.terminate();
    },
    flush,
  };
}
