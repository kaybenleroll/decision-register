import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";

import { projectDir } from "../src/journal.ts";
import { replay } from "../src/replay.ts";
import { App } from "../src/tools.ts";

type R = Record<string, any>;
const HOOK = [
  "note_prompt",
  "skill_started",
  "check_stop",
  "suspend",
  "restore",
  "pause",
  "unpause",
  "defer",
];

function sandbox(): string {
  process.env["CLAUDE_PLUGIN_DATA"] = mkdtempSync(join(tmpdir(), "def-data-"));
  process.env["CLAUDE_PROJECT_DIR"] = mkdtempSync(join(tmpdir(), "def-proj-"));
  delete process.env["CLAUDE_CODE_SESSION_ID"];
  return projectDir();
}

function call(app: App, name: string, args: unknown = {}): R {
  const r = app.call(name, args, !HOOK.includes(name));
  assert.ok(r !== null);
  if (r.isError) throw new Error(r.text);
  return JSON.parse(r.text);
}
function fail(app: App, name: string, args: unknown): string {
  const r = app.call(name, args, !HOOK.includes(name));
  assert.ok(r?.isError);
  return r?.text ?? "";
}
const events = (file: string): R[] =>
  readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
const BEGIN = { tool_schema: 6, skill: "grill-me", mode: "register" };
const item = (id: string, extra: R = {}) => ({
  id,
  kind: "question",
  text: `t-${id}`,
  ...extra,
});
const prompt = (app: App, text = "p"): void => {
  call(app, "note_prompt", { session_id: "a", prompt: text });
};
const defer = (app: App, args: string, s = "a"): R =>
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

