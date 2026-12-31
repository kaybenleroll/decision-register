import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { projectDir } from "../src/journal.ts";
import { App, HOOK_FACING } from "../src/tools.ts";
import { sandboxEach, TOOL_SCHEMA } from "./support.ts";

// Every test gets fresh data and project directories, removed when it ends; the sandbox
// also unsets CLAUDE_CODE_SESSION_ID, so the start-up fallback session id cannot leak in
// from the environment running the tests.
sandboxEach("life");

// Session ids below are opaque labels: the hooks only compare them for equality, so each
// test names the sessions it needs by role (first, second, ...). A different id from the
// one an interview started under is a "session change".
const SESSION_FIRST = "session-first";
const SESSION_SECOND = "session-second";
const SESSION_THIRD = "session-third";

type R = Record<string, any>;

function call(
  app: App,
  name: string,
  args: unknown,
  modelFacing = !HOOK_FACING.includes(name),
): R {
  const r = app.call(name, args, modelFacing);
  assert.ok(r !== null, `unknown tool ${name}`);
  if (r.isError) throw new Error(r.text);
  return JSON.parse(r.text);
}

const fails = (app: App, name: string, args: unknown, re: RegExp): void =>
  assert.throws(() => call(app, name, args), re);

const BEGIN = { tool_schema: TOOL_SCHEMA, skill: "grill-me", mode: "register" };
const hook = (app: App, name: string, args: Record<string, unknown>): R =>
  call(app, name, args, false);

/** The hook-started (pending) interview of skill `skill` in session `sid`. */
const startedBy = (app: App, sid: string, skill = BEGIN.skill): R =>
  hook(app, "skill_started", {
    tool_schema: BEGIN.tool_schema,
    session_id: sid,
    skill,
  });

function archived(id: string): string[] {
  const f = join(projectDir(), "archive", `${id}.jsonl`);
  assert.ok(existsSync(f), `archived journal missing: ${f}`);
  return readFileSync(f, "utf8").trim().split("\n");
}

const endArgumentRules: ReadonlyArray<{
  name: string;
  args: unknown;
  want: RegExp;
}> = [
  {
    name: "end_interview refuses abandon without a reason",
    args: { abandon: true },
    want: /invalid arguments/,
  },
  {
    name: "end_interview refuses a reason without abandon",
    args: { reason: "r" },
    want: /invalid arguments/,
  },
  {
    name: "end_interview refuses a reason with abandon false",
    args: { abandon: false, reason: "r" },
    want: /invalid arguments/,
  },
  {
    name: "end_interview refuses abandon with a mode other than register",
    args: { mode: "plain", abandon: true, reason: "r" },
    want: /invalid arguments/,
  },
  {
    name: "end_interview refuses a mode given alone",
    args: { mode: "register" },
    want: /invalid arguments/,
  },
  {
    name: "end_interview with no arguments reports no interview to end",
    args: {},
    want: /no interview to end/,
  },
  {
    name: "end_interview with a plain mode reports no interview to end",
    args: { mode: "plain" },
    want: /no interview to end/,
  },
];
for (const c of endArgumentRules) {
  test(c.name, () => {
    const app = new App();
    fails(app, "end_interview", c.args, c.want);
  });
}

test("end_interview ends an active interview with nothing open as normal", () => {
  const app = new App();
  const { interview_id: id } = call(app, "begin_interview", BEGIN);
  call(app, "log_item", {
    id: "q1",
    kind: "question",
    text: "t",
    answer: "a",
    source: "model",
    rationale: "r",
  });
  const r = call(app, "end_interview", {});
  assert.equal(r["end_kind"], "normal");
  assert.equal(r["state"], "ended");
  assert.match(r["decision_log"], new RegExp(`decision-${id}\\.md$`));
  const lines = archived(id).map((l) => JSON.parse(l));
  assert.equal(lines.at(-1)["kind"], "end");
  assert.equal(lines.at(-1)["end_kind"], "normal");
  assert.equal(lines.at(-1)["mode"], "register");
  const log = readFileSync(r["decision_log"], "utf8");
  assert.match(log, /^interview_id: /);
  assert.match(log, /\nstate: ended\n/);
  assert.match(log, /\nend_kind: normal\n/);
  const st = call(app, "status", {});
  assert.equal(st["state"], "none");
  assert.equal(st["interview_id"], null);
  assert.equal(st["decision_log"], null);
  assert.equal(st["items"]["resolved"], 0);
});

test("end_interview with items open needs abandon and a reason", () => {
  const app = new App();
  const { interview_id: id } = call(app, "begin_interview", BEGIN);
  call(app, "log_item", { id: "q1", kind: "question", text: "t" });
  fails(app, "end_interview", {}, /still open: q1/);
  fails(app, "end_interview", { abandon: true }, /invalid arguments/);
  const r = call(app, "end_interview", { abandon: true, reason: "user left" });
  assert.equal(r["end_kind"], "ended_incomplete_by_model");
  const end = archived(id)
    .map((l) => JSON.parse(l))
    .at(-1);
  assert.equal(end["reason"], "user left");
  assert.match(
    readFileSync(r["decision_log"], "utf8"),
    /ended incomplete by the model/,
  );
});

