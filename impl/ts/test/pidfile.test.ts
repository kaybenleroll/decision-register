import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { test } from "node:test";

import {
  ClaimError,
  ClaimFsError,
  claim,
  createPid,
  encode,
  newClaims,
  ownerAlive,
  ownRecord,
  parsePid,
  pidPath,
  startTime,
} from "../src/pidfile.ts";
import { keepEnv, tempDir } from "./support.ts";

/** Field 22 (starttime) of /proc/self/stat, read here independently of startTime(). */
function ownStartTime(): number {
  const stat = readFileSync("/proc/self/stat", "utf8");
  // Fields 3 onwards follow the ")" that closes the command name (field 2).
  return Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[22 - 3]);
}

/** The pid of a child this test started, which has exited and been reaped (spawnSync waits for it). */
function deadPid(): number {
  const r = spawnSync(process.execPath, ["-e", ""], { stdio: "ignore" });
  assert.equal(r.status, 0);
  assert.ok(r.pid !== undefined && r.pid > 0);
  return r.pid;
}

/** A pid-file line naming a dead child: content that claim() may take over. */
const staleRecord = (): string =>
  encode({ pid: deadPid(), start: null, interview_id: "a" });

test("start time of this process is an integer", () => {
  const own = startTime(process.pid);
  assert.ok(Number.isInteger(own), String(own));
  assert.equal(own, ownStartTime());
  assert.equal(startTime(deadPid()), null);
});

const parseJunkCases: ReadonlyArray<{
  name: string;
  content: string | null;
}> = [
  { name: "null content", content: null },
  { name: "an empty string", content: "" },
  { name: "text that is not JSON", content: "not json" },
  { name: "a string pid", content: '{"pid":"x","start":null}' },
];
for (const c of parseJunkCases) {
  test(`parsePid rejects ${c.name}`, () => {
    assert.equal(parsePid(c.content), null);
  });
}

test("parsePid accepts a record", () => {
  assert.deepEqual(parsePid('{"pid":5,"start":null,"interview_id":"a"}'), {
    pid: 5,
    start: null,
    interview_id: "a",
  });
});

const ownerAliveCases: ReadonlyArray<{
  name: string;
  content: () => string | null;
  held: boolean;
  alive: boolean;
}> = [
  {
    name: "own record is alive when this process holds the claim",
    content: () => encode(ownRecord("a")),
    held: true,
    alive: true,
  },
  {
    name: "own record is dead when this process does not hold the claim",
    content: () => encode(ownRecord("a")),
    held: false,
    alive: false,
  },
  {
    name: "missing content is dead",
    content: () => null,
    held: false,
    alive: false,
  },
  {
    name: "unparseable content is dead",
    content: () => "garbage",
    held: false,
    alive: false,
  },
  {
    name: "a dead pid is dead",
    content: staleRecord,
    held: false,
    alive: false,
  },
];
for (const c of ownerAliveCases) {
  test(`ownerAlive: ${c.name}`, () => {
    assert.equal(ownerAlive(c.content(), c.held), c.alive);
  });
}

/** Runs `body` with the record of a live child process (started and killed here). */
function withLiveChild(
  body: (live: {
    pid: number;
    start: number | null;
    interview_id: string;
  }) => void,
): void {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdio: "ignore",
  });
  try {
    const pid = child.pid;
    assert.ok(pid !== undefined);
    body({ pid, start: startTime(pid), interview_id: "a" });
  } finally {
    child.kill("SIGKILL");
  }
}

type LiveRecord = { pid: number; start: number | null; interview_id: string };
const liveChildCases: ReadonlyArray<{
  name: string;
  record: (live: LiveRecord) => LiveRecord;
  alive: boolean;
  startRecorded?: true;
}> = [
  {
    name: "a live other process with its recorded start is alive",
    record: (live) => live,
    alive: true,
    startRecorded: true,
  },
  {
    name: "a live pid with a different start time is dead",
    record: (live) => ({ ...live, start: 1 }),
    alive: false,
  },
  {
    name: "a live pid recorded without a start time is alive",
    record: (live) => ({ ...live, start: null }),
    alive: true,
  },
];
for (const c of liveChildCases) {
  test(`ownerAlive: ${c.name}`, () => {
    withLiveChild((live) => {
      if (c.startRecorded) assert.notEqual(live.start, null);
      assert.equal(ownerAlive(encode(c.record(live)), false), c.alive);
    });
  });
}

