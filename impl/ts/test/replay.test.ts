import assert from "node:assert/strict";
import { test } from "node:test";

import { replay } from "../src/replay.ts";
import { ev } from "./support.ts";

// The lines here are journal_schema 2 (v 2) unless a test says otherwise.
const v2 = (seq: number, kind: string, extra: object = {}): string =>
  ev(seq, kind, { v: 2, ts: "2026-11-16T09:30:15Z", ...extra });

const start = v2(1, "start", {
  interview_id: "iv-1",
  route: "hook",
  skill: "grill-me",
  session_id: "s",
  implicit: false,
  prompt_count: 1,
});
const item = (seq: number, id: string): string =>
  v2(seq, "item", {
    id,
    item_kind: "question",
    text: `t-${id}`,
    parent: null,
    depends_on: [],
  });

const ok = (text: string) => {
  const r = replay(text);
  assert.ok(r.ok, JSON.stringify(r));
  return r.state;
};
/** The failing line and the reason replay gives for it. */
const failLine = (text: string): { line: number; why: string } => {
  const r = replay(text);
  if (r.ok) assert.fail(`replay succeeded: ${JSON.stringify(r.state)}`);
  return { line: r.line, why: r.why };
};

test("rebuilds the register, counts and caps", () => {
  const s = ok(
    [
      start,
      v2(2, "hook", { tool: "check_stop", session_id: "s" }),
      v2(3, "hook", { tool: "note_prompt", session_id: "s" }),
      item(4, "q1"),
      v2(5, "resolve", {
        id: "q1",
        answer: "a",
        source: "user",
        rationale: "r",
      }),
      v2(6, "stop", {
        decision: "block",
        classification: "finish",
        presented: [],
        blocks: { prompt: 1, finish: 1, unlogged: 0 },
      }),
    ].join("\n") + "\n",
  );
  assert.equal(s.interviewId, "iv-1");
  assert.equal(s.lastSeq, 6);
  assert.equal(s.hookNotePrompt, 2);
  assert.equal(s.hookSkillStarted, 1);
  assert.equal(s.hookCheckStop, 1);
  assert.deepEqual(s.blocks, { prompt: 1, finish: 1, unlogged: 0 });
  assert.equal(s.register.counts().resolved, 1);
  assert.equal(s.ended, false);
});

test("an end event marks the journal ended", () => {
  const s = ok(
    [
      start,
      v2(2, "end", { end_kind: "normal", mode: "register", reason: "x" }),
    ].join("\n") + "\n",
  );
  assert.equal(s.ended, true);
});

test("a torn final line is ignored, a bad middle line fails", () => {
  const good = `${start}\n${item(2, "q1")}\n`;
  assert.equal(ok(`${good}{"v":2,"ts"`).lastSeq, 2);
  assert.deepEqual(failLine(`${start}\n{"v":2,"ts"\n${item(3, "q1")}\n`), {
    line: 2,
    why: "invalid JSON",
  });
});

const resolveWith = (extra: object): string =>
  `${start}\n${item(2, "q1")}\n${v2(3, "resolve", { id: "q1", source: "user", ...extra })}\n`;

const failLineCases: ReadonlyArray<{
  name: string;
  text: string;
  line: number;
  why: string;
}> = [
  {
    name: "a seq gap fails naming the line",
    text: `${start}\n${item(3, "q1")}\n`,
    line: 2,
    why: "seq out of sequence",
  },
  {
    name: "a repeated seq fails naming the line",
    text: `${start}\n${item(1, "q1")}\n`,
    line: 2,
    why: "seq out of sequence",
  },
  {
    name: "an unknown kind fails naming the line",
    text: `${start}\n${v2(2, "bogus")}\n`,
    line: 2,
    why: "unknown kind",
  },
  {
    name: "v above 3 fails naming the line",
    text: `${start}\n${JSON.stringify({ v: 4, seq: 2, kind: "hook" })}\n`,
    line: 2,
    why: "unsupported v",
  },
  {
    name: "a blank resolve answer fails naming the line",
    text: resolveWith({ answer: " ", rationale: "r" }),
    line: 3,
    why: "answer must not be blank",
  },
  {
    name: "a multi-line resolve rationale fails naming the line",
    text: resolveWith({ answer: "a", rationale: "two\nlines" }),
    line: 3,
    why: "rationale must be a single non-blank line",
  },
  {
    name: "a blank park reason fails naming the line",
    text: `${start}\n${item(2, "q1")}\n${v2(3, "park", { id: "q1", reason: " ", parked_by: "user" })}\n`,
    line: 3,
    why: "reason must not be blank",
  },
];
for (const c of failLineCases) {
  test(`replay failLine: ${c.name}`, () => {
    assert.deepEqual(failLine(c.text), { line: c.line, why: c.why });
  });
}

test("v1 lines take the line number as seq and only four kinds", () => {
  const v1 = JSON.stringify({
    kind: "item",
    id: "q1",
    item_kind: "question",
    text: "t",
    parent: null,
    depends_on: [],
  });
  const s = ok(
    `${v1}\n${v2(2, "item", { id: "q2", item_kind: "question", text: "t", parent: null, depends_on: [] })}\n`,
  );
  assert.equal(s.lastSeq, 2);
  assert.deepEqual(failLine(`${JSON.stringify({ kind: "start" })}\n`), {
    line: 1,
    why: "kind not valid in v1",
  });
});

