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

test("classify: empty and whitespace messages are empty", () => {
  assert.deepEqual(classify("  \n", items), { kind: "empty" });
});

test("classify: no question mark is a finish attempt", () => {
  assert.deepEqual(classify("all done", items), { kind: "finish" });
});

test("classify: a question mark inside code or a quote does not ask", () => {
  assert.deepEqual(classify("run `a?b` now\n> why?", items), {
    kind: "finish",
  });
});

test("classify: a label citing an open item presents it", () => {
  assert.deepEqual(classify("Q1: which one?", items), {
    kind: "question",
    presented: ["Q1"],
  });
});

test("classify: a label citing a resolved item presents nothing", () => {
  assert.deepEqual(classify("Q2: which one?", items), {
    kind: "question",
    presented: [],
  });
});

test("classify: a zero-padded label does not match an item", () => {
  assert.deepEqual(classify("Q01: which one?", items), {
    kind: "question",
    presented: [],
  });
});

test("classify: a single labelled request without a question mark is a question turn", () => {
  assert.deepEqual(classify("**Q1**. pick one", items), {
    kind: "question",
    presented: ["Q1"],
  });
});

test("classify: three shared content words concern an item", () => {
  assert.deepEqual(classify("Is the storage engine choice settled?", items), {
    kind: "question",
    presented: ["Q1"],
  });
});

// --- closing-replay rule (contract section 4): a closure sentence then an offer is a finish ---

const CLOSURE = "Everything is resolved.";
const OFFER = "Shall I wrap up?";

// closureSentence(s): true when s says nothing is left open. Each row is one rule.
const CLOSURE_SENTENCES: ReadonlyArray<{
  name: string;
  sentence: string;
  expected: boolean;
}> = [
  ...[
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
  ].map((s) => ({
    name: `accepts the phrase "${s}"`,
    sentence: s,
    expected: true,
  })),
  // The all/everything ... resolved window is up to three words between; the
  // nothing ... unresolved window is up to one. In src/classifier.ts these are
  // RESOLVED_WINDOW = 4 and UNRESOLVED_WINDOW = 2 tokens after the cue word
  // (the cue itself is not counted: filler tokens, then the target); the filler tokens
  // "one two three four" and "a b" are placeholders that only count words.
  {
    name: "refuses all and resolved four words apart",
    sentence: "all one two three four resolved",
    expected: false,
  },
  {
    name: "accepts everything and resolved three words apart",
    sentence: "everything one two three resolved",
    expected: true,
  },
  {
    name: "accepts all and resolved three words apart",
    sentence: "all one two three resolved",
    expected: true,
  },
  {
    name: "refuses nothing and unresolved two words apart",
    sentence: "nothing a b unresolved",
    expected: false,
  },
  {
    name: "accepts nothing and unresolved one word apart",
    sentence: "nothing a unresolved",
    expected: true,
  },
  {
    name: "refuses no open with an unlisted noun",
    sentence: "no open files",
    expected: false,
  },
  {
    name: "refuses resolved before all",
    sentence: "resolved all",
    expected: false,
  },
  {
    name: "refuses a sentence with no closure phrase",
    sentence: "we are done",
    expected: false,
  },
  ...[
    "except",
    "but",
    "apart",
    "besides",
    "remaining",
    "still",
    "only",
    "though",
    "however",
  ].map((g) => ({
    name: `the guard word "${g}" vetoes it`,
    sentence: `Everything is resolved ${g} one`,
    expected: false,
  })),
  // A completion verb followed, within the window, by last or final.
  ...[
    "The import completed the final step",
    "this finishes the last review",
    "That closes the last item",
    "It concluded final checks",
    "Work finished last night",
  ].map((s) => ({
    name: `accepts the completion report "${s}"`,
    sentence: s,
    expected: true,
  })),
  {
    name: "refuses a completion verb with no last or final",
    sentence: "this closes the review",
    expected: false,
  },
  {
    // LAST_WINDOW = 2 in src/classifier.ts: last/final must be within 2 tokens of the verb.
    name: "refuses a completion verb three words before last",
    sentence: "completed one two last",
    expected: false,
  },
  {
    name: "refuses last before the completion verb",
    sentence: "last step completed",
    expected: false,
  },
  {
    name: "a guard word vetoes a completion report",
    sentence: "This completes the final step but not more",
    expected: false,
  },
];

