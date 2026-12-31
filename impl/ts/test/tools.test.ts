import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import pkg from "../package.json" with { type: "json" };
import { projectDir, projectKey } from "../src/journal.ts";
import { App, HOOK_FACING } from "../src/tools.ts";
import { sandboxEach, TOOL_SCHEMA } from "./support.ts";

// Journals and pid files go to fresh directories for every test, never the shared default
// data root; the sandbox also unsets CLAUDE_CODE_SESSION_ID, so the start-up fallback
// session id cannot leak in from the environment running the tests.
sandboxEach("reg");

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
      { session_id: app.lastSeen ?? SESSION, prompt: "p" },
      false,
    );
  }
}

function call(
  app: App,
  name: string,
  args: unknown,
  modelFacing = !HOOK_FACING.includes(name),
): R {
  userPrompt(app, name, args);
  const r = app.call(name, args, modelFacing);
  assert.ok(r !== null, `unknown tool ${name}`);
  if (r.isError) throw new Error(r.text);
  return JSON.parse(r.text);
}

/** A string is the exact error text; a RegExp only where the wording does not matter. */
const fails = (
  app: App,
  name: string,
  args: unknown,
  want: RegExp | string,
  modelFacing?: boolean,
): void =>
  assert.throws(
    () => call(app, name, args, modelFacing),
    typeof want === "string" ? { message: want } : want,
  );

// Session ids are opaque labels: the hooks only compare them for equality. SESSION is the
// one session most tests run in; the numbered ones are for tests that need distinct ids.
const SESSION = "session-under-test";
const SESSION_ONE = "session-one";
const SESSION_TWO = "session-two";
const SESSION_THREE = "session-three";

// A tool_schema older than the server's, as a plugin built against an earlier contract
// would send (any value other than TOOL_SCHEMA is a mismatch).
const OLD_TOOL_SCHEMA = 3;

const BEGIN = { tool_schema: TOOL_SCHEMA, skill: "grill-me", mode: "register" };

function started(): App {
  const app = new App();
  call(app, "begin_interview", BEGIN);
  return app;
}

// Placeholder item: `id` is a short label chosen by the test and the text is derived from it,
// so no test depends on what an item says.
const q = (app: App, id: string, extra: R = {}): R =>
  call(app, "log_item", { id, kind: "question", text: `t ${id}`, ...extra });

// A model's placeholder answer to an item: resolve and log_item both need the three fields
// answer, source and rationale together; only the status-shape test asserts the answer text.
const ANS = { answer: "a", source: "model", rationale: "because" };

test("a repeated begin_interview returns the existing interview", () => {
  const app = new App();
  const a = call(app, "begin_interview", BEGIN);
  const b = call(app, "begin_interview", BEGIN);
  assert.equal(a["existing"], false);
  assert.equal(b["existing"], true);
  assert.equal(a["interview_id"], b["interview_id"]);
  assert.match(a["interview_id"], /^iv-\d{8}T\d{6}Z-[0-9a-f]{8}$/);
});

test("a begin with another tool_schema is refused as a mismatch", () => {
  const app = started();
  fails(
    app,
    "begin_interview",
    { ...BEGIN, tool_schema: OLD_TOOL_SCHEMA },
    `tool_schema mismatch: plugin ${OLD_TOOL_SCHEMA}, server ${TOOL_SCHEMA}`,
  );
  assert.equal(
    call(app, "status", {})["version_mismatch"].plugin_tool_schema,
    OLD_TOOL_SCHEMA,
  );
});

test("a begin with the right tool_schema clears a reported mismatch", () => {
  const app = started();
  assert.throws(() =>
    call(app, "begin_interview", { ...BEGIN, tool_schema: OLD_TOOL_SCHEMA }),
  );
  assert.notEqual(call(app, "status", {})["version_mismatch"], null);
  call(app, "begin_interview", BEGIN);
  assert.equal(call(app, "status", {})["version_mismatch"], null);
});

test("a log_item rule error does not start an interview", () => {
  const app = new App();
  fails(
    app,
    "log_item",
    { kind: "subquestion", text: "t" },
    /subquestion needs a parent/,
  );
  assert.equal(call(app, "status", {})["state"], "none");
});

test("log_item starts an interview implicitly", () => {
  const app = new App();
  q(app, "q1");
  const s = call(app, "status", {});
  assert.equal(s["state"], "active");
  assert.equal(s["last_event"], 2); // start, item
});

