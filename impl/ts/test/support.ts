// Shared test support: the one journal-line builder and the one journal-file builder.
// Test files import from here instead of keeping their own copies.

import { utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The `ts` of an `ev` line unless `extra` gives another. */
export const EV_TS = "2026-12-01T00:00:00.000Z";

/**
 * One journal line (no newline): `{ v: 3, ts: EV_TS, seq, kind, ...extra }`. `extra` may
 * override `v` or `ts` (they keep their place at the front; `v: undefined` drops `v`).
 */
export const ev = (seq: number, kind: string, extra: object = {}): string =>
  JSON.stringify({ v: 3, ts: EV_TS, seq, kind, ...extra });

/** What `writeJournal` puts in a journal file. */
export interface JournalSpec {
  /** The suspend line's `by`; null writes no suspend line. Ignored when `torn`. */
  by: string | null;
  /** How long before `now` the events happened (their `ts`). */
  eventAgeMs: number;
  /** How long before `now` the file was last changed; omitted leaves the mtime alone. */
  mtimeAgeMs?: number;
  /** Ends the file with a suspend line cut off mid-way (an unreadable suspend). */
  torn?: boolean;
  /** Adds an `end` line after the suspend line. */
  end?: boolean;
  /** The clock in ms; defaults to Date.now(). */
  now?: number;
}

/**
 * Writes `<dir>/<name>.jsonl`: a `start` line, then (unless `by` is null) a `suspend` line,
 * then an optional `end` line, all stamped `now - eventAgeMs`. Returns the file's path.
 */
export function writeJournal(
  dir: string,
  name: string,
  spec: JournalSpec,
): string {
  const now = spec.now ?? Date.now();
  const ts = new Date(now - spec.eventAgeMs).toISOString();
  let text = `${ev(1, "start", { ts })}\n`;
  if (spec.torn) {
    text += `{"v":3,"ts":"${ts}","seq":2,"kind":"suspend","by":"sess`;
  } else if (spec.by !== null) {
    text += `${ev(2, "suspend", { ts, by: spec.by })}\n`;
    if (spec.end) text += `${ev(3, "end", { ts })}\n`;
  }
  const f = join(dir, `${name}.jsonl`);
  writeFileSync(f, text);
  if (spec.mtimeAgeMs !== undefined) {
    const t = (now - spec.mtimeAgeMs) / 1000;
    utimesSync(f, t, t);
  }
  return f;
}
