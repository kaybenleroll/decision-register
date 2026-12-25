import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import {
  PRUNE_AGE_MS,
  prune,
  STALE_AGE_MS,
  suspendedFate,
} from "../src/store.ts";

const base = join(process.cwd(), ".scratch");
mkdirSync(base, { recursive: true });
const DAY = 24 * 3600;

function seed(file: string, ageS: number): string {
  writeFileSync(file, "x\n");
  const t = Date.now() / 1000 - ageS;
  utimesSync(file, t, t);
  return file;
}

test("prune removes old archives, journals, orphans and old stale files only", () => {
  const dir = mkdtempSync(join(base, "prune-"));
  mkdirSync(join(dir, "archive"));
  const oldArc = seed(join(dir, "archive", "a.jsonl"), 31 * DAY);
  const newArc = seed(join(dir, "archive", "b.jsonl"), 29 * DAY);
  const oldJ = seed(join(dir, "c.jsonl"), 31 * DAY);
  const newJ = seed(join(dir, "d.jsonl"), 5 * DAY);
  const orphan = seed(join(dir, "e.pid"), 31 * DAY);
  const young = seed(join(dir, "f.pid"), 29 * DAY);
  const oldStale = seed(join(dir, "f.pid.stale-1-aa"), 7200);
  const newStale = seed(join(dir, "f.pid.stale-2-aa"), 600);
  const keptPid = seed(join(dir, "d.pid"), 31 * DAY);
  prune(dir, Date.now());
  for (const f of [oldArc, oldJ, orphan, oldStale]) {
    assert.ok(!existsSync(f), f);
  }
  for (const f of [newArc, newJ, young, newStale, keptPid]) {
    assert.ok(existsSync(f), f);
  }
});

test("prune on a missing directory does nothing", () => {
  const parent = mkdtempSync(join(base, "prune-missing-"));
  const missing = join(parent, "no-such-dir");
  prune(missing, Date.now());
  assert.equal(
    existsSync(missing),
    false,
    "prune must not create the directory",
  );
  assert.deepEqual(readdirSync(parent), []);
});

test("suspendedFate classifies without deleting; prune deletes only the expired", () => {
  const dir = mkdtempSync(join(base, "fate-"));
  const at = Date.parse("2026-11-01T00:00:00.000Z");
  const ts = new Date(at).toISOString();
  const f = join(dir, "a.jsonl");
  writeFileSync(
    f,
    `${JSON.stringify({ v: 3, ts, seq: 1, kind: "start" })}\n${JSON.stringify({ v: 3, ts, seq: 2, kind: "suspend", by: "session_change" })}\n`,
  );
  assert.equal(suspendedFate(f, at + PRUNE_AGE_MS), "keep");
  assert.equal(suspendedFate(f, at + PRUNE_AGE_MS + 1), "expired");
  assert.ok(existsSync(f), "the classifier never deletes");
  prune(dir, at + PRUNE_AGE_MS);
  assert.ok(existsSync(f));
  prune(dir, at + PRUNE_AGE_MS + 1);
  assert.ok(!existsSync(f));
  const g = seed(join(dir, "b.jsonl"), 0);
  assert.equal(suspendedFate(g, Date.now()), "byMtime");
});

// A real journal: a start line, then (unless `by` is null) a suspend line. The suspend
// event age and the file mtime are separate arguments, so they can disagree (REQ-99).
function journal(
  dir: string,
  name: string,
  by: "user" | "session_change" | null,
  eventAgeMs: number,
  mtimeAgeMs: number,
  torn = false,
): string {
  const now = Date.now();
  const ts = new Date(now - eventAgeMs).toISOString();
  const start = JSON.stringify({ v: 3, ts, seq: 1, kind: "start" });
  let text: string;
  if (torn) {
    text = `${start}\n{"v":3,"ts":"${ts}","seq":2,"kind":"suspend","by":"sess`;
  } else if (by === null) {
    text = `${start}\n`;
  } else {
    text = `${start}\n${JSON.stringify({ v: 3, ts, seq: 2, kind: "suspend", by })}\n`;
  }
  const f = join(dir, `${name}.jsonl`);
  writeFileSync(f, text);
  const t = (now - mtimeAgeMs) / 1000;
  utimesSync(f, t, t);
  return f;
}

const DAY_MS = DAY * 1000;

