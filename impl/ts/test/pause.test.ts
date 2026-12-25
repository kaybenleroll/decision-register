import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
];

function sandbox(): string {
  process.env["CLAUDE_PLUGIN_DATA"] = mkdtempSync(join(tmpdir(), "pau-data-"));
  process.env["CLAUDE_PROJECT_DIR"] = mkdtempSync(join(tmpdir(), "pau-proj-"));
  delete process.env["CLAUDE_CODE_SESSION_ID"];
  return projectDir();
}

function call(app: App, name: string, args: unknown = {}): R {
  const r = app.call(name, args, !HOOK.includes(name));
  assert.ok(r !== null);
  if (r.isError) throw new Error(r.text);
  return JSON.parse(r.text);
}
const events = (file: string): R[] =>
  readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
const BEGIN = { tool_schema: 6, skill: "grill-me", mode: "register" };
const sid = (s: string) => ({ session_id: s });
const item = (id: string) => ({ id, kind: "question", text: `t-${id}` });
const stop = (app: App, msg = "All done.", s = "a"): R =>
  call(app, "check_stop", { session_id: s, last_assistant_message: msg });
const eventsOf = (app: App, file: string): R[] => {
  (app as any).journal.flush(); // journal writes are write-behind
  return events(file);
};
const last = (app: App): R => call(app, "status")["last_command"];

function open(app: App, ids: string[] = ["q1"]): string {
  call(app, "note_prompt", { session_id: "a", prompt: "p" });
  const id = call(app, "begin_interview", BEGIN)["interview_id"];
  for (const i of ids) call(app, "log_item", item(i));
  return id;
}

test("pause: event, status.paused, no block on a finish attempt with an item open", () => {
  const dir = sandbox();
  const app = new App();
  const id = open(app);
  assert.equal(call(app, "status")["paused"], false);
  assert.equal(stop(app)["decision"], "block");
  assert.deepEqual(call(app, "pause", sid("a")), {});
  assert.deepEqual(last(app), {
    name: "pause",
    args: "",
    ok: true,
    errors: [],
  });
  assert.equal(call(app, "status")["paused"], true);
  const before = events(join(dir, `${id}.jsonl`)).filter(
    (e) => e["kind"] === "stop",
  ).length;
  for (let i = 0; i < 5; i++) assert.deepEqual(stop(app), {});
  const ev = events(join(dir, `${id}.jsonl`));
  const stops = ev.filter((e) => e["kind"] === "stop").slice(before);
  assert.equal(stops.length, 5);
  assert.ok(stops.every((e) => e["decision"] === "allow"));
  assert.equal(stops.at(-1)?.["blocks"].finish, 1);
  assert.ok(ev.some((e) => e["kind"] === "pause" && e["v"] === 3));
  assert.deepEqual(call(app, "unpause", sid("a")), {});
  assert.equal(call(app, "status")["paused"], false);
});

