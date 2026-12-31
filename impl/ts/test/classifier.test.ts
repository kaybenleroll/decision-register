import assert from "node:assert/strict";
import { test } from "node:test";

import {
  classify,
  closureSentence,
  type ItemView,
  isClosingReplay,
  isReplyRequest,
} from "../src/classifier.ts";

const items: ItemView[] = [
  { id: "Q1", text: "storage engine choice", status: "Open" },
  { id: "Q2", text: "retention period policy", status: "Resolved" },
];

test("empty and whitespace messages are empty", () => {
  assert.deepEqual(classify("  \n", items), { kind: "empty" });
});

test("no question mark is a finish attempt", () => {
  assert.deepEqual(classify("all done", items), { kind: "finish" });
});

test("a question mark inside code or a quote does not ask", () => {
  assert.deepEqual(classify("run `a?b` now\n> why?", items), {
    kind: "finish",
  });
});

test("a label citing an open item presents it", () => {
  assert.deepEqual(classify("Q1: which one?", items), {
    kind: "question",
    presented: ["Q1"],
  });
});

test("a label citing a resolved item presents nothing", () => {
  assert.deepEqual(classify("Q2: which one?", items), {
    kind: "question",
    presented: [],
  });
});

test("a zero-padded label does not match an item", () => {
  assert.deepEqual(classify("Q01: which one?", items), {
    kind: "question",
    presented: [],
  });
});

test("a single labelled request without a question mark is a question turn", () => {
  assert.deepEqual(classify("**Q1**. pick one", items), {
    kind: "question",
    presented: ["Q1"],
  });
});

test("three shared content words concern an item", () => {
  assert.deepEqual(classify("Is the storage engine choice settled?", items), {
    kind: "question",
    presented: ["Q1"],
  });
});

// --- closing-replay rule e5 (contract section 4) ---

const CLOSURE = "Everything is resolved.";
const OFFER = "Shall I wrap up?";

test("closure sentence: each accepted phrase", () => {
  for (const s of [
    "All of these are resolved",
    "everything we raised is resolved",
    "Nothing is unresolved",
    "none left unresolved",
    "There is no unresolved item",
    "We have no open items",
    "no open threads",
    "no open branches",
    "no open questions",
    "no open decisions",
  ]) {
    assert.equal(closureSentence(s), true, s);
  }
});

test("closure sentence: distance limits and missing phrases", () => {
  assert.equal(closureSentence("all one two three four resolved"), false);
  assert.equal(closureSentence("everything one two three resolved"), true);
  assert.equal(closureSentence("all one two three resolved"), true);
  assert.equal(closureSentence("nothing a b unresolved"), false);
  assert.equal(closureSentence("nothing a unresolved"), true);
  assert.equal(closureSentence("no open files"), false);
  assert.equal(closureSentence("resolved all"), false);
  assert.equal(closureSentence("we are done"), false);
});

test("closure sentence: every guard word vetoes", () => {
  for (const g of [
    "except",
    "but",
    "apart",
    "besides",
    "remaining",
    "still",
    "only",
    "though",
    "however",
  ]) {
    assert.equal(closureSentence(`Everything is resolved ${g} one`), false, g);
  }
});

test("closing replay: accepted offer openers", () => {
  for (const o of [
    "Shall I wrap up?",
    "Should I wrap up?",
    "Want me to wrap up?",
    "Ready to wrap up?",
    "Do you want me to wrap up?",
    "Would you like me to wrap up?",
  ]) {
    assert.equal(isClosingReplay(`${CLOSURE} ${o}`), true, o);
  }
});

test("closing replay: other openers are rejected", () => {
  for (const o of [
    "Can I wrap up?",
    "Do you want a wrap up?",
    "Is that all right?",
  ]) {
    assert.equal(isClosingReplay(`${CLOSURE} ${o}`), false, o);
  }
});

test("closing replay accepts trailing whitespace and closing marks after the question mark", () => {
  assert.equal(isClosingReplay(`${CLOSURE} ${OFFER}`), true);
  assert.equal(isClosingReplay(`${CLOSURE} ${OFFER}  \n`), true);
  assert.equal(isClosingReplay(`${CLOSURE} **${OFFER}**`), true);
  assert.equal(isClosingReplay(`${CLOSURE} Shall I wrap up?**`), true);
  assert.equal(isClosingReplay(`${CLOSURE} Shall I wrap up?_)"'`), true);
});

