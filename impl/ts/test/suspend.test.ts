import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { projectDir } from "../src/journal.ts";
import { encode, startTime } from "../src/pidfile.ts";
import { replay } from "../src/replay.ts";
import {
  prune,
  scanSuspended,
  scanText,
  scanUnfinished,
} from "../src/store.ts";
import { App, HOOK_FACING } from "../src/tools.ts";
import { ev, sandboxEach, TOOL_SCHEMA, writeJournal } from "./support.ts";

type R = Record<string, any>;

// Every test gets fresh data and project directories, removed when it ends.
sandboxEach("sus");

function raw(app: App, name: string, args: unknown = {}) {
  const r = app.call(name, args, !HOOK_FACING.includes(name));
  assert.ok(r !== null);
  return r;
}
function call(app: App, name: string, args: unknown = {}): R {
  const r = raw(app, name, args);
  if (r.isError) throw new Error(r.text);
  return JSON.parse(r.text);
}
const lines = (file: string): R[] =>
  readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
const BEGIN = { tool_schema: TOOL_SCHEMA, skill: "grill-me", mode: "register" };
// Opaque session ids: the session that runs the interview, a later one (what a
// /clear or a restart produces) and a third one for a further change.
const SESSION_FIRST = "session-first";
const SESSION_SECOND = "session-second";
const SESSION_THIRD = "session-third";
const sid = (s: string) => ({ session_id: s });
const item = (id: string) => ({ id, kind: "question", text: `t-${id}` });
const lastCommand = (app: App): R => call(app, "status")["last_command"];

/** An active interview bound to the first session with one open item. */
function open(app: App, ids: string[] = ["q1"]): string {
  call(app, "note_prompt", { session_id: SESSION_FIRST, prompt: "p" });
  const id = call(app, "begin_interview", BEGIN)["interview_id"];
  for (const i of ids) call(app, "log_item", item(i));
  return id;
}

test("suspend: a user suspend keeps the journal and leaves no interview open", () => {
  const dir = projectDir();
  const app = new App();
  const id = open(app);
  assert.deepEqual(call(app, "suspend", sid(SESSION_FIRST)), {});
  assert.deepEqual(lastCommand(app), {
    name: "suspend",
    args: "",
    ok: true,
    errors: [],
  });
  const ev = lines(join(dir, `${id}.jsonl`));
  assert.equal(ev.at(-1)?.["kind"], "suspend");
  assert.equal(ev.at(-1)?.["by"], "user");
  assert.equal(ev.at(-1)?.["v"], 3);
  assert.ok(!ev.some((e) => e["kind"] === "end"));
  assert.ok(!existsSync(join(dir, `${id}.pid`)));
  assert.ok(!existsSync(join(dir, "archive", `${id}.jsonl`)));
  const st = call(app, "status");
  assert.equal(st["state"], "none");
  assert.equal(st["interview_id"], null);
  assert.deepEqual(st["resumable"], []);
  assert.equal(st["suspended"].length, 1);
  assert.equal(st["suspended"][0].interview_id, id);
  assert.equal(st["suspended"][0].suspended_by, "user");
  assert.equal(st["suspended"][0].last_event, ev.at(-1)?.["seq"]);
  assert.equal(st["suspended"][0].suspended_at, ev.at(-1)?.["ts"]);
  const log = readFileSync(
    join(
      process.env["CLAUDE_PROJECT_DIR"] ?? "",
      "decision-logs",
      `decision-${id}.md`,
    ),
    "utf8",
  ).split("\n");
  assert.equal(log[2], "state: suspended");
  assert.ok(log.includes("end_kind: none"));
  assert.ok(log.some((l) => l.includes("suspended by the user")));
});

test("suspend: with no interview is refused and the result stays {}", () => {
  const app = new App();
  assert.deepEqual(call(app, "suspend", sid(SESSION_FIRST)), {});
  assert.deepEqual(lastCommand(app).errors, ["nothing to suspend"]);
  assert.equal(lastCommand(app).ok, false);
});

test("suspend: a pending interview is refused and stays pending", () => {
  const app = new App();
  call(app, "skill_started", {
    tool_schema: TOOL_SCHEMA,
    session_id: SESSION_FIRST,
    skill: "grill-me",
  });
  call(app, "suspend", sid(SESSION_FIRST));
  assert.equal(lastCommand(app).ok, false);
  assert.equal(call(app, "status")["state"], "pending");
});

