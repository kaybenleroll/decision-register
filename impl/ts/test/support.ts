// Shared test support: the per-test sandbox (fresh directories under os.tmpdir(), the
// environment restored, everything removed when the test ends, pass or fail), the one
// journal-line builder and the one journal-file builder. Test files import from here
// instead of keeping their own copies.

import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, type TestContext } from "node:test";

import contract from "../../../contract/tools.json" with { type: "json" };
import { projectDir } from "../src/journal.ts";
import { clearClaims } from "../src/pidfile.ts";

const envKept = new WeakSet<TestContext>();

/**
 * Snapshots process.env (once per test) and puts back exactly those keys and values when
 * the test ends, pass or fail. Call it before the test changes any variable.
 */
export function keepEnv(t: TestContext): void {
  if (envKept.has(t)) return;
  envKept.add(t);
  const before = { ...process.env };
  t.after(() => {
    for (const k of Object.keys(process.env)) {
      if (!Object.hasOwn(before, k)) delete process.env[k];
    }
    for (const [k, v] of Object.entries(before)) {
      if (process.env[k] !== v) process.env[k] = v;
    }
  });
}

/** Removes a directory tree, first making its directories writable if a test locked one. */
function removeTree(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
    return;
  } catch {
    // a directory left read-only (chmod 0o500) by a failed test: unlock and retry
  }
  chmodSync(dir, 0o700);
  for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (e.isDirectory()) chmodSync(join(e.parentPath, e.name), 0o700);
  }
  rmSync(dir, { recursive: true, force: true });
}

/** A fresh directory under os.tmpdir(), removed when the test ends (pass or fail). */
export function tempDir(t: TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => removeTree(dir));
  return dir;
}

/**
 * Gives this test its own data and project directories under os.tmpdir() (as
 * CLAUDE_PLUGIN_DATA and CLAUDE_PROJECT_DIR), unsets CLAUDE_CODE_SESSION_ID, and when the
 * test ends restores process.env, forgets the pid-file claims this process made and
 * removes both directories. Returns the journal directory, projectDir(). Calling it
 * again in the same test gives a second, separate pair.
 */
export function sandbox(t: TestContext, prefix = "reg"): string {
  keepEnv(t);
  process.env["CLAUDE_PLUGIN_DATA"] = tempDir(t, `${prefix}-data-`);
  process.env["CLAUDE_PROJECT_DIR"] = tempDir(t, `${prefix}-proj-`);
  delete process.env["CLAUDE_CODE_SESSION_ID"];
  t.after(clearClaims);
  return projectDir();
}

/** Runs sandbox() before every test of the file that calls it (call it at module level). */
export function sandboxEach(prefix = "reg"): void {
  beforeEach((t) => {
    sandbox(t as TestContext, prefix);
  });
}

/**
 * The tool_schema version a current plugin sends to begin_interview and skill_started, read
 * from the contract (contract/tools.json), which the server also implements. A test of a
 * mismatching plugin uses another, named value (tools.test.ts: OLD_TOOL_SCHEMA).
 */
export const TOOL_SCHEMA: number = contract.tool_schema;

/**
 * A pid that no process can hold: Linux caps pid_max at 2 ** 22 (4194304), so a pid file
 * naming 2 ** 30 always has a dead owner, whatever else runs on the machine.
 */
export const DEAD_PID = 2 ** 30;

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