test("prune: suspended journals expire by their event, not their mtime (they disagree)", () => {
  const dir = mkdtempSync(join(base, "prune-susp-"));
  const userOldMtime = journal(dir, "u", "user", 100 * DAY_MS, 400 * DAY_MS);
  const scOldMtimeRecentEvent = journal(
    dir,
    "a",
    "session_change",
    5 * DAY_MS,
    400 * DAY_MS,
  );
  const scRecentMtimeOldEvent = journal(
    dir,
    "b",
    "session_change",
    40 * DAY_MS,
    1 * DAY_MS,
  );
  const scOldBoth = journal(
    dir,
    "c",
    "session_change",
    40 * DAY_MS,
    400 * DAY_MS,
  );
  const tornOldMtime = journal(
    dir,
    "t",
    null,
    100 * DAY_MS,
    400 * DAY_MS,
    true,
  );
  const ended = join(dir, "e.jsonl");
  const ts = new Date(Date.now() - 5 * DAY_MS).toISOString();
  writeFileSync(
    ended,
    `${JSON.stringify({ v: 3, ts, seq: 1, kind: "start" })}\n${JSON.stringify({ v: 3, ts, seq: 2, kind: "suspend", by: "user" })}\n${JSON.stringify({ v: 3, ts, seq: 3, kind: "end" })}\n`,
  );
  const old = (Date.now() - 400 * DAY_MS) / 1000;
  utimesSync(ended, old, old);
  const unfinishedOld = journal(dir, "o", null, 0, 31 * DAY_MS);
  const unfinishedRecent = journal(dir, "r", null, 100 * DAY_MS, 5 * DAY_MS);
  prune(dir, Date.now());
  for (const f of [
    userOldMtime,
    scOldMtimeRecentEvent,
    tornOldMtime,
    unfinishedRecent,
  ]) {
    assert.ok(existsSync(f), `kept: ${f}`);
  }
  for (const f of [scRecentMtimeOldEvent, scOldBoth, ended, unfinishedOld]) {
    assert.ok(!existsSync(f), `removed: ${f}`);
  }
});

test("prune: suspend-event comparison is exact (kept at 30 days, removed one ms later; user never)", () => {
  const dir = mkdtempSync(join(base, "prune-evt-"));
  const at = Date.parse("2026-11-01T00:00:00.000Z");
  const ts = new Date(at).toISOString();
  const mk = (name: string, by: string) => {
    const f = join(dir, `${name}.jsonl`);
    writeFileSync(
      f,
      `${JSON.stringify({ v: 3, ts, seq: 1, kind: "start" })}\n${JSON.stringify({ v: 3, ts, seq: 2, kind: "suspend", by })}\n`,
    );
    const old = (at - 400 * DAY_MS) / 1000;
    utimesSync(f, old, old);
    return f;
  };
  const sc = mk("sc", "session_change");
  const user = mk("user", "user");
  prune(dir, at + PRUNE_AGE_MS - 1);
  assert.ok(existsSync(sc));
  prune(dir, at + PRUNE_AGE_MS);
  assert.ok(existsSync(sc));
  prune(dir, at + PRUNE_AGE_MS + 1);
  assert.ok(!existsSync(sc));
  prune(dir, at + 3650 * DAY_MS);
  assert.ok(existsSync(user));
});

test("prune: mtime comparison for unfinished journals and archives is exact", () => {
  for (const kind of ["journal", "archive"]) {
    const dir = mkdtempSync(join(base, "prune-mt-"));
    mkdirSync(join(dir, "archive"));
    const f =
      kind === "journal"
        ? journal(dir, "j", null, 0, 0)
        : seed(join(dir, "archive", "a.jsonl"), 0);
    const m = statSync(f).mtimeMs;
    prune(dir, m + PRUNE_AGE_MS - 1);
    assert.ok(existsSync(f), `just under: ${kind}`);
    prune(dir, m + PRUNE_AGE_MS);
    assert.ok(existsSync(f), `at the limit: ${kind}`);
    prune(dir, m + PRUNE_AGE_MS + 1);
    assert.ok(!existsSync(f), `just over: ${kind}`);
  }
});

test("prune: stale pid comparison is exact, and a stale pid next to a live journal is removed", () => {
  const dir = mkdtempSync(join(base, "prune-stale-"));
  journal(dir, "f", null, 0, 0);
  const stale = seed(join(dir, "f.pid.stale-1-aa"), 0);
  const pid = seed(join(dir, "f.pid"), 0);
  const m = statSync(stale).mtimeMs;
  prune(dir, m + STALE_AGE_MS - 1);
  assert.ok(existsSync(stale), "just under");
  prune(dir, m + STALE_AGE_MS);
  assert.ok(existsSync(stale), "at the limit");
  prune(dir, m + STALE_AGE_MS + 1);
  assert.ok(!existsSync(stale), "just over");
  assert.ok(existsSync(pid), "live pid file beside its journal stays");
});