test("suspend: an interview with every item Resolved is refused and stays active", () => {
  const app = new App();
  call(app, "begin_interview", BEGIN);
  call(app, "log_item", {
    ...item("q1"),
    answer: "x",
    source: "model",
    rationale: "r",
  });
  call(app, "suspend", sid(SESSION_FIRST));
  assert.equal(lastCommand(app).ok, false);
  assert.equal(call(app, "status")["state"], "active");
  assert.deepEqual(call(app, "status")["suspended"], []);
});

test("suspend: a complete interview that holds a user-Parked item is accepted", () => {
  const app = new App();
  open(app);
  call(app, "note_prompt", { session_id: SESSION_FIRST, prompt: "go" });
  call(app, "park", { id: "q1", reason: "later", parked_by: "user" });
  call(app, "check_stop", {
    session_id: SESSION_FIRST,
    last_assistant_message: "All done.",
  });
  // arrange guard: the interview really is complete before the suspend
  assert.equal(call(app, "status")["state"], "complete");
  call(app, "suspend", sid(SESSION_FIRST));
  assert.equal(lastCommand(app).ok, true);
  assert.equal(call(app, "status")["state"], "none");
});

test("suspend: a call carrying _meta is an error", () => {
  const a = new App();
  assert.equal(a.call("suspend", sid(SESSION_FIRST), true)?.isError, true);
});

test("restore: a call carrying _meta is an error", () => {
  const a = new App();
  assert.equal(a.call("restore", sid(SESSION_FIRST), true)?.isError, true);
});

test("suspend: without session_id is an invalid-arguments error", () => {
  assert.equal(
    raw(new App(), "suspend", {}).text,
    "invalid arguments: missing required parameter session_id",
  );
});

test("restore: an unknown argument is an invalid-arguments error", () => {
  assert.equal(
    raw(new App(), "restore", { session_id: SESSION_FIRST, x: 1 }).text,
    "invalid arguments: unknown argument x",
  );
});

test("suspend: an unknown argument is an invalid-arguments error", () => {
  assert.equal(
    raw(new App(), "suspend", { session_id: SESSION_FIRST, x: 1 }).text,
    "invalid arguments: unknown argument x",
  );
});

test("session change: with only a user-Parked item suspends by session_change", () => {
  const dir = projectDir();
  const app = new App();
  const id = open(app);
  call(app, "note_prompt", { session_id: SESSION_FIRST, prompt: "go" });
  call(app, "park", { id: "q1", reason: "later", parked_by: "user" });
  call(app, "note_prompt", {
    session_id: SESSION_SECOND,
    prompt: "after clear",
  });
  assert.equal(call(app, "status")["state"], "none");
  const ev = lines(join(dir, `${id}.jsonl`));
  assert.equal(ev.at(-1)?.["kind"], "suspend");
  assert.equal(ev.at(-1)?.["by"], "session_change");
  assert.equal(
    call(app, "status")["suspended"][0].suspended_by,
    "session_change",
  );
});

test("session change: with every item Resolved ends the interview normally", () => {
  const dir = projectDir();
  const app2 = new App();
  const id2 = open(app2);
  call(app2, "resolve", {
    id: "q1",
    answer: "x",
    source: "model",
    rationale: "r",
  });
  call(app2, "note_prompt", { session_id: SESSION_SECOND, prompt: "p" });
  assert.equal(call(app2, "status")["state"], "none");
  assert.ok(existsSync(join(dir, "archive", `${id2}.jsonl`)));
  const end = lines(join(dir, "archive", `${id2}.jsonl`)).at(-1);
  assert.equal(end?.["end_kind"], "normal");
});

