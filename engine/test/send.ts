import type { Socket } from "bun";

const pending = new WeakMap<Socket<any>, Buffer>();

export function send(socket: Socket<any>, text: string): void {
  const queued = pending.get(socket);
  flush(socket, queued ? Buffer.concat([queued, Buffer.from(text)]) : Buffer.from(text));
}

export function drain(socket: Socket<any>): void {
  const queued = pending.get(socket);
  if (queued) flush(socket, queued);
}

function flush(socket: Socket<any>, bytes: Buffer) {
  const sent = Math.max(socket.write(bytes), 0);
  if (sent < bytes.length) pending.set(socket, bytes.subarray(sent));
  else pending.delete(socket);
}
