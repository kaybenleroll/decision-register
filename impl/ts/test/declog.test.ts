import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { DecisionLog, type LogSnapshot, render } from "../src/declog.ts";
import { dataRoot, Journal, projectKey, projectPath } from "../src/journal.ts";
import {
  type Actor,
  type Answer,
  type Item,
  makeAnswer,
} from "../src/register.ts";
import { sandboxEach, tempDir } from "./support.ts";

// Every test gets fresh data and project directories under the OS temp directory, and
// process.env back, when it ends.
sandboxEach("declog");

const snap = (over: Partial<LogSnapshot> = {}): LogSnapshot => ({
  interviewId: "iv-1",
  journalPosition: 3,
  state: "active",
  mode: "register",
  endKind: "none",
  implicitStart: false,
  note: null,
  items: [],
  reopens: [],
  hookHealth: { note_prompt: 1 },
  ...over,
});

/** Arrange and act shared by the scratch tests: write one snapshot, with or without `.scratch/`. */
const writeLog = (
  id: string,
  scratchExists: boolean,
): { proj: string; path: string } => {
  const proj = projectPath();
  if (scratchExists) mkdirSync(join(proj, ".scratch"));
  const log = new DecisionLog(id);
  log.write(snap({ interviewId: id }));
  return { proj, path: log.path as string };
};

const writeAbsentScratch = () => writeLog("iv-1", false);

test("log goes to decision-logs/ when .scratch/ is absent", () => {
  const { proj, path } = writeAbsentScratch();
  assert.equal(path, join(proj, "decision-logs", "decision-iv-1.md"));
});

test("decision-logs/ gets an ignore file when .scratch/ is absent", () => {
  const { proj } = writeAbsentScratch();
  assert.equal(
    readFileSync(join(proj, "decision-logs", ".gitignore"), "utf8"),
    "*\n",
  );
});

test("the log file is mode 0600", () => {
  assert.equal(statSync(writeAbsentScratch().path).mode & 0o777, 0o600);
});

test("the log file starts with the snapshot header lines", () => {
  const lines = readFileSync(writeAbsentScratch().path, "utf8").split("\n");
  assert.deepEqual(lines.slice(0, 6), [
    "interview_id: iv-1",
    "journal_position: 3",
    "state: active",
    "mode: register",
    "end_kind: none",
    "implicit_start: false",
  ]);
});

test("a successful log write leaves no temp file", () => {
  assert.equal(existsSync(`${writeAbsentScratch().path}.tmp`), false);
});

test("log goes to .scratch/ when it exists", () => {
  const { proj, path } = writeLog("iv-2", true);
  assert.equal(path, join(proj, ".scratch", "decision-iv-2.md"));
});

test("an unwritable log directory fails open", (t) => {
  const file = join(tempDir(t, "declog-"), "a-file");
  writeFileSync(file, "x");
  process.env["CLAUDE_PROJECT_DIR"] = file;
  const log = new DecisionLog("iv-3");
  log.write(snap());
  assert.equal(log.written, false);
  assert.equal(log.path, join(file, "decision-logs", "decision-iv-3.md"));
  // The project "directory" is a file, so creating decision-logs/ under it fails.
  assert.equal(log.writeError, "ENOTDIR (mkdir)");
  // The same DecisionLog writes once the project directory is usable.
  rmSync(file);
  mkdirSync(file);
  log.write(snap());
  assert.equal(log.written, true);
  assert.equal(log.writeError, null);
  assert.equal(existsSync(log.path as string), true);
});

test("a failed rename leaves no temp file behind", () => {
  const proj = projectPath();
  // The log's own path is a directory, so renaming the temp file onto it fails.
  const target = join(proj, "decision-logs", "decision-iv-5.md");
  mkdirSync(target, { recursive: true });
  const log = new DecisionLog("iv-5");
  log.write(snap({ interviewId: "iv-5" }));
  assert.equal(log.written, false);
  assert.equal(log.path, target);
  assert.equal(log.writeError, "EISDIR (rename)");
  assert.equal(existsSync(`${target}.tmp`), false);
  assert.ok(statSync(target).isDirectory());
});

test("archive moves the journal into archive/", () => {
  const data = dataRoot();
  const j = new Journal("iv-4");
  j.append("start", {});
  j.archive();
  assert.equal(j.writeError, null);
  const dir = join(data, projectKey());
  assert.equal(existsSync(join(dir, "iv-4.jsonl")), false);
  assert.equal(existsSync(join(dir, "archive", "iv-4.jsonl")), true);
});

