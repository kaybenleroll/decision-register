import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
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
  process.env["CLAUDE_PLUGIN_DATA"] = mkdtempSync(join(tmpdir(), "sus-data-"));
  process.env["CLAUDE_PROJECT_DIR"] = mkdtempSync(join(tmpdir(), "sus-proj-"));
  delete process.env["CLAUDE_CODE_SESSION_ID"];
  return projectDir();
}

function raw(app: App, name: string, args: unknown = {}) {
  const r = app.call(name, args, !HOOK.includes(name));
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
const BEGIN = { tool_schema: 6, skill: "grill-me", mode: "register" };
const sid = (s: string) => ({ session_id: s });
const item = (id: string) => ({ id, kind: "question", text: `t-${id}` });
const lastCommand = (app: App): R => call(app, "status")["last_command"];

/** An active interview bound to session `a` with one open item. */
function open(app: App, ids: string[] = ["q1"]): string {
  call(app, "note_prompt", { session_id: "a", prompt: "p" });
  const id = call(app, "begin_interview", BEGIN)["interview_id"];
  for (const i of ids) call(app, "log_item", item(i));
  return id;
}

test("suspend (user): event, journal kept, pid removed, log marked suspended, state none", () => {
  const dir = sandbox();
  const app = new App();
  const id = open(app);
  assert.deepEqual(call(app, "suspend", sid("a")), {});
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

test("suspend refuses with nothing to suspend: none, pending, all Resolved; result stays {}", () => {
  sandbox();
  const app = new App();
  assert.deepEqual(call(app, "suspend", sid("a")), {});
  assert.deepEqual(lastCommand(app).errors, ["nothing to suspend"]);
  assert.equal(lastCommand(app).ok, false);
  call(app, "skill_started", {
    tool_schema: 6,
    session_id: "a",
    skill: "grill-me",
  });
  call(app, "suspend", sid("a"));
  assert.equal(lastCommand(app).ok, false);
  assert.equal(call(app, "status")["state"], "pending");
  call(app, "begin_interview", BEGIN);
  call(app, "log_item", {
    ...item("q1"),
    answer: "x",
    source: "model",
    rationale: "r",
  });
  call(app, "suspend", sid("a"));
  assert.equal(lastCommand(app).ok, false);
  assert.equal(call(app, "status")["state"], "active");
  assert.deepEqual(call(app, "status")["suspended"], []);
});

test("suspend accepts a complete interview that holds a user-Parked item; rejects _meta and bad arguments as errors", () => {
  sandbox();
  const app = new App();
  open(app);
  call(app, "note_prompt", { session_id: "a", prompt: "go" });
  call(app, "park", { id: "q1", reason: "later", parked_by: "user" });
  call(app, "check_stop", {
    session_id: "a",
    last_assistant_message: "All done.",
  });
  assert.equal(call(app, "status")["state"], "complete");
  call(app, "suspend", sid("a"));
  assert.equal(lastCommand(app).ok, true);
  assert.equal(call(app, "status")["state"], "none");
  const a = new App();
  assert.equal(a.call("suspend", sid("a"), true)?.isError, true);
  assert.equal(a.call("restore", sid("a"), true)?.isError, true);
  assert.equal(
    raw(a, "suspend", {}).text,
    "invalid arguments: missing required parameter session_id",
  );
  assert.equal(
    raw(a, "restore", { session_id: "a", x: 1 }).text,
    "invalid arguments: unknown argument x",
  );
  assert.equal(
    raw(a, "suspend", { session_id: "a", x: 1 }).text,
    "invalid arguments: unknown argument x",
  );
});

test("session change: unresolved (even user-Parked only) suspends by session_change; all Resolved ends", () => {
  const dir = sandbox();
  const app = new App();
  const id = open(app);
  call(app, "note_prompt", { session_id: "a", prompt: "go" });
  call(app, "park", { id: "q1", reason: "later", parked_by: "user" });
  call(app, "note_prompt", { session_id: "b", prompt: "after clear" });
  assert.equal(call(app, "status")["state"], "none");
  const ev = lines(join(dir, `${id}.jsonl`));
  assert.equal(ev.at(-1)?.["kind"], "suspend");
  assert.equal(ev.at(-1)?.["by"], "session_change");
  assert.equal(
    call(app, "status")["suspended"][0].suspended_by,
    "session_change",
  );

  const app2 = new App();
  const id2 = open(app2);
  call(app2, "resolve", {
    id: "q1",
    answer: "x",
    source: "model",
    rationale: "r",
  });
  call(app2, "note_prompt", { session_id: "b", prompt: "p" });
  assert.equal(call(app2, "status")["state"], "none");
  assert.ok(existsSync(join(dir, "archive", `${id2}.jsonl`)));
  const end = lines(join(dir, "archive", `${id2}.jsonl`)).at(-1);
  assert.equal(end?.["end_kind"], "normal");
});

test("a stale item also suspends on session change (Stale counts as unresolved)", () => {
  sandbox();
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
  call(app, "check_stop", { session_id: "b", last_assistant_message: "x" });
  assert.equal(call(app, "status")["state"], "none");
  assert.equal(call(app, "status")["suspended"].length, 1);
});

test("restore: replays the suspended journal, binds to the call's session, writes restore, resume rules", () => {
  const dir = sandbox();
  const app = new App();
  const id = open(app, ["q1", "q2"]);
  call(app, "check_stop", {
    session_id: "a",
    last_assistant_message: "which?",
  });
  call(app, "suspend", sid("a"));
  const before = lines(join(dir, `${id}.jsonl`));
  call(app, "restore", sid("b"));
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
  const after = lines(join(dir, `${id}.jsonl`));
  const rest = after.at(-1);
  assert.equal(rest?.["kind"], "restore");
  assert.equal(rest?.["session_id"], "b");
  assert.equal(rest?.["from_seq"], before.at(-1)?.["seq"]);
  assert.equal(rest?.["v"], 3);
  // bound to b: a hook call from b is no session change; from c it suspends again
  call(app, "check_stop", { session_id: "b", last_assistant_message: "x" });
  assert.equal(call(app, "status")["state"], "active");
  call(app, "check_stop", { session_id: "c", last_assistant_message: "x" });
  assert.equal(call(app, "status")["state"], "none");
  assert.equal(call(app, "status")["suspended"].length, 1);
});

test("restore refusals go to last_command and change nothing", () => {
  const dir = sandbox();
  const app = new App();
  const refused = (id?: string): string => {
    const r = raw(
      app,
      "restore",
      id === undefined ? sid("a") : { ...sid("a"), id },
    );
    assert.equal(r.isError, false);
    assert.equal(r.text, "{}");
    const c = lastCommand(app);
    assert.equal(c.ok, false);
    assert.equal(c.args, id ?? "");
    return c.errors[0];
  };
  assert.equal(refused(), "no suspended journal");
  assert.equal(refused("nope"), "unknown suspended id: nope");
  const id1 = open(app);
  assert.equal(refused(), "interview active: suspend or end it first");
  call(app, "suspend", sid("a"));
  const id2 = open(app);
  call(app, "suspend", sid("a"));
  assert.match(refused(), /^several suspended journals: /);
  assert.ok(refused().includes(id1) && refused().includes(id2));
  // an unfinished (not suspended) journal is not restorable
  writeFileSync(
    join(dir, "iv-crash.jsonl"),
    `${JSON.stringify({ v: 3, ts: "2026-11-16T09:30:15Z", seq: 1, kind: "start", interview_id: "iv-crash", route: "begin_interview", skill: null, session_id: null, implicit: false, prompt_count: 0 })}\n`,
  );
  assert.equal(refused("iv-crash"), "unknown suspended id: iv-crash");
  assert.equal(call(app, "status")["state"], "none");
  // replay failure: state unchanged, pid file removed, still suspended
  appendFileSync(
    join(dir, `${id1}.jsonl`),
    `${JSON.stringify({ v: 4, seq: 99, kind: "hook" })}\n`,
  );
  assert.match(refused(id1), /^replay failed at line \d+/);
  assert.ok(!existsSync(join(dir, `${id1}.pid`)));
  assert.equal(call(app, "status")["state"], "none");
});

test("restore from pending replaces the pending interview (stood_down, replaced by restore)", () => {
  const dir = sandbox();
  const app = new App();
  const id = open(app);
  call(app, "suspend", sid("a"));
  call(app, "skill_started", {
    tool_schema: 6,
    session_id: "a",
    skill: "grill-me",
  });
  const pend = call(app, "status")["interview_id"];
  assert.equal(call(app, "status")["state"], "pending");
  call(app, "restore", sid("a"));
  assert.equal(lastCommand(app).ok, true);
  assert.equal(call(app, "status")["interview_id"], id);
  const end = lines(join(dir, "archive", `${pend}.jsonl`)).at(-1);
  assert.equal(end?.["end_kind"], "stood_down");
  assert.equal(end?.["reason"], "replaced by restore");
});

test("restore as the first command after a session change works", () => {
  sandbox();
  const app = new App();
  const id = open(app);
  // session b: the session-change check suspends the old interview first
  call(app, "restore", sid("b"));
  assert.equal(lastCommand(app).ok, true);
  assert.equal(call(app, "status")["interview_id"], id);
});

test("a suspended journal is not unfinished: no refusal, not resumable, a new interview starts", () => {
  const dir = sandbox();
  const app = new App();
  const id = open(app);
  call(app, "suspend", sid("a"));
  assert.deepEqual(scanUnfinished(dir, null), []);
  const id2 = call(app, "begin_interview", BEGIN)["interview_id"];
  assert.notEqual(id2, id);
  call(app, "log_item", item("n1"));
  assert.ok(existsSync(join(dir, `${id}.jsonl`)));
  assert.equal(call(app, "status")["suspended"].length, 1);
});

test("resume refuses a suspended id naming restore; discard archives it, never without an id", () => {
  const dir = sandbox();
  const app = new App();
  const id = open(app);
  call(app, "suspend", sid("a"));
  assert.match(
    raw(app, "resume", { id }).text,
    new RegExp(`suspended journal: call restore: ${id}`),
  );
  assert.equal(raw(app, "resume", { id }).isError, true);
  assert.match(raw(app, "resume").text, /no unfinished journal/);
  assert.match(raw(app, "discard").text, /no unfinished journal/);
  assert.deepEqual(call(app, "discard", { id }), {
    interview_id: id,
    archived: true,
  });
  assert.ok(existsSync(join(dir, "archive", `${id}.jsonl`)));
  assert.ok(!existsSync(join(dir, `${id}.jsonl`)));
  assert.deepEqual(call(app, "status")["suspended"], []);
  assert.match(raw(app, "discard", { id }).text, /unknown interview id/);
});

test("classification: suspend-restore-crash is unfinished; suspend-restore-suspend is suspended", () => {
  const ev = (seq: number, kind: string, extra: object = {}) =>
    JSON.stringify({
      v: 3,
      ts: `2026-12-0${seq}T00:00:00.000Z`,
      seq,
      kind,
      ...extra,
    });
  const a =
    [ev(1, "start"), ev(2, "suspend", { by: "user" })].join("\n") + "\n";
  assert.equal(scanText(a).suspended, true);
  const b = `${a}${ev(3, "restore", { session_id: "s", from_seq: 2 })}\n`;
  assert.equal(scanText(b).suspended, false);
  assert.equal(scanText(b).ended, false);
  const c = `${b}${ev(4, "suspend", { by: "session_change" })}\n`;
  const sc = scanText(c);
  assert.equal(sc.suspended, true);
  assert.equal(sc.suspendedBy, "session_change");
  assert.equal(sc.suspendedAt, "2026-12-04T00:00:00.000Z");
  assert.equal(sc.lastEvent, 4);
  // item events after a suspend do not change the lifecycle classification
  assert.equal(scanText(`${a}${ev(3, "item")}\n`).suspended, true);
  // an unreadable suspend line counts as a suspend by the user
  const torn = `${ev(1, "start")}\n{"v":3,"ts":"2026-12-02","seq":2,"kind":"suspend","by":"sess`;
  const t = scanText(torn);
  assert.equal(t.suspended, true);
  assert.equal(t.suspendedBy, "user");
  assert.equal(t.suspendedAt, null);
});

test("scanUnfinished and scanSuspended on disk: suspend-restore-crash is unfinished", () => {
  const dir = sandbox();
  mkdirSync(dir, { recursive: true });
  const ev = (seq: number, kind: string, extra: object = {}) =>
    JSON.stringify({
      v: 3,
      ts: "2026-12-01T00:00:00.000Z",
      seq,
      kind,
      ...extra,
    });
  writeFileSync(
    join(dir, "iv-s.jsonl"),
    `${ev(1, "start")}\n${ev(2, "suspend", { by: "user" })}\n`,
  );
  writeFileSync(
    join(dir, "iv-c.jsonl"),
    `${ev(1, "start")}\n${ev(2, "suspend", { by: "user" })}\n${ev(3, "restore", { session_id: "s", from_seq: 2 })}\n`,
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

test("replay accepts v 1-3, the kinds suspend and restore, and rejects v above 3", () => {
  const line = (
    seq: number,
    kind: string,
    v: number | undefined,
    extra: object = {},
  ) => JSON.stringify({ v, ts: "2026-12-01T00:00:00Z", seq, kind, ...extra });
  const start = line(1, "start", 2, {
    interview_id: "iv",
    route: "begin_interview",
    skill: "x",
    session_id: "s",
    implicit: false,
    prompt_count: 0,
  });
  const r = replay(
    [
      start,
      line(2, "item", 3, {
        id: "q1",
        item_kind: "question",
        text: "t",
        parent: null,
        depends_on: [],
      }),
      line(3, "suspend", 3, { by: "user" }),
      line(4, "restore", 3, { session_id: "s", from_seq: 3 }),
    ].join("\n") + "\n",
  );
  if (!r.ok) assert.fail(`replay failed: ${JSON.stringify(r)}`);
  assert.equal(r.state.lastSeq, 4);
  assert.equal(r.state.register.counts().open, 1);
  assert.deepEqual(replay(`${start}\n${line(2, "hook", 4)}\n`), {
    ok: false,
    line: 2,
    why: "unsupported v",
  });
});

test("prune: user suspend never expires, session_change after 30 days by its event ts, unreadable kept, crash-unfinished by mtime", () => {
  const dir = sandbox();
  mkdirSync(dir, { recursive: true });
  const DAY = 24 * 3600 * 1000;
  const now = Date.now();
  const mk = (
    name: string,
    by: string | null,
    ageDays: number,
    torn = false,
    mtimeDays: number | null = null,
  ) => {
    const ts = new Date(now - ageDays * DAY).toISOString();
    const text = torn
      ? `{"v":3,"seq":1,"kind":"start"}\n{"v":3,"ts":"${ts}","seq":2,"kind":"suspend","by":"sess`
      : `${JSON.stringify({ v: 3, ts, seq: 1, kind: "start" })}\n${by === null ? "" : `${JSON.stringify({ v: 3, ts, seq: 2, kind: "suspend", by })}\n`}`;
    const f = join(dir, `${name}.jsonl`);
    writeFileSync(f, text);
    // suspended journals are old by mtime by default: expiry must not use it for them;
    // an unfinished (not suspended) journal takes its mtime from its age
    const days = mtimeDays ?? (by === null && !torn ? ageDays : 400);
    const t = (now - days * DAY) / 1000;
    utimesSync(f, t, t);
    return f;
  };
  const user = mk("iv-user", "user", 100);
  const scOld = mk("iv-sc-old", "session_change", 31);
  const scNew = mk("iv-sc-new", "session_change", 29);
  const torn = mk("iv-torn", null, 100, true);
  const crash = mk("iv-crash", null, 31);
  const recent = mk("iv-recent", null, 5);
  prune(dir, now);
  assert.ok(existsSync(recent));
  assert.ok(existsSync(user));
  assert.ok(existsSync(scNew));
  assert.ok(existsSync(torn));
  assert.ok(!existsSync(scOld));
  assert.ok(!existsSync(crash));
  assert.deepEqual(readdirSync(dir).sort(), [
    "iv-recent.jsonl",
    "iv-sc-new.jsonl",
    "iv-torn.jsonl",
    "iv-user.jsonl",
  ]);
});

test("status.last_command is null until a typed command runs and is not journalled", () => {
  const dir = sandbox();
  const app = new App();
  assert.equal(call(app, "status")["last_command"], null);
  const id = open(app);
  call(app, "suspend", sid("a"));
  call(app, "suspend", sid("a"));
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
  assert.equal(call(new App(), "status")["last_command"], null);
});

test("restore treats an empty or blank id as absent (what a bare hook command sends); other tools stay strict", () => {
  sandbox();
  const app = new App();
  const id1 = open(app);
  call(app, "suspend", sid("a"));
  call(app, "restore", { ...sid("a"), id: "" });
  assert.equal(lastCommand(app).ok, true);
  assert.equal(call(app, "status")["interview_id"], id1);
  call(app, "suspend", sid("a"));
  const id2 = open(app);
  call(app, "suspend", sid("a"));
  for (const blank of ["", "  "]) {
    const r = raw(app, "restore", { ...sid("a"), id: blank });
    assert.equal(r.isError, false);
    assert.equal(r.text, "{}");
    const c = lastCommand(app);
    assert.equal(c.ok, false);
    assert.match(c.errors[0], /^several suspended journals: /);
    assert.ok(c.errors[0].includes(id1) && c.errors[0].includes(id2));
  }
  // a malformed non-blank id is a refusal in last_command, not an error; model-facing tools stay strict
  const bad = raw(app, "restore", { ...sid("a"), id: "bad id!" });
  assert.equal(bad.isError, false);
  assert.equal(bad.text, "{}");
  assert.match(lastCommand(app).errors[0], /id must match/);
  assert.equal(lastCommand(app).ok, false);
  assert.equal(raw(app, "discard", { id: "" }).isError, true);
});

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

test("restore claims against a live pid file that appeared after the scan: journal already claimed, file kept", () => {
  const dir = sandbox();
  const app = new App();
  const id = open(app);
  call(app, "suspend", sid("a"));
  const child = liveChild();
  const other = new App() as any;
  let pid: string;
  try {
    pid = livePid(dir, id, child);
    const before = readFileSync(pid, "utf8");
    assert.throws(
      () => other.claimAndReplay(id, true),
      /journal already claimed/,
    );
    assert.equal(readFileSync(pid, "utf8"), before);
  } finally {
    child.kill("SIGKILL");
  }
  // a dead owner's stale file is still taken over
  writeFileSync(pid, encode({ pid: deadPid(), start: 1, interview_id: id }));
  call(other as App, "restore", { session_id: "b", id });
  assert.equal(lastCommand(other as App).ok, true);
});

test("restore without an id: a journal live-owned by another server is not a choice", () => {
  const dir = sandbox();
  const app = new App();
  const id1 = open(app);
  call(app, "suspend", sid("a"));
  const id2 = open(app, ["q2"]);
  call(app, "suspend", sid("a"));
  const child = liveChild();
  try {
    livePid(dir, id1, child);
    call(app, "restore", sid("a"));
    assert.equal(lastCommand(app).ok, true);
    assert.equal(call(app, "status")["interview_id"], id2);
    call(app, "suspend", sid("a"));
    // only the live-owned one remains restorable-looking: refused as live-owned
    rmSync(join(dir, `${id2}.jsonl`));
    call(app, "restore", sid("a"));
    assert.deepEqual(lastCommand(app).errors, [
      `journal is live-owned: ${id1}`,
    ]);
  } finally {
    child.kill("SIGKILL");
  }
});

test("a malformed restore id still runs the session-change check and is recorded as a refusal", () => {
  const dir = sandbox();
  const app = new App();
  const id = open(app);
  const r = raw(app, "restore", { session_id: "b", id: "bad id!" });
  assert.equal(r.isError, false);
  assert.equal(r.text, "{}");
  const st = call(app, "status");
  assert.equal(st["state"], "none");
  assert.equal(st["suspended"][0]["interview_id"], id);
  assert.equal(st["last_command"].name, "restore");
  assert.equal(st["last_command"].ok, false);
  assert.match(st["last_command"].errors[0], /id must match/);
  assert.equal(app.lastSeen, "b");
  assert.ok(existsSync(join(dir, `${id}.jsonl`)));
});

test("a journal write failure while suspending is a refusal and the interview stays live", () => {
  const dir = sandbox();
  const app = new App();
  const id = open(app);
  const file = join(dir, `${id}.jsonl`);
  const saved = readFileSync(file, "utf8");
  rmSync(file);
  mkdirSync(file); // appending to a directory fails
  assert.deepEqual(call(app, "suspend", sid("a")), {});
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
  call(app, "suspend", sid("a"));
  assert.equal(lastCommand(app).ok, true);
  const ev = lines(file);
  assert.equal(ev.filter((e) => e["kind"] === "suspend").length, 1);
  ev.forEach((e, i) => {
    assert.equal(e["seq"], i + 1);
  });
  assert.ok(!existsSync(join(dir, `${id}.pid`)));
});

test("prune: a session_change suspend exactly 30 days old is kept and one millisecond older is removed; user never", () => {
  const dir = sandbox();
  mkdirSync(dir, { recursive: true });
  const DAY = 24 * 3600 * 1000;
  const at = Date.parse("2026-11-01T00:00:00.000Z");
  const mk = (name: string, by: string) => {
    const ts = new Date(at).toISOString();
    const f = join(dir, `${name}.jsonl`);
    writeFileSync(
      f,
      `${JSON.stringify({ v: 3, ts, seq: 1, kind: "start" })}\n${JSON.stringify({ v: 3, ts, seq: 2, kind: "suspend", by })}\n`,
    );
    return f;
  };
  const sc = mk("iv-sc", "session_change");
  const user = mk("iv-user", "user");
  prune(dir, at + 30 * DAY);
  assert.ok(existsSync(sc));
  prune(dir, at + 30 * DAY + 1);
  assert.ok(!existsSync(sc));
  prune(dir, at + 3650 * DAY);
  assert.ok(existsSync(user));
});
