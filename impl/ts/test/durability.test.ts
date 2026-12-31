import assert from "node:assert/strict";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { projectDir } from "../src/journal.ts";
import { parsePid, startTime } from "../src/pidfile.ts";
import { App } from "../src/tools.ts";
import { sandboxEach } from "./support.ts";

type R = Record<string, any>;

// Every test gets fresh data and project directories, removed when it ends.
sandboxEach("dur");

function call(app: App, name: string, args: unknown = {}): R {
  const r = app.call(name, args, true);
  assert.ok(r !== null);
  if (r.isError) throw new Error(r.text);
  return JSON.parse(r.text);
}

const begin = { tool_schema: 7, skill: "grill-me", mode: "register" };

/** Field 22 (starttime) of /proc/self/stat, read here independently of src/pidfile.ts. */
function ownStartTime(): number {
  const stat = readFileSync("/proc/self/stat", "utf8");
  // Fields 3 onwards follow the ")" that closes the command name (field 2).
  return Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[22 - 3]);
}

test("a new interview owns a pid file with its pid and start time, mode 0600", () => {
  const dir = projectDir();
  const app = new App();
  const id = call(app, "begin_interview", begin)["interview_id"];
  const path = join(dir, `${id}.pid`);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  const text = readFileSync(path, "utf8");
  assert.ok(text.endsWith("\n"));
  const rec = JSON.parse(text);
  assert.equal(rec.pid, process.pid);
  assert.equal(rec.interview_id, id);
  assert.equal(rec.start, ownStartTime());
});

test("ending the interview removes the pid file and archives the journal", () => {
  const dir = projectDir();
  const app = new App();
  const id = call(app, "begin_interview", begin)["interview_id"];
  call(app, "end_interview", {});
  assert.equal(existsSync(join(dir, `${id}.pid`)), false);
  assert.equal(existsSync(join(dir, `${id}.jsonl`)), false);
  assert.ok(existsSync(join(dir, "archive", `${id}.jsonl`)));
  assert.deepEqual(readdirSync(dir), ["archive"]);
});

function seedUnfinished(dir: string, id: string, pidLine: string | null): void {
  mkdirSync(dir, { recursive: true });
  const lines = [
    {
      v: 2,
      ts: "2026-11-16T09:30:15Z",
      seq: 1,
      kind: "start",
      interview_id: id,
      route: "begin_interview",
      skill: "grill-me",
      session_id: "old",
      implicit: false,
      prompt_count: 0,
    },
    {
      v: 2,
      ts: "2026-11-16T09:30:15Z",
      seq: 2,
      kind: "item",
      id: "q1",
      item_kind: "question",
      text: "t",
      parent: null,
      depends_on: [],
    },
  ];
  writeFileSync(
    join(dir, `${id}.jsonl`),
    `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`,
  );
  if (pidLine !== null) writeFileSync(join(dir, `${id}.pid`), pidLine);
}

const live = (id: string): string =>
  `${JSON.stringify({ pid: process.ppid, start: startTime(process.ppid), interview_id: id })}\n`;
const dead = (id: string): string =>
  `${JSON.stringify({ pid: 2 ** 30, start: null, interview_id: id })}\n`;

/** iv-a (dead owner), iv-b (no pid file) and iv-c (live owner) as unfinished journals. */
function seedThree(dir: string): void {
  seedUnfinished(dir, "iv-a", dead("iv-a"));
  seedUnfinished(dir, "iv-b", null);
  seedUnfinished(dir, "iv-c", live("iv-c"));
}

/** Calls a tool as the model and returns the error text; fails if it did not error. */
function err(app: App, name: string, args: R = {}): string {
  const r = app.call(name, args, true);
  assert.equal(r?.isError, true);
  return r?.text ?? "";
}