const argumentRules: ReadonlyArray<{
  name: string;
  tool: string;
  args: unknown;
  want: RegExp | string;
}> = [
  {
    name: "log_item with an answer lists the missing source and rationale",
    tool: "log_item",
    args: { kind: "question", text: "t", answer: "a" },
    want: /missing source, rationale/,
  },
  {
    name: "log_item refuses an unknown argument by name",
    tool: "log_item",
    args: { kind: "question", text: "t", extra: 1 },
    want: /unknown argument extra/,
  },
  {
    name: "log_item refuses a kind outside the list",
    tool: "log_item",
    args: { kind: "nope", text: "t" },
    want: /kind must be one of/,
  },
  {
    name: "log_item refuses an id with a space",
    tool: "log_item",
    args: { id: "bad id", kind: "question", text: "t" },
    want: /id must match/,
  },
  {
    name: "log_item refuses blank text",
    tool: "log_item",
    args: { kind: "question", text: " " },
    want: /text must not be blank/,
  },
  {
    name: "log_item refuses depends_on that is not an array of ids",
    tool: "log_item",
    args: { kind: "question", text: "t", depends_on: [1] },
    want: "invalid arguments: depends_on must be an array of ids",
  },
  {
    name: "log_item refuses a multi-line rationale",
    tool: "log_item",
    args: { kind: "question", text: "t", ...ANS, rationale: "a\nb" },
    want: "invalid arguments: rationale must be a single non-blank line",
  },
  {
    name: "resolve lists the missing answer, source and rationale",
    tool: "resolve",
    args: { id: "q1" },
    want: /missing answer, source, rationale/,
  },
  {
    name: "park refuses a missing parked_by",
    tool: "park",
    args: { id: "q1", reason: "r" },
    want: /missing required parameter parked_by/,
  },
  {
    name: "park refuses a parked_by outside the list",
    tool: "park",
    args: { id: "q1", reason: "r", parked_by: "robot" },
    want: /parked_by must be one of/,
  },
  {
    name: "reopen refuses a missing reason",
    tool: "reopen",
    args: { id: "q1" },
    want: /missing required parameter reason/,
  },
  {
    name: "status refuses an unknown argument",
    tool: "status",
    args: { x: 1 },
    want: "invalid arguments: unknown argument x",
  },
  {
    name: "status refuses arguments that are not an object",
    tool: "status",
    args: "nope",
    want: /arguments must be an object/,
  },
];
for (const c of argumentRules) {
  test(`argument validation: ${c.name}`, () => {
    const app = started();
    fails(app, c.tool, c.args, c.want);
    assert.equal(call(app, "status", {})["items"].open, 0);
  });
}

