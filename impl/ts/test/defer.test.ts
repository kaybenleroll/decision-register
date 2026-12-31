import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { projectDir } from "../src/journal.ts";
import { replay } from "../src/replay.ts";
import { App, HOOK_FACING } from "../src/tools.ts";
import { sandboxEach, TOOL_SCHEMA } from "./support.ts";

type R = Record<string, any>;

// Every test gets fresh data and project directories, removed when it ends.
sandboxEach("def");

function call(app: App, name: string, args: unknown = {}): R {
  const r = app.call(name, args, !HOOK_FACING.includes(name));
  assert.ok(r !== null);
  if (r.isError) throw new Error(r.text);
  return JSON.parse(r.text);
}
function fail(app: App, name: string, args: unknown): string {
  const r = app.call(name, args, !HOOK_FACING.includes(name));
  assert.ok(r?.isError);
  return r?.text ?? "";
}
const events = (file: string): R[] =>
  readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
// Session ids: the server only needs them distinct, so each names the role it plays.
/** The session whose hook calls (note_prompt, check_stop, defer) drive most tests. */
const SESSION_MAIN = "session-main";
/** A different session, used to show that a call from another session suspends the interview. */
const SESSION_OTHER = "session-other";

const BEGIN = { tool_schema: TOOL_SCHEMA, skill: "grill-me", mode: "register" };
const item = (id: string, extra: R = {}) => ({
  id,
  kind: "question",
  text: `t-${id}`,
  ...extra,
});
const prompt = (app: App, text = "p"): void => {
  call(app, "note_prompt", { session_id: SESSION_MAIN, prompt: text });
};
const defer = (app: App, args: string, s = SESSION_MAIN): R =>
  call(app, "defer", { session_id: s, args });
const last = (app: App): R => call(app, "status")["last_command"];
const statusOf = (app: App, id: string): R =>
  call(app, "status")["tree"].find((i: R) => i.id === id);
const flush = (app: App): void => {
  // journal writes are write-behind: nothing is on disk until a flush
  (app as any).journal.flush();
};
const eventsOf = (app: App, file: string): R[] => {
  flush(app);
  return events(file);
};
/**
 * Asserts the item is user-Parked in the register and that the journal holds exactly one
 * park event for it with the reason and prompt stamp given.
 */
const assertUserParked = (
  app: App,
  file: string,
  id: string,
  reason: string,
  prompts: number,
): void => {
  const s = statusOf(app, id);
  assert.equal(s["status"], "Parked", `${id} status`);
  assert.equal(s["parked_by"], "user", `${id} parked_by`);
  assert.equal(s["park_reason"], reason, `${id} park_reason`);
  const parks = eventsOf(app, file).filter(
    (e) => e["kind"] === "park" && e["id"] === id,
  );
  assert.equal(parks.length, 1, `${id} park events`);
  assert.equal(parks[0]?.["reason"], reason, `${id} journal reason`);
  assert.equal(parks[0]?.["parked_by"], "user", `${id} journal parked_by`);
  assert.equal(parks[0]?.["prompts"], prompts, `${id} journal stamp`);
};
const mark = {
  answer: "x",
  source: "model",
  rationale: "r",
};

function open(app: App, ids: string[] = ["q1", "q2", "q3"]): string {
  prompt(app);
  const id = call(app, "begin_interview", BEGIN)["interview_id"];
  for (const i of ids) call(app, "log_item", item(i));
  return id;
}

test("defer parks every id given, whether separated by spaces or commas", () => {
  const dir = projectDir();
  const app = new App();
  const id = open(app, ["q1", "q2", "q3", "q4"]);
  assert.deepEqual(defer(app, "q1 q2"), {});
  assert.deepEqual(last(app), {
    name: "defer",
    args: "q1 q2",
    ok: true,
    errors: [],
  });
  defer(app, "q3,q4");
  call(app, "check_stop", {
    session_id: SESSION_MAIN,
    last_assistant_message: "hi",
  });
  for (const q of ["q1", "q2", "q3", "q4"]) {
    assert.equal(statusOf(app, q)["status"], "Parked");
    assert.equal(statusOf(app, q)["parked_by"], "user");
  }
  const parks = events(join(dir, `${id}.jsonl`)).filter(
    (e) => e["kind"] === "park",
  );
  assert.equal(parks.length, 4);
  assert.ok(parks.every((e) => e["prompts"] === 1 && e["v"] === 3));
});