test("status lists unfinished journals with dead owners and leaves out live-owned ones", () => {
  seedThree(projectDir());
  const app = new App();
  const ids = call(app, "status")
    ["resumable"].map((r: R) => r.interview_id)
    .sort();
  assert.deepEqual(ids, ["iv-a", "iv-b"]);
  assert.equal(call(app, "status")["resumable"][0].last_event, 2);
});

const ITEM_TOOL_REFUSALS: ReadonlyArray<{
  name: string;
  tool: string;
  args: R;
}> = [
  { name: "begin_interview", tool: "begin_interview", args: begin },
  { name: "log_item", tool: "log_item", args: { kind: "question", text: "x" } },
  {
    name: "resolve",
    tool: "resolve",
    args: { id: "q1", answer: "a", source: "model", rationale: "r" },
  },
  {
    name: "park",
    tool: "park",
    args: { id: "q1", reason: "r", parked_by: "model" },
  },
  { name: "reopen", tool: "reopen", args: { id: "q1", reason: "r" } },
];

for (const c of ITEM_TOOL_REFUSALS) {
  test(`${c.name} refuses while an unfinished journal waits, and the state stays none`, () => {
    seedThree(projectDir());
    const app = new App();
    const r = app.call(c.tool, c.args, true);
    assert.equal(r?.isError, true, c.tool);
    assert.match(r?.text ?? "", /unfinished journal: call resume or discard/);
    assert.equal(call(app, "status")["state"], "none");
  });
}

const DISCARD_REFUSALS: ReadonlyArray<{
  name: string;
  setup: (dir: string) => void;
  args: R;
  expected: RegExp;
}> = [
  {
    name: "discard with nothing unfinished is refused",
    setup: () => {},
    args: {},
    expected: /no unfinished journal/,
  },
  {
    name: "discard of an unknown id is refused",
    setup: seedThree,
    args: { id: "iv-zzz" },
    expected: /unknown interview id: iv-zzz/,
  },
  {
    name: "discard of a live-owned journal is refused",
    setup: seedThree,
    args: { id: "iv-c" },
    expected: /journal is live-owned: iv-c/,
  },
  {
    name: "discard without an id is refused when several journals are unfinished",
    setup: seedThree,
    args: {},
    expected:
      /several unfinished journals: .*iv-a.*iv-b|several unfinished journals: .*iv-b.*iv-a/,
  },
];

for (const c of DISCARD_REFUSALS) {
  test(c.name, () => {
    c.setup(projectDir());
    const app = new App();
    assert.match(err(app, "discard", c.args), c.expected);
  });
}

test("discard by id archives that journal and drops its pid file", () => {
  const dir = projectDir();
  seedThree(dir);
  const app = new App();
  assert.deepEqual(call(app, "discard", { id: "iv-a" }), {
    interview_id: "iv-a",
    archived: true,
  });
  assert.equal(existsSync(join(dir, "iv-a.jsonl")), false);
  assert.equal(existsSync(join(dir, "iv-a.pid")), false);
  assert.ok(existsSync(join(dir, "archive", "iv-a.jsonl")));
});

test("discard without an id takes the one journal with no live owner, skipping a live-owned one", () => {
  const dir = projectDir();
  seedUnfinished(dir, "iv-b", null);
  seedUnfinished(dir, "iv-c", live("iv-c"));
  const app = new App();
  assert.equal(call(app, "discard")["interview_id"], "iv-b");
});

test("discard of an already archived id is unknown", () => {
  const dir = projectDir();
  seedUnfinished(dir, "iv-a", dead("iv-a"));
  const app = new App();
  call(app, "discard", { id: "iv-a" });
  assert.match(err(app, "discard", { id: "iv-a" }), /unknown interview id/);
});

test("discard is refused in the active state", () => {
  const app = new App();
  call(app, "begin_interview", begin);
  assert.match(err(app, "discard"), /wrong state: active/);
});

test("resume is refused in the active state", () => {
  const app = new App();
  call(app, "begin_interview", begin);
  assert.match(err(app, "resume"), /wrong state: active/);
});

