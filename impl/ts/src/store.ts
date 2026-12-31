// The project folder as a store of journals: finding the unfinished ones and archiving.
// An unfinished journal has no `end` event and no live owner (journal.md, runtime.md).

import { join } from "node:path";

import { clockOffsetMs } from "./config.ts";
import { type Fs, realFs } from "./io.ts";
import { log } from "./log.ts";

import {
  type Claims,
  newClaims,
  ownerAlive,
  pidPath,
  readPid,
  removeFile,
} from "./pidfile.ts";

export interface JournalInfo {
  id: string;
  /** The `seq` of the last valid event (a v1 line counts as its line number). */
  lastEvent: number;
  /** Modification time, milliseconds. */
  mtimeMs: number;
  /** Whether a live process owns it (pid file, pid exists, same start time). */
  alive: boolean;
}

/** Who suspended a journal (journal.md `suspend`). */
export type SuspendedBy = "user" | "session_change";

/** What a tolerant scan of a journal's text finds. */
export interface TextScan {
  /** Whether any `end` event exists. */
  ended: boolean;
  /** The `seq` of the last valid event (a v1 line counts as its line number). */
  lastEvent: number;
  /** True iff the last lifecycle event (start, engage, resume, restore, suspend, end) is `suspend`. */
  suspended: boolean;
  /** `by` of the last `suspend` event; `user` when it cannot be read (REQ-99). */
  suspendedBy: SuspendedBy;
  /** `ts` of the last `suspend` event; null when it cannot be read. */
  suspendedAt: string | null;
}

const LIFECYCLE: readonly string[] = [
  "start",
  "engage",
  "resume",
  "restore",
  "suspend",
  "end",
];
/** A line that fails to parse but is recognisably a `suspend` event (torn or damaged). */
const SUSPEND_MARK = /"kind"\s*:\s*"suspend"/;

/**
 * Tolerant scan of a journal's text: whether it has an `end` event, its last `seq` and
 * whether it is suspended (its last lifecycle event is `suspend`, REQ-27, REQ-95).
 */
export function scanText(text: string): TextScan {
  let ended = false;
  let lastEvent = 0;
  let lastLifecycle: string | null = null;
  let suspendedBy: SuspendedBy = "user";
  let suspendedAt: string | null = null;
  for (const [i, line] of text.split("\n").entries()) {
    try {
      const e: unknown = JSON.parse(line);
      if (typeof e !== "object" || e === null) continue;
      const o = e as Record<string, unknown>;
      const kind = o["kind"];
      if (kind === "end") ended = true;
      if (typeof kind === "string" && LIFECYCLE.includes(kind)) {
        lastLifecycle = kind;
        if (kind === "suspend") {
          suspendedBy =
            o["by"] === "session_change" ? "session_change" : "user";
          suspendedAt = typeof o["ts"] === "string" ? o["ts"] : null;
        }
      }
      lastEvent = typeof o["seq"] === "number" ? o["seq"] : i + 1;
    } catch {
      // blank, torn or invalid: skipped here; replay reports it. A damaged suspend line
      // still marks the journal suspended, by the user, with no readable time.
      if (SUSPEND_MARK.test(line)) {
        lastLifecycle = "suspend";
        suspendedBy = "user";
        suspendedAt = null;
      }
    }
  }
  return {
    ended,
    lastEvent,
    suspended: lastLifecycle === "suspend",
    suspendedBy,
    suspendedAt,
  };
}

function journalNames(dir: string, fs: Fs): string[] {
  try {
    return fs.readdirSync(dir).filter((n) => n.endsWith(".jsonl"));
  } catch {
    return [];
  }
}

/** A journal the shared scan kept: its id, scan, mtime and whether a live server owns it. */
interface Scanned {
  id: string;
  scan: TextScan;
  mtimeMs: number;
  alive: boolean;
}

/**
 * The one scan loop of scanUnfinished and scanSuspended: every readable `<id>.jsonl` in
 * `dir` except `ownId` whose scan `keep` accepts. An unreadable journal is skipped.
 */
function scanJournals(
  dir: string,
  ownId: string | null,
  keep: (scan: TextScan) => boolean,
  fs: Fs,
  claims: Claims,
): Scanned[] {
  const found: Scanned[] = [];
  for (const name of journalNames(dir, fs)) {
    const id = name.slice(0, -".jsonl".length);
    if (id === ownId) continue;
    try {
      const file = join(dir, name);
      const scan = scanText(fs.readFileSync(file, "utf8"));
      if (!keep(scan)) continue;
      const mtimeMs = fs.statSync(file).mtimeMs;
      const alive = ownerAlive(readPid(pidPath(dir, id), fs), claims.holds(id));
      found.push({ id, scan, mtimeMs, alive });
    } catch {
      // unreadable: not offered or listed
    }
  }
  return found;
}

/**
 * Every journal in `dir` (not the archive) without an `end` event that is not suspended,
 * except `ownId`, which is this server's own interview. Most recently modified first,
 * ties by id ascending.
 */
export function scanUnfinished(
  dir: string,
  ownId: string | null,
  fs: Fs = realFs,
  claims: Claims = newClaims(),
): JournalInfo[] {
  const found: JournalInfo[] = scanJournals(
    dir,
    ownId,
    (scan) => !scan.ended && !scan.suspended,
    fs,
    claims,
  ).map(({ id, scan, mtimeMs, alive }) => ({
    id,
    lastEvent: scan.lastEvent,
    mtimeMs,
    alive,
  }));
  return found.sort((a, b) =>
    a.mtimeMs !== b.mtimeMs ? b.mtimeMs - a.mtimeMs : a.id < b.id ? -1 : 1,
  );
}