/** Four items: q1 model-Parked, q2 Resolved, q3 and q4 Open. */
function mixedItems(): App {
  const app = new App();
  open(app, ["q1", "q2", "q3", "q4"]);
  call(app, "park", { id: "q1", reason: "r", parked_by: "model" });
  call(app, "resolve", { id: "q2", ...mark });
  return app;
}

test("defer all parks Open and model-Parked items as user and skips Resolved ones", () => {
  const app = mixedItems();
  defer(app, "all");
  assert.equal(last(app).ok, true);
  assert.equal(statusOf(app, "q1")["parked_by"], "user");
  assert.equal(statusOf(app, "q2")["status"], "Resolved");
  assert.equal(statusOf(app, "q3")["parked_by"], "user");
  assert.equal(statusOf(app, "q4")["parked_by"], "user");
  assert.equal(call(app, "status")["state"], "active");
});

test("defer all with nothing left to defer is an error", () => {
  const app = mixedItems();
  // arrange: every deferrable item is already user-Parked
  defer(app, "all");
  defer(app, "all");
  assert.deepEqual(last(app).errors, ["nothing to defer"]);
});

test("defer reports unknown, Resolved and already user-Parked ids as errors", () => {
  const app = new App();
  open(app);
  call(app, "resolve", { id: "q2", ...mark });
  defer(app, "q3");
  defer(app, "q1 nope q2 q3 q1");
  const l = last(app);
  assert.equal(l.ok, false);
  assert.deepEqual(l.errors, [
    "no such item: nope",
    "cannot park q2: item is Resolved",
    "cannot park q3: item is Parked",
  ]);
});

test("defer with some bad ids still parks the valid ones", () => {
  const app = new App();
  open(app);
  call(app, "resolve", { id: "q2", ...mark });
  defer(app, "q3");
  defer(app, "q1 nope q2 q3 q1");
  assert.equal(statusOf(app, "q1")["parked_by"], "user");
});

test("defer with empty args reports no item ids given", () => {
  const app = new App();
  open(app);
  defer(app, "");
  assert.deepEqual(last(app).errors, ["no item ids given"]);
});

test("defer with malformed ids lists each as no such item", () => {
  const app = new App();
  open(app);
  defer(app, "bad id!");
  assert.deepEqual(last(app), {
    name: "defer",
    args: "bad id!",
    ok: false,
    errors: ["no such item: bad", "no such item: id!"],
  });
});

/** A completed interview (q1 Resolved, check_stop passed) with its App. */
function completed(): App {
  const a = new App();
  open(a, ["q1"]);
  call(a, "resolve", { id: "q1", ...mark });
  call(a, "check_stop", {
    session_id: SESSION_MAIN,
    last_assistant_message: "Done.",
  });
  assert.equal(call(a, "status")["state"], "complete");
  return a;
}

test("defer before any interview reports interview not active through last_command", () => {
  const app = new App();
  defer(app, "q1");
  assert.deepEqual(last(app).errors, ["interview not active"]);
});

test("defer of an id in a complete interview says nothing to defer", () => {
  const a = completed();
  defer(a, "q1");
  assert.deepEqual(last(a).errors, ["nothing to defer"]);
});

test("defer all in a complete interview says nothing to defer and leaves it complete", () => {
  const a = completed();
  defer(a, "all");
  assert.deepEqual(last(a).errors, ["nothing to defer"]);
  assert.equal(call(a, "status")["state"], "complete");
});

