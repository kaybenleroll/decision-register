// The tool and event registries: TOOL_HANDLERS against contract/tools.json, EVENT_HANDLERS
// against the journal event kinds. Pure: no file, directory or environment is touched.

import assert from "node:assert/strict";
import { test } from "node:test";

import contract from "../../../contract/tools.json" with { type: "json" };
import { EVENT_HANDLERS, replay } from "../src/replay.ts";
import { App, HOOK_FACING, IMPLEMENTED, TOOL_HANDLERS } from "../src/tools.ts";

const tools = contract.tools as Record<string, { audience: string }>;
const contractNames = Object.keys(tools).sort();

test("TOOL_HANDLERS has exactly one entry per contract tool, with the contract audience", () => {
  assert.deepEqual(Object.keys(TOOL_HANDLERS).sort(), contractNames);
  for (const [name, h] of Object.entries(TOOL_HANDLERS)) {
    assert.equal(h.audience, tools[name]?.audience, name);
  }
});

test("IMPLEMENTED and HOOK_FACING are derived from TOOL_HANDLERS", () => {
  assert.deepEqual([...IMPLEMENTED].sort(), contractNames);
  assert.deepEqual(
    [...HOOK_FACING].sort(),
    contractNames.filter((n) => tools[n]?.audience === "hook"),
  );
});

test("App.call gives null for a name that is not an own key of TOOL_HANDLERS", () => {
  const app = new App();
  for (const name of ["toString", "constructor", "hasOwnProperty", "nope"]) {
    assert.equal(app.call(name, {}, false), null, name);
    assert.equal(app.call(name, {}, true), null, name);
  }
});

/** A journal of a start event and then one event of `kind`. */
const startThen = (kind: string): string =>
  `${JSON.stringify({ v: 3, seq: 1, kind: "start" })}\n${JSON.stringify({ v: 3, seq: 2, kind })}\n`;

test("EVENT_HANDLERS holds the 17 journal event kinds", () => {
  assert.deepEqual(Object.keys(EVENT_HANDLERS).sort(), [
    "complete",
    "end",
    "engage",
    "hook",
    "item",
    "mismatch",
    "park",
    "pause",
    "prompt",
    "reopen",
    "resolve",
    "restore",
    "resume",
    "start",
    "stop",
    "suspend",
    "unpause",
  ]);
});

test("replay refuses a kind that is not an own key of EVENT_HANDLERS", () => {
  for (const kind of ["toString", "constructor", "hasOwnProperty", "bogus"]) {
    assert.deepEqual(replay(startThen(kind)), {
      ok: false,
      line: 2,
      why: "unknown kind",
    });
  }
});
