import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { projectKey } from "../src/journal.ts";
import { App } from "../src/tools.ts";

// Journals and pid files go to a fresh directory, never the shared default data root.
process.env["CLAUDE_PLUGIN_DATA"] = mkdtempSync(join(tmpdir(), "reg-data-"));
process.env["CLAUDE_PROJECT_DIR"] = mkdtempSync(join(tmpdir(), "reg-proj-"));

const HOOK = [
  "note_prompt",
  "skill_started",
  "check_stop",
  "suspend",
  "restore",
];

// The start-up fallback session id must not leak in from the environment running the tests.
delete process.env["CLAUDE_CODE_SESSION_ID"];

type R = Record<string, any>;

/** A user-sourced answer needs a prompt (REQ-32): give each such call its own. */
function userPrompt(app: App, name: string, args: unknown): void {
  const a = args as Record<string, unknown>;
  if (
    ["resolve", "park", "log_item"].includes(name) &&
    (a["source"] === "user" || a["parked_by"] === "user")
  ) {
    app.call(
      "note_prompt",
      { session_id: app.lastSeen ?? "s", prompt: "p" },
      false,
    );
  }
}

function call(
  app: App,
  name: string,
  args: unknown,
  modelFacing = !HOOK.includes(name),
): R {
  userPrompt(app, name, args);
  const r = app.call(name, args, modelFacing);
  assert.ok(r !== null, `unknown tool ${name}`);
  if (r.isError) throw new Error(r.text);
  return JSON.parse(r.text);
}

const fails = (
  app: App,
  name: string,
  args: unknown,
  re: RegExp,
  modelFacing?: boolean,
): void => assert.throws(() => call(app, name, args, modelFacing), re);

const BEGIN = { tool_schema: 6, skill: "grill-me", mode: "register" };

function started(): App {
  const app = new App();
  call(app, "begin_interview", BEGIN);
  return app;
}

const q = (app: App, id: string, extra: R = {}): R =>
  call(app, "log_item", { id, kind: "question", text: `t ${id}`, ...extra });

const ANS = { answer: "a", source: "model", rationale: "because" };

test("begin is idempotent and checks the schema version", () => {
  const app = new App();
  const a = call(app, "begin_interview", BEGIN);
  const b = call(app, "begin_interview", BEGIN);
  assert.equal(a["existing"], false);
  assert.equal(b["existing"], true);
  assert.equal(a["interview_id"], b["interview_id"]);
  assert.match(a["interview_id"], /^iv-\d{8}T\d{6}Z-[0-9a-f]{8}$/);
  fails(app, "begin_interview", { ...BEGIN, tool_schema: 3 }, /3.*6/);
  assert.equal(
    call(app, "status", {})["version_mismatch"].plugin_tool_schema,
    3,
  );
  call(app, "begin_interview", BEGIN);
  assert.equal(call(app, "status", {})["version_mismatch"], null);
});

test("log_item starts implicitly; a rule error does not", () => {
  const app = new App();
  fails(
    app,
    "log_item",
    { kind: "subquestion", text: "t" },
    /subquestion needs a parent/,
  );
  assert.equal(call(app, "status", {})["state"], "none");
  q(app, "q1");
  const s = call(app, "status", {});
  assert.equal(s["state"], "active");
  assert.equal(s["last_event"], 2); // start, item
});

test("argument validation names the parameter", () => {
  const app = started();
  fails(
    app,
    "log_item",
    { kind: "question", text: "t", answer: "a" },
    /missing source, rationale/,
  );
  fails(
    app,
    "log_item",
    { kind: "question", text: "t", extra: 1 },
    /unknown argument extra/,
  );
  fails(app, "log_item", { kind: "nope", text: "t" }, /kind must be one of/);
  fails(
    app,
    "log_item",
    { id: "bad id", kind: "question", text: "t" },
    /id must match/,
  );
  fails(
    app,
    "log_item",
    { kind: "question", text: " " },
    /text must not be blank/,
  );
  fails(
    app,
    "log_item",
    { kind: "question", text: "t", depends_on: [1] },
    /depends_on/,
  );
  fails(
    app,
    "log_item",
    { kind: "question", text: "t", ...ANS, rationale: "a\nb" },
    /rationale/,
  );
  fails(app, "resolve", { id: "q1" }, /missing answer, source, rationale/);
  fails(
    app,
    "park",
    { id: "q1", reason: "r" },
    /missing required parameter parked_by/,
  );
  fails(
    app,
    "park",
    { id: "q1", reason: "r", parked_by: "robot" },
    /parked_by must be one of/,
  );
  fails(app, "reopen", { id: "q1" }, /missing required parameter reason/);
  fails(app, "status", { x: 1 }, /unknown argument x/);
  fails(app, "status", "nope", /arguments must be an object/);
  assert.equal(call(app, "status", {})["items"].open, 0);
});

