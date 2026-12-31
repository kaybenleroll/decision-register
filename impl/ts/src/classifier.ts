// Finish-attempt classifier (contract/classifier.md, normative).

export type ItemView = {
  readonly id: string;
  readonly text: string;
  readonly status: "Open" | "Resolved" | "Parked" | "Stale";
};

export type Classification =
  | { readonly kind: "empty" }
  | { readonly kind: "finish" }
  | { readonly kind: "question"; readonly presented: string[] }
  | { readonly kind: "unknown" };

const STOP_WORDS: ReadonlySet<string> = new Set(
  `about all also an and any are as at be been but by can could did do does done each for from get
got had has have he her how if in into is it just let may me might more most must my no not of
on or other our out over shall she should so some such than that the their them then there they
this to too up us very was we were what when where which who whom why will with would you your`.split(
    /\s+/,
  ),
);

const WRAP = "[*`]";

/** Fenced code, then URLs. */
function stripFencesAndUrls(u: string): string {
  return u.replace(/```[\s\S]*?```/g, "").replace(/https?:\/\/\S+/g, "");
}

function stripForQuestionMark(u: string): string {
  const noInline = u
    .replace(/```[\s\S]*?```/g, "")
    .replace(/`[^`\n]*`/g, "")
    .replace(/https?:\/\/\S+/g, "");
  return noInline
    .split("\n")
    .filter((l) => !/^\s*>/.test(l))
    .join("\n");
}

const midLabel = (digits: string): RegExp =>
  new RegExp(`(?<![A-Za-z0-9_])${WRAP}{0,2}[Qq]${digits}(?::|${WRAP}{1,2}:)`);

const startLabel = (digits: string): RegExp =>
  new RegExp(
    `^[ \\t]*(?:(?:[-*+]|\\d+[.)])[ \\t]+)?${WRAP}{0,2}[Qq]${digits}(?:[:.)]${WRAP}{0,2}|${WRAP}{1,2}[:.)])`,
  );

/** True when `line` starts with the label of the item whose id has `digits` (the one use of startLabel). */
const startsWithLabel = (line: string, digits: string): boolean =>
  startLabel(digits).test(line);

const labelDigits = (id: string): string | null => {
  const m = /^Q(\d+)$/.exec(id);
  return m === null ? null : (m[1] as string);
};

function contentWords(s: string): Set<string> {
  const lower = s.replace(/[A-Z]/g, (c) => c.toLowerCase());
  const out = new Set<string>();
  for (const t of lower.match(/[a-z0-9]+/g) ?? []) {
    if (t.length > 1 && !STOP_WORDS.has(t)) out.add(t);
  }
  return out;
}

/** Section 5 tokeniser: lower-case maximal runs of `[a-z0-9]`. */
const tokensOf = (s: string): string[] =>
  s.replace(/[A-Z]/g, (c) => c.toLowerCase()).match(/[a-z0-9]+/g) ?? [];

const GUARD_WORDS: ReadonlySet<string> = new Set([
  "except",
  "but",
  "apart",
  "besides",
  "remaining",
  "still",
  "only",
  "though",
  "however",
]);

const COMPLETION_VERBS: ReadonlySet<string> = new Set([
  "closes",
  "closed",
  "completes",
  "completed",
  "concludes",
  "concluded",
  "finishes",
  "finished",
]);

const OPEN_NOUNS: ReadonlySet<string> = new Set([
  "items",
  "threads",
  "branches",
  "questions",
  "decisions",
]);

/**
 * Closure-phrase windows (contract section 4(c)): how many tokens after the cue word the
 * second word may come. "within the next four tokens" for `all`/`everything` ... `resolved`.
 */
const RESOLVED_WINDOW = 4;
/** "within the next two tokens" for `nothing`/`none` ... `unresolved`. */
const UNRESOLVED_WINDOW = 2;
/** "within the next two tokens" for a completion verb ... `last`/`final`. */
const LAST_WINDOW = 2;

/** Closure sentence (contract section 4(c)): no guard word, and a closing phrase. */
export function closureSentence(sentence: string): boolean {
  const t = tokensOf(sentence);
  if (t.some((w) => GUARD_WORDS.has(w))) return false;
  for (let i = 0; i < t.length; i++) {
    const w = t[i] as string;
    if (
      (w === "all" || w === "everything") &&
      t.slice(i + 1, i + 1 + RESOLVED_WINDOW).includes("resolved")
    ) {
      return true;
    }
    if (
      (w === "nothing" || w === "none") &&
      t.slice(i + 1, i + 1 + UNRESOLVED_WINDOW).includes("unresolved")
    ) {
      return true;
    }
    if (w === "no" && t[i + 1] === "unresolved") return true;
    if (COMPLETION_VERBS.has(w)) {
      const next = t.slice(i + 1, i + 1 + LAST_WINDOW);
      if (next.includes("last") || next.includes("final")) return true;
    }
    if (
      w === "no" &&
      t[i + 1] === "open" &&
      OPEN_NOUNS.has(t[i + 2] as string)
    ) {
      return true;
    }
  }
  return false;
}

const OPENERS: readonly (readonly string[])[] = [
  ["shall", "i"],
  ["should", "i"],
  ["want", "me", "to"],
  ["ready", "to"],
  ["do", "you", "want", "me", "to"],
  ["would", "you", "like", "me", "to"],
  ["want", "to"],
  ["do", "you", "want", "to"],
  ["would", "you", "like", "to"],
];

/**
 * Closing replay, tail rules (contract section 4(a) and (b)) on the stripped message `S`:
 * exactly one `?`, only whitespace or `*_)"'` after it, and a final sentence that starts
 * with a closed offer. Returns the text before the final sentence, or null.
 */
