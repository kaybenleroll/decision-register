import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { dataRoot, projectDir, projectPath } from "../src/journal.ts";
import { App } from "../src/tools.ts";
import { sandboxEach, TOOL_SCHEMA } from "./support.ts";

// Every test gets fresh data and project directories, removed when it ends (the sandbox
// also unsets CLAUDE_CODE_SESSION_ID), so no test depends on another having run first.
sandboxEach("eof");

function call(app: App, name: string, args: unknown, model = true) {
  const r = app.call(name, args, model);
  assert.ok(r !== null && !r.isError, r === null ? "unknown tool" : r.text);
  return JSON.parse(r.text) as Record<string, any>;
}

// Session ids: each names the scenario whose session it identifies. The server only needs
// them distinct and stable within one test, so their text carries no other meaning.
const SESSION_PENDING = "session-pending-interview";
const SESSION_PENDING_TWICE = "session-pending-interview-eof-twice";
const SESSION_USER_PARK = "session-user-parked-item";
const SESSION_RESTORER = "session-restoring-after-eof";
const SESSION_ALL_RESOLVED = "session-all-items-resolved";
const SESSION_SUSPENDER = "session-suspending-then-restored";
const SESSION_RESTORED = "session-restoring-after-suspend";
const SESSION_WRITE_FAILURE = "session-journal-write-failure";

const BEGIN = { tool_schema: TOOL_SCHEMA, skill: "grill-me", mode: "register" };
const logOf = (id: string): string =>
  readFileSync(
    join(projectPath(), "decision-logs", `decision-${id}.md`),
    "utf8",
  );

/** Every path under `d`, sorted, with a file's content (null for a directory); [] when `d` is missing. */
const tree = (d: string): [string, string | null][] =>
  existsSync(d)
    ? readdirSync(d, { recursive: true, encoding: "utf8" })
        .sort()
        .map((f) => {
          const p = join(d, f);
          return [
            f,
            statSync(p).isDirectory() ? null : readFileSync(p, "utf8"),
          ];
        })
    : [];

test("EOF with no interview does nothing", () => {
  const data = dataRoot();
  const proj = projectPath();
  const app = new App();
  const before = [tree(data), tree(proj)];
  app.onEof();
  assert.deepEqual([tree(data), tree(proj)], before);
  assert.equal(call(app, "status", {})["state"], "none");
});

test("EOF on an active interview marks it interrupted instead of ending it", () => {
  const dir = projectDir();
  const app = new App();
  const id = call(app, "begin_interview", BEGIN)["interview_id"];
  call(app, "log_item", { kind: "question", text: "open" });
  app.onEof();
  assert.ok(existsSync(join(dir, `${id}.jsonl`)));
  assert.ok(!existsSync(join(dir, `${id}.pid`)));
  assert.ok(!existsSync(join(dir, "archive", `${id}.jsonl`)));
  assert.match(logOf(id), /^end_kind: interrupted$/m);
  assert.doesNotMatch(
    readFileSync(join(dir, `${id}.jsonl`), "utf8"),
    /"kind":"end"/,
  );
});

test("EOF on a pending interview stands it down and archives it", () => {
  const dir = projectDir();
  const app = new App();
  call(
    app,
    "skill_started",
    {
      tool_schema: TOOL_SCHEMA,
      session_id: SESSION_PENDING,
      skill: "grill-me",
    },
    false,
  );
  const id = call(app, "status", {})["interview_id"];
  assert.ok(existsSync(join(dir, `${id}.pid`)));
  assert.ok(existsSync(join(dir, `${id}.jsonl`)));
  app.onEof();
  assert.ok(!existsSync(join(dir, `${id}.pid`)), "pid file removed");
  assert.ok(!existsSync(join(dir, `${id}.jsonl`)), "live journal gone");
  const end = readFileSync(join(dir, "archive", `${id}.jsonl`), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l))
    .at(-1);
  assert.equal(end["kind"], "end");
  assert.equal(end["end_kind"], "stood_down");
  assert.equal(end["reason"], "server exit while pending");
  assert.match(logOf(id), /^end_kind: stood_down$/m);
  assert.match(logOf(id), /^mode: not engaged$/m);
});

