import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";

import { projectDir } from "../src/config.ts";
import { App, HOOK_FACING, type JsonObject } from "../src/tools.ts";
import { MemFs } from "./memfs.ts";
import { TOOL_SCHEMA } from "./support.ts";

const ENV = {
  CLAUDE_PLUGIN_DATA: "/mem/data",
  CLAUDE_PROJECT_DIR: "/mem/proj",
};
const FIXED = Date.UTC(2030, 0, 2, 3, 4, 5);

function call(app: App, name: string, args: unknown): JsonObject {
  const r = app.call(name, args, !HOOK_FACING.includes(name));
  assert.ok(r !== null, `unknown tool ${name}`);
  if (r.isError) throw new Error(r.text);
  return JSON.parse(r.text);
}

function begin(fs: MemFs): { app: App; id: string; dir: string } {
  const app = new App({ fs, env: ENV, clock: () => FIXED });
  const id = call(app, "begin_interview", {
    tool_schema: TOOL_SCHEMA,
    skill: "grill-me",
    mode: "register",
  })["interview_id"] as string;
  call(app, "log_item", { kind: "question", text: "open" });
  return { app, id, dir: projectDir(ENV) };
}

test("an App on a MemFs runs begin, log and end without touching the disk", () => {
  const fs = new MemFs();
  const { app, id, dir } = begin(fs);
  assert.match(id, /^iv-20300102T030405Z-[0-9a-f]{8}$/);
  call(app, "end_interview", { abandon: true, reason: "t" });
  const journal = fs.readFileSync(`${dir}/archive/${id}.jsonl`, "utf8");
  assert.match(journal, /"ts":"2030-01-02T03:04:05.000Z"/);
  assert.ok(fs.existsSync("/mem/proj/decision-logs/decision-" + id + ".md"));
  assert.match(
    fs.readFileSync(`/mem/proj/decision-logs/decision-${id}.md`, "utf8"),
    /^end_kind: ended_incomplete_by_model$/m,
  );
  assert.ok(!fs.existsSync(`${dir}/${id}.pid`));
  assert.ok(!existsSync("/mem"));
});

test("an App on a MemFs ended by EOF leaves an interrupted journal in memory", () => {
  const fs = new MemFs();
  const { app, id, dir } = begin(fs);
  app.onEof();
  assert.ok(fs.existsSync(`${dir}/${id}.jsonl`));
  assert.ok(!fs.existsSync(`${dir}/${id}.pid`));
  assert.match(
    fs.readFileSync(`/mem/proj/decision-logs/decision-${id}.md`, "utf8"),
    /^end_kind: interrupted$/m,
  );
  assert.ok(!existsSync("/mem"));
});