test("discard in pending leaves the pending interview alone", () => {
  const dir = projectDir();
  seedUnfinished(dir, "iv-a", null);
  const app = new App();
  app.call(
    "skill_started",
    { tool_schema: 7, session_id: "s", skill: "grill-me" },
    false,
  );
  const pending = call(app, "status");
  assert.equal(pending["state"], "pending");
  const pid = join(dir, `${pending["interview_id"]}.pid`);
  const journal = join(dir, `${pending["interview_id"]}.jsonl`);
  const pidText = readFileSync(pid, "utf8");
  const journalText = readFileSync(journal, "utf8");
  assert.equal(call(app, "discard")["interview_id"], "iv-a");
  const st = call(app, "status");
  assert.equal(st["state"], "pending");
  assert.equal(st["interview_id"], pending["interview_id"]);
  assert.deepEqual(st["resumable"], []);
  // The pending interview's own files are untouched.
  assert.equal(readFileSync(pid, "utf8"), pidText);
  assert.equal(readFileSync(journal, "utf8"), journalText);
});

test("resume claims the pid file, replays, appends a resume event and returns active", () => {
  const dir = projectDir();
  seedUnfinished(dir, "iv-a", dead("iv-a"));
  const app = new App();
  app.call("note_prompt", { session_id: "sess-2", prompt: "hi" }, false);
  const r = call(app, "resume");
  assert.deepEqual(r, {
    interview_id: "iv-a",
    state: "active",
    last_event: 2,
    items: { open: 1, resolved: 0, parked: 0, stale: 0 },
  });
  const rec = JSON.parse(readFileSync(join(dir, "iv-a.pid"), "utf8"));
  assert.equal(rec.pid, process.pid);
  const lines = readFileSync(join(dir, "iv-a.jsonl"), "utf8")
    .trim()
    .split("\n");
  const last = JSON.parse(lines[lines.length - 1] ?? "");
  assert.deepEqual(
    [last.kind, last.seq, last.from_seq, last.session_id],
    ["resume", 3, 2, "sess-2"],
  );
  const st = call(app, "status");
  assert.equal(st["state"], "active");
  assert.equal(st["interview_id"], "iv-a");
  assert.equal(st["last_event"], 3);
  assert.equal(st["tree"][0].id, "q1");
  assert.deepEqual(st["resumable"], []);
  // Wrong state once active.
  assert.equal(app.call("resume", {}, true)?.isError, true);
});

test("resume restores status.owner_skill from the start event (REQ-15)", () => {
  const dir = projectDir();
  seedUnfinished(dir, "iv-a", dead("iv-a"));
  const app = new App();
  app.call("note_prompt", { session_id: "sess-2", prompt: "hi" }, false);
  assert.equal(call(app, "status")["owner_skill"], null);
  call(app, "resume");
  assert.equal(call(app, "status")["owner_skill"], "grill-me");
});

/** iv-a unfinished with a dead owner, and an App that has seen a prompt from sess-2. */
function resumable(): { dir: string; app: App } {
  const dir = projectDir();
  seedUnfinished(dir, "iv-a", dead("iv-a"));
  const app = new App();
  app.call("note_prompt", { session_id: "sess-2", prompt: "hi" }, false);
  return { dir, app };
}

test("resume refuses a blank skill", () => {
  const { app } = resumable();
  assert.equal(app.call("resume", { skill: " " }, true)?.isError, true);
});

test("resume refuses a skill that is not a string", () => {
  const { app } = resumable();
  assert.equal(app.call("resume", { skill: 3 }, true)?.isError, true);
});

test("discard refuses a skill argument", () => {
  const { app } = resumable();
  assert.equal(app.call("discard", { skill: "grill-me" }, true)?.isError, true);
});

test("resume with a skill makes it the owner and writes it to the resume event", () => {
  const { dir, app } = resumable();
  call(app, "resume", { skill: "query-walkthrough" });
  assert.equal(call(app, "status")["owner_skill"], "query-walkthrough");
  const last = JSON.parse(
    readFileSync(join(dir, "iv-a.jsonl"), "utf8").trim().split("\n").at(-1) ??
      "",
  );
  assert.deepEqual([last.kind, last.skill], ["resume", "query-walkthrough"]);
});

