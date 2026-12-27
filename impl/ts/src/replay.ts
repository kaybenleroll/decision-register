// Journal replay for `resume` (contract/journal.md "Replay failure modes", "Compatibility").
//
// Rebuilds the register, the hook counts and the finish-gate caps from the events. A torn
// final line is ignored; any other defect fails, naming the 1-based line.

import type { ReopenRecord } from "./declog.ts";
import {
  type Actor,
  isNonblank,
  makeAnswer,
  parseActor,
  parseKind,
  Register,
  RegisterError,
} from "./register.ts";

export interface Blocks {
  prompt: number;
  finish: number;
  unlogged: number;
}

/** What a replay rebuilds. */
export interface Replayed {
  register: Register;
  reopens: ReopenRecord[];
  interviewId: string | null;
  skill: string | null;
  route: string | null;
  /** The session the interview was last bound to, by `start`, `resume`, `restore` or a `hook` event. */
  sessionId: string | null;
  implicit: boolean;
  /** True when an `end` event was seen: the journal is not unfinished. */
  ended: boolean;
  /** The `seq` of the last valid event (0 if none). */
  lastSeq: number;
  hookNotePrompt: number;
  /** The user-prompt count (REQ-38 stamp clock): the last `prompt.count`, else `start.prompt_count`. */
  promptCount: number;
  hookSkillStarted: number;
  hookCheckStop: number;
  blocks: Blocks;
  /**
   * Ids named by `stop.presented` since the last `prompt`, `resume` or `restore` event
   * (REQ-32): the presented set `resume` restores.
   */
  presented: Set<string>;
  /** The REQ-94 pause flag as the last `pause`, `unpause`, `suspend`, `restore` or `end` left it. */
  paused: boolean;
  /** A `complete` event not yet followed by a waking mutation (the pause flag clears on wake). */
  completed: boolean;
}

export type ReplayResult =
  | { ok: true; state: Replayed }
  | { ok: false; line: number; why: string };

/** The only kinds a v1 (spike 3) line may have. */
const V1_KINDS: readonly string[] = ["item", "resolve", "park", "reopen"];

class Defect extends Error {}

const str = (e: Record<string, unknown>, k: string): string => {
  const v = e[k];
  if (typeof v !== "string") throw new Defect(`${k} must be a string`);
  return v;
};

const strOrNull = (e: Record<string, unknown>, k: string): string | null => {
  const v = e[k];
  return typeof v === "string" ? v : null;
};

const actor = (e: Record<string, unknown>, k: string): Actor => {
  const a = parseActor(str(e, k));
  if (a === undefined) throw new Defect(`${k} must be user or model`);
  return a;
};

function resolveEvent(r: Register, e: Record<string, unknown>): void {
  const made = makeAnswer(
    str(e, "answer"),
    actor(e, "source"),
    str(e, "rationale"),
  );
  if (!made.ok) throw new Defect(`${made.param} ${made.why}`);
  r.resolve(str(e, "id"), made.answer);
}

function wakes(s: Replayed): void {
  if (s.completed) {
    s.completed = false;
    s.paused = false;
  }
}

type Event = Record<string, unknown>;

/** Applies one event of a known kind; throws a Defect (or RegisterError) for a bad event. */
export type EventHandler = (s: Replayed, e: Event) => void;

/** engage, resume, restore: the call that wrote the event took the interview for this skill. */
function claimSkill(s: Replayed, e: Event): void {
  const claimed = strOrNull(e, "skill");
  if (claimed !== null) s.skill = claimed;
}

function startEvent(s: Replayed, e: Event): void {
  s.interviewId = strOrNull(e, "interview_id");
  s.route = strOrNull(e, "route");
  s.skill = strOrNull(e, "skill");
  s.sessionId = strOrNull(e, "session_id");
  s.implicit = e["implicit"] === true;
  s.hookNotePrompt =
    typeof e["prompt_count"] === "number" ? e["prompt_count"] : 0;
  s.promptCount = s.hookNotePrompt;
  s.hookSkillStarted = s.route === "hook" ? 1 : 0;
}

function hookEvent(s: Replayed, e: Event): void {
  // A hook event is written only by a call from the bound session, so it records a late binding.
  s.sessionId = strOrNull(e, "session_id") ?? s.sessionId;
  const tool = e["tool"];
  if (tool === "note_prompt") s.hookNotePrompt += 1;
  else if (tool === "skill_started") s.hookSkillStarted += 1;
  else if (tool === "check_stop") s.hookCheckStop += 1;
}

function itemEvent(s: Replayed, e: Event): void {
  wakes(s);
  const kindName = parseKind(str(e, "item_kind"));
  if (kindName === undefined) throw new Defect("item_kind is not a kind");
  const text = str(e, "text");
  if (!isNonblank(text)) throw new Defect("text must not be blank");
  const deps = e["depends_on"];
  const advice = strOrNull(e, "recommendation");
  s.register.log({
    id: str(e, "id"),
    kind: kindName,
    text,
    parent: strOrNull(e, "parent"),
    dependsOn: Array.isArray(deps)
      ? deps.filter((d): d is string => typeof d === "string")
      : [],
    answer: null,
    recommendation: advice !== null && isNonblank(advice) ? advice : null,
  });
}