test("abandon with nothing open is refused", () => {
  const app = new App();
  call(app, "begin_interview", BEGIN);
  fails(
    app,
    "end_interview",
    { abandon: true, reason: "r" },
    /nothing is open/,
  );
});

test("mode plain on an interview that is not pending is refused", () => {
  const app = new App();
  call(app, "begin_interview", BEGIN);
  fails(app, "end_interview", { mode: "plain" }, /only to a pending/);
});

test("a pending interview is stood down by mode plain only", () => {
  const app = new App();
  startedBy(app, SESSION_FIRST);
  fails(app, "end_interview", {}, /pending interview: use mode plain/);
  fails(app, "end_interview", { abandon: true, reason: "r" }, /pending/);
  const id = call(app, "status", {})["interview_id"];
  const r = call(app, "end_interview", { mode: "plain" });
  assert.equal(r["end_kind"], "stood_down");
  const end = archived(id)
    .map((l) => JSON.parse(l))
    .at(-1);
  assert.equal(end["mode"], "plain");
  assert.match(readFileSync(r["decision_log"], "utf8"), /\nmode: plain\n/);
  assert.equal(call(app, "status", {})["state"], "none");
});

/** A finished interview (state complete, decision log written) in session `sid`. */
function completed(sid: string): App {
  const app = new App();
  hook(app, "note_prompt", { session_id: sid, prompt: "go" });
  call(app, "begin_interview", BEGIN);
  call(app, "log_item", { id: "q1", kind: "question", text: "t" });
  call(app, "resolve", {
    id: "q1",
    answer: "a",
    source: "model",
    rationale: "r",
  });
  hook(app, "check_stop", { session_id: sid, last_assistant_message: "done" });
  return app;
}

test("status has no decision log before any Stop check", () => {
  const app = new App();
  hook(app, "note_prompt", { session_id: SESSION_FIRST, prompt: "go" });
  call(app, "begin_interview", BEGIN);
  assert.equal(call(app, "status", {})["decision_log"], null);
});

test("a blocked finish attempt writes no decision log", () => {
  const app = new App();
  hook(app, "note_prompt", { session_id: SESSION_FIRST, prompt: "go" });
  call(app, "begin_interview", BEGIN);
  call(app, "log_item", { id: "q1", kind: "question", text: "t" });
  hook(app, "check_stop", {
    session_id: SESSION_FIRST,
    last_assistant_message: "done",
  });
  assert.equal(
    call(app, "status", {})["decision_log"],
    null,
    "blocked: no log",
  );
});

test("an allowed finish attempt completes the interview and status reports the log path", () => {
  const app = completed(SESSION_FIRST);
  const done = call(app, "status", {});
  assert.equal(done["state"], "complete");
  const lines = readFileSync(done["decision_log"], "utf8").split("\n");
  assert.equal(lines[1], `journal_position: ${done["last_event"]}`);
  assert.equal(lines[2], "state: complete");
});

test("ending a completed interview reports ended_after_completion", () => {
  const app = completed(SESSION_FIRST);
  const r = call(app, "end_interview", {});
  assert.equal(r["end_kind"], "ended_after_completion");
});

test("resume is refused while an interview is active", () => {
  const app = new App();
  call(app, "begin_interview", BEGIN);
  fails(app, "resume", {}, /wrong state: active/);
});

test("discard is refused while an interview is active", () => {
  const app = new App();
  call(app, "begin_interview", BEGIN);
  fails(app, "discard", {}, /wrong state: active/);
});

test("resume with no unfinished journal is refused", () => {
  const app = new App();
  fails(app, "resume", {}, /no unfinished journal/);
});

test("discard of an unknown interview id is refused naming the id", () => {
  const app = new App();
  fails(app, "discard", { id: "iv-1" }, /unknown interview id: iv-1/);
});

test("the second Stop check stands a pending interview down", () => {
  const app = new App();
  startedBy(app, SESSION_FIRST);
  const id = call(app, "status", {})["interview_id"];
  hook(app, "check_stop", {
    session_id: SESSION_FIRST,
    last_assistant_message: "hi",
  });
  assert.equal(call(app, "status", {})["state"], "pending");
  hook(app, "check_stop", {
    session_id: SESSION_FIRST,
    last_assistant_message: "hi",
  });
  assert.equal(call(app, "status", {})["state"], "none");
  const end = archived(id)
    .map((l) => JSON.parse(l))
    .at(-1);
  assert.equal(end["end_kind"], "stood_down");
  assert.equal(end["mode"], "not_engaged");
  assert.equal(end["reason"], "skill did not engage");
});