test("a v0.1.2 journal whose engage and resume lines lack skill replays ownerless", () => {
  const implicit = v2(1, "start", {
    interview_id: "iv-1",
    route: "implicit",
    skill: null,
    session_id: "s",
    implicit: true,
    prompt_count: 0,
  });
  const engage = v2(2, "engage", { via: "begin_interview" });
  const resume = v2(3, "resume", { session_id: "s2", from_seq: 2 });
  assert.equal(ok([implicit, engage, resume].join("\n") + "\n").skill, null);
});

test("an empty journal replays to an empty state", () => {
  const s = ok("");
  assert.equal(s.lastSeq, 0);
  assert.equal(s.interviewId, null);
  assert.deepEqual(s.register.list(), []);
  assert.equal(s.ended, false);
});

test("a journal of one lone newline fails at line 1", () => {
  assert.deepEqual(replay("\n"), { ok: false, line: 1, why: "invalid JSON" });
});

test("a journal with no start event replays its items with no interview id", () => {
  const s = ok(`${item(1, "q1")}\n`);
  assert.equal(s.interviewId, null);
  assert.equal(s.lastSeq, 1);
  assert.deepEqual(
    s.register.list().map((i) => i.id),
    ["q1"],
  );
});

/** The failing line and its reason; fails the test if the text replays. */
const failureOf = (text: string): { line: number; why: string } => {
  const r = replay(text);
  if (r.ok) assert.fail(`replayed: ${text}`);
  return { line: r.line, why: r.why };
};

const itemWith = (extra: object): string =>
  `${start}\n${v2(2, "item", { id: "q1", item_kind: "question", text: "t", parent: null, depends_on: [], ...extra })}\n`;
const parkWith = (extra: object): string =>
  `${start}\n${item(2, "q1")}\n${v2(3, "park", { id: "q1", reason: "later", parked_by: "user", ...extra })}\n`;

test("replay failure reason: an item_kind that is not a kind", () => {
  assert.deepEqual(failureOf(itemWith({ item_kind: "bogus" })), {
    line: 2,
    why: "item_kind is not a kind",
  });
});

test("replay failure reason: blank item text", () => {
  assert.deepEqual(failureOf(itemWith({ text: " " })), {
    line: 2,
    why: "text must not be blank",
  });
});

test("replay failure reason: a line that is not an object", () => {
  assert.deepEqual(failureOf(`${start}\n[1]\n`), {
    line: 2,
    why: "not an object",
  });
});

test("replay failure reason: a field that is not a string", () => {
  assert.deepEqual(failureOf(itemWith({ id: 7 })), {
    line: 2,
    why: "id must be a string",
  });
});

test("replay failure reason: a resolve of an unknown item", () => {
  const text = `${start}\n${v2(2, "resolve", { id: "q9", answer: "a", source: "user", rationale: "r" })}\n`;
  assert.deepEqual(failureOf(text), { line: 2, why: "no such item: q9" });
});

test("replay failure reason: a blank park reason", () => {
  assert.deepEqual(failureOf(parkWith({ reason: " " })), {
    line: 3,
    why: "reason must not be blank",
  });
});

test("replay failure reason: a parked_by that is not user or model", () => {
  assert.deepEqual(failureOf(parkWith({ parked_by: "robot" })), {
    line: 3,
    why: "parked_by must be user or model",
  });
});

test("replay failure reason: a fractional seq", () => {
  const text = `${start}\n${v2(1.5, "hook", { tool: "note_prompt" })}\n`;
  assert.deepEqual(failureOf(text), { line: 2, why: "seq out of sequence" });
});

test("a park whose prompts is not a number replays with prompts 0", () => {
  const s = ok(parkWith({ prompts: "3" }));
  assert.deepEqual(s.register.get("q1")?.status, {
    kind: "Parked",
    by: "user",
    reason: "later",
    prompts: 0,
  });
});

test("replay keeps a reopen's reason and stale ids, the last prompt count and a restore's skill claim", () => {
  const text = [
    start,
    item(2, "q1"),
    v2(3, "item", {
      id: "q2",
      item_kind: "question",
      text: "t-q2",
      parent: null,
      depends_on: ["q1"],
    }),
    v2(4, "resolve", {
      id: "q1",
      answer: "a",
      source: "model",
      rationale: "r",
    }),
    v2(5, "resolve", {
      id: "q2",
      answer: "b",
      source: "model",
      rationale: "r",
    }),
    v2(6, "reopen", { id: "q1", reason: "new evidence" }),
    v2(7, "prompt", { count: 4 }),
    v2(8, "suspend", { by: "user" }),
    v2(9, "restore", {
      session_id: "s2",
      from_seq: 8,
      skill: "query-walkthrough",
    }),
  ];
  const s = ok(`${text.join("\n")}\n`);
  assert.deepEqual(s.reopens, [
    { id: "q1", reason: "new evidence", stale: ["q2"] },
  ]);
  assert.equal(s.register.get("q1")?.status.kind, "Open");
  assert.equal(s.register.get("q2")?.status.kind, "Stale");
  assert.equal(s.promptCount, 4);
  assert.equal(s.skill, "query-walkthrough");
  assert.equal(s.lastSeq, 9);
});