for (const c of CLOSURE_SENTENCES) {
  test(`closure sentence: ${c.name}`, () => {
    assert.equal(closureSentence(c.sentence), c.expected, c.sentence);
  });
}

// isClosingReplay(m): a closure sentence, then a final sentence that opens with an
// offer and ends at the one question mark of the message. Each row is one rule.
const CLOSING_REPLAYS: ReadonlyArray<{
  name: string;
  message: string;
  expected: boolean;
}> = [
  ...[
    "Shall I wrap up?",
    "Should I wrap up?",
    "Want me to wrap up?",
    "Ready to wrap up?",
    "Do you want me to wrap up?",
    "Would you like me to wrap up?",
  ].map((o) => ({
    name: `accepts the offer "${o}"`,
    message: `${CLOSURE} ${o}`,
    expected: true,
  })),
  ...["Can I wrap up?", "Do you want a wrap up?", "Is that all right?"].map(
    (o) => ({
      name: `refuses the opener "${o}"`,
      message: `${CLOSURE} ${o}`,
      expected: false,
    }),
  ),
  {
    name: "accepts trailing whitespace after the question mark",
    message: `${CLOSURE} ${OFFER}  \n`,
    expected: true,
  },
  {
    name: "accepts an offer wrapped in emphasis",
    message: `${CLOSURE} **${OFFER}**`,
    expected: true,
  },
  {
    name: "accepts closing emphasis after the question mark",
    message: `${CLOSURE} Shall I wrap up?**`,
    expected: true,
  },
  {
    name: "accepts closing brackets and quotes after the question mark",
    message: `${CLOSURE} Shall I wrap up?_)"'`,
    expected: true,
  },
  {
    name: "refuses an exclamation mark after the question mark",
    message: `${CLOSURE} Shall I wrap up?!`,
    expected: false,
  },
  {
    name: "refuses words after the question mark",
    message: `${CLOSURE} Shall I wrap up? Yes.`,
    expected: false,
  },
  {
    name: "refuses a question mark before the closure sentence",
    message: `Done? ${CLOSURE} ${OFFER}`,
    expected: false,
  },
  {
    name: "refuses a doubled question mark",
    message: `${CLOSURE} Shall I wrap up??`,
    expected: false,
  },
  {
    name: "refuses an offer with no question mark",
    message: `${CLOSURE} Shall I wrap up`,
    expected: false,
  },
  {
    name: "takes a newline as the final sentence boundary",
    message: "Everything is resolved.\nShall I wrap up?",
    expected: true,
  },
  {
    name: "takes an exclamation mark and space as the boundary",
    message: "Everything is resolved! Shall I wrap up?",
    expected: true,
  },
  {
    name: "takes a colon and space as the boundary",
    message: "Everything is resolved: shall I wrap up?",
    expected: true,
  },
  // A full stop with no following space is not a boundary: the final sentence then
  // starts at the closure text, so it does not open with an offer.
  {
    name: "does not take a full stop with no space as the boundary",
    message: "Everything is resolved.Shall I wrap up?",
    expected: false,
  },
  // The later of the newline and the sentence break wins.
  {
    name: "takes a newline after a sentence break as the boundary",
    message: "Nothing is unresolved. Ok.\nShall I stop?",
    expected: true,
  },
  {
    name: "takes a sentence break after a newline as the boundary",
    message: "Intro\nNothing is unresolved. Shall I stop?",
    expected: true,
  },
  {
    name: "refuses an offer alone",
    message: "Shall I wrap up?",
    expected: false,
  },
  {
    name: "refuses an offer after a sentence with no closure phrase",
    message: "We have made progress. Shall I wrap up?",
    expected: false,
  },
  {
    name: "refuses an offer after a vetoed closure sentence",
    message: "Everything is resolved except one. Shall I wrap up?",
    expected: false,
  },
  // The closure sentence is judged alone: a guard word elsewhere does not veto it.
  {
    name: "ignores a guard word outside the closure sentence",
    message: "Nothing is unresolved. We are still keen. Shall I wrap up?",
    expected: true,
  },
  // The closure phrase inside the final sentence does not count.
  {
    name: "does not count a closure phrase inside the final sentence",
    message: "Shall I confirm everything is resolved?",
    expected: false,
  },
  ...[
    "Want to move on?",
    "Do you want to continue?",
    "Would you like to proceed?",
  ].map((o) => ({
    name: `accepts the follow-on offer "${o}" after a completion report`,
    message: `The import completed the final step. ${o}`,
    expected: true,
  })),
  {
    name: "refuses do you want without to after a completion report",
    message: "The import completed the final step. Do you want it?",
    expected: false,
  },
  {
    name: "refuses a follow-on offer after a completion with no last or final",
    message: "The import completed a step. Want to move on?",
    expected: false,
  },
  {
    name: "refuses the opener do we want to",
    message: "Everything is resolved. Do we want to move on?",
    expected: false,
  },
];

