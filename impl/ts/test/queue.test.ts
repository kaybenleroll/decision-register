import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { Journal, projectDir } from "../src/journal.ts";
import { sandboxEach } from "./support.ts";

// Every test gets fresh data and project directories, removed when it ends.
sandboxEach("queue");

const seqs = (file: string): number[] =>
  readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l).seq);

test("events are queued until flush, in order, with seq counting queued events", () => {
  const j = new Journal("iv-q1");
  j.append("start", {});
  j.append("hook", {});
  const file = join(projectDir(), "iv-q1.jsonl");
  assert.ok(!existsSync(file));
  assert.equal(j.seq, 2);
  j.flush();
  assert.deepEqual(seqs(file), [1, 2]);
  j.append("stop", {});
  j.flush();
  assert.deepEqual(seqs(file), [1, 2, 3]);
});

/** A journal with two queued events whose file path is blocked by a directory, after one failed flush. */
function failedFlush(id: string): { j: Journal; dir: string; blocker: string } {
  const j = new Journal(id);
  const dir = projectDir();
  // A directory where the journal file goes makes the append fail for any user.
  const blocker = join(dir, `${id}.jsonl`);
  mkdirSync(blocker, { recursive: true });
  j.append("start", {});
  j.append("hook", {});
  j.flush();
  return { j, dir, blocker };
}

test("a failed flush sets writeError", () => {
  const { j } = failedFlush("iv-q2");
  assert.equal(j.writeError, "EISDIR (open)");
});

test("archive with queued events attempts no rename", () => {
  const { j, dir } = failedFlush("iv-q2");
  j.archive(); // queued events: no rename attempted
  assert.ok(!existsSync(join(dir, "archive", "iv-q2.jsonl")));
});

test("a flush after a failed flush clears writeError", () => {
  const { j, blocker } = failedFlush("iv-q2");
  rmdirSync(blocker);
  j.flush();
  assert.equal(j.writeError, null);
});

test("a flush after a failed flush writes the kept events in order", () => {
  const { j, dir, blocker } = failedFlush("iv-q2");
  rmdirSync(blocker);
  j.flush();
  assert.deepEqual(seqs(join(dir, "iv-q2.jsonl")), [1, 2]);
});

test("archive after a recovered flush moves the journal", () => {
  const { j, dir, blocker } = failedFlush("iv-q2");
  rmdirSync(blocker);
  j.flush();
  j.archive();
  assert.ok(existsSync(join(dir, "archive", "iv-q2.jsonl")));
});

const eventsIn = (file: string): Record<string, unknown>[] =>
  readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));

test("flush of an empty queue creates no file", () => {
  const j = new Journal("iv-q3");
  j.flush();
  assert.equal(existsSync(projectDir()), false);
  assert.equal(j.writeError, null);
  assert.equal(j.seq, 0);
});

test("a Journal built with a seq continues numbering from it", () => {
  const j = new Journal("iv-q4", 5);
  assert.equal(j.seq, 5);
  j.append("resume", {});
  assert.equal(j.seq, 6);
  j.flush();
  assert.deepEqual(seqs(join(projectDir(), "iv-q4.jsonl")), [6]);
});

test("extra fields are merged into the written event after v, ts, seq and kind", () => {
  const j = new Journal("iv-q5");
  j.append("item", { id: "q1", text: "t" });
  j.flush();
  const [e] = eventsIn(join(projectDir(), "iv-q5.jsonl"));
  assert.deepEqual(Object.keys(e ?? {}), [
    "v",
    "ts",
    "seq",
    "kind",
    "id",
    "text",
  ]);
  assert.equal(typeof e?.["ts"], "string");
  assert.deepEqual(
    { ...e, ts: "" },
    {
      v: 3,
      ts: "",
      seq: 1,
      kind: "item",
      id: "q1",
      text: "t",
    },
  );
});

test("retractLast on an empty queue keeps seq", () => {
  const j = new Journal("iv-q6", 3);
  j.retractLast();
  assert.equal(j.seq, 3);
  j.flush();
  assert.equal(existsSync(join(projectDir(), "iv-q6.jsonl")), false);
});

test("retractLast drops the last queued event and its seq; the event is never written", () => {
  const j = new Journal("iv-q7");
  j.append("start", {});
  j.append("suspend", { by: "user" });
  j.retractLast();
  assert.equal(j.seq, 1);
  j.append("hook", { tool: "note_prompt" });
  assert.equal(j.seq, 2);
  j.flush();
  assert.deepEqual(
    eventsIn(join(projectDir(), "iv-q7.jsonl")).map((e) => [
      e["kind"],
      e["seq"],
    ]),
    [
      ["start", 1],
      ["hook", 2],
    ],
  );
});