test("session change: a Stale item still suspends the interview (Stale counts as unresolved)", () => {
  const app = new App();
  open(app, ["q1", "q2"]);
  call(app, "log_item", {
    id: "q3",
    kind: "question",
    text: "t3",
    depends_on: ["q1"],
  });
  call(app, "resolve", {
    id: "q1",
    answer: "x",
    source: "model",
    rationale: "r",
  });
  call(app, "resolve", {
    id: "q2",
    answer: "x",
    source: "model",
    rationale: "r",
  });
  call(app, "resolve", {
    id: "q3",
    answer: "x",
    source: "model",
    rationale: "r",
  });
  call(app, "reopen", { id: "q1", reason: "r" });
  call(app, "resolve", {
    id: "q1",
    answer: "y",
    source: "model",
    rationale: "r",
  });
  call(app, "check_stop", {
    session_id: SESSION_SECOND,
    last_assistant_message: "x",
  });
  assert.equal(call(app, "status")["state"], "none");
  assert.equal(call(app, "status")["suspended"].length, 1);
});

/** Two open items, a finish attempt, then suspended by the user; `before` is the journal then. */
function suspendedTwoItems(): {
  dir: string;
  app: App;
  id: string;
  before: R[];
} {
  const dir = projectDir();
  const app = new App();
  const id = open(app, ["q1", "q2"]);
  call(app, "check_stop", {
    session_id: SESSION_FIRST,
    last_assistant_message: "which?",
  });
  call(app, "suspend", sid(SESSION_FIRST));
  return { dir, app, id, before: lines(join(dir, `${id}.jsonl`)) };
}

test("restore: replays the suspended journal and binds the interview to the call's session", () => {
  const { dir, app, id } = suspendedTwoItems();
  call(app, "restore", sid(SESSION_SECOND));
  assert.deepEqual(lastCommand(app), {
    name: "restore",
    args: "",
    ok: true,
    errors: [],
  });
  const st = call(app, "status");
  assert.equal(st["state"], "active");
  assert.equal(st["interview_id"], id);
  assert.equal(st["items"].open, 2);
  assert.deepEqual(st["suspended"], []);
  assert.equal(st["hook_health"].check_stop, 1);
  assert.ok(existsSync(join(dir, `${id}.pid`)));
});

test("restore: writes a v3 restore event naming the session and the suspended seq", () => {
  const { dir, app, id, before } = suspendedTwoItems();
  call(app, "restore", sid(SESSION_SECOND));
  const rest = lines(join(dir, `${id}.jsonl`)).at(-1);
  assert.equal(rest?.["kind"], "restore");
  assert.equal(rest?.["session_id"], SESSION_SECOND);
  assert.equal(rest?.["from_seq"], before.at(-1)?.["seq"]);
  assert.equal(rest?.["v"], 3);
});

test("restore: a hook call from the bound session is no session change", () => {
  const { app } = suspendedTwoItems();
  call(app, "restore", sid(SESSION_SECOND));
  call(app, "check_stop", {
    session_id: SESSION_SECOND,
    last_assistant_message: "x",
  });
  assert.equal(call(app, "status")["state"], "active");
});

test("restore: a hook call from another session suspends the interview again", () => {
  const { app } = suspendedTwoItems();
  call(app, "restore", sid(SESSION_SECOND));
  call(app, "check_stop", {
    session_id: SESSION_THIRD,
    last_assistant_message: "x",
  });
  assert.equal(call(app, "status")["state"], "none");
  assert.equal(call(app, "status")["suspended"].length, 1);
});

/** Two suspended journals, the older first; returns both ids. */
function twoSuspended(app: App): [string, string] {
  const id1 = open(app);
  call(app, "suspend", sid(SESSION_FIRST));
  const id2 = open(app);
  call(app, "suspend", sid(SESSION_FIRST));
  return [id1, id2];
}

