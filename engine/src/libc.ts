import { dlopen, FFIType, ptr, type Pointer } from "bun:ffi";
import { closeSync, openSync } from "node:fs";

const MAC = process.platform === "darwin";
const IOCTL = MAC ? "__ioctl" : "ioctl";
const ICANON = MAC ? 0x100n : 0x2n;

export const LIBC = MAC ? "libSystem.B.dylib" : "libc.so.6";
export const FIONREAD = MAC ? 0x4004667f : 0x541b;
export const TIOCSTI = MAC ? 0x80017472 : 0x5412;

export type Ioctl = (fd: number, request: number, arg: Pointer) => number;

export function openIoctl(): Ioctl {
  return dlopen(LIBC, { [IOCTL]: { args: [FFIType.i32, FFIType.u64, FFIType.ptr], returns: FFIType.i32 } }).symbols[IOCTL] as unknown as Ioctl;
}

export function canonical(fd: number): boolean {
  const { tcgetattr } = dlopen(LIBC, { tcgetattr: { args: [FFIType.i32, FFIType.ptr], returns: FFIType.i32 } }).symbols;
  const mode = new Uint8Array(128);
  if (tcgetattr(fd, ptr(mode)) !== 0) return true;
  const local = MAC ? new BigUint64Array(mode.buffer)[3]! : BigInt(new Uint32Array(mode.buffer)[3]!);
  return (local & ICANON) !== 0n;
}

export function ignored(signal: number): boolean {
  try {
    const { sigaction } = dlopen(LIBC, { sigaction: { args: [FFIType.i32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 } }).symbols;
    const action = new BigUint64Array(32);
    return sigaction(signal, null, ptr(action)) === 0 && action[0] === 1n;
  } catch {
    return false;
  }
}

const LOCK_EX = 2;

export function lockFile(path: string): number | null {
  let fd: number | null = null;
  try {
    const { flock } = dlopen(LIBC, { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 } }).symbols;
    fd = openSync(path, "a", 0o600);
    if (flock(fd, LOCK_EX) === 0) return fd;
  } catch {}
  if (fd !== null) closeSync(fd);
  return null;
}