test("pause: an unlogged question is not blocked and a logged one is still classified", () => {
  const dir = sandbox();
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
  call(app, "pause", sid("a"));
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

test("pause: refusals go to last_command; only active takes it", () => {
  const dir = sandbox();
  const app = new App();
  assert.deepEqual(call(app, "pause", sid("a")), {});
  assert.deepEqual(last(app).errors, ["interview not active"]);
  assert.deepEqual(call(app, "unpause", sid("a")), {});
  assert.deepEqual(last(app).errors, ["interview not active"]);
  const id = open(app);
  call(app, "unpause", sid("a"));
  assert.deepEqual(last(app), {
    name: "unpause",
    args: "",
    ok: false,
    errors: ["not paused"],
  });
  call(app, "pause", sid("a"));
  call(app, "pause", sid("a"));
  assert.deepEqual(last(app).errors, ["already paused"]);
  stop(app, "hi");
  const kinds = events(join(dir, `${id}.jsonl`)).map((e) => e["kind"]);
  assert.equal(kinds.filter((k) => k === "pause").length, 1);
  assert.equal(kinds.filter((k) => k === "unpause").length, 0);
});

test("pause: _meta calls and bad arguments are errors, each with its own message", () => {
  sandbox();
  const app = new App();
  const err = (name: string, args: unknown, modelFacing: boolean): string => {
    const r = app.call(name, args, modelFacing);
    assert.equal(r?.isError, true);
    return r?.text ?? "";
  };
  for (const name of ["pause", "unpause"]) {
    assert.equal(
      err(name, sid("a"), true),
      `${name} is hook-facing: a call carrying _meta claudecode/toolUseId is rejected`,
    );
    assert.equal(
      err(name, {}, false),
      "invalid arguments: missing required parameter session_id",
    );
    assert.equal(
      err(name, { session_id: "a", id: "x" }, false),
      "invalid arguments: unknown argument id",
    );
  }
  assert.equal(last(app) ?? null, null);
});

test("pause: complete transition and decision log still happen; unpause is refused in complete", () => {
  const dir = sandbox();
  const app = new App();
  const id = open(app);
  call(app, "pause", sid("a"));
  call(app, "note_prompt", { session_id: "a", prompt: "answer" });
  call(app, "resolve", {
    id: "q1",
    answer: "x",
    source: "user",
    rationale: "r",
  });
  assert.deepEqual(stop(app), {});
  assert.equal(call(app, "status")["state"], "complete");
  assert.ok(
    events(join(dir, `${id}.jsonl`)).some((e) => e["kind"] === "complete"),
  );
  assert.ok(existsSync(call(app, "status")["decision_log"]));
  call(app, "unpause", sid("a"));
  assert.deepEqual(last(app).errors, ["interview not active"]);
  assert.equal(call(app, "status")["paused"], true);
  // waking the interview clears the pause (no event), so it cannot stay stuck
  call(app, "log_item", item("q2"));
  assert.equal(call(app, "status")["state"], "active");
  assert.equal(call(app, "status")["paused"], false);
  assert.equal(stop(app)["decision"], "block");
  call(app, "unpause", sid("a"));
  assert.deepEqual(last(app).errors, ["not paused"]);
  assert.equal(
    events(join(dir, `${id}.jsonl`)).filter((e) => e["kind"] === "unpause")
      .length,
    0,
  );
});

for (const paused of [true, false]) {
  test(`pause: three source user answers in one prompt are accepted and a fourth refused (paused ${paused})`, () => {
    const dir = sandbox();
    const app = new App();
    const id = open(app, ["Q1", "Q2", "Q3", "Q4"]);
    if (paused) call(app, "pause", sid("a"));
    stop(app, "Q1: first?\nQ2: second?\nQ3: third?");
    const stopEv = eventsOf(app, join(dir, `${id}.jsonl`))
      .filter((e) => e["kind"] === "stop")
      .at(-1);
    // the setup the allowance of 3 relies on: all three were classified as presented
    assert.equal(stopEv?.["decision"], "allow");
    assert.equal(stopEv?.["classification"], "question");
    assert.deepEqual(stopEv?.["presented"], ["Q1", "Q2", "Q3"]);
    call(app, "note_prompt", { session_id: "a", prompt: "q1 a, q2 b, q3 c" });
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

test("pause survives a restart: resume of the crash-unfinished journal keeps it", () => {
  const dir = sandbox();
  const app = new App();
  const id = open(app);
  call(app, "pause", sid("a"));
  app.onEof();
  const s = replay(readFileSync(join(dir, `${id}.jsonl`), "utf8"));
  assert.ok(s.ok && s.state.paused);
  const app2 = new App();
  call(app2, "resume", { id });
  assert.equal(call(app2, "status")["paused"], true);
  call(app2, "note_prompt", { session_id: "b", prompt: "p" });
  assert.deepEqual(stop(app2, "All done.", "b"), {});
  call(app2, "unpause", sid("b"));
  assert.equal(stop(app2, "All done.", "b")["decision"], "block");
});

test("session change while paused suspends; restore clears the pause", () => {
  const dir = sandbox();
  const app = new App();
  const id = open(app);
  call(app, "pause", sid("a"));
  call(app, "note_prompt", { session_id: "b", prompt: "next" });
  assert.equal(call(app, "status")["state"], "none");
  assert.equal(call(app, "status")["paused"], false);
  const ev = events(join(dir, `${id}.jsonl`));
  assert.equal(ev.at(-1)?.["kind"], "suspend");
  assert.equal(ev.at(-1)?.["by"], "session_change");
  call(app, "restore", sid("b"));
  assert.equal(call(app, "status")["state"], "active");
  assert.equal(call(app, "status")["paused"], false);
  assert.equal(stop(app, "All done.", "b")["decision"], "block");
});

test("the flag is cleared by a user suspend, an end and a new interview", () => {
  sandbox();
  const app = new App();
  open(app);
  call(app, "pause", sid("a"));
  call(app, "suspend", sid("a"));
  assert.equal(call(app, "status")["paused"], false);
  call(app, "restore", sid("a"));
  call(app, "pause", sid("a"));
  call(app, "end_interview", { abandon: true, reason: "r" });
  assert.equal(call(app, "status")["paused"], false);
  open(app, ["q9"]);
  assert.equal(call(app, "status")["paused"], false);
});

test("replay rebuilds paused from pause, unpause, suspend, restore and end", () => {
  const ev = (seq: number, kind: string, extra: object = {}) =>
    JSON.stringify({
      v: 3,
      ts: "2026-12-08T00:00:00.000Z",
      seq,
      kind,
      ...extra,
    });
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
                ? { session_id: "s", from_seq: i }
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

test("replay clears paused when a mutation wakes a completed interview", () => {
  const ev = (seq: number, kind: string, extra: object = {}) =>
    JSON.stringify({
      v: 3,
      ts: "2026-12-08T00:00:00.000Z",
      seq,
      kind,
      ...extra,
    });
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

test("pause and unpause while pending record 'interview not active' and leave it pending", (t) => {
  const dir = sandbox();
  tidy(t);
  const app = new App();
  call(app, "skill_started", {
    tool_schema: 6,
    session_id: "a",
    skill: "grill-me",
  });
  const id = call(app, "status")["interview_id"];
  assert.equal(call(app, "status")["state"], "pending");
  for (const name of ["pause", "unpause"]) {
    assert.deepEqual(call(app, name, sid("a")), {});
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