test("a user answer after a defer in the same prompt still works, because defer spends no allowance", () => {
  const dir = projectDir();
  const app = new App();
  const id = open(app);
  const file = join(dir, `${id}.jsonl`);
  defer(app, "q1");
  assert.deepEqual(last(app).errors, []);
  defer(app, "q2");
  assert.deepEqual(last(app).errors, []);
  assertUserParked(app, file, "q1", "deferred by the user", 1);
  assertUserParked(app, file, "q2", "deferred by the user", 1);
  call(app, "resolve", {
    id: "q3",
    answer: "u",
    source: "user",
    rationale: "r",
  });
  assert.equal(statusOf(app, "q3")["status"], "Resolved");
});

test("a park tool call with parked_by user is charged to the one-answer user budget, so a second one is refused", () => {
  const dir = projectDir();
  const app = new App();
  const id = open(app);
  const file = join(dir, `${id}.jsonl`);
  call(app, "park", { id: "q1", reason: "r", parked_by: "user" });
  assert.equal(
    fail(app, "park", { id: "q2", reason: "r", parked_by: "user" }),
    "user-answer budget spent: 1 of 1 used for the current user prompt",
  );
  assertUserParked(app, file, "q1", "r", 1);
  assert.equal(statusOf(app, "q2")["status"], "Open");
});

/** An App with q1 and q2 user-Parked by defer and no user prompt since. */
function deferredPair(): App {
  const app = new App();
  open(app, ["q1", "q2"]);
  defer(app, "q1 q2");
  assert.deepEqual(last(app).errors, []);
  assert.equal(statusOf(app, "q1")["parked_by"], "user");
  assert.equal(statusOf(app, "q2")["parked_by"], "user");
  return app;
}
const noPrompt = (action: string) =>
  `cannot ${action} q1: item is Parked by the user and no user prompt has arrived since the park`;

test("reopen of a user-Parked item is refused until a user prompt arrives after the park", () => {
  const app = deferredPair();
  assert.equal(
    fail(app, "reopen", { id: "q1", reason: "r" }),
    noPrompt("reopen"),
  );
});

test("model-source resolve of a user-Parked item is refused until a user prompt arrives after the park", () => {
  const app = deferredPair();
  assert.equal(
    fail(app, "resolve", { id: "q1", ...mark }),
    noPrompt("resolve"),
  );
});

test("a command prompt after the park does not lift the reopen refusal", () => {
  const app = deferredPair();
  prompt(app, "/decision-register:defer q1");
  assert.equal(
    fail(app, "reopen", { id: "q1", reason: "r" }),
    noPrompt("reopen"),
  );
});

test("a user prompt after the park lifts the hold on a user-Parked item", () => {
  const app = deferredPair();
  prompt(app, "carry on");
  assert.deepEqual(call(app, "reopen", { id: "q1", reason: "r" }), {
    id: "q1",
    status: "Open",
    stale: [],
  });
  assert.equal(
    call(app, "resolve", { id: "q2", ...mark })["status"],
    "Resolved",
  );
});

test("a decision item still takes no model-source resolve once the stamp passes", () => {
  const app = new App();
  prompt(app);
  call(app, "begin_interview", BEGIN);
  call(app, "log_item", { id: "d1", kind: "decision", text: "d" });
  call(app, "log_item", item("q1"));
  defer(app, "d1 q1");
  assert.deepEqual(last(app).errors, []);
  assert.equal(statusOf(app, "d1")["status"], "Parked");
  assert.equal(statusOf(app, "q1")["status"], "Parked");
  prompt(app);
  // the stamp has passed: the park-stamp refusal is not what stops d1 ...
  assert.equal(
    fail(app, "resolve", { id: "d1", ...mark }),
    "decision item can be answered by the user only: d1",
  );
  // ... and the same resolve of a question item parked the same way is accepted
  assert.equal(
    call(app, "resolve", { id: "q1", ...mark })["status"],
    "Resolved",
  );
  assert.equal(statusOf(app, "d1")["status"], "Parked");
});

