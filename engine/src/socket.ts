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

export async function reachable(path: string): Promise<boolean> {
  try {
    const socket = await Bun.connect({ unix: path, socket: { data() {} } });
    socket.end();
    return true;
  } catch {
    return false;
  }
}

export interface Answer {
  reached: boolean;
  reply: Record<string, unknown> | null;
}

export function request(path: string, message: object, timeout: number): Promise<Answer> {
  return new Promise((resolve) => {
    let pending = "";
    let connected: { end(): void } | null = null;
    const timer = setTimeout(() => {
      connected?.end();
      resolve({ reached: true, reply: null });
    }, timeout);
    Bun.connect({
      unix: path,
      socket: {
        open(socket) {
          connected = socket;
          socket.write(`${JSON.stringify(message)}\n`);
        },
        data(socket, chunk) {
          pending += chunk.toString();
          let newline: number;
          while ((newline = pending.indexOf("\n")) >= 0) {
            const line = pending.slice(0, newline);
            pending = pending.slice(newline + 1);
            let reply: Record<string, unknown> | null = null;
            try {
              reply = JSON.parse(line);
            } catch {}
            if (reply?.event !== undefined) continue;
            clearTimeout(timer);
            socket.end();
            return resolve({ reached: true, reply });
          }
        },
      },
    }).catch(() => {
      clearTimeout(timer);
      resolve({ reached: false, reply: null });
    });
  });
}
