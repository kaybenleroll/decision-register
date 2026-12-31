import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { projectDir } from "../src/journal.ts";
import { replay } from "../src/replay.ts";
import { App, HOOK_FACING } from "../src/tools.ts";
import { ev, sandboxEach, TOOL_SCHEMA } from "./support.ts";

type R = Record<string, any>;

// Every test gets fresh data and project directories, removed when it ends.
sandboxEach("pau");

function call(app: App, name: string, args: unknown = {}): R {
  const r = app.call(name, args, !HOOK_FACING.includes(name));
  assert.ok(r !== null);
  if (r.isError) throw new Error(r.text);
  return JSON.parse(r.text);
}
const events = (file: string): R[] =>
  readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
const BEGIN = { tool_schema: TOOL_SCHEMA, skill: "grill-me", mode: "register" };
// Opaque session ids: the session that runs the interview and a later one
// (what a /clear or a restart produces).
const SESSION_FIRST = "session-first";
const SESSION_SECOND = "session-second";
const sid = (s: string) => ({ session_id: s });
const item = (id: string) => ({ id, kind: "question", text: `t-${id}` });
const stop = (app: App, msg = "All done.", s = SESSION_FIRST): R =>
  call(app, "check_stop", { session_id: s, last_assistant_message: msg });
const eventsOf = (app: App, file: string): R[] => {
  (app as any).journal.flush(); // journal writes are write-behind
  return events(file);
};
const last = (app: App): R => call(app, "status")["last_command"];

function open(app: App, ids: string[] = ["q1"]): string {
  call(app, "note_prompt", { session_id: SESSION_FIRST, prompt: "p" });
  const id = call(app, "begin_interview", BEGIN)["interview_id"];
  for (const i of ids) call(app, "log_item", item(i));
  return id;
}

/** An open interview (q1 open) that has had one blocked finish attempt, then been paused. */
function pausedAfterBlock(): { dir: string; app: App; id: string } {
  const dir = projectDir();
  const app = new App();
  const id = open(app);
  assert.equal(call(app, "status")["paused"], false);
  assert.equal(stop(app)["decision"], "block");
  call(app, "pause", sid(SESSION_FIRST));
  return { dir, app, id };
}

test("pause: sets status.paused and records the command in last_command", () => {
  const app = new App();
  open(app);
  assert.equal(call(app, "status")["paused"], false);
  assert.deepEqual(call(app, "pause", sid(SESSION_FIRST)), {});
  assert.deepEqual(last(app), {
    name: "pause",
    args: "",
    ok: true,
    errors: [],
  });
  assert.equal(call(app, "status")["paused"], true);
});

test("pause: writes a v3 pause event to the journal", () => {
  const { dir, app, id } = pausedAfterBlock();
  assert.ok(
    eventsOf(app, join(dir, `${id}.jsonl`)).some(
      (e) => e["kind"] === "pause" && e["v"] === 3,
    ),
  );
});

test("pause: a finish attempt with an item open is allowed, not blocked", () => {
  const { dir, app, id } = pausedAfterBlock();
  const before = eventsOf(app, join(dir, `${id}.jsonl`)).filter(
    (e) => e["kind"] === "stop",
  ).length;
  // five finish attempts in a row, all of which a running interview would block (an arbitrary repeat count)
  const ATTEMPTS = 5;
  for (let i = 0; i < ATTEMPTS; i++) assert.deepEqual(stop(app), {});
  const stops = eventsOf(app, join(dir, `${id}.jsonl`))
    .filter((e) => e["kind"] === "stop")
    .slice(before);
  assert.equal(stops.length, ATTEMPTS);
  assert.ok(stops.every((e) => e["decision"] === "allow"));
  assert.equal(stops.at(-1)?.["blocks"].finish, 1);
});

test("unpause: clears status.paused", () => {
  const { app } = pausedAfterBlock();
  assert.deepEqual(call(app, "unpause", sid(SESSION_FIRST)), {});
  assert.equal(call(app, "status")["paused"], false);
});