export function closingReplayPrefix(stripped: string): string | null {
  const q = stripped.indexOf("?");
  if (q === -1 || q !== stripped.lastIndexOf("?")) return null;
  if (!/^[\s*_)"']*$/.test(stripped.slice(q + 1))) return null;
  // Final sentence: after the last newline, or after the last `.`, `!` or `:` that is
  // followed by a space, whichever is later.
  let start = 0;
  const nl = stripped.lastIndexOf("\n", q);
  if (nl !== -1) start = nl + 1;
  for (const p of [". ", "! ", ": "]) {
    const k = stripped.lastIndexOf(p, q);
    if (k !== -1 && k + 2 > start) start = k + 2;
  }
  const ft = tokensOf(stripped.slice(start, q + 1));
  if (!OPENERS.some((o) => o.every((w, i) => ft[i] === w))) return null;
  return stripped.slice(0, start);
}

/** Closing replay (section 4): tail rules plus a closure sentence before the final sentence. */
export function isClosingReplay(stripped: string): boolean {
  const prefix = closingReplayPrefix(stripped);
  if (prefix === null) return false;
  return prefix
    .split(/\n|(?<=[.!:])\s+/)
    .some((piece) => closureSentence(piece));
}

/**
 * Reply request (contract section 4, rule e6) on the stripped message `S`: the first token
 * of the last non-blank line is `reply` or `respond`. Meaningful only when `S` has no `?`.
 */
export function isReplyRequest(stripped: string): boolean {
  const lines = stripped.split("\n").filter((l) => l.trim() !== "");
  if (lines.length === 0) return false;
  const first = tokensOf(lines[lines.length - 1] as string)[0];
  return first === "reply" || first === "respond";
}

/**
 * An Open/Stale item with no label cited is presented when it shares at least this many
 * content words with the message (contract section 4: "fewer than 3 shared content words").
 */
const MIN_SHARED_WORDS = 3;

const unresolved = (i: ItemView): boolean =>
  i.status === "Open" || i.status === "Stale";

/** Whether `message` cites the label of `item` (mid-message, or at the start of a line). */
function cites(message: string, item: ItemView): boolean {
  const d = labelDigits(item.id);
  if (d === null) return false;
  return (
    midLabel(d).test(message) ||
    message.split("\n").some((l) => startsWithLabel(l, d))
  );
}

/**
 * Citation step: a single labelled request is one non-blank line (fences and URLs removed)
 * that starts with the label of an Open or Stale item. Returns that item's id, or null.
 */
function labelledRequest(
  message: string,
  live: readonly ItemView[],
): string | null {
  const lines = stripFencesAndUrls(message)
    .split("\n")
    .filter((l) => l.trim() !== "");
  if (lines.length !== 1) return null;
  const line = lines[0] as string;
  const hit = live.find((i) => {
    const d = labelDigits(i.id);
    return d !== null && startsWithLabel(line, d);
  });
  return hit === undefined ? null : hit.id;
}

/**
 * Relevance step: the Open or Stale items the message concerns, each cited by label or
 * sharing at least MIN_SHARED_WORDS content words with it.
 */
function concerned(message: string, live: readonly ItemView[]): string[] {
  const words = contentWords(message);
  const shares = (i: ItemView): boolean => {
    let shared = 0;
    for (const w of contentWords(i.text)) if (words.has(w)) shared += 1;
    return shared >= MIN_SHARED_WORDS;
  };
  return live.filter((i) => cites(message, i) || shares(i)).map((i) => i.id);
}

/** Classifies `message` against the register; `items` are in creation order. */
export function classify(
  message: string,
  items: readonly ItemView[],
): Classification {
  if (message.trim() === "") return { kind: "empty" };
  const stripped = stripForQuestionMark(message);
  const asks = stripped.includes("?");
  const live = items.filter(unresolved);
  if (!asks) {
    const labelled = labelledRequest(message, live);
    if (labelled !== null) return { kind: "question", presented: [labelled] };
    // No `?`: a reply request is a question turn (sections 5 and 7); anything else finishes.
    if (!isReplyRequest(stripped)) return { kind: "finish" };
  }
  const presented = concerned(message, live);
  // Finish step, closing replay (section 4): a message that concerns no Open/Stale item and
  // offers a closed next step after a closure sentence is a finish attempt, not a question turn.
  if (presented.length === 0 && asks && isClosingReplay(stripped)) {
    return { kind: "finish" };
  }
  return { kind: "question", presented };
}