test("reopening a resolved item marks its dependents Stale", () => {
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

test("a rejected transition names the item id and its status", () => {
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
  // A user-Parked item can still be resolved (REQ-31 transition table).
  assert.deepEqual(call(app, "resolve", { id: "b", ...ANS, source: "user" }), {
    id: "b",
    status: "Resolved",
  });
  assert.deepEqual(
    call(app, "status", {})["tree"].map((i: R) => [i["id"], i["status"]]),
    [
      ["a", "Resolved"],
      ["b", "Resolved"],
    ],
  );
});

test("status reports the full contract shape", () => {
  const app = new App();
  const id = call(app, "begin_interview", BEGIN)["interview_id"];
  q(app, "a");
  q(app, "b");
  call(app, "park", { id: "b", reason: "later", parked_by: "user" });
  call(app, "resolve", { id: "a", ...ANS });
  const s = call(app, "status", {});
  assert.equal(s["server_version"], pkg.version);
  assert.equal(s["tool_schema"], TOOL_SCHEMA);
  assert.equal(s["journal_schema"], 3); // the contract's journal schema version
  assert.equal(s["state"], "active");
  assert.equal(s["interview_id"], id);
  // Seven journal events: start, items a and b, the hook and prompt events of the note_prompt
  // the call helper sends before the user park, the park, and the resolve.
  assert.equal(s["last_event"], 7);
  assert.deepEqual(s["hook_health"], {
    note_prompt: 1,
    skill_started: 0,
    check_stop: 0,
    prompt_seen: false,
  });
  assert.deepEqual(s["resumable"], []);
  assert.equal(s["version_mismatch"], null);
  // No Stop check or end yet, so the decision log is not written.
  assert.equal(s["decision_log"], null);
  assert.equal(s["write_error"], null);
  assert.deepEqual(
    s["tree"].map((i: R) => i["status"]),
    ["Parked", "Resolved"],
  );
  assert.equal(s["tree"][0].parked_by, "user");
  assert.equal(s["tree"][0].answer, null);
  assert.equal(s["tree"][1].answer, "a");
  assert.deepEqual(s["items"], { open: 0, resolved: 1, parked: 1, stale: 0 });
});

const notePrompt = (app: App, prompt: string): R =>
  call(
    app,
    "note_prompt",
    { session_id: app.lastSeen ?? SESSION, prompt },
    false,
  );

test("note_prompt: refuses a model-facing call", () => {
  const app = new App();
  fails(
    app,
    "note_prompt",
    { session_id: SESSION, prompt: "x" },
    /hook-facing/,
    true,
  );
});

test("note_prompt: while idle marks the prompt as seen without counting it", () => {
  const app = new App();
  assert.deepEqual(notePrompt(app, "hello"), {});
  assert.equal(call(app, "status", {})["hook_health"].note_prompt, 0);
  assert.equal(call(app, "status", {})["hook_health"].prompt_seen, true);
});

test("note_prompt: does not count agent-message prompts", () => {
  const app = new App();
  notePrompt(app, "hello");
  call(app, "begin_interview", BEGIN);
  assert.equal(call(app, "status", {})["hook_health"].note_prompt, 1);
  notePrompt(app, '<agent-message from="a">\n[Subagent hand-back]');
  notePrompt(app, " <agent-message ");
  notePrompt(app, "text <agent-message ");
  // 1 for the prompt kept at the start, plus the two prompts above that only look like an
  // agent message (leading space, text before the tag); the real one at the top is skipped.
  assert.equal(call(app, "status", {})["hook_health"].note_prompt, 3);
});

test("call returns null for an unknown tool name", () => {
  assert.equal(new App().call("no_such_tool", {}, false), null);
});

const hookFacingCalls: ReadonlyArray<{
  name: string;
  tool: string;
  args: unknown;
}> = [
  {
    name: "note_prompt",
    tool: "note_prompt",
    args: { session_id: SESSION, prompt: "p" },
  },
  {
    name: "skill_started",
    tool: "skill_started",
    args: { tool_schema: TOOL_SCHEMA, session_id: SESSION, skill: "grill-me" },
  },
  {
    name: "check_stop",
    tool: "check_stop",
    args: { session_id: SESSION, last_assistant_message: "done" },
  },
];
for (const c of hookFacingCalls) {
  test(`hook-facing ${c.name} refuses a model-style call`, () => {
    const app = started();
    q(app, "q1");
    const before = call(app, "status", {});
    const r = app.call(c.tool, c.args, true);
    assert.ok(r !== null, `${c.tool} must be an isError result, not unknown`);
    assert.equal(r.isError, true);
    assert.match(r.text, new RegExp(`${c.tool}.*hook-facing`));
    assert.deepEqual(call(app, "status", {}), before);
  });
}

test("note_prompt: counts prompts only once an interview has started", () => {
  const app = new App();
  const np = (prompt: string): R =>
    call(app, "note_prompt", { session_id: SESSION, prompt });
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
  // 1 for the prompt kept at the start, plus 1 each for the empty and the blank prompt.
  assert.equal(call(app, "status", {})["hook_health"].note_prompt, 3);
});

test("note_prompt: an agent-message prefix while idle leaves prompt_seen false", () => {
  const app = new App();
  call(app, "note_prompt", {
    session_id: SESSION,
    prompt: '<agent-message from="a1">\n[Subagent hand-back] x',
  });
  assert.equal(call(app, "status", {})["hook_health"].prompt_seen, false);
});

test("note_prompt: an agent-message prefix in an interview is not counted", () => {
  const app = new App();
  call(app, "begin_interview", BEGIN);
  call(app, "note_prompt", {
    session_id: SESSION,
    prompt: '<agent-message from="a1">',
  });
  assert.equal(call(app, "status", {})["hook_health"].note_prompt, 0);
});

// Prompts that only look like an agent message count as user prompts.
const agentMessageLookalikes: ReadonlyArray<{ name: string; prompt: string }> =
  [
    {
      name: "after a leading newline",
      prompt: '\n<agent-message from="a1">',
    },
    {
      name: "mentioned mid-sentence",
      prompt: 'I read <agent-message from="x"> and agree',
    },
  ];
for (const c of agentMessageLookalikes) {
  test(`note_prompt: an agent-message tag ${c.name} is counted as a user prompt`, () => {
    const app = new App();
    call(app, "begin_interview", BEGIN);
    call(app, "note_prompt", { session_id: SESSION, prompt: c.prompt });
    // No prompt came before begin_interview, so only this lookalike is counted.
    assert.equal(call(app, "status", {})["hook_health"].note_prompt, 1);
  });
}

/** A started interview with one open item, the per-prompt Stop cap spent by two blocks. */
function capSpent(): {
  np: (prompt: string) => R;
  stop: () => R;
  count: () => number;
  before: number;
} {
  const app = started();
  q(app, "q1");
  const np = (prompt: string): R =>
    call(app, "note_prompt", { session_id: SESSION, prompt });
  const stop = (): R =>
    call(app, "check_stop", {
      session_id: SESSION,
      last_assistant_message: "all done",
    });
  const count = (): number =>
    call(app, "status", {})["hook_health"].note_prompt as number;
  const before = count();
  // two blocks use the per-prompt cap; a notification must not reset it
  np("go on");
  assert.equal(stop()["decision"], "block");
  assert.equal(stop()["decision"], "block");
  return { np, stop, count, before };
}

const notificationNoOps: ReadonlyArray<{ name: string; prompt: string }> = [
  {
    name: "a task-notification tag with a newline after it",
    prompt: "<task-notification>\n<task-id>b1</task-id>",
  },
  {
    name: "a task-notification tag with an attribute",
    prompt: '<task-notification id="x">\n<task-id>b1</task-id>',
  },
  {
    name: "a task-notification opener cut at a newline",
    prompt: "<task-notification\n",
  },
  { name: "a bare task-notification tag", prompt: "<task-notification>" },
];
for (const c of notificationNoOps) {
  test(`note_prompt: ${c.name} is a no-op and does not reset the Stop cap`, () => {
    const { np, stop, count, before } = capSpent();
    assert.deepEqual(np(c.prompt), {});
    assert.deepEqual(
      stop(),
      {},
      `cap not reset by ${JSON.stringify(c.prompt)}`,
    );
    // The only prompt counted since `before` is capSpent's own "go on"; the notification adds none.
    assert.equal(count(), before + 1);
  });
}

const notificationLookalikes: ReadonlyArray<{ name: string; prompt: string }> =
  [
    {
      name: "a task-notification name with a trailing letter",
      prompt: "<task-notificationX",
    },
    {
      name: "a task-notification tag after a leading space",
      prompt: " <task-notification>",
    },
    {
      name: "a task-notification tag after a leading newline",
      prompt: "\n<task-notification>",
    },
    {
      name: "a task-notification tag mentioned mid-sentence",
      prompt: "I read <task-notification> and agree",
    },
  ];
for (const c of notificationLookalikes) {
  test(`note_prompt: ${c.name} counts as a user prompt and resets the Stop cap`, () => {
    const { np, stop, count, before } = capSpent();
    np(c.prompt);
    assert.equal(
      stop()["decision"],
      "block",
      `typed ${JSON.stringify(c.prompt)}`,
    );
    // Two counted prompts since `before`: capSpent's "go on" and the lookalike typed here.
    assert.equal(count(), before + 2);
  });
}

test("note_prompt: a missing, blank or unknown argument is refused naming the parameter", () => {
  const app = new App();
  fails(
    app,
    "note_prompt",
    { prompt: "p" },
    "invalid arguments: missing required parameter session_id",
  );
  fails(
    app,
    "note_prompt",
    { session_id: "", prompt: "p" },
    "invalid arguments: session_id must not be blank",
  );
  fails(
    app,
    "note_prompt",
    { session_id: SESSION },
    "invalid arguments: missing required parameter prompt",
  );
  fails(
    app,
    "note_prompt",
    { session_id: SESSION, prompt: "p", x: 1 },
    "invalid arguments: unknown argument x",
  );
});

test("skill_started: counts only the calls made while an interview exists", () => {
  const app = new App();
  const ss = (tool_schema: number, skill = "grill-me"): R =>
    call(app, "skill_started", { tool_schema, session_id: SESSION, skill });
  assert.deepEqual(ss(TOOL_SCHEMA, "other-skill"), {});
  assert.equal(call(app, "status", {})["hook_health"].skill_started, 0);
  call(app, "begin_interview", BEGIN);
  assert.deepEqual(ss(TOOL_SCHEMA), {});
  assert.deepEqual(ss(OLD_TOOL_SCHEMA), {});
  // Counted: the two calls made after begin_interview (the one before it is not).
  assert.equal(call(app, "status", {})["hook_health"].skill_started, 2);
});

test("skill_started: flags a tool_schema mismatch until a matching call clears it", () => {
  const app = new App();
  const ss = (tool_schema: number, skill = "grill-me"): R =>
    call(app, "skill_started", { tool_schema, session_id: SESSION, skill });
  call(app, "begin_interview", BEGIN);
  assert.deepEqual(ss(OLD_TOOL_SCHEMA), {});
  let st = call(app, "status", {});
  assert.deepEqual(st["version_mismatch"], {
    plugin_tool_schema: OLD_TOOL_SCHEMA,
    server_tool_schema: TOOL_SCHEMA,
  });
  ss(TOOL_SCHEMA);
  st = call(app, "status", {});
  assert.equal(st["version_mismatch"], null);
  assert.equal(st["state"], "active");
});

test("skill_started: a missing, blank or unknown argument is refused naming the parameter", () => {
  const app = new App();
  fails(
    app,
    "skill_started",
    { session_id: SESSION, skill: "g" },
    "invalid arguments: missing required parameter tool_schema",
  );
  fails(
    app,
    "skill_started",
    { tool_schema: 0, session_id: SESSION, skill: "g" },
    "invalid arguments: tool_schema must be an integer >= 1",
  );
  fails(
    app,
    "skill_started",
    { tool_schema: TOOL_SCHEMA, skill: "g" },
    "invalid arguments: missing required parameter session_id",
  );
  fails(
    app,
    "skill_started",
    { tool_schema: TOOL_SCHEMA, session_id: SESSION },
    "invalid arguments: missing required parameter skill",
  );
});

test("hook calls record the last seen session id", () => {
  const app = new App();
  assert.equal(app.lastSeen, null);
  call(app, "note_prompt", { session_id: SESSION_ONE, prompt: "hi" });
  assert.equal(app.lastSeen, SESSION_ONE);
  call(app, "skill_started", {
    tool_schema: TOOL_SCHEMA,
    session_id: SESSION_THREE,
    skill: "g",
  });
  assert.equal(app.lastSeen, SESSION_THREE);
});

test("an agent-message prompt does not update the last seen session id", () => {
  const app = new App();
  call(app, "note_prompt", { session_id: SESSION_ONE, prompt: "hi" });
  call(app, "note_prompt", {
    session_id: SESSION_TWO,
    prompt: "<agent-message x",
  });
  assert.equal(app.lastSeen, SESSION_ONE);
});

test("a user answer is refused until the user has sent a prompt", () => {
  const app = started();
  q(app, "a");
  assert.match(
    String(app.call("resolve", { id: "a", ...USER }, true)?.text),
    /hooks are not firing/,
  );
});

test("a user answer spends the one-per-prompt budget", () => {
  const app = started();
  q(app, "a");
  q(app, "b");
  const u = USER;
  app.call("note_prompt", { session_id: SESSION, prompt: "p" }, false);
  assert.equal(app.call("resolve", { id: "a", ...u }, true)?.isError, false);
  assert.match(
    String(app.call("resolve", { id: "b", ...u }, true)?.text),
    /user-answer budget spent: 1 of 1/,
  );
});

const unlistedSkills: ReadonlyArray<{ name: string; skill: string }> = [
  { name: "a suffixed name", skill: "query-walkthrough-copy" },
  { name: "a different case", skill: "Query-Walkthrough" },
  { name: "a trailing space", skill: "query-walkthrough " },
  { name: "a leading space", skill: " query-walkthrough" },
  { name: "underscores for hyphens", skill: "query_walkthrough" },
  { name: "a prefix only", skill: "query" },
];
for (const c of unlistedSkills) {
  test(`skill_started: does not list ${c.name}`, () => {
    const app = new App();
    call(app, "skill_started", {
      tool_schema: TOOL_SCHEMA,
      session_id: SESSION,
      skill: c.skill,
    });
    assert.equal(call(app, "status", {})["state"], "none", c.skill);
  });
}

test("skill_started: query-walkthrough starts a pending interview", () => {
  const app = new App();
  call(app, "skill_started", {
    tool_schema: TOOL_SCHEMA,
    session_id: SESSION,
    skill: "query-walkthrough",
  });
  assert.equal(call(app, "status", {})["state"], "pending");
});

test("a listed skill starts a pending interview despite a tool_schema mismatch", () => {
  const app = new App();
  app.call(
    "skill_started",
    { tool_schema: OLD_TOOL_SCHEMA, session_id: SESSION, skill: "grill-me" },
    false,
  );
  assert.equal(call(app, "status", {})["state"], "pending");
  assert.deepEqual(call(app, "status", {})["version_mismatch"], {
    plugin_tool_schema: OLD_TOOL_SCHEMA,
    server_tool_schema: TOOL_SCHEMA,
  });
  const r = call(app, "begin_interview", {
    tool_schema: TOOL_SCHEMA,
    skill: "x",
    mode: "register",
  });
  assert.equal(r["existing"], true);
  assert.equal(r["state"], "active");
});

const skillStarted = (app: App, skill: string): R =>
  call(app, "skill_started", {
    tool_schema: BEGIN.tool_schema,
    session_id: SESSION,
    skill,
  });
const owner = (app: App): unknown => call(app, "status", {})["owner_skill"];
const begin = (app: App, skill: string): R =>
  call(app, "begin_interview", { ...BEGIN, skill });

/** An ownerless (implicit) interview, one resolved item, past a Stop check: complete. */
function implicitComplete(): App {
  const app = new App();
  q(app, "q1");
  call(app, "resolve", { id: "q1", ...ANS });
  call(app, "check_stop", {
    session_id: SESSION,
    last_assistant_message: "done",
  });
  return app;
}

test("begin_interview by another skill claims a pending interview", () => {
  const app = new App();
  skillStarted(app, "grill-me");
  const r = begin(app, "query-walkthrough");
  assert.equal(r["existing"], true);
  assert.equal(r["state"], "active");
  assert.equal(owner(app), "query-walkthrough");
  begin(app, "grill-me");
  assert.equal(owner(app), "query-walkthrough");
});

test("the same skill engaging its own pending interview changes nothing", () => {
  const app = new App();
  skillStarted(app, "grill-me");
  begin(app, "grill-me");
  assert.equal(owner(app), "grill-me");
});

test("an implicit (ownerless) active interview is claimed by the first begin_interview only", () => {
  const app = new App();
  q(app, "q1");
  assert.equal(owner(app), null);
  const b = begin(app, "grill-me");
  assert.equal(b["existing"], true);
  assert.equal(b["state"], "active");
  assert.equal(owner(app), "grill-me");
  begin(app, "query-walkthrough");
  assert.equal(owner(app), "grill-me");
});

test("an ownerless complete interview is claimed by begin_interview and stays complete", () => {
  const app = implicitComplete();
  assert.equal(call(app, "status", {})["state"], "complete");
  assert.equal(owner(app), null);
  const c = begin(app, "grill-me");
  assert.equal(c["existing"], true);
  assert.equal(c["state"], "complete");
  assert.equal(owner(app), "grill-me");
  begin(app, "query-walkthrough");
  assert.equal(owner(app), "grill-me");
});

test("a complete interview that log_item reopens keeps its owner", () => {
  const app = new App();
  begin(app, "grill-me");
  q(app, "q1");
  call(app, "resolve", { id: "q1", ...ANS });
  call(app, "check_stop", {
    session_id: SESSION,
    last_assistant_message: "done",
  });
  assert.equal(call(app, "status", {})["state"], "complete");
  assert.equal(owner(app), "grill-me");
  q(app, "q2");
  assert.equal(call(app, "status", {})["state"], "active");
  assert.equal(owner(app), "grill-me");
});

test("status.owner_skill is null with no interview", () => {
  assert.equal(owner(new App()), null);
});

test("status.owner_skill is the starting skill after a hook start", () => {
  const app = new App();
  skillStarted(app, "grill-me");
  assert.equal(call(app, "status", {})["state"], "pending");
  assert.equal(owner(app), "grill-me");
});

test("status.owner_skill stays when the same skill is re-invoked", () => {
  const app = new App();
  skillStarted(app, "grill-me");
  call(app, "begin_interview", BEGIN);
  call(app, "begin_interview", BEGIN);
  skillStarted(app, "grill-me");
  assert.equal(owner(app), "grill-me");
});

test("status.owner_skill is unchanged by a guest skill", () => {
  const app = new App();
  skillStarted(app, "grill-me");
  begin(app, "grill-me");
  skillStarted(app, "query-walkthrough");
  begin(app, "query-walkthrough");
  assert.equal(owner(app), "grill-me");
});

test("status.owner_skill is null after end", () => {
  const app = new App();
  skillStarted(app, "grill-me");
  begin(app, "grill-me");
  call(app, "end_interview", {});
  assert.equal(owner(app), null);
});

test("status.owner_skill is the begin_interview skill when no hook started the interview", () => {
  const app = new App();
  begin(app, "query-walkthrough");
  assert.equal(owner(app), "query-walkthrough");
});

test("status.owner_skill is null for an implicit start although the interview is active", () => {
  const app = new App();
  q(app, "q1");
  assert.equal(call(app, "status", {})["state"], "active");
  assert.equal(owner(app), null);
});

const finish = (app: App): R =>
  call(app, "check_stop", {
    session_id: SESSION,
    last_assistant_message: "done",
  });
const unlogged = (app: App): R =>
  call(app, "check_stop", {
    session_id: SESSION,
    last_assistant_message: "What colour should the door be?",
  });

test("an allowed finish attempt with an empty register leaves the interview active", () => {
  const app = new App();
  const { interview_id: id } = call(app, "begin_interview", BEGIN);
  assert.deepEqual(finish(app), {});
  const s = call(app, "status", {});
  assert.equal(s["state"], "active");
  assert.match(readFileSync(s["decision_log"], "utf8"), /^state: active$/m);
  const block = unlogged(app);
  assert.equal(block["decision"], "block");
  assert.match(block["reason"], /end_interview/);
  call(app, "pause", { session_id: SESSION }, false);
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

test("end_interview before the first item ends an empty interview as normal", () => {
  const app = started();
  finish(app);
  assert.equal(call(app, "end_interview", {})["end_kind"], "normal");
});

test("a finish attempt with every item resolved still completes", () => {
  const app = started();
  q(app, "q1");
  call(app, "resolve", { id: "q1", ...ANS });
  finish(app);
  assert.equal(call(app, "status", {})["state"], "complete");
});

test("an unlogged question with every item resolved keeps the 'Open items:' lead", () => {
  const app = started();
  q(app, "q1");
  call(app, "resolve", { id: "q1", ...ANS });
  const block = unlogged(app);
  assert.equal(block["decision"], "block");
  assert.match(block["reason"], /Open items:/);
  assert.doesNotMatch(block["reason"], /end_interview/);
});

// Guard tests (#258): each asserts the specific message or state of one guard.

// A placeholder answer given by the user (answers from the user are budgeted per prompt).
const USER = { source: "user", answer: "x", rationale: "r" };
const prompt = (app: App): unknown =>
  app.call("note_prompt", { session_id: SESSION, prompt: "p" }, false);
const stop = (app: App): R =>
  call(app, "check_stop", {
    session_id: SESSION,
    last_assistant_message: "done",
  });
const text = (app: App, name: string, args: unknown): string =>
  String(app.call(name, args, true)?.text);

test("guard: a model resolve of a parent with one child is refused", () => {
  const app = started();
  q(app, "p");
  q(app, "c1", { parent: "p" });
  fails(
    app,
    "resolve",
    { id: "p", ...ANS },
    /parent p has 1 child item\(s\), fewer than 2: only the user may resolve it \(REQ-35\)/,
  );
  assert.equal(call(app, "status", {})["items"].open, 2);
  // Two children lift the rule.
  q(app, "c2", { parent: "p" });
  assert.equal(call(app, "resolve", { id: "p", ...ANS })["status"], "Resolved");
});

test("guard: the user may resolve a parent with one child", () => {
  const app = started();
  q(app, "p");
  q(app, "c1", { parent: "p" });
  assert.equal(
    call(app, "resolve", { id: "p", ...USER })["status"],
    "Resolved",
  );
});

test("guard: the stop gate lists a model-resolved under-sized parent only", () => {
  const app = started();
  q(app, "p"); // resolved by the model while it has no child, then given one
  call(app, "resolve", { id: "p", ...ANS });
  q(app, "c1", { parent: "p" });
  call(app, "resolve", { id: "c1", ...ANS });
  const r = stop(app);
  assert.equal(r["decision"], "block");
  assert.match(r["reason"], /- p: t p/);
  assert.doesNotMatch(r["reason"], /c1/);
  // A second child makes the parent adequately sized: the gate opens.
  q(app, "c2", { parent: "p" });
  call(app, "resolve", { id: "c2", ...ANS });
  assert.deepEqual(stop(app), {});
});

test("guard: the stop gate does not list a user-resolved under-sized parent", () => {
  const app = started();
  q(app, "p");
  call(app, "resolve", { id: "p", ...USER });
  q(app, "c1", { parent: "p" });
  call(app, "resolve", { id: "c1", ...ANS });
  assert.deepEqual(stop(app), {});
});

const badModes: ReadonlyArray<{
  name: string;
  mode: unknown;
  want: string;
  label: string;
}> = [
  {
    name: "a missing mode",
    mode: undefined,
    want: "invalid arguments: missing required parameter mode",
    label: "missing",
  },
  {
    name: "the mode plain",
    mode: "plain",
    want: "invalid arguments: mode must be register",
    label: "plain",
  },
  {
    name: "the mode Register in another case",
    mode: "Register",
    want: "invalid arguments: mode must be register",
    label: "Register",
  },
  {
    name: "an empty mode",
    mode: "",
    want: "invalid arguments: mode must be register",
    label: "",
  },
  {
    name: "a numeric mode",
    mode: 1,
    want: "invalid arguments: mode must be a string",
    label: "number",
  },
];
for (const c of badModes) {
  test(`guard: begin_interview rejects ${c.name}`, () => {
    const app = new App();
    const args: R = { tool_schema: TOOL_SCHEMA, skill: "grill-me" };
    if (c.mode !== undefined) args["mode"] = c.mode;
    assert.equal(text(app, "begin_interview", args), c.want, c.label);
    assert.equal(call(app, "status", {})["state"], "none");
  });
}

const badSkills: ReadonlyArray<{
  name: string;
  skill: string | undefined;
  want: string;
}> = [
  {
    name: "a missing skill",
    skill: undefined,
    want: "invalid arguments: missing required parameter skill",
  },
  {
    name: "an empty skill",
    skill: "",
    want: "invalid arguments: skill must not be blank",
  },
  {
    name: "a skill of only spaces",
    skill: "   ",
    want: "invalid arguments: skill must not be blank",
  },
];
for (const c of badSkills) {
  test(`guard: begin_interview rejects ${c.name}`, () => {
    const app = new App();
    const args: R = { tool_schema: TOOL_SCHEMA, mode: "register" };
    if (c.skill !== undefined) args["skill"] = c.skill;
    const r = app.call("begin_interview", args, true);
    assert.equal(r?.isError, true, String(c.skill));
    assert.equal(r?.text, c.want, String(c.skill));
    assert.equal(call(app, "status", {})["state"], "none");
  });
}

const badToolSchemas: ReadonlyArray<{ name: string; ts: unknown }> = [
  { name: "a fractional number", ts: 1.5 },
  { name: "a negative number", ts: -1 },
  { name: "zero", ts: 0 },
  { name: "a string", ts: "6" },
  { name: "null", ts: null },
];
for (const c of badToolSchemas) {
  test(`guard: begin_interview rejects a tool_schema of ${c.name}`, () => {
    const app = new App();
    const r = app.call(
      "begin_interview",
      { ...BEGIN, tool_schema: c.ts },
      true,
    );
    assert.equal(r?.isError, true, String(c.ts));
    assert.equal(
      r?.text,
      "invalid arguments: tool_schema must be an integer >= 1",
      String(c.ts),
    );
    assert.equal(call(app, "status", {})["state"], "none");
  });
}

test("guard: a model answer on a decision via log_item is refused", () => {
  const app = started();
  fails(
    app,
    "log_item",
    { id: "d1", kind: "decision", text: "t", ...ANS },
    /decision item can be answered by the user only: d1/,
  );
  assert.equal(call(app, "status", {})["items"].open, 0);
  fails(
    app,
    "log_item",
    { kind: "decision", text: "t", ...ANS },
    /decision item can be answered by the user only: \(new item\)/,
  );
  // A user answer on a decision is accepted.
  assert.equal(
    q(app, "d2", { kind: "decision", ...USER })["status"],
    "Resolved",
  );
});

// The contract allows at most 4 volunteered user answers per user prompt.
test("guard: a volunteered user answer is capped at 4 per prompt", () => {
  const app = started();
  prompt(app);
  for (let n = 1; n <= 4; n++) {
    const r = app.call(
      "log_item",
      { id: `v${n}`, kind: "question", text: "t", ...USER },
      true,
    );
    assert.equal(r?.isError, false, `v${n}`);
  }
  assert.match(
    text(app, "log_item", { id: "v5", kind: "question", text: "t", ...USER }),
    /volunteered-answer cap reached: 4 per user prompt/,
  );
  assert.equal(call(app, "status", {})["items"].resolved, 4);
  // A new prompt resets the count.
  stop(app);
  prompt(app);
  assert.equal(
    app.call(
      "log_item",
      { id: "v5", kind: "question", text: "t", ...USER },
      true,
    )?.isError,
    false,
  );
});

test("guard: a volunteered user answer needs a prompt since the last Stop check", () => {
  const app = started();
  prompt(app);
  stop(app);
  assert.match(
    text(app, "log_item", { id: "v1", kind: "question", text: "t", ...USER }),
    /no user prompt since the last Stop check/,
  );
  assert.equal(call(app, "status", {})["items"].resolved, 0);
  prompt(app);
  assert.equal(
    app.call(
      "log_item",
      { id: "v1", kind: "question", text: "t", ...USER },
      true,
    )?.isError,
    false,
  );
});

test("guard: a volunteered user answer before any prompt says the hooks are not firing", () => {
  const app = started();
  assert.match(
    text(app, "log_item", { id: "v1", kind: "question", text: "t", ...USER }),
    /hooks are not firing/,
  );
});

test("guard: a user park before any prompt says the hooks are not firing", () => {
  const app = started();
  q(app, "a");
  assert.match(
    text(app, "park", { id: "a", reason: "r", parked_by: "user" }),
    /hooks are not firing/,
  );
});

test("guard: a user park spends the per-prompt budget", () => {
  const app = started();
  q(app, "a");
  q(app, "b");
  const park = (id: string): string =>
    text(app, "park", { id, reason: "r", parked_by: "user" });
  prompt(app);
  assert.equal(
    app.call("park", { id: "a", reason: "r", parked_by: "user" }, true)
      ?.isError,
    false,
  );
  assert.match(park("b"), /user-answer budget spent: 1 of 1/);
  assert.equal(call(app, "status", {})["items"].parked, 1);
});

test("boundary: item ids are limited to 1 to 64 characters", () => {
  const app = started();
  // 64 is the contract's maximum id length; 65 is one over it.
  const id64 = "a".repeat(64);
  assert.equal(q(app, id64)["id"], id64);
  const re = /id must match \^\[A-Za-z0-9_\.-\]\{1,64\}\$/;
  fails(
    app,
    "log_item",
    { id: "a".repeat(65), kind: "question", text: "t" },
    re,
  );
  fails(app, "log_item", { id: "", kind: "question", text: "t" }, re);
  fails(app, "resolve", { id: "a".repeat(65), ...ANS }, re);
  fails(app, "resolve", { id: "", ...ANS }, re);
  // The same limits apply to parent and depends_on.
  fails(
    app,
    "log_item",
    { kind: "question", text: "t", parent: "a".repeat(65) },
    /parent must match/,
  );
  fails(
    app,
    "log_item",
    { kind: "question", text: "t", depends_on: ["a".repeat(65)] },
    /depends_on must match/,
  );
  fails(
    app,
    "log_item",
    { kind: "question", text: "t", depends_on: [""] },
    /depends_on must match/,
  );
  assert.equal(q(app, "x", { depends_on: [id64] })["status"], "Open");
});

test("boundary: depends_on edge values that name logged items are accepted", () => {
  const app = started();
  q(app, "a");
  assert.equal(q(app, "e", { depends_on: [] })["status"], "Open");
  assert.equal(q(app, "d", { depends_on: ["a", "a"] })["status"], "Open");
  // a, e and d: nothing was refused, so all three items are open.
  assert.equal(call(app, "status", {})["items"].open, 3);
});

test("boundary: depends_on refuses a missing or malformed entry", () => {
  const app = started();
  q(app, "a");
  fails(
    app,
    "log_item",
    { id: "m", kind: "question", text: "t", depends_on: ["nope"] },
    /missing item: nope/,
  );
  fails(
    app,
    "log_item",
    { id: "m", kind: "question", text: "t", depends_on: "a" },
    /depends_on must be an array of ids/,
  );
  fails(
    app,
    "log_item",
    { id: "m", kind: "question", text: "t", depends_on: [1] },
    /depends_on must be an array of ids/,
  );
  // Only item a exists: every refused call above left the register unchanged.
  assert.equal(call(app, "status", {})["items"].open, 1);
});

test("status.classifier_error names the thrown error type until a classification succeeds", () => {
  const app = started();
  q(app, "q1");
  const good = app.classifier;
  app.classifier = () => {
    throw new TypeError("secret text");
  };
  const stop = { session_id: SESSION, last_assistant_message: "done" };
  call(app, "check_stop", stop);
  assert.equal(
    call(app, "status", {})["classifier_error"],
    "classifier failed (TypeError)",
  );
  app.classifier = good;
  call(app, "check_stop", stop);
  assert.equal(call(app, "status", {})["classifier_error"], null);
});

test("status.claim_error reports a failed pid-file claim until a claim succeeds", {
  skip: process.getuid?.() === 0,
}, () => {
  const app = new App();
  const dir = projectDir();
  mkdirSync(dir, { recursive: true });
  chmodSync(dir, 0o500);
  try {
    call(app, "begin_interview", BEGIN);
    assert.equal(call(app, "status", {})["claim_error"], "EACCES (open)");
  } finally {
    chmodSync(dir, 0o700);
  }
  call(app, "end_interview", {});
  assert.equal(call(app, "status", {})["claim_error"], "EACCES (open)");
  call(app, "begin_interview", BEGIN);
  assert.equal(call(app, "status", {})["claim_error"], null);
});

test("status.claim_error is set when resume cannot claim an unfinished journal", {
  skip: process.getuid?.() === 0,
}, () => {
  const first = started();
  q(first, "q1");
  first.onEof();
  const app = new App();
  const dir = projectDir();
  chmodSync(dir, 0o500);
  try {
    fails(app, "resume", {}, /cannot claim .*EACCES/);
    assert.match(call(app, "status", {})["claim_error"], /^EACCES \(\w+\)$/);
  } finally {
    chmodSync(dir, 0o700);
  }
  call(app, "resume", {});
  assert.equal(call(app, "status", {})["claim_error"], null);
});