/** p (with open children c1, c2) is deferred; d depends on p and is Resolved. */
function deferredParent(): App {
  const app = new App();
  open(app, []);
  call(app, "log_item", item("p"));
  call(app, "log_item", {
    id: "c1",
    kind: "subquestion",
    text: "c",
    parent: "p",
  });
  call(app, "log_item", {
    id: "c2",
    kind: "subquestion",
    text: "c",
    parent: "p",
  });
  call(app, "log_item", item("d", { depends_on: ["p"] }));
  call(app, "resolve", { id: "d", ...mark });
  defer(app, "p");
  return app;
}

test("deferring a parent leaves its children and a Resolved dependant alone", () => {
  const app = deferredParent();
  assert.equal(statusOf(app, "c1")["status"], "Open");
  assert.equal(statusOf(app, "c2")["status"], "Open");
  assert.equal(statusOf(app, "d")["status"], "Resolved");
});

test("reopen of a user-Parked item makes its Resolved dependants Stale", () => {
  const app = deferredParent();
  prompt(app);
  assert.deepEqual(call(app, "reopen", { id: "p", reason: "r" })["stale"], [
    "d",
  ]);
  assert.equal(statusOf(app, "d")["status"], "Stale");
});

test("a user park restored after suspend still needs a new prompt before reopen", () => {
  const dir = projectDir();
  const app = new App();
  const id = open(app, ["q1", "q2"]);
  prompt(app);
  prompt(app, "/decision-register:defer q1");
  defer(app, "q1");
  call(app, "suspend", { session_id: SESSION_MAIN });
  const ev = events(join(dir, `${id}.jsonl`));
  assert.equal(ev.filter((e) => e["kind"] === "prompt").at(-1)?.["count"], 2);
  assert.equal(replay(readFileSync(join(dir, `${id}.jsonl`), "utf8")).ok, true);
  call(app, "restore", { session_id: SESSION_MAIN });
  assert.equal(last(app).ok, true);
  assert.equal(
    fail(app, "reopen", { id: "q1", reason: "r" }),
    "cannot reopen q1: item is Parked by the user and no user prompt has arrived since the park",
  );
  prompt(app);
  assert.equal(
    call(app, "reopen", { id: "q1", reason: "r" })["status"],
    "Open",
  );
});

test("a v2 user park without a prompts stamp is reopenable once a prompt has counted", () => {
  // A journal in journal_schema 2 form: every line is v 2, and the park line has no
  // `prompts` stamp (added in v 3), which replay reads as 0. It is synthetic in one way: a
  // v2 server would have written hook and prompt events before a user park (a user park
  // needs a prompt); they are left out because replay of the park does not depend on them.
  // It is crash-unfinished (no pid file), so resume replays it.
  const dir = projectDir();
  mkdirSync(dir, { recursive: true });
  const id = "iv-v2";
  const v2 = (seq: number, e: R): R => ({
    v: 2,
    ts: "2026-11-16T09:30:15Z",
    seq,
    ...e,
  });
  const lines = [
    v2(1, {
      kind: "start",
      interview_id: id,
      route: "begin_interview",
      skill: "grill-me",
      session_id: SESSION_MAIN,
      implicit: false,
      prompt_count: 0,
    }),
    v2(2, {
      kind: "item",
      id: "q1",
      item_kind: "question",
      text: "t-q1",
      parent: null,
      depends_on: [],
    }),
    v2(3, {
      kind: "item",
      id: "q2",
      item_kind: "question",
      text: "t-q2",
      parent: null,
      depends_on: [],
    }),
    v2(4, { kind: "park", id: "q1", reason: "r", parked_by: "user" }),
  ];
  writeFileSync(
    join(dir, `${id}.jsonl`),
    `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`,
  );
  const app = new App();
  prompt(app);
  call(app, "resume", { id });
  prompt(app);
  assert.equal(statusOf(app, "q1")["parked_by"], "user");
  assert.equal(
    call(app, "reopen", { id: "q1", reason: "r" })["status"],
    "Open",
  );
});

/** An interview with q1..q3 open, its journal path, and the journal events so far. */
function openWithJournal(): { app: App; file: string; before: R[] } {
  const app = new App();
  const id = open(app);
  const file = join(projectDir(), `${id}.jsonl`);
  return { app, file, before: eventsOf(app, file) };
}
const userAnswer = { id: "q1", answer: "u", source: "user", rationale: "r" };
const spent =
  "user-answer budget spent: 0 of 0 used for the current user prompt";

