import { deflateSync } from "node:zlib";

export type Graphics = "kitty" | "kitty-tmux" | "iterm" | "";

type Rgb = [number, number, number];

const SIZE = 48;
const WIDE = 58;
const SAMPLES = 4;
const KITTY_ID = 0x1f2e3d;
const PLACEHOLDER = "\u{10EEEE}";
const DIACRITICS = ["\u0305", "\u030D"];

export const TMUX_CLIENT = "#{client_termname} #{client_termtype} passthrough=#{allow-passthrough}";

export function graphicsFor(program: string, term: string, client: string, truecolor: boolean): Graphics {
  if (!truecolor) return "";
  if (program === "tmux" || client) return /\bxterm-(ghostty|kitty)\b/.test(client) && /passthrough=(on|all)\b/.test(client) ? "kitty-tmux" : "";
  if (/^(ghostty|kitty)$/i.test(program) || /^xterm-(ghostty|kitty)$/.test(term)) return "kitty";
  if (program === "iTerm.app") return "iterm";
  return "";
}

export function rgbOf(code: string, layer = 38): Rgb | null {
  const parts = code.split(";").map(Number);
  for (let at = parts.length - 5; at >= 0; at--) {
    if (parts[at] === layer && parts[at + 1] === 2) return [parts[at + 2]!, parts[at + 3]!, parts[at + 4]!];
  }
  return null;
}

function segment(x: number, y: number, ax: number, ay: number, bx: number, by: number): number {
  const [dx, dy] = [bx - ax, by - ay];
  const along = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - ax - along * dx, y - ay - along * dy);
}

function shapeAt(x: number, y: number): "bright" | "soft" | null {
  const chevron = Math.min(segment(x, y, 0.14, 0.26, 0.4, 0.5), segment(x, y, 0.4, 0.5, 0.14, 0.74));
  if (chevron <= 0.065) return "bright";
  if (segment(x, y, 0.56, 0.5, 0.88, 0.5) <= 0.05) return "bright";
  if (segment(x, y, 0.56, 0.3, 0.78, 0.3) <= 0.05 || segment(x, y, 0.56, 0.7, 0.78, 0.7) <= 0.05) return "soft";
  return null;
}

function pixels(bright: Rgb, soft: Rgb, backdrop: Rgb | null = null, width = SIZE): Uint8Array {
  const out = new Uint8Array(width * SIZE * 4);
  const margin = (width - SIZE) / 2;
  for (let py = 0; py < SIZE; py++) {
    for (let px = 0; px < width; px++) {
      let [r, g, b, hits] = [0, 0, 0, 0];
      for (let sy = 0; sy < SAMPLES; sy++) {
        for (let sx = 0; sx < SAMPLES; sx++) {
          const shape = shapeAt((px - margin + (sx + 0.5) / SAMPLES) / SIZE, (py + (sy + 0.5) / SAMPLES) / SIZE);
          if (!shape) continue;
          const color = shape === "bright" ? bright : soft;
          r += color[0];
          g += color[1];
          b += color[2];
          hits++;
        }
      }
      const at = (py * width + px) * 4;
      const cover = hits / SAMPLES ** 2;
      if (backdrop) out.set([...backdrop.map((part, index) => Math.round(part * (1 - cover) + (hits ? [r, g, b][index]! / hits : 0) * cover)), 255], at);
      else if (hits) out.set([Math.round(r / hits), Math.round(g / hits), Math.round(b / hits), Math.round(255 * cover)], at);
    }
  }
  return out;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(Bun.hash.crc32(Buffer.concat([Buffer.from(type, "ascii"), data])) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

function png(rgba: Uint8Array, width: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(SIZE, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const rows = Buffer.alloc(SIZE * (width * 4 + 1));
  for (let y = 0; y < SIZE; y++) rows.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", new Uint8Array())]);
}

function passthrough(text: string): string {
  return `\x1bPtmux;${text.replaceAll("\x1b", "\x1b\x1b")}\x1b\\`;
}

function kitty(rgba: Uint8Array, fg: string, tmux: boolean): string {
  const data = Buffer.from(deflateSync(rgba)).toString("base64");
  const parts = data.match(/.{1,4096}/g) ?? [""];
  const send = parts
    .map((part, at) => {
      const more = at < parts.length - 1 ? 1 : 0;
      const keys = at === 0 ? `a=T,U=1,q=2,f=32,o=z,s=${SIZE},v=${SIZE},i=${KITTY_ID},c=2,r=1,m=${more}` : `m=${more}`;
      const command = `\x1b_G${keys};${part}\x1b\\`;
      return tmux ? passthrough(command) : command;
    })
    .join("");
  const id = [(KITTY_ID >> 16) & 255, (KITTY_ID >> 8) & 255, KITTY_ID & 255].join(";");
  const cells = DIACRITICS.map((column) => `${PLACEHOLDER}${DIACRITICS[0]}${column}`).join("");
  return `${send}\x1b[38;2;${id}m${cells}\x1b[${fg}m`;
}

function iterm(rgba: Uint8Array): string {
  const data = png(rgba, WIDE).toString("base64");
  return `\x1b]1337;File=inline=1;width=2;height=1;preserveAspectRatio=0;size=${Math.ceil((data.length * 3) / 4)}:${data}\x07`;
}

const cache = new Map<string, string>();

export function pictureLogo(graphics: Graphics, badge: string, logo: string): string {
  const bright = rgbOf(badge);
  const soft = rgbOf(logo);
  if (!graphics || !bright || !soft) return "";
  const key = `${graphics} ${bright} ${soft} ${badge}`;
  const found = cache.get(key);
  if (found) return found;
  const rgba = graphics === "iterm" ? pixels(bright, soft, rgbOf(badge, 48), WIDE) : pixels(bright, soft);
  const made = graphics === "iterm" ? iterm(rgba) : kitty(rgba, badge, graphics === "kitty-tmux");
  cache.set(key, made);
  return made;
}
