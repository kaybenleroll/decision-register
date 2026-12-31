// The pid file and the claim race (contract/runtime.md "Pid file and claim"; REQ-52, REQ-61).
//
// `<dir>/<id>.pid` holds {"pid", "start", "interview_id"}. The owner is alive iff the pid
// exists and, when `start` is recorded, the pid's current start time equals it. There is
// no lock primitive: a claim is an exclusive (`wx`) create, and replacing a stale file is
// rename-aside, verify, exclusive create.

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { type Fs, realFs } from "./io.ts";
import { describeError, log } from "./log.ts";

export interface PidRecord {
  pid: number;
  start: number | null;
  interview_id: string;
}

/**
 * Interview ids whose pid file the owner of this object currently holds. A pid file
 * naming this process is alive only if it is one of these (a leftover from an earlier run
 * that reused the pid is not). One per App, so no state outlives it.
 */
export interface Claims {
  holds(id: string): boolean;
  note(id: string): void;
  drop(id: string): void;
  /** Forgets every claim. */
  clear(): void;
}

export function newClaims(): Claims {
  const held = new Set<string>();
  return {
    holds: (id) => held.has(id),
    note: (id) => void held.add(id),
    drop: (id) => void held.delete(id),
    clear: () => held.clear(),
  };
}

/**
 * Raised when another claimer wins (message starts `journal already claimed`; the
 * contract text, contract/runtime.md "Pid file and claim").
 */
export class ClaimError extends Error {}

/**
 * Raised when a file-system failure, not another claimer, stopped a claim. Carries the
 * errno `code` and `syscall`; its message never holds a path.
 */
export class ClaimFsError extends Error {
  readonly code: string | undefined;
  readonly syscall: string | undefined;
  constructor(cause: unknown) {
    super(describeError(cause));
    const { code, syscall } = (cause ?? {}) as {
      code?: unknown;
      syscall?: unknown;
    };
    this.code = typeof code === "string" ? code : undefined;
    this.syscall = typeof syscall === "string" ? syscall : undefined;
    this.cause = cause;
  }
}

export const pidPath = (dir: string, id: string): string =>
  join(dir, `${id}.pid`);

/**
 * The start time of `pid` in clock ticks since boot (field 22 of /proc/<pid>/stat: the
 * 20th token after the last `)`), or null if it cannot be read.
 */
export function startTime(pid: number): number | null {
  try {
    const text = readFileSync(`/proc/${pid}/stat`, "utf8");
    const rest = text.slice(text.lastIndexOf(")") + 1).trim();
    const field = rest.split(/\s+/)[19];
    if (field === undefined) return null;
    const n = Number(field);
    return Number.isInteger(n) ? n : null;
  } catch {
    return null;
  }
}

/** Whether a process with this pid exists (signal 0; EPERM still means it exists). */
export function pidExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The record this process writes for itself. */
export const ownRecord = (id: string): PidRecord => ({
  pid: process.pid,
  start: startTime(process.pid),
  interview_id: id,
});

export const encode = (rec: PidRecord): string => `${JSON.stringify(rec)}\n`;

/** Parses pid-file content; null when empty, unparseable or the wrong shape. */
export function parsePid(content: string | null): PidRecord | null {
  if (content === null) return null;
  try {
    const v: unknown = JSON.parse(content);
    if (typeof v !== "object" || v === null) return null;
    const o = v as Record<string, unknown>;
    const pid = o["pid"];
    const start = o["start"];
    if (typeof pid !== "number" || !Number.isInteger(pid) || pid < 1) {
      return null;
    }
    if (
      start !== null &&
      !(typeof start === "number" && Number.isInteger(start))
    ) {
      return null;
    }
    return {
      pid,
      start,
      interview_id:
        typeof o["interview_id"] === "string" ? o["interview_id"] : "",
    };
  } catch {
    return null;
  }
}

/**
 * Liveness of the owner named by `content`. A missing, empty or unparseable file means
 * no owner. The reader's own pid is alive only when `ownClaim` (it is its current claim).
 */
export function ownerAlive(content: string | null, ownClaim: boolean): boolean {
  const rec = parsePid(content);
  if (rec === null) return false;
  if (rec.pid === process.pid) return ownClaim;
  if (!pidExists(rec.pid)) return false;
  // F0126: a record with `start: null` (the start time could not be read when it was
  // written) cannot be checked against pid reuse, so a live process with that pid counts
  // as the owner. Deliberate: it errs towards "claimed", never towards taking over a live
  // owner's journal; the cost is a stale file kept alive by an unrelated process, which
  // `discard` clears. No behaviour change.
  return rec.start === null || startTime(rec.pid) === rec.start;
}

/** The file's content, or null if it cannot be read. */
export function readPid(path: string, fs: Fs = realFs): string | null {
  try {
    return fs.readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/**
 * Exclusive create (`O_CREAT|O_EXCL|O_WRONLY`, mode 0600); any failure propagates (EEXIST
 * when the file exists). A failed write removes the file this call created.
 */
export function createPid(path: string, rec: PidRecord, fs: Fs = realFs): void {
  const fd = fs.openSync(path, "wx", 0o600);
  try {
    fs.writeSync(fd, encode(rec));
  } catch (e) {
    // The file is ours (the exclusive open succeeded): do not leave it empty or partial.
    fs.closeSync(fd);
    removeFile(path, fs);
    throw e;
  }
  fs.closeSync(fd);
}

/** Removes a file, ignoring one that is already gone. */
export function removeFile(path: string, fs: Fs = realFs): void {
  try {
    fs.unlinkSync(path);
  } catch {
    // already gone, or not removable: fail open
  }
}

/**
 * Claims `<id>.pid` for this process, replacing the stale content `expected` (null if
 * the caller saw no file): rename aside, verify, exclusive create, delete the aside.
 * Throws `ClaimError` when another claimer won and `ClaimFsError` when a file-system
 * failure stopped the claim. `between` runs after the rename-aside, for tests of the
 * race; `rename` replaces `fs.renameSync`, so tests can fail the restore.
 */
export function claim(
  dir: string,
  id: string,
  expected: string | null,
  between?: () => void,
  rename?: (from: string, to: string) => void,
  fs: Fs = realFs,
): void {
  const mv = rename ?? ((a: string, b: string) => fs.renameSync(a, b));
  const path = pidPath(dir, id);
  let aside: string | null = null;
  if (expected !== null || fs.existsSync(path)) {
    const target = `${path}.stale-${process.pid}-${randomBytes(4).toString("hex")}`;
    try {
      mv(path, target);
      aside = target;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new ClaimFsError(e);
      }
    }
  }
  between?.();
  if (aside !== null && readPid(aside, fs) !== expected) {
    // Another claimer's live file: put it back unless a new one exists, then fail.
    let left = "";
    if (!fs.existsSync(path)) {
      try {
        mv(aside, path);
      } catch (e) {
        log("restoring the pid file failed", e);
        left = ` (pid file left aside: ${describeError(e)})`;
      }
    }
    throw new ClaimError(`journal already claimed${left}`);
  }
  try {
    createPid(path, ownRecord(id), fs);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") {
      throw new ClaimError("journal already claimed");
    }
    // Not restoring the aside: it is the verified-stale record, a missing and a stale pid
    // file both mean "no owner", prune removes `.stale-*` after an hour, and a rename back
    // could overwrite a winning claimer's live file. createPid removed any partial file.
    throw new ClaimFsError(e);
  }
  if (aside !== null) removeFile(aside, fs);
}