test("a command prompt counts no prompt and writes no journal event", () => {
  const { app, file, before } = openWithJournal();
  prompt(app, "/decision-register:defer q1");
  call(app, "status");
  // flushed first: an unflushed journal would hide a spurious prompt event
  assert.deepEqual(eventsOf(app, file), before);
});

test("a command prompt still records the session as seen by the hook", () => {
  const { app } = openWithJournal();
  prompt(app, "/decision-register:defer q1");
  assert.equal(call(app, "status")["hook_health"]["note_prompt"], 1);
});

test("a command prompt zeroes the allowance so a user-source resolve is refused", () => {
  const { app, file, before } = openWithJournal();
  prompt(app, "/decision-register:defer q1");
  // the command prompt zeroes the allowance (a stale one must not resolve a deferred item with source user)
  assert.equal(fail(app, "resolve", userAnswer), spent);
  prompt(app, "/decision-register:pause");
  assert.equal(fail(app, "resolve", { ...userAnswer, id: "q2" }), spent);
  assert.deepEqual(eventsOf(app, file), before);
});

test("a real prompt after command prompts grants a fresh allowance and counts", () => {
  const { app, file, before } = openWithJournal();
  prompt(app, "/decision-register:defer q1");
  prompt(app, "/decision-register:pause");
  prompt(app, "go on");
  call(app, "resolve", userAnswer);
  assert.equal(app.lastSeen, SESSION_MAIN);
  const after = eventsOf(app, file);
  assert.equal(after.length, before.length + 3);
  assert.deepEqual(
    after.slice(before.length).map((e) => e["kind"]),
    ["hook", "prompt", "resolve"],
  );
  // the opening prompt counted too (it arrived before the interview, so no event)
  assert.equal(after.at(-2)?.["count"], 2);
});

const REJECTIONS: ReadonlyArray<{
  name: string;
  args: Record<string, unknown>;
  modelFacing: boolean;
  message: string;
}> = [
  {
    name: "a model-facing call carrying _meta is rejected as hook-facing",
    args: { session_id: SESSION_MAIN, args: "q1" },
    modelFacing: true,
    message:
      "defer is hook-facing: a call carrying _meta claudecode/toolUseId is rejected",
  },
  {
    name: "missing args is a missing required parameter",
    args: { session_id: SESSION_MAIN },
    modelFacing: false,
    message: "invalid arguments: missing required parameter args",
  },
  {
    name: "missing session_id is a missing required parameter",
    args: { args: "q1" },
    modelFacing: false,
    message: "invalid arguments: missing required parameter session_id",
  },
  {
    name: "an extra id argument is an unknown argument",
    args: { session_id: SESSION_MAIN, args: "q1", id: "q1" },
    modelFacing: false,
    message: "invalid arguments: unknown argument id",
  },
];

for (const c of REJECTIONS) {
  test(`defer argument validation: ${c.name}`, () => {
    const app = new App();
    const open1 = open(app, ["q1"]);
    assert.ok(open1);
    const r = app.call("defer", c.args, c.modelFacing);
    assert.equal(r?.isError, true);
    assert.equal(r?.text ?? "", c.message);
    // the rejected call parked nothing and recorded no command
    assert.equal(statusOf(app, "q1")["status"], "Open");
    assert.equal(last(app) ?? null, null);
  });
}

test("a bare defer command records 'no item ids given' and parks nothing", () => {
  const app = new App();
  prompt(app);
  call(app, "begin_interview", BEGIN);
  call(app, "log_item", item("q1"));
  const r = app.call("defer", { session_id: SESSION_MAIN, args: "" }, false);
  assert.equal(r?.isError, false);
  assert.deepEqual(last(app), {
    name: "defer",
    args: "",
    ok: false,
    errors: ["no item ids given"],
  });
  assert.equal(call(app, "status")["items"].parked, 0);
});