/** A complete interview whose only item is user-Parked, after the server's EOF. */
function eofOnCompleteWithUserPark(): { dir: string; id: string } {
  const dir = projectDir();
  const app = new App();
  call(
    app,
    "note_prompt",
    { session_id: SESSION_USER_PARK, prompt: "my answer" },
    false,
  );
  const id = call(app, "begin_interview", BEGIN)["interview_id"];
  call(app, "log_item", { id: "q1", kind: "question", text: "parked" });
  call(app, "park", { id: "q1", reason: "later", parked_by: "user" });
  call(
    app,
    "check_stop",
    { session_id: SESSION_USER_PARK, last_assistant_message: "all done" },
    false,
  );
  // arrange guard: the interview really is complete before the EOF
  assert.equal(call(app, "status", {})["state"], "complete");
  app.onEof();
  return { dir, id };
}

test("EOF on a complete interview with a user-parked item leaves the journal in place rather than archiving it", () => {
  const { dir, id } = eofOnCompleteWithUserPark();
  assert.ok(existsSync(join(dir, `${id}.jsonl`)));
  assert.ok(!existsSync(join(dir, `${id}.pid`)));
  assert.ok(!existsSync(join(dir, "archive", `${id}.jsonl`)));
});

test("EOF on a complete interview with a user-parked item marks the decision log suspended", () => {
  const { id } = eofOnCompleteWithUserPark();
  assert.match(logOf(id), /^state: suspended$/m);
});

test("EOF on a complete interview with a user-parked item ends the journal with a session_change suspend", () => {
  const { dir, id } = eofOnCompleteWithUserPark();
  const lines = readFileSync(join(dir, `${id}.jsonl`), "utf8")
    .trim()
    .split("\n");
  assert.match(
    lines[lines.length - 1] as string,
    /"kind":"suspend".*"by":"session_change"/,
  );
});

test("after EOF with a user-parked item the next server lists the interview as suspended, not resumable", () => {
  const { id } = eofOnCompleteWithUserPark();
  const st = call(new App(), "status", {});
  assert.deepEqual(st["resumable"], []);
  assert.equal(st["suspended"].length, 1);
  assert.equal(st["suspended"][0]["interview_id"], id);
});

test("restore after EOF with a user-parked item brings the interview back", () => {
  const { id } = eofOnCompleteWithUserPark();
  const next = new App();
  call(next, "restore", { session_id: SESSION_RESTORER }, false);
  assert.equal(call(next, "status", {})["interview_id"], id);
});

test("EOF on a complete interview with every item Resolved ends it after completion", () => {
  const dir = projectDir();
  const app = new App();
  call(
    app,
    "note_prompt",
    { session_id: SESSION_ALL_RESOLVED, prompt: "my answer" },
    false,
  );
  const id = call(app, "begin_interview", BEGIN)["interview_id"];
  call(app, "log_item", { id: "q1", kind: "question", text: "t" });
  call(app, "resolve", {
    id: "q1",
    answer: "a",
    source: "model",
    rationale: "r",
  });
  call(
    app,
    "check_stop",
    { session_id: SESSION_ALL_RESOLVED, last_assistant_message: "all done" },
    false,
  );
  assert.equal(call(app, "status", {})["state"], "complete");
  app.onEof();
  assert.ok(existsSync(join(dir, "archive", `${id}.jsonl`)));
  assert.match(logOf(id), /^end_kind: ended_after_completion$/m);
});

/** Every path under `root` with its content (null for a folder), sorted. */
function filesUnder(root: string): [string, string | null][] {
  if (!existsSync(root)) return [];
  return readdirSync(root, { recursive: true })
    .map(String)
    .sort()
    .map((p) => {
      const full = join(root, p);
      return [
        p,
        statSync(full).isDirectory() ? null : readFileSync(full, "utf8"),
      ];
    });
}

const kindsIn = (file: string): string[] =>
  readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l)["kind"]);