test("pause: a Stop check on a question turn is allowed but still classified", () => {
  const dir = projectDir();
  const app = new App();
  const id = open(app, ["Q1"]);
  const file = join(dir, `${id}.jsonl`);
  const stops = (): R[] =>
    eventsOf(app, file).filter((e) => e["kind"] === "stop");
  // control: unpaused, the unlogged question is blocked
  assert.equal(stop(app, "What about the other thing?")["decision"], "block");
  assert.equal(stops().at(-1)?.["decision"], "block");
  assert.equal(stops().at(-1)?.["classification"], "question");
  assert.deepEqual(stops().at(-1)?.["presented"], []);
  call(app, "pause", sid(SESSION_FIRST));
  const n = stops().length;
  assert.deepEqual(stop(app, "What about the other thing?"), {});
  assert.deepEqual(stop(app, "Q1: first?"), {});
  const s = stops().slice(n);
  assert.equal(s.length, 2);
  assert.equal(s[0]?.["decision"], "allow");
  assert.equal(s[0]?.["classification"], "question");
  assert.deepEqual(s[0]?.["presented"], []);
  // the logged question is classified as presented, not merely let through
  assert.equal(s[1]?.["decision"], "allow");
  assert.equal(s[1]?.["classification"], "question");
  assert.deepEqual(s[1]?.["presented"], ["Q1"]);
  // a pause does not count the unlogged question against the cap
  assert.equal(s[1]?.["blocks"].unlogged, 1);
});

test("pause: with no interview is refused through last_command", () => {
  const app = new App();
  assert.deepEqual(call(app, "pause", sid(SESSION_FIRST)), {});
  assert.deepEqual(last(app).errors, ["interview not active"]);
});

test("unpause: with no interview is refused through last_command", () => {
  const app = new App();
  assert.deepEqual(call(app, "unpause", sid(SESSION_FIRST)), {});
  assert.deepEqual(last(app).errors, ["interview not active"]);
});

test("unpause: an interview that is not paused is refused", () => {
  const app = new App();
  open(app);
  call(app, "unpause", sid(SESSION_FIRST));
  assert.deepEqual(last(app), {
    name: "unpause",
    args: "",
    ok: false,
    errors: ["not paused"],
  });
});

test("pause: a second pause is refused as already paused", () => {
  const app = new App();
  open(app);
  call(app, "pause", sid(SESSION_FIRST));
  call(app, "pause", sid(SESSION_FIRST));
  assert.deepEqual(last(app).errors, ["already paused"]);
});

test("pause: refused pause and unpause write no extra events", () => {
  const dir = projectDir();
  const app = new App();
  const id = open(app);
  call(app, "unpause", sid(SESSION_FIRST));
  call(app, "pause", sid(SESSION_FIRST));
  call(app, "pause", sid(SESSION_FIRST));
  stop(app, "hi");
  const kinds = events(join(dir, `${id}.jsonl`)).map((e) => e["kind"]);
  assert.equal(kinds.filter((k) => k === "pause").length, 1);
  assert.equal(kinds.filter((k) => k === "unpause").length, 0);
});

test("pause: malformed pause and unpause calls are errors, each with its own message", () => {
  const app = new App();
  const err = (name: string, args: unknown, modelFacing: boolean): string => {
    const r = app.call(name, args, modelFacing);
    assert.equal(r?.isError, true);
    return r?.text ?? "";
  };
  for (const name of ["pause", "unpause"]) {
    assert.equal(
      err(name, sid(SESSION_FIRST), true),
      `${name} is hook-facing: a call carrying _meta claudecode/toolUseId is rejected`,
    );
    assert.equal(
      err(name, {}, false),
      "invalid arguments: missing required parameter session_id",
    );
    assert.equal(
      err(name, { session_id: SESSION_FIRST, id: "x" }, false),
      "invalid arguments: unknown argument id",
    );
  }
  assert.equal(last(app) ?? null, null);
});

/** A paused interview whose only item was answered by the user, after a finish attempt: complete. */
function pausedComplete(): { dir: string; app: App; id: string } {
  const dir = projectDir();
  const app = new App();
  const id = open(app);
  call(app, "pause", sid(SESSION_FIRST));
  call(app, "note_prompt", { session_id: SESSION_FIRST, prompt: "answer" });
  call(app, "resolve", {
    id: "q1",
    answer: "x",
    source: "user",
    rationale: "r",
  });
  assert.deepEqual(stop(app), {});
  return { dir, app, id };
}