test("the owner named at resume is restored by a later resume without a skill", () => {
  const { app } = resumable();
  call(app, "resume", { skill: "query-walkthrough" });
  app.onEof();
  const again = new App();
  again.call("note_prompt", { session_id: "sess-3", prompt: "hi" }, false);
  call(again, "resume");
  assert.equal(call(again, "status")["owner_skill"], "query-walkthrough");
  again.onEof();
});

test("an implicit journal resumes ownerless, or claimed when skill is given; a claim event replays (REQ-15)", () => {
  const dir = projectDir();
  mkdirSync(dir, { recursive: true });
  const start = {
    v: 2,
    ts: "2026-11-16T09:30:15Z",
    seq: 1,
    kind: "start",
    interview_id: "iv-i",
    route: "implicit",
    skill: null,
    session_id: "old",
    implicit: true,
    prompt_count: 0,
  };
  const claimed = {
    v: 2,
    ts: "2026-11-16T09:30:16Z",
    seq: 2,
    kind: "engage",
    via: "begin_interview",
    skill: "grill-me",
  };
  const write = (id: string, evs: object[]): void =>
    writeFileSync(
      join(dir, `${id}.jsonl`),
      `${evs.map((e) => JSON.stringify(e)).join("\n")}\n`,
    );
  write("iv-i", [start]);
  let app = new App();
  app.call("note_prompt", { session_id: "sess-2", prompt: "hi" }, false);
  call(app, "resume");
  assert.equal(call(app, "status")["owner_skill"], null);
  app.onEof();
  // A journal that records a claim restores the claimant.
  write("iv-i", [start, claimed]);
  app = new App();
  app.call("note_prompt", { session_id: "sess-3", prompt: "hi" }, false);
  call(app, "resume");
  assert.equal(call(app, "status")["owner_skill"], "grill-me");
  app.onEof();
});

test("resume replay failure names the line, removes the new pid file and keeps the journal", () => {
  const dir = projectDir();
  seedUnfinished(dir, "iv-a", dead("iv-a"));
  appendFileSync(
    join(dir, "iv-a.jsonl"),
    `${JSON.stringify({ v: 4, seq: 3, kind: "hook" })}\n`,
  );
  const app = new App();
  const r = app.call("resume", { id: "iv-a" }, true);
  assert.equal(r?.isError, true);
  assert.match(r?.text ?? "", /replay failed at line 3(?!\d)/);
  assert.equal(existsSync(join(dir, "iv-a.pid")), false);
  assert.ok(existsSync(join(dir, "iv-a.jsonl")));
  assert.equal(call(app, "status")["state"], "none");
});

test("resume cuts a torn final line before appending", () => {
  const dir = projectDir();
  seedUnfinished(dir, "iv-a", null);
  appendFileSync(join(dir, "iv-a.jsonl"), '{"v":2,"ts"');
  const app = new App();
  assert.equal(call(app, "resume")["last_event"], 2);
  const text = readFileSync(join(dir, "iv-a.jsonl"), "utf8");
  // Every event, in order: none lost, the torn fragment cut, the resume appended.
  assert.deepEqual(
    text
      .trim()
      .split("\n")
      .map((l) => [JSON.parse(l).seq, JSON.parse(l).kind]),
    [
      [1, "start"],
      [2, "item"],
      [3, "resume"],
    ],
  );
});

test("resume while pending stands the pending interview down after success", () => {
  const dir = projectDir();
  seedUnfinished(dir, "iv-a", dead("iv-a"));
  const app = new App();
  app.call(
    "skill_started",
    { tool_schema: 7, session_id: "s", skill: "grill-me" },
    false,
  );
  const pendingId = call(app, "status")["interview_id"];
  call(app, "resume");
  assert.equal(call(app, "status")["interview_id"], "iv-a");
  const archived = readFileSync(
    join(dir, "archive", `${pendingId}.jsonl`),
    "utf8",
  );
  assert.match(archived, /"reason":"replaced by resume"/);
  assert.equal(existsSync(join(dir, `${pendingId}.pid`)), false);
});