const RESTORE_REFUSALS: ReadonlyArray<{
  name: string;
  /** Builds the state to refuse from; returns the id argument (if any) and the ids in play. */
  arrange: (app: App, dir: string) => { id?: string; ids: string[] };
  check: (message: string, ids: string[], app: App) => void;
}> = [
  {
    name: "there is no suspended journal",
    arrange: () => ({ ids: [] }),
    check: (m) => assert.equal(m, "no suspended journal"),
  },
  {
    name: "the id is unknown",
    arrange: () => ({ id: "nope", ids: [] }),
    check: (m) => assert.equal(m, "unknown suspended id: nope"),
  },
  {
    name: "an interview is active (it must be suspended or ended first)",
    arrange: (app) => ({ ids: [open(app)] }),
    check: (m) => assert.equal(m, "interview active: suspend or end it first"),
  },
  {
    name: "several journals are suspended and no id is given",
    arrange: (app) => ({ ids: twoSuspended(app) }),
    check: (m, ids) => {
      assert.match(m, /^several suspended journals: /);
      assert.ok(m.includes(ids[0] ?? "") && m.includes(ids[1] ?? ""));
    },
  },
  {
    name: "the journal is unfinished, not suspended",
    arrange: (_app, dir) => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "iv-crash.jsonl"),
        `${ev(1, "start", { ts: "2026-11-16T09:30:15Z", interview_id: "iv-crash", route: "begin_interview", skill: null, session_id: null, implicit: false, prompt_count: 0 })}\n`,
      );
      return { id: "iv-crash", ids: [] };
    },
    check: (m) => assert.equal(m, "unknown suspended id: iv-crash"),
  },
  {
    name: "replay of the journal fails (it stays suspended and the pid file is removed)",
    arrange: (app, dir) => {
      const id1 = open(app);
      call(app, "suspend", sid(SESSION_FIRST));
      appendFileSync(
        join(dir, `${id1}.jsonl`),
        `${ev(99, "hook", { v: 4, ts: undefined })}\n`,
      );
      return { id: id1, ids: [id1] };
    },
    check: (m, _ids, app) => {
      assert.match(m, /^replay failed at line \d+/);
      assert.equal(call(app, "status")["suspended"].length, 1);
    },
  },
];

for (const c of RESTORE_REFUSALS) {
  test(`restore: is refused through last_command and changes nothing when ${c.name}`, () => {
    const dir = projectDir();
    const app = new App();
    const { id, ids } = c.arrange(app, dir);
    const stateBefore = call(app, "status")["state"];
    const r = raw(
      app,
      "restore",
      id === undefined ? sid(SESSION_FIRST) : { ...sid(SESSION_FIRST), id },
    );
    assert.equal(r.isError, false);
    assert.equal(r.text, "{}");
    const cmd = lastCommand(app);
    assert.equal(cmd.ok, false);
    assert.equal(cmd.args, id ?? "");
    c.check(cmd.errors[0], ids, app);
    // the refusal changed nothing: same state, and a failed replay leaves no pid file
    assert.equal(call(app, "status")["state"], stateBefore);
    if (id !== undefined) {
      assert.ok(!existsSync(join(dir, `${id}.pid`)));
    }
  });
}

test("restore: from pending replaces the pending interview, ending it as stood_down", () => {
  const dir = projectDir();
  const app = new App();
  const id = open(app);
  call(app, "suspend", sid(SESSION_FIRST));
  call(app, "skill_started", {
    tool_schema: TOOL_SCHEMA,
    session_id: SESSION_FIRST,
    skill: "grill-me",
  });
  const pend = call(app, "status")["interview_id"];
  assert.equal(call(app, "status")["state"], "pending");
  call(app, "restore", sid(SESSION_FIRST));
  assert.equal(lastCommand(app).ok, true);
  assert.equal(call(app, "status")["interview_id"], id);
  const end = lines(join(dir, "archive", `${pend}.jsonl`)).at(-1);
  assert.equal(end?.["end_kind"], "stood_down");
  assert.equal(end?.["reason"], "replaced by restore");
});

test("restore: as the first command after a session change succeeds", () => {
  const app = new App();
  const id = open(app);
  // the second session: the session-change check suspends the old interview first
  call(app, "restore", sid(SESSION_SECOND));
  assert.equal(lastCommand(app).ok, true);
  assert.equal(call(app, "status")["interview_id"], id);
});

test("suspend: a suspended journal is not unfinished, so a new interview can start", () => {
  const dir = projectDir();
  const app = new App();
  const id = open(app);
  call(app, "suspend", sid(SESSION_FIRST));
  assert.deepEqual(scanUnfinished(dir, null), []);
  const id2 = call(app, "begin_interview", BEGIN)["interview_id"];
  assert.notEqual(id2, id);
  call(app, "log_item", item("n1"));
  assert.ok(existsSync(join(dir, `${id}.jsonl`)));
  assert.equal(call(app, "status")["suspended"].length, 1);
});