test("pause: a paused interview still completes and writes the decision log", () => {
  const { dir, app, id } = pausedComplete();
  assert.equal(call(app, "status")["state"], "complete");
  assert.ok(
    events(join(dir, `${id}.jsonl`)).some((e) => e["kind"] === "complete"),
  );
  assert.ok(existsSync(call(app, "status")["decision_log"]));
});

test("unpause: in the complete state is refused and the pause flag stays", () => {
  const { app } = pausedComplete();
  call(app, "unpause", sid(SESSION_FIRST));
  assert.deepEqual(last(app).errors, ["interview not active"]);
  assert.equal(call(app, "status")["paused"], true);
});

test("wake: a new item on a complete paused interview clears the pause", () => {
  const { app } = pausedComplete();
  // waking the interview clears the pause (no event), so it cannot stay stuck
  call(app, "log_item", item("q2"));
  assert.equal(call(app, "status")["state"], "active");
  assert.equal(call(app, "status")["paused"], false);
  assert.equal(stop(app)["decision"], "block");
});

test("wake: after the wake clears the pause, unpause is refused and writes no event", () => {
  const { dir, app, id } = pausedComplete();
  call(app, "log_item", item("q2"));
  call(app, "unpause", sid(SESSION_FIRST));
  assert.deepEqual(last(app).errors, ["not paused"]);
  assert.equal(
    events(join(dir, `${id}.jsonl`)).filter((e) => e["kind"] === "unpause")
      .length,
    0,
  );
});

for (const paused of [true, false]) {
  test(`pause: a fourth source-user answer in one prompt is refused after three (paused ${paused})`, () => {
    const dir = projectDir();
    const app = new App();
    const id = open(app, ["Q1", "Q2", "Q3", "Q4"]);
    if (paused) call(app, "pause", sid(SESSION_FIRST));
    stop(app, "Q1: first?\nQ2: second?\nQ3: third?");
    const stopEv = eventsOf(app, join(dir, `${id}.jsonl`))
      .filter((e) => e["kind"] === "stop")
      .at(-1);
    // the setup the allowance of 3 relies on: all three were classified as presented
    assert.equal(stopEv?.["decision"], "allow");
    assert.equal(stopEv?.["classification"], "question");
    assert.deepEqual(stopEv?.["presented"], ["Q1", "Q2", "Q3"]);
    call(app, "note_prompt", {
      session_id: SESSION_FIRST,
      prompt: "q1 a, q2 b, q3 c",
    });
    // the per-prompt user-answer allowance is max(1, presented items): 3 here, because the
    // Stop check above presented Q1-Q3 (see the refusal text asserted below)
    const user = (id: string) => ({
      id,
      answer: "x",
      source: "user",
      rationale: "r",
    });
    for (const q of ["Q1", "Q2", "Q3"]) call(app, "resolve", user(q));
    assert.equal(call(app, "status")["items"]["resolved"], 3);
    const r = app.call("resolve", user("Q4"), true);
    assert.equal(r?.isError, true);
    assert.equal(
      r?.text,
      "user-answer budget spent: 3 of 3 used for the current user prompt",
    );
    assert.equal(call(app, "status")["items"]["resolved"], 3);
  });
}

test("restart: resume of a crash-unfinished journal keeps the pause", () => {
  const dir = projectDir();
  const app = new App();
  const id = open(app);
  call(app, "pause", sid(SESSION_FIRST));
  app.onEof();
  const s = replay(readFileSync(join(dir, `${id}.jsonl`), "utf8"));
  assert.ok(s.ok && s.state.paused);
  const app2 = new App();
  call(app2, "resume", { id });
  assert.equal(call(app2, "status")["paused"], true);
  call(app2, "note_prompt", { session_id: SESSION_SECOND, prompt: "p" });
  assert.deepEqual(stop(app2, "All done.", SESSION_SECOND), {});
  call(app2, "unpause", sid(SESSION_SECOND));
  assert.equal(stop(app2, "All done.", SESSION_SECOND)["decision"], "block");
});

/** A paused interview that a prompt from the second session has just suspended. */
function pausedThenSessionChange(): { dir: string; app: App; id: string } {
  const dir = projectDir();
  const app = new App();
  const id = open(app);
  call(app, "pause", sid(SESSION_FIRST));
  call(app, "note_prompt", { session_id: SESSION_SECOND, prompt: "next" });
  return { dir, app, id };
}