test("resolve, park, reopen and Stale through the tools", () => {
  const app = started();
  q(app, "a");
  q(app, "b", { depends_on: ["a"] });
  call(app, "resolve", { id: "a", ...ANS });
  assert.deepEqual(
    call(app, "log_item", {
      id: "c",
      kind: "decision",
      text: "c",
      depends_on: ["b"],
      ...ANS,
      source: "user",
    }),
    {
      id: "c",
      status: "Resolved",
    },
  );
  call(app, "resolve", { id: "b", ...ANS, source: "user" });
  assert.deepEqual(call(app, "reopen", { id: "a", reason: "why" }), {
    id: "a",
    status: "Open",
    stale: ["b", "c"],
  });
});

test("rejections name the id and status", () => {
  const app = started();
  q(app, "a");
  call(app, "resolve", { id: "a", ...ANS });
  fails(
    app,
    "resolve",
    { id: "a", ...ANS },
    /cannot resolve a: item is Resolved/,
  );
  fails(
    app,
    "park",
    { id: "a", reason: "r", parked_by: "model" },
    /cannot park a: item is Resolved/,
  );
  fails(app, "reopen", { id: "nope", reason: "r" }, /no such item: nope/);
  q(app, "b");
  call(app, "park", { id: "b", reason: "r", parked_by: "user" });
  fails(
    app,
    "park",
    { id: "b", reason: "r", parked_by: "model" },
    /cannot park b: item is Parked/,
  );
  call(app, "resolve", { id: "b", ...ANS, source: "user" });
});

test("status carries every contract field and a consistent tree", () => {
  const app = started();
  q(app, "a");
  q(app, "b");
  call(app, "park", { id: "b", reason: "later", parked_by: "user" });
  call(app, "resolve", { id: "a", ...ANS });
  const s = call(app, "status", {});
  for (const k of [
    "server_version",
    "tool_schema",
    "journal_schema",
    "state",
    "interview_id",
    "items",
    "tree",
    "hook_health",
    "last_event",
    "resumable",
    "version_mismatch",
    "decision_log",
    "write_error",
  ])
    assert.ok(k in s, k);
  assert.deepEqual(
    s["tree"].map((i: R) => i["status"]),
    ["Parked", "Resolved"],
  );
  assert.equal(s["tree"][0].parked_by, "user");
  assert.equal(s["tree"][0].answer, null);
  assert.equal(s["tree"][1].answer, "a");
  assert.deepEqual(s["items"], { open: 0, resolved: 1, parked: 1, stale: 0 });
});

test("note_prompt: hook-facing only, no-op while idle, agent messages ignored", () => {
  const app = new App();
  const np = (prompt: string): R =>
    call(
      app,
      "note_prompt",
      { session_id: app.lastSeen ?? "s", prompt },
      false,
    );
  assert.deepEqual(np("hello"), {});
  assert.equal(call(app, "status", {})["hook_health"].note_prompt, 0);
  assert.equal(call(app, "status", {})["hook_health"].prompt_seen, true);
  fails(
    app,
    "note_prompt",
    { session_id: "s", prompt: "x" },
    /hook-facing/,
    true,
  );
  call(app, "begin_interview", BEGIN);
  assert.equal(call(app, "status", {})["hook_health"].note_prompt, 1);
  np('<agent-message from="a">\n[Subagent hand-back]');
  np(" <agent-message ");
  np("text <agent-message ");
  assert.equal(call(app, "status", {})["hook_health"].note_prompt, 3);
});

test("unknown tool is not handled here", () => {
  assert.equal(new App().call("no_such_tool", {}, false), null);
});

test("hook-facing tools reject a model-style call and change nothing", () => {
  const app = started();
  q(app, "q1");
  const before = call(app, "status", {});
  for (const [name, args] of [
    ["note_prompt", { session_id: "s", prompt: "p" }],
    ["skill_started", { tool_schema: 6, session_id: "s", skill: "grill-me" }],
    ["check_stop", { session_id: "s", last_assistant_message: "done" }],
  ] as const) {
    const r = app.call(name, args, true);
    assert.ok(r !== null, `${name} must be an isError result, not unknown`);
    assert.equal(r.isError, true);
    assert.match(r.text, new RegExp(`${name}.*hook-facing`));
  }
  assert.deepEqual(call(app, "status", {}), before);
});