/** An App whose only interview is suspended; returns the app and its id. */
function suspendedOne(): { dir: string; app: App; id: string } {
  const dir = projectDir();
  const app = new App();
  const id = open(app);
  call(app, "suspend", sid(SESSION_FIRST));
  return { dir, app, id };
}

test("resume: a suspended id is an error naming restore", () => {
  const { app, id } = suspendedOne();
  const r = raw(app, "resume", { id });
  assert.match(r.text, new RegExp(`suspended journal: call restore: ${id}`));
  assert.equal(r.isError, true);
});

test("resume: without an id and with only a suspended journal finds no unfinished journal", () => {
  const { app } = suspendedOne();
  assert.match(raw(app, "resume").text, /no unfinished journal/);
});

test("discard: without an id and with only a suspended journal finds no unfinished journal", () => {
  const { app } = suspendedOne();
  assert.match(raw(app, "discard").text, /no unfinished journal/);
});

test("discard: a suspended id is archived", () => {
  const { dir, app, id } = suspendedOne();
  assert.deepEqual(call(app, "discard", { id }), {
    interview_id: id,
    archived: true,
  });
  assert.ok(existsSync(join(dir, "archive", `${id}.jsonl`)));
  assert.ok(!existsSync(join(dir, `${id}.jsonl`)));
  assert.deepEqual(call(app, "status")["suspended"], []);
});

test("discard: an already discarded suspended id is unknown", () => {
  const { app, id } = suspendedOne();
  call(app, "discard", { id });
  assert.match(raw(app, "discard", { id }).text, /unknown interview id/);
});

// each event a day after the one before: day `seq` of December
const day = (seq: number, kind: string, extra: object = {}) =>
  ev(seq, kind, { ts: `2026-12-0${seq}T00:00:00.000Z`, ...extra });
const SUSPENDED_TEXT = `${[day(1, "start"), day(2, "suspend", { by: "user" })].join("\n")}\n`;

test("scan: text ending in a suspend is classified as suspended", () => {
  assert.equal(scanText(SUSPENDED_TEXT).suspended, true);
});

test("scan: a restore after a suspend makes the journal unfinished, not suspended or ended", () => {
  const b = `${SUSPENDED_TEXT}${day(3, "restore", { session_id: SESSION_FIRST, from_seq: 2 })}\n`;
  assert.equal(scanText(b).suspended, false);
  assert.equal(scanText(b).ended, false);
});

test("scan: a second suspend after a restore is suspended again, by the latest suspend", () => {
  const b = `${SUSPENDED_TEXT}${day(3, "restore", { session_id: SESSION_FIRST, from_seq: 2 })}\n`;
  const c = `${b}${day(4, "suspend", { by: "session_change" })}\n`;
  const sc = scanText(c);
  assert.equal(sc.suspended, true);
  assert.equal(sc.suspendedBy, "session_change");
  assert.equal(sc.suspendedAt, "2026-12-04T00:00:00.000Z");
  assert.equal(sc.lastEvent, 4);
});

test("scan: an item event after a suspend does not change the classification", () => {
  assert.equal(
    scanText(`${SUSPENDED_TEXT}${day(3, "item")}\n`).suspended,
    true,
  );
});

test("scan: an unreadable suspend line counts as a suspend by the user", () => {
  // the last line is cut off mid-record, as a crash during the write would leave it
  const torn = `${day(1, "start")}\n{"v":3,"ts":"2026-12-02","seq":2,"kind":"suspend","by":"sess`;
  const t = scanText(torn);
  assert.equal(t.suspended, true);
  assert.equal(t.suspendedBy, "user");
  assert.equal(t.suspendedAt, null);
});

test("scan: on disk, each journal is classified by its latest suspend or restore event", () => {
  const dir = projectDir();
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "iv-s.jsonl"),
    `${ev(1, "start")}\n${ev(2, "suspend", { by: "user" })}\n`,
  );
  writeFileSync(
    join(dir, "iv-c.jsonl"),
    `${ev(1, "start")}\n${ev(2, "suspend", { by: "user" })}\n${ev(3, "restore", { session_id: SESSION_FIRST, from_seq: 2 })}\n`,
  );
  assert.deepEqual(
    scanUnfinished(dir, null).map((j) => j.id),
    ["iv-c"],
  );
  assert.deepEqual(
    scanSuspended(dir, null).map((j) => j.id),
    ["iv-s"],
  );
});