/** A suspended journal (REQ-95). */
export interface SuspendedInfo extends JournalInfo {
  by: SuspendedBy;
  /** RFC 3339 UTC `ts` of the last `suspend` event (the file's mtime if unreadable). */
  at: string;
}

/**
 * Every suspended journal in `dir` except `ownId`, most recently suspended first, ties
 * by id ascending.
 */
export function scanSuspended(
  dir: string,
  ownId: string | null,
  fs: Fs = realFs,
  claims: Claims = newClaims(),
): SuspendedInfo[] {
  const found: SuspendedInfo[] = scanJournals(
    dir,
    ownId,
    (scan) => !scan.ended && scan.suspended,
    fs,
    claims,
  ).map(({ id, scan, mtimeMs, alive }) => ({
    id,
    lastEvent: scan.lastEvent,
    mtimeMs,
    alive,
    by: scan.suspendedBy,
    at: scan.suspendedAt ?? new Date(mtimeMs).toISOString(),
  }));
  const time = (j: SuspendedInfo): number => {
    const t = Date.parse(j.at);
    return Number.isNaN(t) ? j.mtimeMs : t;
  };
  return found.sort((a, b) =>
    time(a) !== time(b) ? time(b) - time(a) : a.id < b.id ? -1 : 1,
  );
}

/** Moves `<id>.jsonl` to `archive/` and removes its pid file; throws on a failed move. */
export function archiveJournal(dir: string, id: string, fs: Fs = realFs): void {
  const archive = join(dir, "archive");
  fs.mkdirSync(archive, { recursive: true, mode: 0o700 });
  fs.renameSync(join(dir, `${id}.jsonl`), join(archive, `${id}.jsonl`));
  removeFile(pidPath(dir, id), fs);
}

/**
 * How old an archive, unfinished journal or orphan pid file must be before start-up prune removes it
 * (REQ-61, REQ-99: 30 days). No override: the age is part of the contract, and tests age files
 * with utimes or REGISTER_CLOCK_OFFSET_SECONDS instead.
 */
export const PRUNE_AGE_MS = 30 * 24 * 3600 * 1000;
/**
 * How old a `.stale-*` pid file left by an interrupted claim must be before prune removes it (one
 * hour, contract/runtime.md). No override, for the same reason as PRUNE_AGE_MS.
 */
export const STALE_AGE_MS = 3600 * 1000;

/** The server clock in ms: the real clock plus `REGISTER_CLOCK_OFFSET_SECONDS` (test-only). */
export function clockMs(): number {
  return Date.now() + clockOffsetMs();
}

function ageMs(file: string, nowMs: number, fs: Fs): number | null {
  try {
    return nowMs - fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
}

/** What start-up pruning does with a journal file; see `suspendedFate`. */
export type SuspendedFate = "keep" | "expired" | "byMtime";

/**
 * Classifies a journal for pruning (REQ-99); reads and scans only, never deletes.
 * "keep": suspended and not expired (a user suspend never expires, a session-change
 * suspend lasts 30 days from its event; one whose event cannot be read counts as a user
 * suspend), so the mtime rule does not apply. "expired": a session-change suspend older
 * than 30 days by its event, to be removed. "byMtime": unreadable, ended or not
 * suspended, so the ordinary mtime rule applies.
 */
export function suspendedFate(
  file: string,
  nowMs: number,
  fs: Fs = realFs,
): SuspendedFate {
  let scan: TextScan;
  try {
    scan = scanText(fs.readFileSync(file, "utf8"));
  } catch {
    return "byMtime";
  }
  if (scan.ended || !scan.suspended) return "byMtime";
  const at =
    scan.suspendedAt === null ? Number.NaN : Date.parse(scan.suspendedAt);
  if (
    scan.suspendedBy === "session_change" &&
    !Number.isNaN(at) &&
    nowMs - at > PRUNE_AGE_MS
  ) {
    return "expired";
  }
  return "keep";
}

/** Runs the start-up prune; any failure (even building its arguments) is logged and ignored. */
export function safePrune(run: () => void): void {
  try {
    run();
  } catch (e) {
    log("start-up prune failed", e);
  }
}

/**
 * Start-up pruning (REQ-61): archives and unfinished journals older than 30 days by
 * modification time (suspended journals by their suspend event, REQ-99); `<id>.pid` and `<id>.pid.stale-*` older than 30 days whose journal is
 * gone; any `.stale-*` older than one hour. Fails open: errors are ignored.
 */
export function prune(dir: string, nowMs: number, fs: Fs = realFs): void {
  const remove = (file: string, limit: number): void => {
    const age = ageMs(file, nowMs, fs);
    if (age !== null && age > limit) removeFile(file, fs);
  };
  const list = (d: string): string[] => {
    try {
      return fs.readdirSync(d);
    } catch {
      return [];
    }
  };
  for (const name of list(join(dir, "archive"))) {
    if (name.endsWith(".jsonl")) {
      remove(join(dir, "archive", name), PRUNE_AGE_MS);
    }
  }
  const names = list(dir);
  const journals = new Set(names.filter((n) => n.endsWith(".jsonl")));
  for (const name of names) {
    const file = join(dir, name);
    if (name.endsWith(".jsonl")) {
      const fate = suspendedFate(file, nowMs, fs);
      if (fate === "expired") removeFile(file, fs);
      else if (fate === "byMtime") remove(file, PRUNE_AGE_MS);
      continue;
    }
    const m = /^(.*)\.pid(\.stale-.*)?$/.exec(name);
    if (m === null) continue;
    if (m[2] !== undefined) remove(file, STALE_AGE_MS);
    if (!journals.has(`${m[1]}.jsonl`)) remove(file, PRUNE_AGE_MS);
  }
}
