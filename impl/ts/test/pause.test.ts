import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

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
  sandbox();
  const app = new App();
  open(app, ["q1"]);
  call(app, "pause", sid("a"));
  assert.deepEqual(stop(app, "What about the other thing?"), {});
  assert.deepEqual(stop(app, "Is t-q1 right? (q1)"), {});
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

test("pause: _meta calls and bad arguments are errors", () => {
  sandbox();
  const app = new App();
  for (const name of ["pause", "unpause"]) {
    assert.equal(app.call(name, sid("a"), true)?.isError, true);
    assert.equal(app.call(name, {}, false)?.isError, true);
    assert.equal(
      app.call(name, { session_id: "a", id: "x" }, false)?.isError,
      true,
    );
  }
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

test("pause: three source user answers in one prompt are accepted", () => {
  sandbox();
  const app = new App();
  open(app, ["Q1", "Q2", "Q3"]);
  call(app, "pause", sid("a"));
  stop(app, "Q1: first?\nQ2: second?\nQ3: third?");
  call(app, "note_prompt", { session_id: "a", prompt: "q1 a, q2 b, q3 c" });
  for (const id of ["Q1", "Q2", "Q3"]) {
    call(app, "resolve", { id, answer: "x", source: "user", rationale: "r" });
  }
  assert.equal(call(app, "status")["items"]["resolved"], 3);
});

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
