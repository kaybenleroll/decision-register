// The side-effect seams: the file system and the clock, injectable so a test can run the
// server against memory. The defaults are the real ones. The environment is in config.ts.

import * as nodeFs from "node:fs";

/** The node:fs sync functions the server uses, with the signatures it uses them by. */
export interface Fs {
  appendFileSync(path: string, data: string, options?: { mode?: number }): void;
  closeSync(fd: number): void;
  existsSync(path: string): boolean;
  mkdirSync(
    path: string,
    options?: { recursive?: boolean; mode?: number },
  ): void;
  openSync(path: string, flags: string, mode?: number): number;
  readdirSync(path: string): string[];
  readFileSync(path: string, encoding: "utf8"): string;
  renameSync(from: string, to: string): void;
  statSync(path: string): { isDirectory(): boolean; mtimeMs: number };
  truncateSync(path: string, length: number): void;
  unlinkSync(path: string): void;
  writeFileSync(path: string, data: string, options?: { mode?: number }): void;
  writeSync(fd: number, data: string): void;
}

/**
 * The real file system. Each method calls `nodeFs.X` when invoked, so a test that replaces
 * a node:fs export after load still sees the call.
 */
export const realFs: Fs = {
  appendFileSync: (p, d, o) => nodeFs.appendFileSync(p, d, o),
  closeSync: (fd) => nodeFs.closeSync(fd),
  existsSync: (p) => nodeFs.existsSync(p),
  mkdirSync: (p, o) => void nodeFs.mkdirSync(p, o),
  openSync: (p, f, m) => nodeFs.openSync(p, f, m),
  readdirSync: (p) => nodeFs.readdirSync(p),
  readFileSync: (p, e) => nodeFs.readFileSync(p, e),
  renameSync: (a, b) => nodeFs.renameSync(a, b),
  statSync: (p) => nodeFs.statSync(p),
  truncateSync: (p, n) => nodeFs.truncateSync(p, n),
  unlinkSync: (p) => nodeFs.unlinkSync(p),
  writeFileSync: (p, d, o) => nodeFs.writeFileSync(p, d, o),
  writeSync: (fd, d) => void nodeFs.writeSync(fd, d),
};

/** Milliseconds since the epoch. */
export type Clock = () => number;

export const realClock: Clock = () => Date.now();
