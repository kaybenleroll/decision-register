import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { Journal, projectDir } from "../src/journal.ts";
import { holdsClaim, pidPath } from "../src/pidfile.ts";
import { sandboxEach } from "./support.ts";

// Every test gets fresh data and project directories, removed when it ends.
sandboxEach("jr");

test("createPidFile returns created, taken or failed, with no side effects", () => {
  const j = new Journal("iv-j1");
  assert.equal(j.createPidFile(), "created");
  assert.equal(j.hasPid, false);
  assert.equal(holdsClaim("iv-j1"), false);
  j.adoptPidFile();
  assert.equal(j.hasPid, true);
  assert.equal(holdsClaim("iv-j1"), true);
  assert.equal(new Journal("iv-j1").createPidFile(), "taken");
  j.removePidFile();
  assert.equal(existsSync(pidPath(projectDir(), "iv-j1")), false);
});

test("createPidFile reports any other failure as failed", {
  skip: process.getuid?.() === 0,
}, () => {
  const dir = projectDir();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "marker"), "");
  chmodSync(dir, 0o500);
  try {
    const r = new Journal("iv-j2").createPidFile();
    assert.ok(typeof r === "object" && "failed" in r);
  } finally {
    chmodSync(dir, 0o700);
  }
});