test("note_prompt counts only while an interview exists; start keeps one prompt", () => {
  const app = new App();
  const np = (prompt: string): R =>
    call(app, "note_prompt", { session_id: "s1", prompt });
  assert.deepEqual(np("one"), {});
  assert.deepEqual(np("two"), {});
  let h = call(app, "status", {})["hook_health"];
  assert.deepEqual(h, {
    note_prompt: 0,
    skill_started: 0,
    check_stop: 0,
    prompt_seen: true,
  });
  call(app, "begin_interview", BEGIN);
  h = call(app, "status", {})["hook_health"];
  assert.equal(h.note_prompt, 1);
  assert.equal(h.prompt_seen, false);
  np("");
  np("   ");
  assert.equal(call(app, "status", {})["hook_health"].note_prompt, 3);
});

test("note_prompt: agent-message prefix is a complete no-op, other forms count", () => {
  const app = new App();
  const np = (prompt: string): R =>
    call(app, "note_prompt", { session_id: "s1", prompt });
  np('<agent-message from="a1">\n[Subagent hand-back] x');
  assert.equal(call(app, "status", {})["hook_health"].prompt_seen, false);
  call(app, "begin_interview", BEGIN);
  np('<agent-message from="a1">');
  assert.equal(call(app, "status", {})["hook_health"].note_prompt, 0);
  np('\n<agent-message from="a1">');
  np('I read <agent-message from="x"> and agree');
  assert.equal(call(app, "status", {})["hook_health"].note_prompt, 2);
});

test("note_prompt: task-notification prefix is a complete no-op, other forms count", () => {
  const app = started();
  q(app, "q1");
  const np = (prompt: string): R =>
    call(app, "note_prompt", { session_id: "s1", prompt });
  const stop = (): R =>
    call(app, "check_stop", {
      session_id: "s1",
      last_assistant_message: "all done",
    });
  const count = (): unknown =>
    call(app, "status", {})["hook_health"].note_prompt;
  const before = count() as number;
  // two blocks use the per-prompt cap; a notification must not reset it
  np("go on");
  assert.equal(stop()["decision"], "block");
  assert.equal(stop()["decision"], "block");
  for (const n of [
    "<task-notification>\n<task-id>b1</task-id>",
    '<task-notification id="x">\n<task-id>b1</task-id>',
    "<task-notification\n",
    "<task-notification>",
  ]) {
    assert.deepEqual(np(n), {});
    assert.deepEqual(stop(), {}, `cap not reset by ${JSON.stringify(n)}`);
  }
  assert.equal(count(), before + 1);
  // shapes that still count as user prompts
  for (const n of [
    "<task-notificationX",
    " <task-notification>",
    "\n<task-notification>",
    "I read <task-notification> and agree",
  ]) {
    np(n);
    assert.equal(stop()["decision"], "block", `typed ${JSON.stringify(n)}`);
  }
  assert.equal(count(), before + 5);
});

test("note_prompt validates its arguments", () => {
  const app = new App();
  fails(app, "note_prompt", { prompt: "p" }, /session_id/);
  fails(app, "note_prompt", { session_id: "", prompt: "p" }, /session_id/);
  fails(app, "note_prompt", { session_id: "s" }, /prompt/);
  fails(app, "note_prompt", { session_id: "s", prompt: "p", x: 1 }, /unknown/);
});

test("skill_started: returns {}, counts while an interview exists, flags mismatch", () => {
  const app = new App();
  const ss = (tool_schema: number, skill = "grill-me"): R =>
    call(app, "skill_started", { tool_schema, session_id: "s1", skill });
  assert.deepEqual(ss(6, "other-skill"), {});
  assert.equal(call(app, "status", {})["hook_health"].skill_started, 0);
  call(app, "begin_interview", BEGIN);
  assert.deepEqual(ss(6), {});
  assert.deepEqual(ss(3), {});
  let st = call(app, "status", {});
  assert.equal(st["hook_health"].skill_started, 2);
  assert.deepEqual(st["version_mismatch"], {
    plugin_tool_schema: 3,
    server_tool_schema: 6,
  });
  ss(6);
  st = call(app, "status", {});
  assert.equal(st["version_mismatch"], null);
  assert.equal(st["state"], "active");
});

test("skill_started validates its arguments", () => {
  const app = new App();
  fails(app, "skill_started", { session_id: "s", skill: "g" }, /tool_schema/);
  fails(
    app,
    "skill_started",
    { tool_schema: 0, session_id: "s", skill: "g" },
    /tool_schema/,
  );
  fails(app, "skill_started", { tool_schema: 6, skill: "g" }, /session_id/);
  fails(app, "skill_started", { tool_schema: 6, session_id: "s" }, /skill/);
});