test("boundary: defer all parks Stale and model-Parked items with the user park reason", () => {
  const app = new App();
  open(app, ["p", "m", "o"]);
  call(app, "log_item", item("d", { depends_on: ["p"] }));
  call(app, "resolve", { id: "p", ...mark });
  call(app, "resolve", { id: "d", ...mark });
  call(app, "reopen", { id: "p", reason: "r" }); // makes d Stale
  call(app, "park", { id: "m", reason: "mr", parked_by: "model" });
  assert.equal(statusOf(app, "d")["status"], "Stale");
  defer(app, "all");
  assert.equal(last(app).ok, true);
  for (const id of ["d", "m", "p", "o"]) {
    const s = statusOf(app, id);
    assert.equal(s["status"], "Parked", id);
    assert.equal(s["parked_by"], "user", id);
    assert.equal(s["park_reason"], "deferred by the user", id);
  }
});

// Item ids match ^[A-Za-z0-9_.-]{1,64}$ (contract/tools.json), so 64 characters is the longest
// valid id and 65 the shortest invalid one.
const BOUNDARY: {
  name: string;
  args: string;
  parked: string[];
  errors: string[];
  ok: boolean;
}[] = [
  {
    name: "whitespace-only args",
    args: "   ",
    parked: [],
    errors: ["no item ids given"],
    ok: false,
  },
  {
    name: "separator-only args",
    args: " , ,, ",
    parked: [],
    errors: ["no item ids given"],
    ok: false,
  },
  {
    name: "double comma between ids",
    args: "q1,,q2",
    parked: ["q1", "q2"],
    errors: [],
    ok: true,
  },
  {
    name: "leading space",
    args: " q1",
    parked: ["q1"],
    errors: [],
    ok: true,
  },
  {
    name: "all with another id is not the keyword",
    args: "all q1",
    parked: ["q1"],
    errors: ["no such item: all"],
    ok: false,
  },
  {
    name: "ALL is case-sensitive and not the keyword",
    args: "ALL",
    parked: [],
    errors: ["no such item: ALL"],
    ok: false,
  },
  {
    name: "64-character id is valid",
    args: "x".repeat(64),
    parked: ["x".repeat(64)],
    errors: [],
    ok: true,
  },
  {
    name: "65-character id is no such item",
    args: "x".repeat(65),
    parked: [],
    errors: [`no such item: ${"x".repeat(65)}`],
    ok: false,
  },
];

for (const row of BOUNDARY) {
  test(`boundary: defer ${row.name}`, () => {
    const app = new App();
    open(app, ["q1", "q2", "q3", "x".repeat(64)]);
    defer(app, row.args);
    const l = last(app);
    assert.equal(l.ok, row.ok);
    assert.deepEqual(l.errors, row.errors);
    for (const id of ["q1", "q2", "q3", "x".repeat(64)]) {
      const s = statusOf(app, id);
      if (row.parked.includes(id)) {
        assert.equal(s["status"], "Parked", id);
        assert.equal(s["parked_by"], "user", id);
        assert.equal(s["park_reason"], "deferred by the user", id);
      } else {
        assert.equal(s["status"], "Open", id);
      }
    }
  });
}

test("defer from another session suspends the interview and finds none active", () => {
  const dir = projectDir();
  const app = new App();
  prompt(app);
  const id = call(app, "begin_interview", BEGIN)["interview_id"];
  call(app, "log_item", item("q1"));
  assert.deepEqual(defer(app, "q1", SESSION_OTHER), {});
  assert.deepEqual(last(app), {
    name: "defer",
    args: "q1",
    ok: false,
    errors: ["interview not active"],
  });
  const st = call(app, "status");
  assert.equal(st["state"], "none");
  assert.deepEqual(
    st["suspended"].map((s: R) => [s.interview_id, s.suspended_by]),
    [[id, "session_change"]],
  );
  const evs = events(join(dir, `${id}.jsonl`));
  assert.equal(evs.at(-1)?.["kind"], "suspend");
  assert.equal(evs.at(-1)?.["by"], "session_change");
  assert.equal(
    evs.some((e) => e["kind"] === "park"),
    false,
  );
});
