// Minimal append-only JSONL journal (contract/journal.md, runtime.md "Journal location").
//
// Events are queued and written by `flush` (write-behind); a write failure never fails a
// call (it sets `writeError`) and keeps the events queued.

import { basename, join } from "node:path";

import { type Clock, type Fs, realClock, realFs } from "./io.ts";
import { describeError, log } from "./log.ts";
import {
  type Claims,
  createPid,
  newClaims,
  ownRecord,
  pidPath,
  removeFile,
} from "./pidfile.ts";

export { dataRoot, projectDir, projectKey, projectPath } from "./config.ts";

import { projectDir } from "./config.ts";

export type JournalFields = Record<string, unknown>;

export class Journal {
  /** The `seq` of the last event; also `status.last_event`. */
  seq = 0;
  writeError: string | null = null;
  /** True while this journal's pid file was created (or claimed) by this process. */
  hasPid = false;
  private queue: string[] = [];
  private readonly dir: string;
  private readonly file: string;
  private readonly id: string;
  private readonly fs: Fs;
  private readonly clock: Clock;
  private readonly claims: Claims;

  /**
   * `seq` is the last event number already in the file (a resumed journal). `deps` default
   * to the project folder, the real file system and clock, and a claim set of its own.
   */
  constructor(
    interviewId: string,
    seq = 0,
    deps: { dir?: string; fs?: Fs; clock?: Clock; claims?: Claims } = {},
  ) {
    this.id = interviewId;
    this.seq = seq;
    this.fs = deps.fs ?? realFs;
    this.clock = deps.clock ?? realClock;
    this.claims = deps.claims ?? newClaims();
    this.dir = deps.dir ?? projectDir();
    this.file = join(this.dir, `${interviewId}.jsonl`);
  }

  /**
   * Creates the pid file exclusively, before the first event (REQ-52). Returns "created",
   * "taken" (the id exists: draw another) or `{ failed }` (any other failure; the caller
   * fails open). It has no side effects on this journal: the caller records a claim
   * (`adoptPidFile`) on "created" only.
   */
  createPidFile(): "created" | "taken" | { failed: unknown } {
    try {
      this.fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      createPid(pidPath(this.dir, this.id), ownRecord(this.id), this.fs);
      return "created";
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") return "taken";
      return { failed: e };
    }
  }

  /** Marks the pid file as claimed by this process (after a resume claim). */
  adoptPidFile(): void {
    this.hasPid = true;
    this.claims.note(this.id);
  }

  /** Removes this journal's pid file, if this process owns one. */
  removePidFile(): void {
    if (this.hasPid) removeFile(pidPath(this.dir, this.id), this.fs);
    this.hasPid = false;
    this.claims.drop(this.id);
  }

  /** Queues an event (write-behind); `flush` writes it. `seq` counts queued events too. */
  append(kind: string, fields: JournalFields): void {
    this.seq += 1;
    const event = {
      v: 3,
      ts: new Date(this.clock()).toISOString(),
      seq: this.seq,
      kind,
      ...fields,
    };
    this.queue.push(JSON.stringify(event));
  }

  /** Drops the last queued event (it was not written), so a refused action leaves no trace. */
  retractLast(): void {
    if (this.queue.length === 0) return;
    this.queue.pop();
    this.seq -= 1;
  }

  /**
   * Writes the queued events in order. On failure they stay queued for the next flush and
   * `writeError` is set; a later successful write clears it.
   */
  flush(): void {
    if (this.queue.length === 0) return;
    try {
      this.fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      this.fs.appendFileSync(this.file, `${this.queue.join("\n")}\n`, {
        mode: 0o600,
      });
      this.queue = [];
      this.writeError = null;
    } catch (e) {
      log("journal write failed", e);
      this.writeError = describeError(e);
    }
  }

  /**
   * Moves the journal to `archive/` (renamed, not copied; REQ-23). Fails open: a failure
   * sets `writeError` and leaves the journal where it is.
   */
  archive(): void {
    this.flush();
    // Events still queued mean the journal is not on disk: no rename is attempted.
    if (this.queue.length > 0 || !this.fs.existsSync(this.file)) return;
    try {
      const dest = join(this.dir, "archive");
      this.fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
      this.fs.renameSync(this.file, join(dest, basename(this.file)));
    } catch (e) {
      log("journal archive failed", e);
      this.writeError = describeError(e);
    }
  }
}