test("session change: while paused suspends the interview and clears the pause", () => {
  const { dir, app, id } = pausedThenSessionChange();
  assert.equal(call(app, "status")["state"], "none");
  assert.equal(call(app, "status")["paused"], false);
  const ev = events(join(dir, `${id}.jsonl`));
  assert.equal(ev.at(-1)?.["kind"], "suspend");
  assert.equal(ev.at(-1)?.["by"], "session_change");
});

test("session change: restoring a paused interview that was suspended leaves it active and unpaused", () => {
  const { app } = pausedThenSessionChange();
  call(app, "restore", sid(SESSION_SECOND));
  assert.equal(call(app, "status")["state"], "active");
  assert.equal(call(app, "status")["paused"], false);
  assert.equal(stop(app, "All done.", SESSION_SECOND)["decision"], "block");
});

test("suspend: a user suspend clears the pause flag", () => {
  const app = new App();
  open(app);
  call(app, "pause", sid(SESSION_FIRST));
  call(app, "suspend", sid(SESSION_FIRST));
  assert.equal(call(app, "status")["paused"], false);
});

test("end: ending the interview clears the pause flag", () => {
  const app = new App();
  open(app);
  call(app, "pause", sid(SESSION_FIRST));
  call(app, "end_interview", { abandon: true, reason: "r" });
  assert.equal(call(app, "status")["paused"], false);
});

test("end: a new interview after a paused one starts unpaused", () => {
  const app = new App();
  open(app);
  call(app, "pause", sid(SESSION_FIRST));
  call(app, "end_interview", { abandon: true, reason: "r" });
  open(app, ["q9"]);
  assert.equal(call(app, "status")["paused"], false);
});

test("replay: rebuilds the paused flag from the pause-related events", () => {
  const run = (...kinds: string[]): boolean => {
    const text =
      kinds
        .map((k, i) =>
          ev(
            i + 1,
            k,
            k === "suspend"
              ? { by: "user" }
              : k === "restore"
                ? { session_id: SESSION_FIRST, from_seq: i }
                : {},
          ),
        )
        .join("\n") + "\n";
    const r = replay(text);
    assert.ok(r.ok);
    return r.ok && r.state.paused;
  };
  assert.equal(run("start", "pause"), true);
  assert.equal(run("start", "pause", "unpause"), false);
  assert.equal(run("start", "pause", "suspend"), false);
  assert.equal(run("start", "pause", "suspend", "restore"), false);
  // end clears it
  assert.equal(run("start", "pause", "end"), false);
  // restore alone clears it: no suspend came between, so the restore branch decides
  assert.equal(run("start", "pause", "restore"), false);
  // control: an event of another kind leaves the pause in place
  assert.equal(run("start", "pause", "hook"), true);
});

test("replay: a mutation that wakes a completed interview clears paused", () => {
  const item = {
    id: "q2",
    item_kind: "question",
    text: "t",
    parent: null,
    depends_on: [],
  };
  const text = (...rows: [string, object?][]): string =>
    `${rows.map(([k, x], i) => ev(i + 1, k, x)).join("\n")}\n`;
  const paused = (t: string): boolean => {
    const r = replay(t);
    assert.ok(r.ok);
    return r.ok && r.state.paused;
  };
  assert.equal(paused(text(["start"], ["pause"], ["complete"])), true);
  assert.equal(
    paused(text(["start"], ["pause"], ["complete"], ["item", item])),
    false,
  );
});

test("pause: typed pause commands on a pending interview are refused as 'interview not active'", () => {
  const dir = projectDir();
  const app = new App();
  call(app, "skill_started", {
    tool_schema: TOOL_SCHEMA,
    session_id: SESSION_FIRST,
    skill: "grill-me",
  });
  const id = call(app, "status")["interview_id"];
  assert.equal(call(app, "status")["state"], "pending");
  for (const name of ["pause", "unpause"]) {
    assert.deepEqual(call(app, name, sid(SESSION_FIRST)), {});
    assert.deepEqual(last(app), {
      name,
      args: "",
      ok: false,
      errors: ["interview not active"],
    });
    assert.equal(call(app, "status")["state"], "pending");
    assert.equal(call(app, "status")["paused"], false);
  }
  const kinds = eventsOf(app, join(dir, `${id}.jsonl`)).map((e) => e["kind"]);
  assert.equal(kinds.includes("pause"), false);
  assert.equal(kinds.includes("unpause"), false);
});