test("hook calls record the last seen session id; an agent-message does not", () => {
  const app = new App();
  assert.equal(app.lastSeen, null);
  call(app, "note_prompt", { session_id: "s1", prompt: "hi" });
  assert.equal(app.lastSeen, "s1");
  call(app, "note_prompt", { session_id: "s2", prompt: "<agent-message x" });
  assert.equal(app.lastSeen, "s1");
  call(app, "skill_started", { tool_schema: 6, session_id: "s3", skill: "g" });
  assert.equal(app.lastSeen, "s3");
});

test("a user answer needs a prompt, then spends the per-prompt budget", () => {
  const app = started();
  q(app, "a");
  q(app, "b");
  const u = { source: "user", answer: "x", rationale: "r" };
  assert.match(
    String(app.call("resolve", { id: "a", ...u }, true)?.text),
    /hooks are not firing/,
  );
  app.call("note_prompt", { session_id: "s", prompt: "p" }, false);
  assert.equal(app.call("resolve", { id: "a", ...u }, true)?.isError, false);
  assert.match(
    String(app.call("resolve", { id: "b", ...u }, true)?.text),
    /user-answer budget spent: 1 of 1/,
  );
});

test("skill_started lists exactly grill-me and query-walkthrough", () => {
  for (const name of [
    "query-walkthrough-copy",
    "Query-Walkthrough",
    "query-walkthrough ",
    " query-walkthrough",
    "query_walkthrough",
    "query",
  ]) {
    const app = new App();
    call(app, "skill_started", {
      tool_schema: 6,
      session_id: "s",
      skill: name,
    });
    assert.equal(call(app, "status", {})["state"], "none", name);
  }
  const app = new App();
  call(app, "skill_started", {
    tool_schema: 6,
    session_id: "s",
    skill: "query-walkthrough",
  });
  assert.equal(call(app, "status", {})["state"], "pending");
});

test("a listed skill starts a pending interview, even on a mismatch", () => {
  const app = new App();
  app.call(
    "skill_started",
    { tool_schema: 3, session_id: "s", skill: "grill-me" },
    false,
  );
  assert.equal(call(app, "status", {})["state"], "pending");
  assert.deepEqual(call(app, "status", {})["version_mismatch"], {
    plugin_tool_schema: 3,
    server_tool_schema: 6,
  });
  const r = call(app, "begin_interview", {
    tool_schema: 6,
    skill: "x",
    mode: "register",
  });
  assert.equal(r["existing"], true);
  assert.equal(r["state"], "active");
});

test("begin_interview claims a pending or ownerless interview; an active owned one keeps its owner (REQ-15)", () => {
  const sk = (app: App, skill: string): R =>
    call(app, "skill_started", { tool_schema: 6, session_id: "s", skill });
  const owner = (app: App): unknown => call(app, "status", {})["owner_skill"];
  const begin = (app: App, skill: string): R =>
    call(app, "begin_interview", { ...BEGIN, skill });
  // A different skill claims a pending interview; the old owner is then a guest.
  let app = new App();
  sk(app, "grill-me");
  const r = begin(app, "query-walkthrough");
  assert.equal(r["existing"], true);
  assert.equal(r["state"], "active");
  assert.equal(owner(app), "query-walkthrough");
  begin(app, "grill-me");
  assert.equal(owner(app), "query-walkthrough");
  // The same skill engaging its own pending interview changes nothing.
  app = new App();
  sk(app, "grill-me");
  begin(app, "grill-me");
  assert.equal(owner(app), "grill-me");
  // An implicit (ownerless) active interview is claimed by the first begin_interview only.
  app = new App();
  call(app, "log_item", { id: "q1", kind: "question", text: "t" });
  assert.equal(owner(app), null);
  const b = begin(app, "grill-me");
  assert.equal(b["existing"], true);
  assert.equal(b["state"], "active");
  assert.equal(owner(app), "grill-me");
  begin(app, "query-walkthrough");
  assert.equal(owner(app), "grill-me");
  // An ownerless interview that has become complete is claimed too, and stays complete.
  app = new App();
  call(app, "log_item", { id: "q1", kind: "question", text: "t" });
  call(app, "resolve", {
    id: "q1",
    answer: "a",
    source: "model",
    rationale: "r",
  });
  call(app, "check_stop", { session_id: "s", last_assistant_message: "done" });
  assert.equal(call(app, "status", {})["state"], "complete");
  assert.equal(owner(app), null);
  const c = begin(app, "grill-me");
  assert.equal(c["existing"], true);
  assert.equal(c["state"], "complete");
  assert.equal(owner(app), "grill-me");
  begin(app, "query-walkthrough");
  assert.equal(owner(app), "grill-me");
  // complete to active through log_item keeps the owner.
  app = new App();
  begin(app, "grill-me");
  call(app, "log_item", { id: "q1", kind: "question", text: "t" });
  call(app, "resolve", {
    id: "q1",
    answer: "a",
    source: "model",
    rationale: "r",
  });
  call(app, "check_stop", { session_id: "s", last_assistant_message: "done" });
  assert.equal(call(app, "status", {})["state"], "complete");
  assert.equal(owner(app), "grill-me");
  call(app, "log_item", { id: "q2", kind: "question", text: "t" });
  assert.equal(call(app, "status", {})["state"], "active");
  assert.equal(owner(app), "grill-me");
});