test("a second onEof() after a pending interview was stood down changes no file", () => {
  const proj = projectPath();
  const data = dataRoot();
  const app = new App();
  call(
    app,
    "skill_started",
    {
      tool_schema: TOOL_SCHEMA,
      session_id: SESSION_PENDING_TWICE,
      skill: "grill-me",
    },
    false,
  );
  app.onEof();
  assert.equal(call(app, "status", {})["state"], "none");
  const before = [filesUnder(data), filesUnder(proj)];
  app.onEof();
  assert.deepEqual([filesUnder(data), filesUnder(proj)], before);
});

test("onEof() on a resumed interview keeps its journal unfinished", () => {
  const dir = projectDir();
  const proj = projectPath();
  const first = new App();
  const id = call(first, "begin_interview", BEGIN)["interview_id"];
  call(first, "log_item", { id: "q1", kind: "question", text: "open" });
  first.onEof();
  const app = new App();
  assert.equal(call(app, "resume", { id })["state"], "active");
  app.onEof();
  assert.ok(existsSync(join(dir, `${id}.jsonl`)));
  assert.ok(!existsSync(join(dir, `${id}.pid`)));
  assert.ok(!existsSync(join(dir, "archive", `${id}.jsonl`)));
  assert.equal(kindsIn(join(dir, `${id}.jsonl`)).at(-1), "resume");
  assert.match(
    readFileSync(join(proj, "decision-logs", `decision-${id}.md`), "utf8"),
    /^end_kind: interrupted$/m,
  );
});

test("onEof() on a restored interview keeps its journal unfinished", () => {
  const dir = projectDir();
  const first = new App();
  call(
    first,
    "note_prompt",
    { session_id: SESSION_SUSPENDER, prompt: "p" },
    false,
  );
  const id = call(first, "begin_interview", BEGIN)["interview_id"];
  call(first, "log_item", { id: "q1", kind: "question", text: "open" });
  call(first, "suspend", { session_id: SESSION_SUSPENDER }, false);
  assert.equal(call(first, "status", {})["state"], "none");
  const app = new App();
  call(app, "restore", { session_id: SESSION_RESTORED }, false);
  assert.equal(call(app, "status", {})["interview_id"], id);
  app.onEof();
  assert.ok(existsSync(join(dir, `${id}.jsonl`)));
  assert.ok(!existsSync(join(dir, `${id}.pid`)));
  assert.ok(!existsSync(join(dir, "archive", `${id}.jsonl`)));
  assert.equal(kindsIn(join(dir, `${id}.jsonl`)).at(-1), "restore");
});

test("a journal write failure while EOF suspends a complete interview leaves the interview untouched", () => {
  const dir = projectDir();
  const app = new App();
  call(
    app,
    "note_prompt",
    { session_id: SESSION_WRITE_FAILURE, prompt: "my answer" },
    false,
  );
  const id = call(app, "begin_interview", BEGIN)["interview_id"];
  call(app, "log_item", { id: "q1", kind: "question", text: "parked" });
  call(app, "park", { id: "q1", reason: "later", parked_by: "user" });
  call(
    app,
    "check_stop",
    { session_id: SESSION_WRITE_FAILURE, last_assistant_message: "all done" },
    false,
  );
  const before = call(app, "status", {});
  assert.equal(before["state"], "complete");
  // A folder where the journal file should be: the append fails with EISDIR.
  const file = join(dir, `${id}.jsonl`);
  renameSync(file, `${file}.aside`);
  mkdirSync(file);
  app.onEof();
  const after = call(app, "status", {});
  assert.equal(after["state"], "complete");
  assert.equal(after["interview_id"], id);
  assert.equal(after["last_event"], before["last_event"]);
  assert.equal(after["write_error"], "EISDIR (open)");
  assert.ok(existsSync(join(dir, `${id}.pid`)));
  // Writing recovers: whatever is still queued reaches the file, and no suspend is among it.
  rmSync(file, { recursive: true });
  renameSync(`${file}.aside`, file);
  (app as unknown as { journal: { flush(): void } }).journal.flush();
  const kinds = kindsIn(file);
  assert.equal(kinds.includes("suspend"), false);
  assert.equal(kinds.length, before["last_event"]);
});
