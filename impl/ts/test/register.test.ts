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

// An answer whose text is derived from `text` (usually the item id), so that
// assertions can tell which item's answer a status holds.
function ans(text: string): Answer {
  const r = makeAnswer(`answer ${text}`, "model", "because");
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

test("answer refuses a blank answer text, naming the answer parameter", () => {
  const blank = makeAnswer(" \t", "user", "r");
  assert.ok(!blank.ok && blank.param === "answer");
});

// Each rationale that is blank or spans more than one line is refused, naming the
// rationale parameter.
const BAD_RATIONALES: ReadonlyArray<{ name: string; rationale: string }> = [
  { name: "empty", rationale: "" },
  { name: "blank", rationale: "  " },
  { name: "with a line feed", rationale: "a\nb" },
  { name: "with a CR LF", rationale: "a\r\nb" },
  { name: "with a trailing line feed", rationale: "a\n" },
  { name: "with a line separator U+2028", rationale: "a\u2028b" },
  { name: "with a next-line U+0085", rationale: "a\u0085b" },
];

for (const c of BAD_RATIONALES) {
  test(`answer refuses a rationale ${c.name}`, () => {
    const r = makeAnswer("x", "user", c.rationale);
    assert.ok(!r.ok && r.param === "rationale", JSON.stringify(c.rationale));
  });
}

test("answer accepts a one-line rationale with punctuation", () => {
  assert.ok(makeAnswer("x", "user", "one line; fine.").ok);
});

test("isValidId accepts letters, digits, hyphen, dot and underscore", () => {
  assert.ok(isValidId("n-resolve.Open_1"));
});

const BAD_IDS: ReadonlyArray<{ name: string; id: string }> = [
  { name: "an empty id", id: "" },
  { name: "an id with a space", id: "bad id" },
  { name: "an id with a line feed", id: "q1\n" },
  { name: "an id of 65 characters", id: "a".repeat(65) },
];

for (const c of BAD_IDS) {
  test(`isValidId refuses ${c.name}`, () => {
    assert.ok(!isValidId(c.id), c.id);
  });
}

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
  assert.deepEqual(r.log({ ...item("y"), answer: ans("y") }), {
    id: "y",
    status: "Resolved",
  });
});

// The transition table: whether resolve, park and reopen are allowed on item x in
// each status. x depends on b, so reopening b makes a Resolved x Stale.
type Status = "Open" | "Stale" | "ParkedModel" | "ParkedUser" | "Resolved";

function inStatus(status: Status): Register {
  const r = reg([
    ["b", []],
    ["x", ["b"]],
  ]);
  if (status === "Stale") {
    r.resolve("b", ans("b"));
    r.resolve("x", ans("x"));
    r.reopen("b");
  } else if (status === "ParkedModel") r.park("x", "model", "r");
  else if (status === "ParkedUser") r.park("x", "user", "r");
  else if (status === "Resolved") r.resolve("x", ans("x"));
  return r;
}

// True when f returns, false when it throws a RegisterError (any other error fails).
function allowed(f: () => unknown): boolean {
  try {
    f();
    return true;
  } catch (e) {
    assert.ok(e instanceof RegisterError);
    return false;
  }
}

const TRANSITIONS: ReadonlyArray<{
  action: "resolve" | "park" | "reopen";
  status: Status;
  allowed: boolean;
}> = [
  { action: "resolve", status: "Open", allowed: true },
  { action: "park", status: "Open", allowed: true },
  { action: "reopen", status: "Open", allowed: false },
  { action: "resolve", status: "Stale", allowed: true },
  { action: "park", status: "Stale", allowed: true },
  { action: "reopen", status: "Stale", allowed: false },
  { action: "resolve", status: "ParkedModel", allowed: true },
  { action: "park", status: "ParkedModel", allowed: true },
  { action: "reopen", status: "ParkedModel", allowed: false },
  { action: "resolve", status: "ParkedUser", allowed: true },
  { action: "park", status: "ParkedUser", allowed: false },
  { action: "reopen", status: "ParkedUser", allowed: false },
  { action: "resolve", status: "Resolved", allowed: false },
  { action: "park", status: "Resolved", allowed: false },
  { action: "reopen", status: "Resolved", allowed: true },
];

const ACT: Record<
  (typeof TRANSITIONS)[number]["action"],
  (r: Register) => unknown
> = {
  resolve: (r) => r.resolve("x", ans("x")),
  park: (r) => r.park("x", "model", "r"),
  reopen: (r) => r.reopen("x", 0),
};

for (const c of TRANSITIONS) {
  test(`transition: ${c.action} of a ${c.status} item is ${c.allowed ? "allowed" : "refused"}`, () => {
    assert.equal(
      allowed(() => ACT[c.action](inStatus(c.status))),
      c.allowed,
      `${c.action} ${c.status}`,
    );
  });
}