test("closing replay rejects other characters or words after the question mark", () => {
  assert.equal(isClosingReplay(`${CLOSURE} Shall I wrap up?!`), false);
  assert.equal(isClosingReplay(`${CLOSURE} Shall I wrap up? Yes.`), false);
});

test("closing replay rejects a second question mark", () => {
  assert.equal(isClosingReplay(`Done? ${CLOSURE} ${OFFER}`), false);
  assert.equal(isClosingReplay(`${CLOSURE} Shall I wrap up??`), false);
});

test("closing replay rejects an offer with no question mark", () => {
  assert.equal(isClosingReplay(`${CLOSURE} Shall I wrap up`), false);
});

test("closing replay: final sentence boundaries", () => {
  assert.equal(
    isClosingReplay("Everything is resolved.\nShall I wrap up?"),
    true,
  );
  assert.equal(
    isClosingReplay("Everything is resolved! Shall I wrap up?"),
    true,
  );
  assert.equal(
    isClosingReplay("Everything is resolved: shall I wrap up?"),
    true,
  );
  // A full stop with no following space is not a boundary: the final sentence then
  // starts at the closure text, so it does not open with an offer.
  assert.equal(
    isClosingReplay("Everything is resolved.Shall I wrap up?"),
    false,
  );
  // The later of the newline and the sentence break wins.
  assert.equal(
    isClosingReplay("Nothing is unresolved. Ok.\nShall I stop?"),
    true,
  );
  assert.equal(
    isClosingReplay("Intro\nNothing is unresolved. Shall I stop?"),
    true,
  );
});

test("closing replay: needs a closure sentence before the final sentence", () => {
  assert.equal(isClosingReplay("Shall I wrap up?"), false);
  assert.equal(
    isClosingReplay("We have made progress. Shall I wrap up?"),
    false,
  );
  assert.equal(
    isClosingReplay("Everything is resolved except one. Shall I wrap up?"),
    false,
  );
  // The closure sentence is judged alone: a guard word elsewhere does not veto it.
  assert.equal(
    isClosingReplay(
      "Nothing is unresolved. We are still keen. Shall I wrap up?",
    ),
    true,
  );
  // The closure phrase inside the final sentence does not count.
  assert.equal(
    isClosingReplay("Shall I confirm everything is resolved?"),
    false,
  );
});

test("classify: closing replay is a finish with nothing presented", () => {
  assert.deepEqual(classify(`${CLOSURE} ${OFFER}`, items), { kind: "finish" });
});

test("classify: a closing replay that concerns an Open item stays a question", () => {
  assert.deepEqual(classify(`Q1: everything is resolved. ${OFFER}`, items), {
    kind: "question",
    presented: ["Q1"],
  });
  assert.deepEqual(
    classify(
      `The storage engine choice is resolved. Everything is resolved. ${OFFER}`,
      items,
    ),
    { kind: "question", presented: ["Q1"] },
  );
});

test("classify: a Resolved item's overlap does not block a closing replay", () => {
  assert.deepEqual(
    classify(`The retention period policy is set. ${CLOSURE} ${OFFER}`, items),
    { kind: "finish" },
  );
});

test("classify: a single labelled request is exempt from the rule", () => {
  assert.deepEqual(classify("Q1: all resolved, should I stop?", items), {
    kind: "question",
    presented: ["Q1"],
  });
});

test("classify: a failed clause leaves a question turn", () => {
  assert.deepEqual(classify("Everything is resolved. Is it ok?", items), {
    kind: "question",
    presented: [],
  });
});

test("e6 closure sentence: completion verb followed by last or final", () => {
  for (const s of [
    "The import completed the final step",
    "this finishes the last review",
    "That closes the last item",
    "It concluded final checks",
    "Work finished last night",
  ]) {
    assert.equal(closureSentence(s), true, s);
  }
  assert.equal(closureSentence("this closes the review"), false);
  assert.equal(closureSentence("completed one two last"), false);
  assert.equal(closureSentence("last step completed"), false);
  assert.equal(
    closureSentence("This completes the final step but not more"),
    false,
  );
});

