import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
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
import { tempDir, writeJournal } from "./support.ts";

const DAY = 24 * 3600;

function seed(file: string, ageS: number): string {
  writeFileSync(file, "x\n");
  const t = Date.now() / 1000 - ageS;
  utimesSync(file, t, t);
  return file;
}

test("prune removes an archive older than the age limit", (t) => {
  const dir = tempDir(t, "prune-");
  mkdirSync(join(dir, "archive"));
  const f = seed(join(dir, "archive", "a.jsonl"), 31 * DAY);
  prune(dir, Date.now());
  assert.ok(!existsSync(f));
});

test("prune keeps an archive younger than the age limit", (t) => {
  const dir = tempDir(t, "prune-");
  mkdirSync(join(dir, "archive"));
  const f = seed(join(dir, "archive", "b.jsonl"), 29 * DAY);
  prune(dir, Date.now());
  assert.ok(existsSync(f));
});

test("prune removes a journal older than the age limit", (t) => {
  const dir = tempDir(t, "prune-");
  const f = seed(join(dir, "c.jsonl"), 31 * DAY);
  prune(dir, Date.now());
  assert.ok(!existsSync(f));
});

test("prune keeps a journal younger than the age limit", (t) => {
  const dir = tempDir(t, "prune-");
  const f = seed(join(dir, "d.jsonl"), 5 * DAY);
  prune(dir, Date.now());
  assert.ok(existsSync(f));
});

test("prune removes an old pid file with no journal", (t) => {
  const dir = tempDir(t, "prune-");
  const f = seed(join(dir, "e.pid"), 31 * DAY);
  prune(dir, Date.now());
  assert.ok(!existsSync(f));
});

test("prune keeps a young pid file with no journal", (t) => {
  const dir = tempDir(t, "prune-");
  const f = seed(join(dir, "f.pid"), 29 * DAY);
  prune(dir, Date.now());
  assert.ok(existsSync(f));
});

test("prune removes a stale pid file older than the stale age limit", (t) => {
  const dir = tempDir(t, "prune-");
  const f = seed(join(dir, "f.pid.stale-1-aa"), 7200);
  prune(dir, Date.now());
  assert.ok(!existsSync(f));
});

test("prune keeps a stale pid file younger than the stale age limit", (t) => {
  const dir = tempDir(t, "prune-");
  const f = seed(join(dir, "f.pid.stale-2-aa"), 600);
  prune(dir, Date.now());
  assert.ok(existsSync(f));
});

test("prune keeps an old pid file whose journal exists", (t) => {
  const dir = tempDir(t, "prune-");
  seed(join(dir, "d.jsonl"), 5 * DAY);
  const f = seed(join(dir, "d.pid"), 31 * DAY);
  prune(dir, Date.now());
  assert.ok(existsSync(f));
});

test("prune on a missing directory does nothing", (t) => {
  const parent = tempDir(t, "prune-missing-");
  const missing = join(parent, "no-such-dir");
  prune(missing, Date.now());
  assert.equal(
    existsSync(missing),
    false,
    "prune must not create the directory",
  );
  assert.deepEqual(readdirSync(parent), []);
});

test("suspendedFate classifies without deleting; prune deletes only the expired", (t) => {
  const dir = tempDir(t, "fate-");
  const at = Date.parse("2026-11-01T00:00:00.000Z");
  const f = writeJournal(dir, "a", {
    by: "session_change",
    now: at,
    eventAgeMs: 0,
  });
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

const DAY_MS = DAY * 1000;

test("prune: suspended journals expire by their event, not their mtime (they disagree)", (t) => {
  const dir = tempDir(t, "prune-susp-");
  const userOldMtime = writeJournal(dir, "u", {
    by: "user",
    eventAgeMs: 100 * DAY_MS,
    mtimeAgeMs: 400 * DAY_MS,
  });
  const scOldMtimeRecentEvent = writeJournal(dir, "a", {
    by: "session_change",
    eventAgeMs: 5 * DAY_MS,
    mtimeAgeMs: 400 * DAY_MS,
  });
  const scRecentMtimeOldEvent = writeJournal(dir, "b", {
    by: "session_change",
    eventAgeMs: 40 * DAY_MS,
    mtimeAgeMs: 1 * DAY_MS,
  });
  const scOldBoth = writeJournal(dir, "c", {
    by: "session_change",
    eventAgeMs: 40 * DAY_MS,
    mtimeAgeMs: 400 * DAY_MS,
  });
  const tornOldMtime = writeJournal(dir, "t", {
    by: null,
    eventAgeMs: 100 * DAY_MS,
    mtimeAgeMs: 400 * DAY_MS,
    torn: true,
  });
  const ended = writeJournal(dir, "e", {
    by: "user",
    eventAgeMs: 5 * DAY_MS,
    mtimeAgeMs: 400 * DAY_MS,
    end: true,
  });
  const unfinishedOld = writeJournal(dir, "o", {
    by: null,
    eventAgeMs: 0,
    mtimeAgeMs: 31 * DAY_MS,
  });
  const unfinishedRecent = writeJournal(dir, "r", {
    by: null,
    eventAgeMs: 100 * DAY_MS,
    mtimeAgeMs: 5 * DAY_MS,
  });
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

test("prune: suspend-event comparison is exact (kept at 30 days, removed one ms later; user never)", (t) => {
  const dir = tempDir(t, "prune-evt-");
  const at = Date.parse("2026-11-01T00:00:00.000Z");
  const old = { now: at, eventAgeMs: 0, mtimeAgeMs: 400 * DAY_MS };
  const sc = writeJournal(dir, "sc", { by: "session_change", ...old });
  const user = writeJournal(dir, "user", { by: "user", ...old });
  prune(dir, at + PRUNE_AGE_MS - 1);
  assert.ok(existsSync(sc));
  prune(dir, at + PRUNE_AGE_MS);
  assert.ok(existsSync(sc));
  prune(dir, at + PRUNE_AGE_MS + 1);
  assert.ok(!existsSync(sc));
  prune(dir, at + 3650 * DAY_MS);
  assert.ok(existsSync(user));
});

test("prune: mtime comparison for unfinished journals and archives is exact", (t) => {
  for (const kind of ["journal", "archive"]) {
    const dir = tempDir(t, "prune-mt-");
    mkdirSync(join(dir, "archive"));
    const f =
      kind === "journal"
        ? writeJournal(dir, "j", { by: null, eventAgeMs: 0, mtimeAgeMs: 0 })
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

test("prune: stale pid comparison is exact, and a stale pid next to a live journal is removed", (t) => {
  const dir = tempDir(t, "prune-stale-");
  writeJournal(dir, "f", { by: null, eventAgeMs: 0, mtimeAgeMs: 0 });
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