test("createPid is exclusive and mode 0600", (t) => {
  const dir = tempDir(t, "pidtest-");
  const p = pidPath(dir, "a");
  createPid(p, ownRecord("a"));
  assert.equal(statSync(p).mode & 0o777, 0o600);
  assert.throws(() => createPid(p, ownRecord("a")), { code: "EEXIST" });
  assert.match(
    readFileSync(p, "utf8"),
    /^\{"pid":\d+,"start":\d+,"interview_id":"a"\}\n$/,
  );
});

test("claim replaces a stale file and removes the aside", (t) => {
  const dir = tempDir(t, "pidtest-");
  const p = pidPath(dir, "a");
  const stale = staleRecord();
  writeFileSync(p, stale);
  claim(dir, "a", stale);
  assert.equal(parsePid(readFileSync(p, "utf8"))?.pid, process.pid);
  assert.deepEqual(readdirSync(dir), ["a.pid"]);
});

test("claim with no file creates exclusively", (t) => {
  const dir = tempDir(t, "pidtest-");
  claim(dir, "a", null);
  assert.deepEqual(parsePid(readFileSync(pidPath(dir, "a"), "utf8")), {
    pid: process.pid,
    start: ownStartTime(),
    interview_id: "a",
  });
  assert.deepEqual(readdirSync(dir), ["a.pid"]);
});

test("claim fails when the file changed between read and rename (another claimer's live file)", (t) => {
  const dir = tempDir(t, "pidtest-");
  const p = pidPath(dir, "a");
  writeFileSync(p, '{"pid":7,"start":null,"interview_id":"a"}\n');
  assert.throws(() => claim(dir, "a", "stale content"), ClaimError);
  // Put back because no new file existed.
  assert.equal(
    readFileSync(p, "utf8"),
    '{"pid":7,"start":null,"interview_id":"a"}\n',
  );
});

test("claim loses the race to a third process in the window after the rename", (t) => {
  const dir = tempDir(t, "pidtest-");
  const p = pidPath(dir, "a");
  const stale = staleRecord();
  writeFileSync(p, stale);
  const other = '{"pid":9,"start":null,"interview_id":"a"}\n';
  assert.throws(
    () => claim(dir, "a", stale, () => writeFileSync(p, other)),
    ClaimError,
  );
  assert.equal(readFileSync(p, "utf8"), other);
});

const notRoot = process.getuid?.() !== 0;

test("claim: an unwritable directory is a file-system error, not 'already claimed'", {
  skip: !notRoot,
}, (t) => {
  const dir = tempDir(t, "pidtest-");
  chmodSync(dir, 0o500);
  try {
    assert.throws(
      () => claim(dir, "a", null),
      (e: unknown) =>
        e instanceof ClaimFsError &&
        !(e instanceof ClaimError) &&
        e.code === "EACCES" &&
        !/already claimed/.test(e.message) &&
        !e.message.includes(dir),
    );
  } finally {
    chmodSync(dir, 0o700);
  }
});

test("claim: a failed aside rename is a file-system error", (t) => {
  const dir = tempDir(t, "pidtest-");
  const p = pidPath(dir, "a");
  const stale = staleRecord();
  writeFileSync(p, stale);
  const denied = (): never => {
    throw Object.assign(new Error(`EPERM: ${dir}`), {
      code: "EPERM",
      syscall: "rename",
    });
  };
  assert.throws(
    () => claim(dir, "a", stale, undefined, denied),
    (e: unknown) => e instanceof ClaimFsError && e.code === "EPERM",
  );
  assert.equal(readFileSync(p, "utf8"), stale);
});

test("claim: a create failure after the aside does not restore it and leaves no partial pid file", {
  skip: !notRoot,
}, (t) => {
  const dir = tempDir(t, "pidtest-");
  const p = pidPath(dir, "a");
  const stale = staleRecord();
  writeFileSync(p, stale);
  assert.throws(
    () => claim(dir, "a", stale, () => chmodSync(dir, 0o500)),
    ClaimFsError,
  );
  chmodSync(dir, 0o700);
  assert.equal(existsSync(p), false);
  assert.equal(readdirSync(dir).filter((n) => n.includes(".stale-")).length, 1);
});

