// An in-memory Fs for tests: absolute paths only, Node-like errors (`code`, `syscall`).

import { posix } from "node:path";

import type { Fs } from "../src/io.ts";

type Node = { dir: true } | { dir: false; data: string; mtimeMs: number };

export class MemFs implements Fs {
  readonly nodes = new Map<string, Node>([["/", { dir: true }]]);
  private readonly fds = new Map<number, string>();
  private nextFd = 3;
  /** The mtime given to files written; tests may move it. */
  nowMs = 0;

  private fail(code: string, syscall: string, path: string): never {
    throw Object.assign(new Error(`${code}: ${syscall} '${path}'`), {
      code,
      syscall,
      path,
    });
  }

  private parentOk(path: string, syscall: string): void {
    const parent = this.nodes.get(posix.dirname(path));
    if (parent === undefined) this.fail("ENOENT", syscall, path);
    if (!parent.dir) this.fail("ENOTDIR", syscall, path);
  }

  private file(path: string, syscall: string): Node & { dir: false } {
    const n = this.nodes.get(path);
    if (n === undefined) this.fail("ENOENT", syscall, path);
    if (n.dir) this.fail("EISDIR", syscall, path);
    return n;
  }

  private put(path: string, data: string): void {
    this.nodes.set(path, { dir: false, data, mtimeMs: this.nowMs });
  }

  appendFileSync(path: string, data: string): void {
    const n = this.nodes.get(path);
    if (n === undefined) {
      this.parentOk(path, "open");
      this.put(path, data);
    } else {
      const f = this.file(path, "open");
      this.put(path, f.data + data);
    }
  }

  closeSync(fd: number): void {
    this.fds.delete(fd);
  }

  existsSync(path: string): boolean {
    return this.nodes.has(path);
  }

  mkdirSync(path: string, options?: { recursive?: boolean }): void {
    if (options?.recursive === true) {
      const parts = path.split("/").filter((p) => p !== "");
      let cur = "";
      for (const part of parts) {
        cur += `/${part}`;
        const n = this.nodes.get(cur);
        if (n === undefined) this.nodes.set(cur, { dir: true });
        else if (!n.dir) this.fail("ENOTDIR", "mkdir", cur);
      }
      return;
    }
    if (this.nodes.has(path)) this.fail("EEXIST", "mkdir", path);
    this.parentOk(path, "mkdir");
    this.nodes.set(path, { dir: true });
  }

  openSync(path: string, flags: string): number {
    const n = this.nodes.get(path);
    if (flags === "wx" && n !== undefined) this.fail("EEXIST", "open", path);
    if (n?.dir === true) this.fail("EISDIR", "open", path);
    if (n === undefined) {
      this.parentOk(path, "open");
      this.put(path, "");
    }
    const fd = this.nextFd++;
    this.fds.set(fd, path);
    return fd;
  }

  readdirSync(path: string): string[] {
    const n = this.nodes.get(path);
    if (n === undefined) this.fail("ENOENT", "scandir", path);
    if (!n.dir) this.fail("ENOTDIR", "scandir", path);
    return [...this.nodes.keys()]
      .filter((p) => p !== path && posix.dirname(p) === path)
      .map((p) => posix.basename(p))
      .sort();
  }

  readFileSync(path: string, _encoding: "utf8"): string {
    return this.file(path, "open").data;
  }

  renameSync(from: string, to: string): void {
    const n = this.nodes.get(from);
    if (n === undefined) this.fail("ENOENT", "rename", from);
    this.parentOk(to, "rename");
    this.nodes.delete(from);
    this.nodes.set(to, n);
  }

  statSync(path: string): { isDirectory(): boolean; mtimeMs: number } {
    const n = this.nodes.get(path);
    if (n === undefined) this.fail("ENOENT", "stat", path);
    return {
      isDirectory: () => n.dir,
      mtimeMs: n.dir ? 0 : n.mtimeMs,
    };
  }

  truncateSync(path: string, length: number): void {
    const f = this.file(path, "open");
    this.put(path, Buffer.from(f.data).subarray(0, length).toString());
  }

  unlinkSync(path: string): void {
    this.file(path, "unlink");
    this.nodes.delete(path);
  }

  writeFileSync(path: string, data: string): void {
    const n = this.nodes.get(path);
    if (n?.dir === true) this.fail("EISDIR", "open", path);
    this.parentOk(path, "open");
    this.put(path, data);
  }

  writeSync(fd: number, data: string): void {
    const path = this.fds.get(fd);
    if (path === undefined) this.fail("EBADF", "write", String(fd));
    this.put(path, this.file(path, "write").data + data);
  }
}
