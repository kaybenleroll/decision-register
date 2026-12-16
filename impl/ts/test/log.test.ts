import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { describeError, log } from "../src/log.ts";
import { safePrune } from "../src/store.ts";
import { App } from "../src/tools.ts";

process.env["CLAUDE_PLUGIN_DATA"] = mkdtempSync(join(tmpdir(), "log-data-"));
process.env["CLAUDE_PROJECT_DIR"] = mkdtempSync(join(tmpdir(), "log-proj-"));
delete process.env["CLAUDE_CODE_SESSION_ID"];

/** Runs `fn` with stdout and stderr captured; restores the real writers afterwards. */
function capture(fn: () => void): { out: string; err: string } {
  let out = "";
  let err = "";
  const realOut = process.stdout.write;
  const realErr = process.stderr.write;
  process.stdout.write = ((s: string | Uint8Array): boolean => {
    out += String(s);
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((s: string | Uint8Array): boolean => {
    err += String(s);
    return true;
  }) as typeof process.stderr.write;
  try {
    fn();
  } finally {
    process.stdout.write = realOut;
    process.stderr.write = realErr;
  }
  return { out, err };
}

function withLog<T>(value: string | undefined, fn: () => T): T {
  const before = process.env["REGISTER_LOG"];
  if (value === undefined) delete process.env["REGISTER_LOG"];
  else process.env["REGISTER_LOG"] = value;
  try {
    return fn();
  } finally {
    if (before === undefined) delete process.env["REGISTER_LOG"];
    else process.env["REGISTER_LOG"] = before;
  }
}

test("describeError gives the errno code and syscall, never the path", () => {
  const e = Object.assign(
    new Error("EACCES: permission denied, open '/secret/x'"),
    {
      code: "EACCES",
      syscall: "open",
      path: "/secret/x",
    },
  );
  assert.equal(describeError(e), "EACCES (open)");
  assert.equal(
    describeError(Object.assign(new Error("/p"), { code: "ENOENT" })),
    "ENOENT",
  );
  const generic = describeError(new Error("failed at /home/user/file"));
  assert.ok(!generic.includes("/"));
  assert.equal(describeError("a string /with/path"), generic);
  assert.equal(describeError(null), generic);
});

test("log writes one stderr line only when REGISTER_LOG is non-empty", () => {
  const on = withLog("1", () =>
    capture(() => log("something failed", new Error("raw /path"))),
  );
  assert.equal(on.out, "");
  assert.equal(on.err, "register: something failed: raw /path\n");
  for (const v of [undefined, ""]) {
    const off = withLog(v, () =>
      capture(() => log("something failed", new Error("x"))),
    );
    assert.deepEqual(off, { out: "", err: "" });
  }
});

function activeApp(): App {
  const app = new App();
  const r = app.call(
    "begin_interview",
    { tool_schema: 6, skill: "grill-me", mode: "register" },
    true,
  );
  assert.ok(r !== null && !r.isError);
  return app;
}

const stopArgs = { session_id: "s", last_assistant_message: "all done" };

test("a forced classifier exception logs to stderr, nothing to stdout, and fails open", () => {
  const app = activeApp();
  app.classifier = () => {
    throw new Error("boom /private/path");
  };
  const on = withLog("1", () =>
    capture(() => {
      const r = app.call("check_stop", stopArgs, false);
      assert.ok(r !== null && !r.isError);
      assert.equal(r.text, "{}");
    }),
  );
  assert.equal(on.out, "");
  assert.match(on.err, /^register: classifier failed: boom/);
  const off = withLog(undefined, () =>
    capture(() => void app.call("check_stop", stopArgs, false)),
  );
  assert.deepEqual(off, { out: "", err: "" });
});

test("safePrune logs and continues when the run throws, evaluating its arguments inside", () => {
  const r = withLog("1", () =>
    capture(() =>
      safePrune(() => {
        throw new Error("cwd gone");
      }),
    ),
  );
  assert.equal(r.out, "");
  assert.match(r.err, /start-up prune failed: cwd gone/);
  let ran = false;
  safePrune(() => {
    ran = true;
  });
  assert.ok(ran);
});
