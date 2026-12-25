import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";

import { projectDir, projectKey } from "../src/journal.ts";
import { App } from "../src/tools.ts";

delete process.env["CLAUDE_CODE_SESSION_ID"];

const base = join(process.cwd(), ".scratch");
mkdirSync(base, { recursive: true });
const data = mkdtempSync(join(base, "eof-data-"));
const proj = mkdtempSync(join(base, "eof-proj-"));
process.env["CLAUDE_PLUGIN_DATA"] = data;
process.env["CLAUDE_PROJECT_DIR"] = proj;

function call(app: App, name: string, args: unknown, model = true) {
  const r = app.call(name, args, model);
  assert.ok(r !== null && !r.isError, r === null ? "unknown tool" : r.text);
  return JSON.parse(r.text) as Record<string, any>;
}

const BEGIN = { tool_schema: 6, skill: "grill-me", mode: "register" };
const dir = join(data, projectKey());
const logOf = (id: string): string =>
  readFileSync(join(proj, "decision-logs", `decision-${id}.md`), "utf8");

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
  const app = new App();
  const before = [tree(data), tree(proj)];
  app.onEof();
  assert.deepEqual([tree(data), tree(proj)], before);
  assert.equal(call(app, "status", {})["state"], "none");
});

test("EOF on an active interview keeps the journal unfinished and flags the log", () => {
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
  const app = new App();
  call(
    app,
    "skill_started",
    { tool_schema: 6, session_id: "s-eof", skill: "grill-me" },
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

test("EOF on a complete interview with a user-parked item suspends it", () => {
  rmSync(dir, { recursive: true, force: true });
  const app = new App();
  call(
    app,
    "note_prompt",
    { session_id: "s-eof-p", prompt: "my answer" },
    false,
  );
  const id = call(app, "begin_interview", BEGIN)["interview_id"];
  call(app, "log_item", { id: "q1", kind: "question", text: "parked" });
  call(app, "park", { id: "q1", reason: "later", parked_by: "user" });
  call(
    app,
    "check_stop",
    { session_id: "s-eof-p", last_assistant_message: "all done" },
    false,
  );
  assert.equal(call(app, "status", {})["state"], "complete");
  app.onEof();
  assert.ok(existsSync(join(dir, `${id}.jsonl`)));
  assert.ok(!existsSync(join(dir, `${id}.pid`)));
  assert.ok(!existsSync(join(dir, "archive", `${id}.jsonl`)));
  assert.match(logOf(id), /^state: suspended$/m);
  const lines = readFileSync(join(dir, `${id}.jsonl`), "utf8")
    .trim()
    .split("\n");
  assert.match(
    lines[lines.length - 1] as string,
    /"kind":"suspend".*"by":"session_change"/,
  );
  const next = new App();
  const st = call(next, "status", {});
  assert.deepEqual(st["resumable"], []);
  assert.equal(st["suspended"].length, 1);
  assert.equal(st["suspended"][0]["interview_id"], id);
  call(next, "restore", { session_id: "s-eof-q" }, false);
  assert.equal(call(next, "status", {})["interview_id"], id);
});

test("EOF on a complete interview with every item Resolved ends it after completion", () => {
  rmSync(dir, { recursive: true, force: true });
  const app = new App();
  call(
    app,
    "note_prompt",
    { session_id: "s-eof-r", prompt: "my answer" },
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
    { session_id: "s-eof-r", last_assistant_message: "all done" },
    false,
  );
  assert.equal(call(app, "status", {})["state"], "complete");
  app.onEof();
  assert.ok(existsSync(join(dir, "archive", `${id}.jsonl`)));
  assert.match(logOf(id), /^end_kind: ended_after_completion$/m);
});

/**
 * Fresh data and project directories under the OS temp directory for one test (the tests
 * above share the module's); the environment comes back and the folders go after it.
 * Returns the project folder of journals and pid files, and the project directory.
 */
function isolate(t: TestContext): { dir: string; proj: string } {
  const keys = ["CLAUDE_PLUGIN_DATA", "CLAUDE_PROJECT_DIR"] as const;
  const before = keys.map((k) => process.env[k]);
  const made = keys.map((k) => {
    const d = mkdtempSync(join(tmpdir(), "eof-iso-"));
    process.env[k] = d;
    return d;
  });
  t.after(() => {
    keys.forEach((k, i) => {
      const v = before[i];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    });
    for (const d of made) rmSync(d, { recursive: true, force: true });
  });
  return { dir: projectDir(), proj: made[1] as string };
}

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

test("a second onEof() after a pending interview was stood down changes no file", (t) => {
  const { proj } = isolate(t);
  const data = process.env["CLAUDE_PLUGIN_DATA"] as string;
  const app = new App();
  call(
    app,
    "skill_started",
    { tool_schema: 6, session_id: "s-eof-2", skill: "grill-me" },
    false,
  );
  app.onEof();
  assert.equal(call(app, "status", {})["state"], "none");
  const before = [filesUnder(data), filesUnder(proj)];
  app.onEof();
  assert.deepEqual([filesUnder(data), filesUnder(proj)], before);
});

test("onEof() on a resumed interview keeps its journal unfinished", (t) => {
  const { dir, proj } = isolate(t);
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

test("onEof() on a restored interview keeps its journal unfinished", (t) => {
  const { dir } = isolate(t);
  const first = new App();
  call(first, "note_prompt", { session_id: "s-eof-s", prompt: "p" }, false);
  const id = call(first, "begin_interview", BEGIN)["interview_id"];
  call(first, "log_item", { id: "q1", kind: "question", text: "open" });
  call(first, "suspend", { session_id: "s-eof-s" }, false);
  assert.equal(call(first, "status", {})["state"], "none");
  const app = new App();
  call(app, "restore", { session_id: "s-eof-t" }, false);
  assert.equal(call(app, "status", {})["interview_id"], id);
  app.onEof();
  assert.ok(existsSync(join(dir, `${id}.jsonl`)));
  assert.ok(!existsSync(join(dir, `${id}.pid`)));
  assert.ok(!existsSync(join(dir, "archive", `${id}.jsonl`)));
  assert.equal(kindsIn(join(dir, `${id}.jsonl`)).at(-1), "restore");
});

test("a journal write failure while EOF suspends a complete interview leaves it complete, with its pid file and no suspend event", (t) => {
  const { dir } = isolate(t);
  const app = new App();
  call(
    app,
    "note_prompt",
    { session_id: "s-eof-w", prompt: "my answer" },
    false,
  );
  const id = call(app, "begin_interview", BEGIN)["interview_id"];
  call(app, "log_item", { id: "q1", kind: "question", text: "parked" });
  call(app, "park", { id: "q1", reason: "later", parked_by: "user" });
  call(
    app,
    "check_stop",
    { session_id: "s-eof-w", last_assistant_message: "all done" },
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