test("an engaged interview is not stood down by later Stop checks", () => {
  const app = new App();
  startedBy(app, SESSION_FIRST);
  hook(app, "check_stop", {
    session_id: SESSION_FIRST,
    last_assistant_message: "hi",
  });
  call(app, "begin_interview", BEGIN);
  for (let i = 0; i < 3; i += 1) {
    hook(app, "check_stop", {
      session_id: SESSION_FIRST,
      last_assistant_message: "x",
    });
  }
  const st = call(app, "status", {});
  assert.equal(st["hook_health"]["check_stop"], 4);
  assert.equal(st["state"], "active");
});

test("a session change stands a pending interview down", () => {
  const app = new App();
  startedBy(app, SESSION_FIRST);
  const pending = call(app, "status", {})["interview_id"];
  hook(app, "note_prompt", { session_id: SESSION_SECOND, prompt: "p" });
  assert.equal(call(app, "status", {})["state"], "none");
  const end = archived(pending)
    .map((l) => JSON.parse(l))
    .at(-1);
  assert.equal(end["end_kind"], "stood_down");
  assert.equal(end["mode"], "not_engaged");
});

test("a session change with open items suspends the interview and keeps its journal", () => {
  const app = new App();
  hook(app, "note_prompt", { session_id: SESSION_SECOND, prompt: "p" });
  const { interview_id: act } = call(app, "begin_interview", BEGIN);
  call(app, "log_item", { id: "q1", kind: "question", text: "t" });
  hook(app, "check_stop", {
    session_id: SESSION_SECOND,
    last_assistant_message: "x",
  });
  assert.equal(call(app, "status", {})["state"], "active");
  hook(app, "check_stop", {
    session_id: SESSION_THIRD,
    last_assistant_message: "x",
  });
  assert.equal(call(app, "status", {})["state"], "none");
  // Open items at a session change suspend the interview: the journal is kept, no `end`.
  const kept = readFileSync(join(projectDir(), `${act}.jsonl`), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.equal(kept.at(-1)["kind"], "suspend");
  assert.equal(kept.at(-1)["by"], "session_change");
  assert.ok(!kept.some((e) => e["kind"] === "end"));
  assert.ok(!existsSync(join(projectDir(), "archive", `${act}.jsonl`)));
});

const owner = (app: App): unknown => call(app, "status", {})["owner_skill"];

test("owner_skill is cleared when a session change suspends the interview", () => {
  const app = new App();
  startedBy(app, SESSION_FIRST);
  call(app, "begin_interview", { ...BEGIN, skill: "query-walkthrough" });
  assert.equal(owner(app), "query-walkthrough");
  call(app, "log_item", { id: "q1", kind: "question", text: "t" });
  hook(app, "note_prompt", { session_id: SESSION_SECOND, prompt: "p" });
  assert.equal(call(app, "status", {})["state"], "none");
  assert.equal(owner(app), null);
});

test("owner_skill is cleared when the second Stop check stands the interview down", () => {
  const app = new App();
  startedBy(app, SESSION_FIRST);
  hook(app, "check_stop", {
    session_id: SESSION_FIRST,
    last_assistant_message: "hi",
  });
  assert.equal(owner(app), "grill-me");
  hook(app, "check_stop", {
    session_id: SESSION_FIRST,
    last_assistant_message: "hi",
  });
  assert.equal(owner(app), null);
});

test("owner_skill is cleared when input reaches end of file", () => {
  const app = new App();
  startedBy(app, SESSION_FIRST);
  app.onEof();
  assert.equal(owner(app), null);
});

test("a session change with nothing open ends the interview normally", () => {
  const app = new App();
  hook(app, "note_prompt", { session_id: SESSION_FIRST, prompt: "p" });
  const { interview_id: one } = call(app, "begin_interview", BEGIN);
  startedBy(app, SESSION_SECOND, "other");
  const first = archived(one)
    .map((l) => JSON.parse(l))
    .at(-1);
  assert.equal(first["end_kind"], "normal");
});

test("a session change after completion ends the interview as ended_after_completion", () => {
  const app = new App();
  hook(app, "note_prompt", { session_id: SESSION_FIRST, prompt: "p" });
  const { interview_id: two } = call(app, "begin_interview", BEGIN);
  call(app, "log_item", { id: "q1", kind: "question", text: "t" });
  call(app, "resolve", {
    id: "q1",
    answer: "a",
    source: "model",
    rationale: "r",
  });
  hook(app, "check_stop", {
    session_id: SESSION_FIRST,
    last_assistant_message: "done",
  });
  assert.equal(call(app, "status", {})["state"], "complete");
  hook(app, "note_prompt", { session_id: SESSION_SECOND, prompt: "p" });
  const second = archived(two)
    .map((l) => JSON.parse(l))
    .at(-1);
  assert.equal(second["end_kind"], "ended_after_completion");
});