function parkEvent(s: Replayed, e: Event): void {
  wakes(s);
  const reason = str(e, "reason");
  if (!isNonblank(reason)) throw new Defect("reason must not be blank");
  const prompts = typeof e["prompts"] === "number" ? e["prompts"] : 0;
  s.register.park(str(e, "id"), actor(e, "parked_by"), reason, prompts);
}

function reopenEvent(s: Replayed, e: Event): void {
  wakes(s);
  const id = str(e, "id");
  const stale = s.register.reopen(id);
  s.reopens.push({ id, reason: strOrNull(e, "reason") ?? "", stale });
}

function stopEvent(s: Replayed, e: Event): void {
  const shown = e["presented"];
  if (Array.isArray(shown)) {
    for (const id of shown) {
      if (typeof id === "string") s.presented.add(id);
    }
  }
  const b = e["blocks"];
  if (typeof b === "object" && b !== null) {
    const o = b as Record<string, unknown>;
    const n = (k: string): number => (typeof o[k] === "number" ? o[k] : 0);
    s.blocks = {
      prompt: n("prompt"),
      finish: n("finish"),
      unlogged: n("unlogged"),
    };
  }
}

/**
 * One handler per journal event kind (contract/journal.md): the kinds replay accepts are
 * exactly this table's own keys. Adding a kind means one entry here.
 */
export const EVENT_HANDLERS: Record<string, EventHandler> = {
  start: startEvent,
  engage: claimSkill,
  prompt: (s, e) => {
    if (typeof e["count"] === "number") s.promptCount = e["count"];
    s.presented.clear();
  },
  hook: hookEvent,
  item: itemEvent,
  resolve: (s, e) => {
    wakes(s);
    resolveEvent(s.register, e);
  },
  park: parkEvent,
  reopen: reopenEvent,
  stop: stopEvent,
  complete: (s) => {
    s.completed = true;
  },
  mismatch: () => {
    // no register data
  },
  // `resume` and `restore` use the set up: a later replay grants it again only for new stops.
  resume: (s, e) => {
    s.presented.clear();
    s.sessionId = strOrNull(e, "session_id");
    claimSkill(s, e);
  },
  suspend: (s) => {
    s.paused = false;
  },
  restore: (s, e) => {
    s.paused = false;
    s.presented.clear();
    s.sessionId = strOrNull(e, "session_id");
    claimSkill(s, e);
  },
  pause: (s) => {
    s.paused = true;
  },
  unpause: (s) => {
    s.paused = false;
  },
  end: (s) => {
    s.paused = false;
    s.ended = true;
  },
};

function freshState(): Replayed {
  return {
    register: new Register(),
    reopens: [],
    interviewId: null,
    skill: null,
    route: null,
    sessionId: null,
    implicit: false,
    ended: false,
    lastSeq: 0,
    hookNotePrompt: 0,
    hookSkillStarted: 0,
    hookCheckStop: 0,
    promptCount: 0,
    blocks: { prompt: 0, finish: 0, unlogged: 0 },
    presented: new Set(),
    paused: false,
    completed: false,
  };
}

const INVALID_JSON = "invalid JSON";

/** Parses one line: the event object, or the reason it is not one. */
function parseEvent(raw: string): Event | string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return INVALID_JSON;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return "not an object";
  }
  return parsed as Event;
}

/** The version, kind and seq checks: the event's handler and seq, or the reason it fails. */
function checkEvent(
  e: Event,
  lineNo: number,
  prev: number,
): { handler: EventHandler; seq: number } | string {
  const v = e["v"] === undefined ? 1 : e["v"];
  if (v !== 1 && v !== 2 && v !== 3) return "unsupported v";
  const kind = e["kind"];
  // Own keys only, so `toString` and the like are unknown kinds.
  if (typeof kind !== "string" || !Object.hasOwn(EVENT_HANDLERS, kind)) {
    return "unknown kind";
  }
  if (v === 1 && !V1_KINDS.includes(kind)) return "kind not valid in v1";
  const seq = v === 1 && e["seq"] === undefined ? lineNo : e["seq"];
  if (typeof seq !== "number" || !Number.isInteger(seq) || seq !== prev + 1) {
    return "seq out of sequence";
  }
  return { handler: EVENT_HANDLERS[kind] as EventHandler, seq };
}

/** Runs a handler: null, or the reason the event is a defect. */
function applyEvent(
  s: Replayed,
  handler: EventHandler,
  e: Event,
): string | null {
  try {
    handler(s, e);
    return null;
  } catch (err) {
    if (err instanceof Defect || err instanceof RegisterError) {
      return err.message;
    }
    throw err;
  }
}

/** Replays the whole text of a journal file. */
export function replay(text: string): ReplayResult {
  const s = freshState();
  const lines = text.split("\n");
  const torn = !text.endsWith("\n");
  if (!torn) lines.pop(); // the empty piece after the final newline
  for (const [i, raw] of lines.entries()) {
    const line = i + 1;
    const e = parseEvent(raw);
    if (e === INVALID_JSON && torn && i === lines.length - 1) break; // a torn final line is ignored
    if (typeof e === "string") return { ok: false, line, why: e };
    const checked = checkEvent(e, line, s.lastSeq);
    if (typeof checked === "string") return { ok: false, line, why: checked };
    const why = applyEvent(s, checked.handler, e);
    if (why !== null) return { ok: false, line, why };
    s.lastSeq = checked.seq;
  }
  return { ok: true, state: s };
}
