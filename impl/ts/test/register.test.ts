import assert from "node:assert/strict";
import { test } from "node:test";

import {
  type Actor,
  type Answer,
  isOneline,
  isValidId,
  makeAnswer,
  type NewItem,
  Register,
  RegisterError,
} from "../src/register.ts";

function ans(): Answer {
  const r = makeAnswer("a", "model", "because");
  assert.ok(r.ok);
  return r.answer;
}

const item = (id: string, deps: string[] = []): NewItem => ({
  id,
  kind: "question",
  text: `text ${id}`,
  parent: null,
  dependsOn: deps,
  answer: null,
});

function reg(specs: [string, string[]][]): Register {
  const r = new Register();
  for (const [id, deps] of specs) r.log(item(id, deps));
  return r;
}

const kindOf = (r: Register, id: string) => r.get(id)?.status.kind;

test("answer rejects blank and multiline", () => {
  const blank = makeAnswer(" \t", "user", "r");
  assert.ok(!blank.ok && blank.param === "answer");
  for (const bad of [
    "",
    "  ",
    "a\nb",
    "a\r\nb",
    "a\n",
    "a\u2028b",
    "a\u0085b",
  ]) {
    const r = makeAnswer("x", "user", bad);
    assert.ok(!r.ok && r.param === "rationale", JSON.stringify(bad));
  }
  assert.ok(makeAnswer("x", "user", "one line; fine.").ok);
});

test("id pattern", () => {
  assert.ok(isValidId("n-resolve.Open_1"));
  for (const bad of ["", "bad id", "q1\n", "a".repeat(65)])
    assert.ok(!isValidId(bad), bad);
});

test("log rejects a duplicate id", () => {
  const r = reg([["q1", []]]);
  assert.throws(() => r.log(item("q1")), /duplicate id: q1/);
});

test("log rejects a subquestion without a parent", () => {
  const r = reg([["q1", []]]);
  assert.throws(
    () => r.log({ ...item("s"), kind: "subquestion" }),
    /subquestion needs a parent/,
  );
});

test("log rejects a dependency on a missing item", () => {
  const r = reg([["q1", []]]);
  assert.throws(() => r.log(item("d", ["nope"])), /missing item: nope/);
});

test("log assigns the next id to an item without one", () => {
  const r = reg([["q1", []]]);
  assert.deepEqual(r.log({ ...item("x"), id: null }), {
    id: "Q1",
    status: "Open",
  });
});

test("log grows the register length by one", () => {
  const r = reg([["q1", []]]);
  r.log({ ...item("x"), id: null });
  assert.equal(r.length, 2);
});

test("log gives an item logged with an answer the status Resolved", () => {
  const r = reg([["q1", []]]);
  assert.deepEqual(r.log({ ...item("y"), answer: ans() }), {
    id: "y",
    status: "Resolved",
  });
});

test("transition table is exhaustive", () => {
  // [status, resolve allowed, park allowed, reopen allowed]
  const cases: [string, boolean, boolean, boolean][] = [
    ["Open", true, true, false],
    ["Stale", true, true, false],
    ["ParkedModel", true, true, false],
    ["ParkedUser", true, false, false],
    ["Resolved", false, false, true],
  ];
  for (const [name, canResolve, canPark, canReopen] of cases) {
    const build = (): Register => {
      const r = reg([
        ["b", []],
        ["x", ["b"]],
      ]);
      if (name === "Stale") {
        r.resolve("b", ans());
        r.resolve("x", ans());
        r.reopen("b");
      } else if (name === "ParkedModel") r.park("x", "model", "r");
      else if (name === "ParkedUser") r.park("x", "user", "r");
      else if (name === "Resolved") r.resolve("x", ans());
      return r;
    };
    const ok = (f: () => unknown): boolean => {
      try {
        f();
        return true;
      } catch (e) {
        assert.ok(e instanceof RegisterError);
        return false;
      }
    };
    assert.equal(
      ok(() => build().resolve("x", ans())),
      canResolve,
      `resolve ${name}`,
    );
    assert.equal(
      ok(() => build().park("x", "model", "r")),
      canPark,
      `park ${name}`,
    );
    assert.equal(
      ok(() => build().reopen("x", 0)),
      canReopen,
      `reopen ${name}`,
    );
  }
});

test("rejection changes nothing and names id and status", () => {
  const r = reg([["q", []]]);
  r.resolve("q", ans());
  assert.throws(() => r.park("q", "model", "r"), {
    message: "cannot park q: item is Resolved",
  });
  assert.equal(kindOf(r, "q"), "Resolved");
  assert.throws(() => r.resolve("zz", ans()), /no such item: zz/);
});