test("a refused park leaves the item Resolved and names its id and status", () => {
  const r = reg([["q", []]]);
  r.resolve("q", ans("q"));
  assert.throws(() => r.park("q", "model", "r"), {
    message: "cannot park q: item is Resolved",
  });
  assert.equal(kindOf(r, "q"), "Resolved");
});

test("a resolve of an unknown id is refused naming the id", () => {
  const r = reg([["q", []]]);
  assert.throws(() => r.resolve("zz", ans("zz")), /no such item: zz/);
});

// a <- b <- c, a <- d, a <- e: reopening a reaches b, c, d through the dependency
// edges; e is left Open because it was never resolved.
function resolvedChain(): Register {
  const r = reg([
    ["a", []],
    ["b", ["a"]],
    ["c", ["b"]],
    ["d", ["a"]],
    ["e", ["a"]],
  ]);
  for (const id of ["a", "b", "c", "d"]) r.resolve(id, ans(id));
  return r;
}

test("reopen of a Resolved item returns its transitive Resolved dependants", () => {
  const r = resolvedChain();
  assert.deepEqual(r.reopen("a"), ["b", "c", "d"]);
  assert.equal(kindOf(r, "a"), "Open");
});

test("reopen makes only the Resolved dependants Stale", () => {
  const r = resolvedChain();
  r.reopen("a");
  assert.equal(kindOf(r, "c"), "Stale");
  assert.equal(kindOf(r, "e"), "Open");
});

test("a Stale dependant keeps its own previous answer", () => {
  const r = resolvedChain();
  r.reopen("a");
  const b = r.get("b")?.status;
  assert.ok(b?.kind === "Stale" && b.answer.text === ans("b").text);
  const c = r.get("c")?.status;
  assert.ok(c?.kind === "Stale" && c.answer.text === ans("c").text);
});

test("a Stale item resolved again takes the new answer", () => {
  const r = resolvedChain();
  r.reopen("a");
  const fresh = makeAnswer("b2", "user", "new evidence");
  assert.ok(fresh.ok);
  r.resolve("b", fresh.answer);
  assert.deepEqual(r.get("b")?.status, {
    kind: "Resolved",
    answer: { text: "b2", source: "user", rationale: "new evidence" },
  });
});

// a <- b <- c <- d, with b Parked: reopening a still reaches c and d through b.
function chainWithParkedMiddle(): Register {
  const r = reg([
    ["a", []],
    ["b", ["a"]],
    ["c", ["b"]],
    ["d", ["c"]],
  ]);
  r.log({
    ...item("kid"),
    kind: "subquestion",
    parent: "a",
    answer: ans("kid"),
  });
  r.resolve("a", ans("a"));
  r.park("b", "model", "later");
  r.resolve("c", ans("c"));
  r.resolve("d", ans("d"));
  return r;
}

test("reopen makes dependants Stale through a Parked intermediate", () => {
  const r = chainWithParkedMiddle();
  assert.deepEqual(r.reopen("a"), ["c", "d"]);
  assert.equal(kindOf(r, "b"), "Parked");
});

test("reopen does not make a subquestion Stale when its parent is reopened", () => {
  const r = chainWithParkedMiddle();
  r.reopen("a");
  assert.equal(kindOf(r, "kid"), "Resolved");
});

test("a second reopen does not list an already Stale dependant again", () => {
  const r = chainWithParkedMiddle();
  r.reopen("a");
  r.resolve("c", ans("c"));
  r.resolve("a", ans("a"));
  assert.deepEqual(r.reopen("a"), ["c"]); // d is already Stale, not listed again
  assert.equal(kindOf(r, "d"), "Stale");
});

// a Open (reopened), b Stale (its dependency a was reopened), c Parked, d Resolved:
// one item in each status.
function oneOfEachStatus(): Register {
  const r = reg([
    ["a", []],
    ["b", ["a"]],
    ["c", []],
    ["d", []],
  ]);
  r.resolve("a", ans("a"));
  r.resolve("b", ans("b"));
  r.reopen("a");
  r.park("c", "user" satisfies Actor, "x");
  r.resolve("d", ans("d"));
  return r;
}

test("ordered() lists one item of each status as Open, Stale, Parked, Resolved", () => {
  assert.deepEqual(
    oneOfEachStatus()
      .ordered()
      .map((i) => i.id),
    ["a", "b", "c", "d"],
  );
});

test("counts() tallies one item in each status", () => {
  assert.deepEqual(oneOfEachStatus().counts(), {
    open: 1,
    resolved: 1,
    parked: 1,
    stale: 1,
  });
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
  r.resolve("res", ans("res"));
  r.park("park", "model", "later");
  r.resolve("open", ans("open"));
  r.resolve("stale", ans("stale"));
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
    r.resolve("b", ans("b"));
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

test("boundary: isValidId limits an id to 64 characters", () => {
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