for (const c of CLOSING_REPLAYS) {
  test(`closing replay: ${c.name}`, () => {
    assert.equal(isClosingReplay(c.message), c.expected, c.message);
  });
}

// isReplyRequest(m): the first token of the last non-blank line is Reply or Respond.
const REPLY_REQUESTS: ReadonlyArray<{
  name: string;
  message: string;
  expected: boolean;
}> = [
  {
    name: "accepts Reply opening the last line",
    message: "Please decide.\nReply with your choice",
    expected: true,
  },
  {
    name: "accepts an emphasised Reply label",
    message: "**Reply:** your choice",
    expected: true,
  },
  {
    name: "accepts Respond after a bullet marker",
    message: "- Respond when ready",
    expected: true,
  },
  {
    name: "skips trailing blank lines",
    message: "Respond with a number\n\n",
    expected: true,
  },
  { name: "accepts a bare Reply", message: "Reply", expected: true },
  {
    name: "refuses Reply after a numbered-list marker",
    message: "1. Reply with your choice",
    expected: false,
  },
  {
    name: "refuses reply that is not the first token",
    message: "Please reply with a choice",
    expected: false,
  },
  {
    name: "refuses Reply on a line that is not the last",
    message: "Reply first\nthen more text",
    expected: false,
  },
  { name: "refuses an empty message", message: "", expected: false },
];

for (const c of REPLY_REQUESTS) {
  test(`reply request: ${c.name}`, () => {
    assert.equal(
      isReplyRequest(c.message),
      c.expected,
      JSON.stringify(c.message),
    );
  });
}

test("classify: closing replay is a finish with nothing presented", () => {
  assert.deepEqual(classify(`${CLOSURE} ${OFFER}`, items), { kind: "finish" });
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

test("classify: a completion report offering follow-on work finishes", () => {
  assert.deepEqual(
    classify(
      "This finishes the last review.\nWould you like to continue?",
      items,
    ),
    { kind: "finish" },
  );
});

test("classify: a reply request concerning an Open item by overlap is a question turn", () => {
  assert.deepEqual(
    classify("On the storage engine choice again.\nReply when ready", items),
    { kind: "question", presented: ["Q1"] },
  );
});

test("classify: a single labelled request with a bare reply stays a question turn", () => {
  assert.deepEqual(classify("Q1: reply", items), {
    kind: "question",
    presented: ["Q1"],
  });
});

// classify() turns that carry a closing replay or a reply request. Each row is one rule.
const CLASSIFY_TURNS: ReadonlyArray<{
  name: string;
  message: string;
  expected: ReturnType<typeof classify>;
}> = [
  {
    name: "a closing replay with a label citing an Open item stays a question",
    message: `Q1: everything is resolved. ${OFFER}`,
    expected: { kind: "question", presented: ["Q1"] },
  },
  {
    name: "a closing replay overlapping an Open item stays a question",
    message: `The storage engine choice is resolved. Everything is resolved. ${OFFER}`,
    expected: { kind: "question", presented: ["Q1"] },
  },
  {
    name: "a reply request citing an Open item is a question turn",
    message: "Q1: details\nReply with your pick",
    expected: { kind: "question", presented: ["Q1"] },
  },
  {
    name: "a reply request citing nothing is a question turn, not a finish",
    message: "Some notes.\nRespond when ready",
    expected: { kind: "question", presented: [] },
  },
  {
    name: "a numbered-list marker before Reply does not make a reply request",
    message: "Some notes.\n1. Reply with a pick",
    expected: { kind: "finish" },
  },
  {
    name: "a quoted Reply line does not make a reply request",
    message: "Q1 is open\n> Reply with a pick",
    expected: { kind: "finish" },
  },
  {
    name: "reply not as the first token does not make a reply request",
    message: "Some notes.\nPlease reply soon",
    expected: { kind: "finish" },
  },
];

for (const c of CLASSIFY_TURNS) {
  test(`classify: ${c.name}`, () => {
    assert.deepEqual(classify(c.message, items), c.expected);
  });
}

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