test("status.owner_skill: null with no interview, the starting skill after a hook or begin start, null for an implicit start, unchanged by a guest, null after end (REQ-15)", () => {
  const sk = (app: App, skill: string): R =>
    call(app, "skill_started", { tool_schema: 6, session_id: "s", skill });
  const owner = (app: App): unknown => call(app, "status", {})["owner_skill"];
  let app = new App();
  assert.equal(owner(app), null);
  sk(app, "grill-me");
  assert.equal(call(app, "status", {})["state"], "pending");
  assert.equal(owner(app), "grill-me");
  // Same skill re-invoked (begin again, hook again): still the owner.
  call(app, "begin_interview", BEGIN);
  call(app, "begin_interview", BEGIN);
  sk(app, "grill-me");
  assert.equal(owner(app), "grill-me");
  // A different skill is a guest: the recorded owner does not change.
  sk(app, "query-walkthrough");
  call(app, "begin_interview", { ...BEGIN, skill: "query-walkthrough" });
  assert.equal(owner(app), "grill-me");
  call(app, "end_interview", {});
  assert.equal(owner(app), null);
  // A begin_interview start (no hook) records its own skill.
  app = new App();
  call(app, "begin_interview", { ...BEGIN, skill: "query-walkthrough" });
  assert.equal(owner(app), "query-walkthrough");
  // An implicit start has no owner although the interview is active.
  app = new App();
  call(app, "log_item", { id: "q1", kind: "question", text: "t" });
  assert.equal(call(app, "status", {})["state"], "active");
  assert.equal(owner(app), null);
});

const finish = (app: App): R =>
  call(app, "check_stop", { session_id: "s", last_assistant_message: "done" });
const unlogged = (app: App): R =>
  call(app, "check_stop", {
    session_id: "s",
    last_assistant_message: "What colour should the door be?",
  });

test("an allowed finish attempt with an empty register leaves the interview active (#223)", () => {
  const app = new App();
  const { interview_id: id } = call(app, "begin_interview", BEGIN);
  assert.deepEqual(finish(app), {});
  const s = call(app, "status", {});
  assert.equal(s["state"], "active");
  assert.match(readFileSync(s["decision_log"], "utf8"), /^state: active$/m);
  const block = unlogged(app);
  assert.equal(block["decision"], "block");
  assert.match(block["reason"], /end_interview/);
  call(app, "pause", { session_id: "s" }, false);
  assert.equal(call(app, "status", {})["paused"], true);
  q(app, "q1");
  assert.equal(
    call(app, "end_interview", { abandon: true, reason: "r" })["end_kind"],
    "ended_incomplete_by_model",
  );
  const events = readFileSync(
    join(
      process.env["CLAUDE_PLUGIN_DATA"] as string,
      projectKey(),
      "archive",
      `${id}.jsonl`,
    ),
    "utf8",
  )
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l)["kind"]);
  assert.ok(!events.includes("complete"));
});

test("end_interview before the first item ends an empty interview as normal (#223)", () => {
  const app = started();
  finish(app);
  assert.equal(call(app, "end_interview", {})["end_kind"], "normal");
});

test("a finish attempt with every item resolved still completes (#223)", () => {
  const app = started();
  q(app, "q1");
  call(app, "resolve", { id: "q1", ...ANS });
  finish(app);
  assert.equal(call(app, "status", {})["state"], "complete");
});

test("an unlogged question with every item resolved keeps the 'Open items:' lead (#223)", () => {
  const app = started();
  q(app, "q1");
  call(app, "resolve", { id: "q1", ...ANS });
  const block = unlogged(app);
  assert.equal(block["decision"], "block");
  assert.match(block["reason"], /Open items:/);
  assert.doesNotMatch(block["reason"], /end_interview/);
});