const REPLAY_START = {
  interview_id: "iv",
  route: "begin_interview",
  skill: "x",
  session_id: SESSION_FIRST,
  implicit: false,
  prompt_count: 0,
};
const REPLAY_ITEM = {
  id: "q1",
  item_kind: "question",
  text: "t",
  parent: null,
  depends_on: [],
};
const vLine = (seq: number, kind: string, v: number, extra: object = {}) =>
  ev(seq, kind, { v, ...extra });

test("replay: suspend and restore events are accepted and the open item survives them", () => {
  const r = replay(
    `${[
      vLine(1, "start", 2, REPLAY_START),
      vLine(2, "item", 3, REPLAY_ITEM),
      vLine(3, "suspend", 3, { by: "user" }),
      vLine(4, "restore", 3, { session_id: SESSION_FIRST, from_seq: 3 }),
    ].join("\n")}\n`,
  );
  if (!r.ok) assert.fail(`replay failed: ${JSON.stringify(r)}`);
  assert.equal(r.state.lastSeq, 4);
  assert.equal(r.state.register.counts().open, 1);
});

test("replay: a line of v above 3 is rejected as unsupported v", () => {
  assert.deepEqual(
    replay(
      `${vLine(1, "start", 2, REPLAY_START)}\n${ev(2, "hook", { v: 4 })}\n`,
    ),
    { ok: false, line: 2, why: "unsupported v" },
  );
});

// A journal whose last event is `days` old. Suspended (and torn) journals are
// old by mtime (400 days, far beyond any retention window): expiry must not use
// it for them. An unfinished (not suspended) journal takes its mtime from its age.
const DAY = 24 * 3600 * 1000;
function pruneFixture(): Record<string, string> & { dir: string } {
  const dir = projectDir();
  mkdirSync(dir, { recursive: true });
  const now = Date.now();
  const aged = (name: string, by: string | null, days: number, torn = false) =>
    writeJournal(dir, name, {
      by,
      now,
      eventAgeMs: days * DAY,
      mtimeAgeMs: (by === null && !torn ? days : 400) * DAY,
      torn,
    });
  // 31 and 29 days straddle the 30-day retention window of a session_change suspend
  const paths = {
    dir,
    user: aged("iv-user", "user", 100),
    scOld: aged("iv-sc-old", "session_change", 31),
    scNew: aged("iv-sc-new", "session_change", 29),
    torn: aged("iv-torn", null, 100, true),
    crash: aged("iv-crash", null, 31),
    recent: aged("iv-recent", null, 5),
  };
  prune(dir, now);
  return paths;
}

test("prune: a user suspend never expires", () => {
  assert.ok(existsSync(pruneFixture()["user"] ?? ""));
});

test("prune: a session_change suspend expires after 30 days by its event ts", () => {
  const f = pruneFixture();
  assert.ok(existsSync(f["scNew"] ?? ""));
  assert.ok(!existsSync(f["scOld"] ?? ""));
});

test("prune: a suspended journal with an unreadable last line is kept", () => {
  assert.ok(existsSync(pruneFixture()["torn"] ?? ""));
});

test("prune: a crash-unfinished journal expires by mtime", () => {
  const f = pruneFixture();
  assert.ok(existsSync(f["recent"] ?? ""));
  assert.ok(!existsSync(f["crash"] ?? ""));
});

test("prune: only the expired journals are removed from the directory", () => {
  assert.deepEqual(readdirSync(pruneFixture()["dir"] ?? "").sort(), [
    "iv-recent.jsonl",
    "iv-sc-new.jsonl",
    "iv-torn.jsonl",
    "iv-user.jsonl",
  ]);
});

test("status: last_command is null until a typed command runs", () => {
  const app = new App();
  assert.equal(call(app, "status")["last_command"], null);
  open(app);
  call(app, "suspend", sid(SESSION_FIRST));
  assert.equal(lastCommand(app).ok, true);
  assert.equal(call(new App(), "status")["last_command"], null);
});