test("defer: ids, commas and mixed separators park as user with prompts stamped; result {}", () => {
  const dir = sandbox();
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
  call(app, "check_stop", { session_id: "a", last_assistant_message: "hi" });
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

test("defer all: Open, Stale and model-Parked items only; nothing left is an error", () => {
  sandbox();
  const app = new App();
  open(app, ["q1", "q2", "q3", "q4"]);
  call(app, "park", { id: "q1", reason: "r", parked_by: "model" });
  call(app, "resolve", { id: "q2", ...mark });
  defer(app, "all");
  assert.equal(last(app).ok, true);
  assert.equal(statusOf(app, "q1")["parked_by"], "user");
  assert.equal(statusOf(app, "q2")["status"], "Resolved");
  assert.equal(statusOf(app, "q3")["parked_by"], "user");
  assert.equal(statusOf(app, "q4")["parked_by"], "user");
  assert.equal(call(app, "status")["state"], "active");
  defer(app, "all");
  assert.deepEqual(last(app).errors, ["nothing to defer"]);
});

test("defer: unknown, Resolved and already user-Parked ids are listed; the valid ones are still parked", () => {
  sandbox();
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
  assert.equal(statusOf(app, "q1")["parked_by"], "user");
  defer(app, "");
  assert.deepEqual(last(app).errors, ["no item ids given"]);
  defer(app, "bad id!");
  assert.deepEqual(last(app), {
    name: "defer",
    args: "bad id!",
    ok: false,
    errors: ["no such item: bad", "no such item: id!"],
  });
});

test("defer: wrong state is reported through last_command; complete says nothing to defer", () => {
  sandbox();
  const app = new App();
  defer(app, "q1");
  assert.deepEqual(last(app).errors, ["interview not active"]);
  const a = new App();
  open(a, ["q1"]);
  call(a, "resolve", { id: "q1", ...mark });
  call(a, "check_stop", { session_id: "a", last_assistant_message: "Done." });
  assert.equal(call(a, "status")["state"], "complete");
  defer(a, "q1");
  assert.deepEqual(last(a).errors, ["nothing to defer"]);
  defer(a, "all");
  assert.deepEqual(last(a).errors, ["nothing to defer"]);
  assert.equal(call(a, "status")["state"], "complete");
});

test("defer spends no allowance: a user answer after a defer in the same prompt still works", () => {
  const dir = sandbox();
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

test("a model park with parked_by user stays under the budget", () => {
  const dir = sandbox();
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

test("reopen and model-source resolve of a user-Parked item need a user prompt after the park", () => {
  sandbox();
  const app = new App();
  open(app, ["q1", "q2"]);
  defer(app, "q1 q2");
  assert.deepEqual(last(app).errors, []);
  assert.equal(statusOf(app, "q1")["parked_by"], "user");
  assert.equal(statusOf(app, "q2")["parked_by"], "user");
  const noPrompt = (action: string) =>
    `cannot ${action} q1: item is Parked by the user and no user prompt has arrived since the park`;
  assert.equal(
    fail(app, "reopen", { id: "q1", reason: "r" }),
    noPrompt("reopen"),
  );
  assert.equal(
    fail(app, "resolve", { id: "q1", ...mark }),
    noPrompt("resolve"),
  );
  // a command prompt is not a user prompt
  prompt(app, "/decision-register:defer q1");
  assert.equal(
    fail(app, "reopen", { id: "q1", reason: "r" }),
    noPrompt("reopen"),
  );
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
  sandbox();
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

test("reopen of a user-Parked item makes Resolved dependants Stale; parent defer leaves children alone", () => {
  sandbox();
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
  assert.equal(statusOf(app, "c1")["status"], "Open");
  assert.equal(statusOf(app, "c2")["status"], "Open");
  assert.equal(statusOf(app, "d")["status"], "Resolved");
  prompt(app);
  assert.deepEqual(call(app, "reopen", { id: "p", reason: "r" })["stale"], [
    "d",
  ]);
  assert.equal(statusOf(app, "d")["status"], "Stale");
});

test("the prompt count and stamps survive suspend and restore; a restored user park still needs a new prompt", () => {
  const dir = sandbox();
  const app = new App();
  const id = open(app, ["q1", "q2"]);
  prompt(app);
  prompt(app, "/decision-register:defer q1");
  defer(app, "q1");
  call(app, "suspend", { session_id: "a" });
  const ev = events(join(dir, `${id}.jsonl`));
  assert.equal(ev.filter((e) => e["kind"] === "prompt").at(-1)?.["count"], 2);
  assert.equal(replay(readFileSync(join(dir, `${id}.jsonl`), "utf8")).ok, true);
  call(app, "restore", { session_id: "a" });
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

test("a v2 user park has no stamp and reads as 0: reopenable once a prompt has counted", () => {
  const dir = sandbox();
  const app = new App();
  const id = open(app, ["q1", "q2"]);
  call(app, "park", { id: "q1", reason: "r", parked_by: "user" });
  call(app, "suspend", { session_id: "a" });
  const file = join(dir, `${id}.jsonl`);
  const out = events(file).map((e) => {
    if (e["kind"] === "park") {
      const { prompts: _p, ...rest } = e;
      return { ...rest, v: 2 };
    }
    return e;
  });
  writeFileSync(file, `${out.map((e) => JSON.stringify(e)).join("\n")}\n`);
  call(app, "restore", { session_id: "a" });
  assert.equal(last(app).ok, true);
  prompt(app);
  assert.equal(
    call(app, "reopen", { id: "q1", reason: "r" })["status"],
    "Open",
  );
});

test("a command prompt grants no allowance and counts no prompt; it still records the session", () => {
  const dir = sandbox();
  const app = new App();
  const id = open(app);
  const file = join(dir, `${id}.jsonl`);
  const before = eventsOf(app, file);
  prompt(app, "/decision-register:defer q1");
  call(app, "status");
  // flushed first: an unflushed journal would hide a spurious prompt event
  assert.deepEqual(eventsOf(app, file), before);
  assert.equal(call(app, "status")["hook_health"]["note_prompt"], 1);
  // the command prompt zeroes the allowance (a stale one must not resolve a deferred item with source user)
  const user = {
    id: "q1",
    answer: "u",
    source: "user",
    rationale: "r",
  };
  const spent =
    "user-answer budget spent: 0 of 0 used for the current user prompt";
  assert.equal(fail(app, "resolve", user), spent);
  prompt(app, "/decision-register:pause");
  assert.equal(fail(app, "resolve", { ...user, id: "q2" }), spent);
  assert.deepEqual(eventsOf(app, file), before);
  // a real prompt grants a fresh allowance again
  prompt(app, "go on");
  call(app, "resolve", user);
  assert.equal(app.lastSeen, "a");
  const after = eventsOf(app, file);
  assert.equal(after.length, before.length + 3);
  assert.deepEqual(
    after.slice(before.length).map((e) => e["kind"]),
    ["hook", "prompt", "resolve"],
  );
  // the opening prompt counted too (it arrived before the interview, so no event)
  assert.equal(after.at(-2)?.["count"], 2);
});

test("defer rejects a _meta call and bad arguments, each with its own message", () => {
  sandbox();
  const app = new App();
  const open1 = open(app, ["q1"]);
  assert.ok(open1);
  const err = (args: unknown, modelFacing: boolean): string => {
    const r = app.call("defer", args, modelFacing);
    assert.equal(r?.isError, true);
    return r?.text ?? "";
  };
  assert.equal(
    err({ session_id: "a", args: "q1" }, true),
    "defer is hook-facing: a call carrying _meta claudecode/toolUseId is rejected",
  );
  assert.equal(
    err({ session_id: "a" }, false),
    "invalid arguments: missing required parameter args",
  );
  assert.equal(
    err({ args: "q1" }, false),
    "invalid arguments: missing required parameter session_id",
  );
  assert.equal(
    err({ session_id: "a", args: "q1", id: "q1" }, false),
    "invalid arguments: unknown argument id",
  );
  // none of the rejected calls parked anything or recorded a command
  assert.equal(statusOf(app, "q1")["status"], "Open");
  assert.equal(last(app) ?? null, null);
});

test("defer with empty args (a bare command) records 'no item ids given' and parks nothing", () => {
  sandbox();
  const app = new App();
  prompt(app);
  call(app, "begin_interview", BEGIN);
  call(app, "log_item", item("q1"));
  const r = app.call("defer", { session_id: "a", args: "" }, false);
  assert.equal(r?.isError, false);
  assert.deepEqual(last(app), {
    name: "defer",
    args: "",
    ok: false,
    errors: ["no item ids given"],
  });
  assert.equal(call(app, "status")["items"].parked, 0);
});

test("boundary: defer all parks a Stale item and a model-Parked item, with the user park reason", () => {
  sandbox();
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
    sandbox();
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

/** Removes the folders sandbox() made for this test when the test ends. */
function tidy(t: TestContext): void {
  const made = [
    process.env["CLAUDE_PLUGIN_DATA"],
    process.env["CLAUDE_PROJECT_DIR"],
  ];
  t.after(() => {
    for (const d of made)
      if (d !== undefined) rmSync(d, { recursive: true, force: true });
  });
}

test("defer with another session_id first suspends the interview, then finds none active", (t) => {
  const dir = sandbox();
  tidy(t);
  const app = new App();
  prompt(app);
  const id = call(app, "begin_interview", BEGIN)["interview_id"];
  call(app, "log_item", item("q1"));
  assert.deepEqual(defer(app, "q1", "b"), {});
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