test("reopen marks transitive resolved dependants stale", () => {
  const r = reg([
    ["a", []],
    ["b", ["a"]],
    ["c", ["b"]],
    ["d", ["a"]],
    ["e", ["a"]],
  ]);
  for (const id of ["a", "b", "c", "d"]) r.resolve(id, ans());
  assert.deepEqual(r.reopen("a"), ["b", "c", "d"]);
  assert.equal(kindOf(r, "a"), "Open");
  assert.equal(kindOf(r, "c"), "Stale");
  assert.equal(kindOf(r, "e"), "Open");
  const b = r.get("b")?.status;
  assert.ok(b?.kind === "Stale" && b.answer.text === "a");
  // A Stale item can be resolved again, and takes the new answer.
  const fresh = makeAnswer("b2", "user", "new evidence");
  assert.ok(fresh.ok);
  r.resolve("b", fresh.answer);
  assert.deepEqual(r.get("b")?.status, {
    kind: "Resolved",
    answer: { text: "b2", source: "user", rationale: "new evidence" },
  });
});

test("transitive Stale passes through a Parked intermediate; parents never propagate", () => {
  const r = reg([
    ["a", []],
    ["b", ["a"]],
    ["c", ["b"]],
    ["d", ["c"]],
  ]);
  r.log({ ...item("kid"), kind: "subquestion", parent: "a", answer: ans() });
  r.resolve("a", ans());
  r.park("b", "model", "later");
  r.resolve("c", ans());
  r.resolve("d", ans());
  assert.deepEqual(r.reopen("a"), ["c", "d"]);
  assert.equal(kindOf(r, "b"), "Parked");
  assert.equal(kindOf(r, "kid"), "Resolved");
  r.resolve("c", ans());
  r.resolve("a", ans());
  assert.deepEqual(r.reopen("a"), ["c"]); // d is already Stale, not listed again
  assert.equal(kindOf(r, "d"), "Stale");
});

test("ordering and counts", () => {
  const r = reg([
    ["a", []],
    ["b", ["a"]],
    ["c", []],
    ["d", []],
  ]);
  r.resolve("a", ans());
  r.resolve("b", ans());
  r.reopen("a");
  r.park("c", "user" satisfies Actor, "x");
  r.resolve("d", ans());
  assert.deepEqual(
    r.ordered().map((i) => i.id),
    ["a", "b", "c", "d"],
  );
  assert.deepEqual(r.counts(), { open: 1, resolved: 1, parked: 1, stale: 1 });
});

test("ordered() sorts Open, Stale, Parked, Resolved whatever the creation order", () => {
  // Created Resolved, Parked, Open, Stale: an unsorted list, or a swap of
  // Open/Stale or of Parked/Resolved in the ranking, gives another order.
  const r = reg([
    ["res", []],
    ["park", []],
    ["open", []],
    ["stale", ["open"]],
  ]);
  r.resolve("res", ans());
  r.park("park", "model", "later");
  r.resolve("open", ans());
  r.resolve("stale", ans());
  r.reopen("open");
  assert.deepEqual(
    r.ordered().map((i) => [i.id, i.status.kind]),
    [
      ["open", "Open"],
      ["stale", "Stale"],
      ["park", "Parked"],
      ["res", "Resolved"],
    ],
  );
});

// Boundary matrix (#286, part of #260): park stamp, id length, line separators.
const STAMP_MESSAGE =
  "cannot reopen a: item is Parked by the user and no user prompt has arrived since the park";

for (const [name, prompts, count, accepted] of [
  [
    "boundary: reopen of user-Parked item with prompt count above the stamp is accepted",
    3,
    4,
    true,
  ],
  [
    "boundary: reopen of user-Parked item with prompt count equal to the stamp is refused",
    3,
    3,
    false,
  ],
  [
    "boundary: reopen of user-Parked item with prompt count below the stamp is refused",
    3,
    2,
    false,
  ],
] as const) {
  test(name, () => {
    const r = reg([
      ["a", []],
      ["b", ["a"]],
    ]);
    r.resolve("b", ans());
    r.park("a", "user", "r", prompts);
    if (accepted) {
      assert.deepEqual(r.reopen("a", count), ["b"]);
      assert.equal(kindOf(r, "a"), "Open");
      assert.equal(kindOf(r, "b"), "Stale");
    } else {
      assert.throws(() => r.reopen("a", count), { message: STAMP_MESSAGE });
      assert.equal(kindOf(r, "a"), "Parked");
      assert.equal(kindOf(r, "b"), "Resolved");
    }
  });
}

test("boundary: isValidId accepts exactly 64 characters and refuses 65", () => {
  assert.ok(isValidId("a".repeat(64)));
  assert.ok(!isValidId("a".repeat(65)));
});

for (const [name, sep] of [
  ["vertical tab", "\v"],
  ["form feed", "\f"],
] as const) {
  test(`boundary: isOneline refuses a ${name} separator`, () => {
    assert.ok(!isOneline(`a${sep}b`));
    assert.ok(isOneline("a b"));
  });
}