/** Journal texts with no complete event: nothing at all, and one torn line. */
const NO_EVENTS = [
  ["an empty journal", ""],
  ["a torn-only journal", '{"v":3,"ts"'],
] as const;

for (const [name, text] of NO_EVENTS) {
  test(`${name} is listed with last_event 0 and resumes to active, followed by the resume event alone`, () => {
    const dir = projectDir();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "iv-e.jsonl"), text);
    const app = new App();
    assert.deepEqual(call(app, "status")["resumable"], [
      { interview_id: "iv-e", last_event: 0 },
    ]);
    assert.deepEqual(call(app, "resume", { id: "iv-e" }), {
      interview_id: "iv-e",
      state: "active",
      last_event: 0,
      items: { open: 0, resolved: 0, parked: 0, stale: 0 },
    });
    const evs = readFileSync(join(dir, "iv-e.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    assert.deepEqual(
      evs.map((e) => [e.seq, e.kind, e.from_seq]),
      [[1, "resume", 0]],
    );
    assert.equal(call(app, "status")["last_event"], 1);
    assert.equal(
      parsePid(readFileSync(join(dir, "iv-e.pid"), "utf8"))?.pid,
      process.pid,
    );
  });

  test(`${name} is discarded into archive/ unchanged`, () => {
    const dir = projectDir();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "iv-e.jsonl"), text);
    const app = new App();
    assert.deepEqual(call(app, "discard"), {
      interview_id: "iv-e",
      archived: true,
    });
    assert.deepEqual(readdirSync(dir), ["archive"]);
    assert.equal(
      readFileSync(join(dir, "archive", "iv-e.jsonl"), "utf8"),
      text,
    );
  });
}

for (const name of ["resume", "discard"]) {
  test(`${name} of an id that fails the pattern gives the id-pattern error`, () => {
    const app = new App();
    assert.deepEqual(app.call(name, { id: "bad id" }, true), {
      text: "invalid arguments: id must match ^[A-Za-z0-9_.-]{1,64}$",
      isError: true,
    });
  });
}

test("discard reports 'cannot archive' when the journal cannot be moved, and leaves it", () => {
  const dir = projectDir();
  seedUnfinished(dir, "iv-a", null);
  writeFileSync(join(dir, "archive"), "not a folder");
  const app = new App();
  assert.deepEqual(app.call("discard", { id: "iv-a" }, true), {
    text: "cannot archive iv-a: EEXIST (mkdir)",
    isError: true,
  });
  assert.ok(existsSync(join(dir, "iv-a.jsonl")));
  assert.deepEqual(
    call(app, "status")["resumable"].map((r: R) => r.interview_id),
    ["iv-a"],
  );
});

test("claimAndReplay reports 'cannot read' when the journal is missing after the claim, and drops its pid file", () => {
  const dir = projectDir();
  mkdirSync(dir, { recursive: true });
  const app = new App() as unknown as {
    claimAndReplay(id: string): unknown;
  };
  assert.throws(() => app.claimAndReplay("iv-r"), {
    message: "cannot read iv-r: ENOENT (open)",
  });
  assert.equal(existsSync(join(dir, "iv-r.pid")), false);
});

test("claimAndReplay reports 'cannot claim' for a file-system failure of the claim", () => {
  const dir = projectDir();
  // The project folder does not exist, so the pid file cannot be created.
  assert.equal(existsSync(dir), false);
  const app = new App() as unknown as {
    claimAndReplay(id: string): unknown;
  };
  assert.throws(() => app.claimAndReplay("iv-c"), {
    message: "cannot claim iv-c: ENOENT (open)",
  });
});
