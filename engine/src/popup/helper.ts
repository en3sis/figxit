import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { launchHelper } from "./launch";
import { HELPER_SOCK, installRoot } from "../paths";
import { writer, type Writer } from "../socket";

const SOCK = HELPER_SOCK;

export class Helper {
  private socket: Writer | null = null;
  private connecting: Promise<boolean> | null = null;
  private opening: Promise<boolean> | null = null;
  private launchedAt = 0;
  missing = false;
  private pending = "";
  private decoder = new TextDecoder();
  onShown: ((id: number, dropped: number, rows: number | undefined) => void) | null = null;
  onHidden: ((id: number) => void) | null = null;
  onClose: (() => void) | null = null;

  private receive(chunk: Buffer) {
    this.pending += this.decoder.decode(chunk, { stream: true });
    let newline: number;
    while ((newline = this.pending.indexOf("\n")) >= 0) {
      const line = this.pending.slice(0, newline);
      this.pending = this.pending.slice(newline + 1);
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof message?.id !== "number") continue;
      if (message.event === "shown") this.onShown?.(message.id, message.dropped ?? 0, message.rows);
      if (message.event === "hidden") this.onHidden?.(message.id);
    }
  }

  private async open(): Promise<boolean> {
    if (this.socket) return true;
    this.opening ??= this.dial().finally(() => {
      this.opening = null;
    });
    return this.opening;
  }

  private async dial(): Promise<boolean> {
    try {
      const socket = await Bun.connect({
        unix: SOCK,
        socket: {
          data: (_socket, chunk) => this.receive(chunk),
          drain: () => this.socket?.flush(),
          close: () => {
            this.socket = null;
            this.pending = "";
            this.decoder = new TextDecoder();
            this.onClose?.();
          },
          error: () => {
            this.socket = null;
          },
        },
      });
      this.socket = writer(socket);
      this.missing = false;
      return true;
    } catch {
      this.socket = null;
      return false;
    }
  }

  private async connect(): Promise<boolean> {
    if (await this.open()) return true;
    const root = installRoot();
    if (!root || existsSync(join(dirname(SOCK), "stopped")) || Date.now() - this.launchedAt < 5000) return false;
    this.launchedAt = Date.now();
    void launchHelper(root);
    for (let attempt = 0; attempt < 20; attempt++) {
      await Bun.sleep(100);
      if (await this.open()) return true;
    }
    return false;
  }

  async sendIfConnected(message: object): Promise<void> {
    if (await this.open()) this.socket?.write(JSON.stringify(message) + "\n");
  }

  ready(): Promise<boolean> {
    this.connecting ??= this.connect().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  async send(message: object): Promise<boolean> {
    if (!this.socket && !(await this.ready())) {
      this.missing = true;
      return false;
    }
    this.socket?.write(JSON.stringify(message) + "\n");
    return this.socket !== null;
  }
}
