import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";

import { Journal, projectDir, projectKey } from "../src/journal.ts";

const base = join(process.cwd(), ".scratch");
mkdirSync(base, { recursive: true });
const data = mkdtempSync(join(base, "queue-data-"));
process.env["CLAUDE_PLUGIN_DATA"] = data;
process.env["CLAUDE_PROJECT_DIR"] = join(base, "queue-proj");

const seqs = (file: string): number[] =>
  readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l).seq);

test("events are queued until flush, in order, with seq counting queued events", () => {
  const j = new Journal("iv-q1");
  j.append("start", {});
  j.append("hook", {});
  const file = join(data, projectKey(), "iv-q1.jsonl");
  assert.ok(!existsSync(file));
  assert.equal(j.seq, 2);
  j.flush();
  assert.deepEqual(seqs(file), [1, 2]);
  j.append("stop", {});
  j.flush();
  assert.deepEqual(seqs(file), [1, 2, 3]);
});

test("a failed flush keeps the queue and sets writeError; a later flush writes in order", () => {
  const j = new Journal("iv-q2");
  const key = projectKey();
  const dir = join(data, key);
  // A directory where the journal file goes makes the append fail for any user.
  const blocker = join(dir, "iv-q2.jsonl");
  mkdirSync(blocker, { recursive: true });
  j.append("start", {});
  j.append("hook", {});
  j.flush();
  assert.equal(j.writeError, "EISDIR (open)");
  j.archive(); // queued events: no rename attempted
  assert.ok(!existsSync(join(dir, "archive", "iv-q2.jsonl")));
  rmdirSync(blocker);
  j.flush();
  assert.equal(j.writeError, null);
  assert.deepEqual(seqs(join(dir, "iv-q2.jsonl")), [1, 2]);
  j.archive();
  assert.ok(existsSync(join(dir, "archive", "iv-q2.jsonl")));
});

/**
 * Fresh data and project directories under the OS temp directory for one test; the
 * environment comes back and the folders go when the test ends.
 */
function isolate(t: TestContext): void {
  const keys = ["CLAUDE_PLUGIN_DATA", "CLAUDE_PROJECT_DIR"] as const;
  const before = keys.map((k) => process.env[k]);
  const made = keys.map((k) => {
    const d = mkdtempSync(join(tmpdir(), "queue-iso-"));
    process.env[k] = d;
    return d;
  });
  t.after(() => {
    keys.forEach((k, i) => {
      const v = before[i];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    });
    for (const d of made) rmSync(d, { recursive: true, force: true });
  });
}

const eventsIn = (file: string): Record<string, unknown>[] =>
  readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));

test("flush of an empty queue creates no file", (t) => {
  isolate(t);
  const j = new Journal("iv-q3");
  j.flush();
  assert.equal(existsSync(projectDir()), false);
  assert.equal(j.writeError, null);
  assert.equal(j.seq, 0);
});

test("a Journal built with a seq continues numbering from it", (t) => {
  isolate(t);
  const j = new Journal("iv-q4", 5);
  assert.equal(j.seq, 5);
  j.append("resume", {});
  assert.equal(j.seq, 6);
  j.flush();
  assert.deepEqual(seqs(join(projectDir(), "iv-q4.jsonl")), [6]);
});

test("extra fields are merged into the written event after v, ts, seq and kind", (t) => {
  isolate(t);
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

test("retractLast on an empty queue keeps seq", (t) => {
  isolate(t);
  const j = new Journal("iv-q6", 3);
  j.retractLast();
  assert.equal(j.seq, 3);
  j.flush();
  assert.equal(existsSync(join(projectDir(), "iv-q6.jsonl")), false);
});

test("retractLast drops the last queued event and its seq; the event is never written", (t) => {
  isolate(t);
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