test("claim: a restore failure on the verify path stays a ClaimError with the contract prefix", (t) => {
  const dir = tempDir(t, "pidtest-");
  const p = pidPath(dir, "a");
  const stale = staleRecord();
  writeFileSync(p, stale);
  let calls = 0;
  const failSecond = (from: string, to: string): void => {
    calls += 1;
    if (calls === 2) {
      throw Object.assign(new Error(`EACCES: ${to}`), {
        code: "EACCES",
        syscall: "rename",
      });
    }
    renameSync(from, to);
  };
  // The stale file is replaced between the rename and the verify: another claimer won.
  assert.throws(
    () => claim(dir, "a", "other content", undefined, failSecond),
    (e: unknown) =>
      e instanceof ClaimError &&
      !(e instanceof ClaimFsError) &&
      e.message.startsWith("journal already claimed") &&
      e.message.includes("pid file left aside: EACCES (rename)") &&
      !e.message.includes(dir),
  );
  assert.equal(calls, 2);
});

test("claim: a restore failure is logged when REGISTER_LOG is set", (t) => {
  // REGISTER_LOG comes back as it was when the test ends
  keepEnv(t);
  const dir = tempDir(t, "pidtest-");
  writeFileSync(pidPath(dir, "a"), "x");
  let err = "";
  const real = process.stderr.write;
  process.stderr.write = ((s: string | Uint8Array): boolean => {
    err += String(s);
    return true;
  }) as typeof process.stderr.write;
  process.env["REGISTER_LOG"] = "1";
  let n = 0;
  try {
    assert.throws(
      () =>
        claim(dir, "a", "y", undefined, (from, to) => {
          if (++n === 2) throw new Error(`raw ${to}`);
          renameSync(from, to);
        }),
      ClaimError,
    );
  } finally {
    delete process.env["REGISTER_LOG"];
    process.stderr.write = real;
  }
  assert.match(err, /restoring the pid file failed: raw /);
});

test("createPid removes the file it created when the write fails", (t) => {
  const dir = tempDir(t, "pidtest-");
  const p = pidPath(dir, "a");
  const rec = { ...ownRecord("a"), pid: 1n as unknown as number };
  assert.throws(() => createPid(p, rec)); // BigInt cannot be serialised
  assert.equal(existsSync(p), false);
});

for (const [name, content] of [
  ["JSON null", "null"],
  ["a JSON array", "[]"],
  ["pid 0", '{"pid":0,"start":null,"interview_id":"a"}'],
  ["a negative pid", '{"pid":-3,"start":null,"interview_id":"a"}'],
  ["a fractional pid", '{"pid":1.5,"start":null,"interview_id":"a"}'],
  ["a fractional start", '{"pid":5,"start":2.5,"interview_id":"a"}'],
] as const) {
  test(`parsePid returns null for ${name}`, () => {
    assert.equal(parsePid(content), null);
  });
}

test("claim with expected null while a file exists throws and leaves the file", (t) => {
  const dir = tempDir(t, "pidtest-");
  const p = pidPath(dir, "a");
  const stale = staleRecord();
  writeFileSync(p, stale);
  assert.throws(
    () => claim(dir, "a", null),
    (e: unknown) =>
      e instanceof ClaimError && e.message === "journal already claimed",
  );
  assert.equal(readFileSync(p, "utf8"), stale);
  assert.deepEqual(readdirSync(dir), ["a.pid"]);
});

test("claim with expected content when the file has gone creates it for this process", (t) => {
  const dir = tempDir(t, "pidtest-");
  claim(dir, "a", staleRecord());
  assert.deepEqual(parsePid(readFileSync(pidPath(dir, "a"), "utf8")), {
    pid: process.pid,
    start: startTime(process.pid),
    interview_id: "a",
  });
  assert.deepEqual(readdirSync(dir), ["a.pid"]);
});

test("clearClaims forgets every claim this process holds", () => {
  const claims = newClaims();
  claims.note("iv-c1");
  claims.note("iv-c2");
  assert.equal(claims.holds("iv-c1"), true);
  claims.clear();
  assert.equal(claims.holds("iv-c1"), false);
  assert.equal(claims.holds("iv-c2"), false);
});