test("the body lists the reopen history with reasons and stale ids", () => {
  const body = render(
    snap({
      reopens: [
        { id: "q1", reason: "new evidence", stale: ["q2", "q3"] },
        { id: "q4", reason: "typo", stale: [] },
      ],
    }),
  );
  // The whole section, from its heading up to the next heading.
  const section = (text: string): string =>
    text.slice(
      text.indexOf("## Reopen history"),
      text.indexOf("## Hook health"),
    );
  assert.equal(
    section(body),
    "## Reopen history\n\n- q1 reopened: new evidence (stale: q2, q3)\n- q4 reopened: typo\n\n",
  );
  assert.equal(section(render(snap())), "## Reopen history\n\n(none)\n\n");
});

function answer(text: string, source: Actor, rationale: string): Answer {
  const r = makeAnswer(text, source, rationale);
  assert.ok(r.ok);
  return r.answer;
}

test("render() writes each item status with its head, answer, rationale and parked-by lines, and the note", () => {
  const items: Item[] = [
    {
      id: "q1",
      kind: "question",
      text: "open one",
      parent: null,
      dependsOn: [],
      recommendation: null,
      status: { kind: "Open" },
    },
    {
      id: "q2",
      kind: "decision",
      text: "resolved one",
      parent: null,
      dependsOn: [],
      recommendation: null,
      status: { kind: "Resolved", answer: answer("yes", "user", "because") },
    },
    {
      id: "q3",
      kind: "question",
      text: "stale one",
      parent: null,
      dependsOn: ["q1"],
      recommendation: null,
      status: { kind: "Stale", answer: answer("old", "model", "was so") },
    },
    {
      id: "q4",
      kind: "subquestion",
      text: "parked one",
      parent: "q1",
      dependsOn: [],
      recommendation: null,
      status: { kind: "Parked", by: "user", reason: "later", prompts: 2 },
    },
  ];
  const lines = render(snap({ note: "skill did not engage", items })).split(
    "\n",
  );
  const from = lines.indexOf("# Decision log");
  assert.deepEqual(lines.slice(from, lines.indexOf("## Reopen history")), [
    "# Decision log",
    "",
    "Note: skill did not engage",
    "",
    "## Items",
    "",
    "- q1 (question, Open): open one",
    "- q2 (decision, Resolved): resolved one",
    "  - answer (user): yes",
    "  - rationale: because",
    "- q3 (question, Stale): stale one",
    "  - answer (model): old",
    "  - rationale: was so",
    "- q4 (subquestion, Parked): parked one",
    "  - parked by user: later",
    "",
  ]);
});

test("render() with no note and no items writes no Note line and (none)", () => {
  const lines = render(snap()).split("\n");
  const from = lines.indexOf("# Decision log");
  assert.deepEqual(lines.slice(from, lines.indexOf("## Reopen history")), [
    "# Decision log",
    "",
    "## Items",
    "",
    "(none)",
    "",
  ]);
});

test("a second write replaces the log and leaves a single file", () => {
  const proj = projectPath();
  const log = new DecisionLog("iv-5");
  log.write(snap({ interviewId: "iv-5", journalPosition: 1 }));
  log.write(snap({ interviewId: "iv-5", journalPosition: 2 }));
  const dir = join(proj, "decision-logs");
  assert.deepEqual(readdirSync(dir).sort(), [".gitignore", "decision-iv-5.md"]);
  assert.equal(log.path, join(dir, "decision-iv-5.md"));
  const lines = readFileSync(join(dir, "decision-iv-5.md"), "utf8").split("\n");
  assert.equal(lines[1], "journal_position: 2");
});

test("the first chosen directory is kept when the scratch directory appears after the first write", () => {
  const proj = projectPath();
  const log = new DecisionLog("iv-6");
  log.write(snap({ interviewId: "iv-6", journalPosition: 1 }));
  const scratchDir = join(proj, ".scratch"); // scratch-ok
  mkdirSync(scratchDir);
  log.write(snap({ interviewId: "iv-6", journalPosition: 2 }));
  const file = join(proj, "decision-logs", "decision-iv-6.md");
  assert.equal(log.path, file);
  assert.equal(
    readFileSync(file, "utf8").split("\n")[1],
    "journal_position: 2",
  );
  assert.deepEqual(readdirSync(scratchDir), []);
});

test("render() writes the recommendation when logged under the head, only when there is one (REQ-37)", () => {
  const base = {
    kind: "question" as const,
    text: "t",
    parent: null,
    dependsOn: [],
    status: { kind: "Open" as const },
  };
  const items: Item[] = [
    { ...base, id: "q1", recommendation: "take A" },
    { ...base, id: "q2", recommendation: null },
  ];
  assert.ok(
    render(snap({ items })).includes(
      "- q1 (question, Open): t\n  - recommendation when logged: take A\n- q2 (question, Open): t\n\n",
    ),
  );
});