test("status: a typed command, even a refused one, is not journalled", () => {
  const dir = projectDir();
  const app = new App();
  const id = open(app);
  call(app, "suspend", sid(SESSION_FIRST));
  call(app, "suspend", sid(SESSION_FIRST));
  assert.equal(lastCommand(app).ok, false);
  assert.equal(
    lines(join(dir, `${id}.jsonl`)).filter((e) => e["kind"] === "suspend")
      .length,
    1,
  );
  assert.equal(
    lines(join(dir, `${id}.jsonl`)).some((e) => e["kind"] === "hook"),
    false,
  );
});

test("restore: an empty id is treated as absent (what a bare hook command sends)", () => {
  const app = new App();
  const id1 = open(app);
  call(app, "suspend", sid(SESSION_FIRST));
  call(app, "restore", { ...sid(SESSION_FIRST), id: "" });
  assert.equal(lastCommand(app).ok, true);
  assert.equal(call(app, "status")["interview_id"], id1);
});

test("restore: a malformed non-blank id is a refusal in last_command, not an error", () => {
  const app = new App();
  open(app);
  call(app, "suspend", sid(SESSION_FIRST));
  open(app);
  call(app, "suspend", sid(SESSION_FIRST));
  const bad = raw(app, "restore", { ...sid(SESSION_FIRST), id: "bad id!" });
  assert.equal(bad.isError, false);
  assert.equal(bad.text, "{}");
  assert.match(lastCommand(app).errors[0], /id must match/);
  assert.equal(lastCommand(app).ok, false);
});

test("discard: an empty id stays an error (only restore treats it as absent)", () => {
  assert.equal(raw(new App(), "discard", { id: "" }).isError, true);
});

const BLANK_IDS: ReadonlyArray<{ name: string; blank: string }> = [
  { name: "an empty id", blank: "" },
  { name: "a whitespace-only id", blank: "  " },
];

for (const c of BLANK_IDS) {
  test(`restore: ${c.name} counts as no id, so several suspended journals are refused`, () => {
    const app = new App();
    const [id1, id2] = twoSuspended(app);
    const r = raw(app, "restore", { ...sid(SESSION_FIRST), id: c.blank });
    assert.equal(r.isError, false);
    assert.equal(r.text, "{}");
    const cmd = lastCommand(app);
    assert.equal(cmd.ok, false);
    assert.match(cmd.errors[0], /^several suspended journals: /);
    assert.ok(cmd.errors[0].includes(id1) && cmd.errors[0].includes(id2));
  });
}

/** A running child of this test: a live process that is not this one. Kill it when done. */
function liveChild(): ChildProcess {
  return spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdio: "ignore",
  });
}

/** The pid of a child this test started, which has exited and been reaped. */
function deadPid(): number {
  const r = spawnSync(process.execPath, ["-e", ""], { stdio: "ignore" });
  assert.equal(r.status, 0);
  assert.ok(r.pid !== undefined && r.pid > 0);
  return r.pid;
}

/** Writes a pid file naming `child`, which is alive and not this process. */
function livePid(dir: string, id: string, child: ChildProcess): string {
  const pid = child.pid;
  assert.ok(pid !== undefined);
  const path = join(dir, `${id}.pid`);
  writeFileSync(path, encode({ pid, start: startTime(pid), interview_id: id }));
  return path;
}

test("restore: a live pid file that appeared after the scan means journal already claimed, and the file is kept", () => {
  const dir = projectDir();
  const app = new App();
  const id = open(app);
  call(app, "suspend", sid(SESSION_FIRST));
  const child = liveChild();
  const other = new App() as any;
  try {
    const pid = livePid(dir, id, child);
    const before = readFileSync(pid, "utf8");
    assert.throws(
      () => other.claimAndReplay(id, true),
      /journal already claimed/,
    );
    assert.equal(readFileSync(pid, "utf8"), before);
  } finally {
    child.kill("SIGKILL");
  }
});

test("restore: a dead owner's stale pid file is taken over", () => {
  const dir = projectDir();
  const app = new App();
  const id = open(app);
  call(app, "suspend", sid(SESSION_FIRST));
  const other = new App();
  // start time 1 is not the dead process's start time, so the file is stale
  writeFileSync(
    join(dir, `${id}.pid`),
    encode({ pid: deadPid(), start: 1, interview_id: id }),
  );
  call(other, "restore", { session_id: SESSION_SECOND, id });
  assert.equal(lastCommand(other).ok, true);
});