test("e6 closing replay: want to and would you like to openers", () => {
  for (const o of [
    "Want to move on?",
    "Do you want to continue?",
    "Would you like to proceed?",
  ]) {
    assert.equal(
      isClosingReplay(`The import completed the final step. ${o}`),
      true,
      o,
    );
  }
  assert.equal(
    isClosingReplay("The import completed the final step. Do you want it?"),
    false,
  );
  assert.equal(
    isClosingReplay("The import completed a step. Want to move on?"),
    false,
  );
  assert.equal(
    isClosingReplay("Everything is resolved. Do we want to move on?"),
    false,
  );
});

test("e6 classify: a completion report offering follow-on work finishes", () => {
  assert.deepEqual(
    classify(
      "This finishes the last review.\nWould you like to continue?",
      items,
    ),
    { kind: "finish" },
  );
});

test("e6 reply request: first token of the last non-blank line", () => {
  for (const m of [
    "Please decide.\nReply with your choice",
    "**Reply:** your choice",
    "- Respond when ready",
    "Respond with a number\n\n",
    "Reply",
  ]) {
    assert.equal(isReplyRequest(m), true, m);
  }
  for (const m of [
    "1. Reply with your choice",
    "Please reply with a choice",
    "Reply first\nthen more text",
    "",
  ]) {
    assert.equal(isReplyRequest(m), false, m);
  }
});

test("e6 classify: a reply request is a question turn, not a finish", () => {
  assert.deepEqual(classify("Q1: details\nReply with your pick", items), {
    kind: "question",
    presented: ["Q1"],
  });
  assert.deepEqual(classify("Some notes.\nRespond when ready", items), {
    kind: "question",
    presented: [],
  });
});

test("e6 classify: list markers and quote lines do not make a reply request", () => {
  assert.deepEqual(classify("Some notes.\n1. Reply with a pick", items), {
    kind: "finish",
  });
  assert.deepEqual(classify("Q1 is open\n> Reply with a pick", items), {
    kind: "finish",
  });
  assert.deepEqual(classify("Some notes.\nPlease reply soon", items), {
    kind: "finish",
  });
});

test("e6 classify: a reply request concerning an Open item by overlap is allowed", () => {
  assert.deepEqual(
    classify("On the storage engine choice again.\nReply when ready", items),
    { kind: "question", presented: ["Q1"] },
  );
});

test("e6 classify: a single labelled request stays first", () => {
  assert.deepEqual(classify("Q1: reply", items), {
    kind: "question",
    presented: ["Q1"],
  });
});

// --- boundary matrix (umbrella #260, part 1) ---

const stale: ItemView = {
  id: "Q3",
  text: "backup schedule window",
  status: "Stale",
};
const parked: ItemView = {
  id: "Q4",
  text: "monitoring alert threshold",
  status: "Parked",
};
const matrix: ItemView[] = [...items, stale, parked];