test("restore: without an id, a journal live-owned by another server is not a choice", () => {
  const dir = projectDir();
  const app = new App();
  const id1 = open(app);
  call(app, "suspend", sid(SESSION_FIRST));
  const id2 = open(app, ["q2"]);
  call(app, "suspend", sid(SESSION_FIRST));
  const child = liveChild();
  try {
    livePid(dir, id1, child);
    call(app, "restore", sid(SESSION_FIRST));
    assert.equal(lastCommand(app).ok, true);
    assert.equal(call(app, "status")["interview_id"], id2);
    call(app, "suspend", sid(SESSION_FIRST));
    // only the live-owned one remains restorable-looking: refused as live-owned
    rmSync(join(dir, `${id2}.jsonl`));
    call(app, "restore", sid(SESSION_FIRST));
    assert.deepEqual(lastCommand(app).errors, [
      `journal is live-owned: ${id1}`,
    ]);
  } finally {
    child.kill("SIGKILL");
  }
});

test("restore: a malformed id still runs the session-change check and is recorded as a refusal", () => {
  const dir = projectDir();
  const app = new App();
  const id = open(app);
  const r = raw(app, "restore", { session_id: SESSION_SECOND, id: "bad id!" });
  assert.equal(r.isError, false);
  assert.equal(r.text, "{}");
  const st = call(app, "status");
  assert.equal(st["state"], "none");
  assert.equal(st["suspended"][0]["interview_id"], id);
  assert.equal(st["last_command"].name, "restore");
  assert.equal(st["last_command"].ok, false);
  assert.match(st["last_command"].errors[0], /id must match/);
  assert.equal(app.lastSeen, SESSION_SECOND);
  assert.ok(existsSync(join(dir, `${id}.jsonl`)));
});

test("suspend: a journal write failure is a refusal and the interview stays live", () => {
  const dir = projectDir();
  const app = new App();
  const id = open(app);
  const file = join(dir, `${id}.jsonl`);
  const saved = readFileSync(file, "utf8");
  rmSync(file);
  mkdirSync(file); // appending to a directory fails
  assert.deepEqual(call(app, "suspend", sid(SESSION_FIRST)), {});
  assert.deepEqual(lastCommand(app), {
    name: "suspend",
    args: "",
    ok: false,
    errors: ["journal write failed"],
  });
  const st = call(app, "status");
  assert.equal(st["state"], "active");
  assert.equal(st["interview_id"], id);
  assert.ok(existsSync(join(dir, `${id}.pid`)));
  // once the disk recovers the queued events and a fresh suspend are written, in order
  rmSync(file, { recursive: true });
  writeFileSync(file, saved);
  call(app, "suspend", sid(SESSION_FIRST));
  assert.equal(lastCommand(app).ok, true);
  const ev = lines(file);
  assert.equal(ev.filter((e) => e["kind"] === "suspend").length, 1);
  ev.forEach((e, i) => {
    assert.equal(e["seq"], i + 1);
  });
  assert.ok(!existsSync(join(dir, `${id}.pid`)));
});

// An arbitrary fixed instant; the retention window (30 days) is added to it.
const PRUNE_AT = Date.parse("2026-11-01T00:00:00.000Z");

test("prune: a session_change suspend exactly 30 days old is kept and one millisecond older is removed", () => {
  const dir = projectDir();
  mkdirSync(dir, { recursive: true });
  const sc = writeJournal(dir, "iv-sc", {
    by: "session_change",
    now: PRUNE_AT,
    eventAgeMs: 0,
  });
  prune(dir, PRUNE_AT + 30 * DAY);
  assert.ok(existsSync(sc));
  prune(dir, PRUNE_AT + 30 * DAY + 1);
  assert.ok(!existsSync(sc));
});

test("prune: a user suspend is still kept ten years later", () => {
  const dir = projectDir();
  mkdirSync(dir, { recursive: true });
  const user = writeJournal(dir, "iv-user", {
    by: "user",
    now: PRUNE_AT,
    eventAgeMs: 0,
  });
  prune(dir, PRUNE_AT + 3650 * DAY);
  assert.ok(existsSync(user));
});