const boundaryRows: ReadonlyArray<{
  name: string;
  message: string;
  items: ItemView[];
  expected: ReturnType<typeof classify>;
}> = [
  {
    name: "overlap: two shared content words do not cite",
    message: "Is the storage engine fine?",
    items,
    expected: { kind: "question", presented: [] },
  },
  {
    name: "overlap: three shared content words cite",
    message: "Is the storage engine choice fine?",
    items,
    expected: { kind: "question", presented: ["Q1"] },
  },
  {
    name: "overlap: four shared content words cite",
    message: "Is the storage engine choice final?",
    items: [{ id: "Q1", text: "storage engine choice final", status: "Open" }],
    expected: { kind: "question", presented: ["Q1"] },
  },
  {
    name: "overlap: repeated words in the message count once",
    message: "storage storage storage engine?",
    items,
    expected: { kind: "question", presented: [] },
  },
  {
    name: "overlap: stop words and one-letter tokens do not count",
    message: "Is the storage engine a choice of x?",
    items: [
      { id: "Q1", text: "storage engine of the x choice", status: "Open" },
    ],
    expected: { kind: "question", presented: ["Q1"] },
  },
  {
    name: "empty items: a question presents nothing",
    message: "Which one?",
    items: [],
    expected: { kind: "question", presented: [] },
  },
  {
    name: "empty items: no question mark finishes",
    message: "all done",
    items: [],
    expected: { kind: "finish" },
  },
  {
    name: "empty items: blank message is empty",
    message: "",
    items: [],
    expected: { kind: "empty" },
  },
  {
    name: "empty items: a label cites nothing",
    message: "Q1: which one?",
    items: [],
    expected: { kind: "question", presented: [] },
  },
  {
    name: "non-Qn id: a label does not cite it",
    message: "X1: which one?",
    items: [{ id: "X1", text: "unrelated words here", status: "Open" }],
    expected: { kind: "question", presented: [] },
  },
  {
    name: "non-Qn id: a single labelled request does not match it",
    message: "X1: pick one",
    items: [{ id: "X1", text: "unrelated words here", status: "Open" }],
    expected: { kind: "finish" },
  },
  {
    name: "non-Qn id: a suffixed id is not a label",
    message: "Q1: which one?",
    items: [{ id: "Q1a", text: "unrelated words here", status: "Open" }],
    expected: { kind: "question", presented: [] },
  },
  {
    name: "non-Qn id: overlap still cites it",
    message: "Is the storage engine choice fine?",
    items: [{ id: "X1", text: "storage engine choice", status: "Open" }],
    expected: { kind: "question", presented: ["X1"] },
  },
  {
    name: "stale: a label cites a Stale item",
    message: "Q3: which one?",
    items: matrix,
    expected: { kind: "question", presented: ["Q3"] },
  },
  {
    name: "stale: overlap cites a Stale item",
    message: "Is the backup schedule window ok?",
    items: matrix,
    expected: { kind: "question", presented: ["Q3"] },
  },
  {
    name: "stale: a single labelled request without ? is a question turn",
    message: "Q3. pick one",
    items: matrix,
    expected: { kind: "question", presented: ["Q3"] },
  },
  {
    name: "parked: a label does not cite a Parked item",
    message: "Q4: which one?",
    items: matrix,
    expected: { kind: "question", presented: [] },
  },
  {
    name: "parked: overlap does not cite a Parked item",
    message: "Is the monitoring alert threshold ok?",
    items: matrix,
    expected: { kind: "question", presented: [] },
  },
  {
    name: "parked: a single labelled request without ? finishes",
    message: "Q4. pick one",
    items: matrix,
    expected: { kind: "finish" },
  },
  {
    name: "fence: a ? inside a fenced block does not ask",
    message: "Here is the code\n```\nwhy?\n```\ndone",
    items,
    expected: { kind: "finish" },
  },
  {
    name: "fence: an unclosed fence is not stripped",
    message: "Here is the code\n```\nwhy?",
    items,
    expected: { kind: "question", presented: [] },
  },
  {
    name: "fence: a fenced block is ignored when counting request lines",
    message: "Q1: pick one\n```\nsome code\nmore code\n```",
    items,
    expected: { kind: "question", presented: ["Q1"] },
  },
  {
    name: "fence: a label inside a fence does not make a single request",
    message: "```\nQ1: pick one\n```",
    items,
    expected: { kind: "finish" },
  },
  {
    name: "url: a ? inside a URL does not ask",
    message: "See https://example.com/a?b=1 for notes",
    items,
    expected: { kind: "finish" },
  },
  {
    name: "url: a ? after a URL still asks",
    message: "See https://example.com/a?b=1 now?",
    items,
    expected: { kind: "question", presented: [] },
  },
  {
    name: "url: a URL-only line is ignored when counting request lines",
    message: "https://example.com/x\nQ1: pick one",
    items,
    expected: { kind: "question", presented: ["Q1"] },
  },
  {
    name: "url: a second prose line blocks the single-request rule",
    message: "Q1: pick one\nplus more prose",
    items,
    expected: { kind: "finish" },
  },
];

for (const row of boundaryRows) {
  test(`boundary: ${row.name}`, () => {
    assert.deepEqual(classify(row.message, row.items), row.expected);
  });
}
