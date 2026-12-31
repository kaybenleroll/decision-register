// Tool handlers. The tool schemas themselves come from contract/tools.json.
//
// Every tool is one entry in App.handlers (exported as TOOL_HANDLERS after the class) plus
// the App method that serves it; IMPLEMENTED and HOOK_FACING are derived from that table.

import { randomBytes } from "node:crypto";
import { join } from "node:path";

import contract from "../../../contract/tools.json" with { type: "json" };
import pkg from "../package.json" with { type: "json" };
import { type Classification, classify } from "./classifier.ts";
import { type Env, envSessionId, processEnv, projectDir } from "./config.ts";
import {
  DecisionLog,
  type LogMode,
  type LogState,
  type ReopenRecord,
} from "./declog.ts";
import { type Clock, type Fs, realClock, realFs } from "./io.ts";
import { Journal } from "./journal.ts";
import { describeError, log } from "./log.ts";
import {
  ClaimError,
  type Claims,
  claim,
  newClaims,
  ownerAlive,
  pidPath,
  readPid,
  removeFile,
} from "./pidfile.ts";
import {
  type Actor,
  type Answer,
  type Counts,
  ID_PATTERN,
  type Item,
  isNonblank,
  isOpen,
  isValidId,
  type Kind,
  makeAnswer,
  type NewItem,
  parseActor,
  parseKind,
  Register,
  RegisterError,
} from "./register.ts";
import { type Replayed, replay } from "./replay.ts";
import {
  archiveJournal,
  type SuspendedBy,
  scanSuspended,
  scanUnfinished,
} from "./store.ts";

export type JsonObject = Record<string, unknown>;

const TOOL_SCHEMA = 7;
const JOURNAL_SCHEMA = 3;
/** Harness-injected subagent hand-back prompts start with exactly this (REQ-41). */
const AGENT_MESSAGE_PREFIX = "<agent-message ";
/**
 * Harness-injected background task notifications start, at character 0, with
 * `<task-notification` and then `>` or a whitespace character (REQ-41).
 */
const TASK_NOTIFICATION_PREFIX = /^<task-notification[>\s]/;

/** A prompt that begins with this is a typed plugin command, not a user prompt (REQ-41). */
const COMMAND_PREFIX = "/decision-register:";

/** Background task types whose completion the model is waiting for (REQ-43); shells do not count. */
const AWAITED_TASK_TYPES: readonly unknown[] = ["subagent", "workflow"];

/** True when the Stop hook's `background_tasks` JSON string lists an awaited task; unreadable is false. */
function isWaiting(tasks: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(tasks);
  } catch {
    return false;
  }
  return (
    Array.isArray(parsed) &&
    parsed.some((t) => isObject(t) && AWAITED_TASK_TYPES.includes(t["type"]))
  );
}

/** The restart notice (REQ-13): shown to the user and given to the model. */
const RESTART_NOTICE =
  "Decision register: an unfinished interview from this session is not live, so the finish gate is off. Ask the user whether to resume it or discard it; do neither without their answer.";

/** True for a prompt the harness injected, which is not a user prompt (REQ-41). */
function isHarnessInjected(prompt: string): boolean {
  return (
    prompt.startsWith(AGENT_MESSAGE_PREFIX) ||
    TASK_NOTIFICATION_PREFIX.test(prompt)
  );
}

/** The outcome of a tools/call: text plus the isError flag. */
export interface ToolResult {
  text: string;
  isError: boolean;
}

/** A domain failure; becomes an `isError: true` result, never a JSON-RPC error. */
class ToolError extends Error {}

const bad = (msg: string): ToolError =>
  new ToolError(`invalid arguments: ${msg}`);

export const isObject = (v: unknown): v is JsonObject =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function checkKnown(args: JsonObject, allowed: readonly string[]): void {
  const k = Object.keys(args).find((key) => !allowed.includes(key));
  if (k !== undefined) throw bad(`unknown argument ${k}`);
}

function strArg(args: JsonObject, name: string): string | undefined {
  const v = args[name];
  if (v === undefined) return undefined;
  if (typeof v === "string") return v;
  throw bad(`${name} must be a string`);
}

function required<T>(name: string, v: T | undefined): T {
  if (v === undefined) throw bad(`missing required parameter ${name}`);
  return v;
}

function textArg(args: JsonObject, name: string): string {
  const s = required(name, strArg(args, name));
  if (!isNonblank(s)) throw bad(`${name} must not be blank`);
  return s;
}

function idValue(name: string, s: string): string {
  if (!isValidId(s)) throw bad(`${name} must match ${ID_PATTERN.source}`);
  return s;
}

const idArg = (args: JsonObject, name: string): string =>
  idValue(name, required(name, strArg(args, name)));

function optIdArg(args: JsonObject, name: string): string | null {
  const s = strArg(args, name);
  return s === undefined ? null : idValue(name, s);
}

function actorArg(args: JsonObject, name: string): Actor | undefined {
  const s = strArg(args, name);
  if (s === undefined) return undefined;
  const a = parseActor(s);
  if (a === undefined) throw bad(`${name} must be one of user, model`);
  return a;
}

/**
 * `answer`, `source` and `rationale` go together (REQ-31). Absent entirely gives null
 * unless `mustExist`.
 */
function answerGroup(args: JsonObject, mustExist: boolean): Answer | null {
  const any = ["answer", "source", "rationale"].some((k) =>
    Object.hasOwn(args, k),
  );
  if (!any && !mustExist) return null;
  const answer = strArg(args, "answer");
  const source = actorArg(args, "source");
  const rationale = strArg(args, "rationale");
  if (answer === undefined || source === undefined || rationale === undefined) {
    const missing = (
      [
        ["answer", answer],
        ["source", source],
        ["rationale", rationale],
      ] as const
    )
      .filter(([, v]) => v === undefined)
      .map(([n]) => n);
    throw bad(
      `answer, source and rationale are required together; missing ${missing.join(", ")}`,
    );
  }
  const r = makeAnswer(answer, source, rationale);
  if (!r.ok) throw bad(`${r.param} ${r.why}`);
  return r.answer;
}

function toolSchemaArg(args: JsonObject): number {
  const ts = required("tool_schema", args["tool_schema"]);
  if (typeof ts !== "number" || !Number.isInteger(ts) || ts < 1) {
    throw bad("tool_schema must be an integer >= 1");
  }
  return ts;
}

/** The `items` counts object of `status` and `resume`. */
function countsJson(c: Counts): JsonObject {
  return {
    open: c.open,
    resolved: c.resolved,
    parked: c.parked,
    stale: c.stale,
  };
}

function itemJson(i: Item): JsonObject {
  const s = i.status;
  const answered =
    s.kind === "Resolved" || s.kind === "Stale" ? s.answer : null;
  const parked = s.kind === "Parked" ? s : null;
  return {
    id: i.id,
    kind: i.kind,
    text: i.text,
    parent: i.parent,
    depends_on: i.dependsOn,
    status: s.kind,
    answer: answered?.text ?? null,
    source: answered?.source ?? null,
    rationale: answered?.rationale ?? null,
    parked_by: parked?.by ?? null,
    park_reason: parked?.reason ?? null,
    recommendation: i.recommendation,
  };
}

/** `iv-YYYYMMDDTHHMMSSZ-<8 hex>`. */
function newInterviewId(clock: Clock): string {
  const stamp = new Date(clock())
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+/, "");
  return `iv-${stamp}-${randomBytes(4).toString("hex")}`;
}

type State = "none" | "pending" | "active" | "complete";
type Route = "hook" | "begin_interview" | "implicit";

/** Skill names that start a pending interview by the hook route (REQ-24, exact match). */
const LISTED_SKILLS: readonly string[] = ["grill-me", "query-walkthrough"];
/** A parent with at least one child but fewer than this is under-sized (REQ-35). */
const MIN_CHILDREN = 2;
const PROMPT_CAP = 2;
const FINISH_CAP = 8;
const UNLOGGED_CAP = 12;
const VOLUNTEERED_CAP = 4;
/**
 * The flat user-answer allowance when the classifier returned `unknown` (it threw), as
 * distinct from an empty presented list, which gives 1 (REQ-32: "the flat 4").
 */
const UNKNOWN_PRESENTED_ALLOWANCE = 4;
const NOT_FIRING =
  "hooks are not firing: no user prompt has reached the server (REQ-44)";

const truncate = (s: string): string => Array.from(s).slice(0, 120).join("");

/** A tool name: a key of `tools` in contract/tools.json. */
export type ToolName = keyof typeof contract.tools;

/** One tool: who may call it, and what serves it. */
export interface ToolHandler {
  /** `hook`: a call carrying `_meta` `claudecode/toolUseId` is rejected (REQ-40). */
  readonly audience: "hook" | "model";
  readonly run: (app: App, args: JsonObject) => JsonObject;
}

type Run = ToolHandler["run"];
const model = (run: Run): ToolHandler => ({ audience: "model", run });
const hook = (run: Run): ToolHandler => ({ audience: "hook", run });

export class App {
  private readonly fs: Fs;
  private readonly env: Env;
  private readonly clock: Clock;
  private readonly claims: Claims;

  /** Stores the seams only: no I/O, nothing that can throw (the start-up path relies on it). */
  constructor(
    deps: { fs?: Fs; env?: Env; clock?: Clock; claims?: Claims } = {},
  ) {
    this.fs = deps.fs ?? realFs;
    this.env = deps.env ?? processEnv();
    this.clock = deps.clock ?? realClock;
    this.claims = deps.claims ?? newClaims();
  }

  /** The project folder, computed at the call: the working directory may be gone by then. */
  private projectDir(): string {
    return projectDir(this.env);
  }

  /** The session a journal is bound to after replay; null if none or unreadable. */
  private boundTo(id: string): string | null {
    try {
      const text = this.fs.readFileSync(
        join(this.projectDir(), `${id}.jsonl`),
        "utf8",
      );
      const r = replay(text);
      return r.ok ? r.state.sessionId : null;
    } catch {
      return null;
    }
  }
  /** The Stop-message classifier; a field only so a test can make it throw. */
  classifier: typeof classify = classify;
  private register = new Register();
  private reopens: ReopenRecord[] = [];
  private state: State = "none";
  private interviewId: string | null = null;
  private journal: Journal | null = null;
  private declog: DecisionLog | null = null;
  /** The session id the interview is bound to (REQ-26); null when none was known. */
  private boundSession: string | null = null;
  private implicitStart = false;
  /** The skill that started the current interview (its `start` event's skill); null if none or implicit (REQ-15). */
  private ownerSkill: string | null = null;
  /** A prompt arrived while no interview existed (cleared at a start and by a none Stop). */
  private promptSeen = false;
  private hookNotePrompt = 0;
  /** User prompts counted in this interview (REQ-38 stamp clock); journalled by `prompt` events, rebuilt by replay. */
  private promptCount = 0;
  private hookSkillStarted = 0;
  private hookCheckStop = 0;
  /** Recorded from every hook call that carries a session id (REQ-27 rule 1). */
  private lastSeenSessionId: string | null = null;
  private versionMismatch: { plugin: number; server: number } | null = null;
  // status diagnostics (REQ-45): server state, kept across interviews.
  private classifierError: string | null = null;
  private claimError: string | null = null;
  /** Unfinished journals already announced by this process (REQ-13): once each. */
  private readonly announced = new Set<string>();
  // User-answer rule (REQ-32 to 34, 44). Survives an interview start.
  private anyPrompt = false;
  private allowance = 0;
  private used = 0;
  private volunteered = 0;
  private promptSinceStop = false;
  /** The latest prompt received was a typed plugin command (its allowance is zero). */
  private lastPromptWasCommand = false;
  private presented = new Set<string>();
  private presentedUnknown = false;
  // Block caps (REQ-42), per interview.
  private blocks = { prompt: 0, finish: 0, unlogged: 0 };
  /** The REQ-94 pause flag: check_stop never blocks while it is set. Journalled, per interview. */
  private paused = false;
  /** The most recent typed command's outcome (REQ-98); server state, never journalled. */
  private lastCommand: {
    name: string;
    args: string;
    ok: boolean;
    errors: string[];
  } | null = null;

  /** The session id of the latest hook call that carried one (REQ-27 rule 1). */
  get lastSeen(): string | null {
    return this.lastSeenSessionId;
  }

  /** Runs a tool. `null` means the tool name is unknown (a protocol error). */
  call(name: string, args: unknown, modelFacing: boolean): ToolResult | null {
    // Own keys only, so `toString` and the like are unknown tools, not Object.prototype.
    if (!Object.hasOwn(TOOL_HANDLERS, name)) return null;
    const handler = TOOL_HANDLERS[name as ToolName];
    if (handler.audience === "hook" && modelFacing) {
      return {
        text: `${name} is hook-facing: a call carrying _meta claudecode/toolUseId is rejected`,
        isError: true,
      };
    }
    try {
      if (!isObject(args)) throw bad("arguments must be an object");
      return {
        text: JSON.stringify(handler.run(this, args)),
        isError: false,
      };
    } catch (e) {
      if (e instanceof ToolError || e instanceof RegisterError) {
        return { text: e.message, isError: true };
      }
      throw e;
    }
  }

  /** The tool table, exported as TOOL_HANDLERS: here so its entries may call private methods. */
  static readonly handlers: Record<ToolName, ToolHandler> = {
    begin_interview: model((app, args) => app.beginInterview(args)),
    log_item: model((app, args) => app.logItem(args)),
    resolve: model((app, args) => app.resolve(args)),
    park: model((app, args) => app.park(args)),
    reopen: model((app, args) => app.reopen(args)),
    status: model((app, args) => app.status(args)),
    note_prompt: hook((app, args) => app.notePrompt(args)),
    skill_started: hook((app, args) => app.skillStarted(args)),
    check_stop: hook((app, args) => app.checkStopAndFlush(args)),
    end_interview: model((app, args) => app.endInterview(args)),
    resume: model((app, args) => app.resume(args)),
    discard: model((app, args) => app.discard(args)),
    suspend: hook((app, args) => app.suspendCommand(args)),
    restore: hook((app, args) => app.restoreCommand(args)),
    pause: hook((app, args) => app.pauseCommand(args, true)),
    unpause: hook((app, args) => app.pauseCommand(args, false)),
    defer: hook((app, args) => app.deferCommand(args)),
  };

  private newJournal(id: string, seq = 0): Journal {
    return new Journal(id, seq, {
      dir: this.projectDir(),
      fs: this.fs,
      clock: this.clock,
      claims: this.claims,
    });
  }

  private newDecisionLog(id: string): DecisionLog {
    return new DecisionLog(id, { env: this.env, fs: this.fs });
  }

  /** Unfinished journals with no live owner, most recently modified first. */
  private resumable(): { interview_id: string; last_event: number }[] {
    return scanUnfinished(
      this.projectDir(),
      this.interviewId,
      this.fs,
      this.claims,
    )
      .filter((j) => !j.alive)
      .map((j) => ({ interview_id: j.id, last_event: j.lastEvent }));
  }

  /** begin_interview and the item tools are refused while a journal waits (REQ-52). */
  private refuseWhileUnfinished(): void {
    if (
      (this.state === "none" || this.state === "pending") &&
      this.resumable().length > 0
    ) {
      throw new ToolError("unfinished journal: call resume or discard");
    }
  }

  private emit(kind: string, fields: Record<string, unknown>): void {
    this.journal?.append(kind, fields);
  }

  /** The `resolve` event, written by both `resolve` and an answered `log_item`. */
  private emitResolve(id: string, answer: Answer): void {
    this.emit("resolve", {
      id,
      answer: answer.text,
      source: answer.source,
      rationale: answer.rationale,
    });
  }

  /** Starts an interview: pending for the hook route, active otherwise. */
  private startInterview(
    route: Route,
    skill: string | null,
    sessionId: string | null,
  ): string {
    let id = newInterviewId(this.clock);
    let journal = this.newJournal(id);
    // The pid file is created exclusively before the first event; a clash draws a new id.
    for (;;) {
      const made = journal.createPidFile();
      if (made === "created") {
        journal.adoptPidFile();
        this.claimError = null;
      } else if (made !== "taken") {
        // Fail open: the interview runs without a pid file (so it looks unowned).
        log("creating the pid file failed", made.failed);
        this.claimError = describeError(made.failed);
      } else {
        id = newInterviewId(this.clock);
        journal = this.newJournal(id);
        continue;
      }
      break;
    }
    this.interviewId = id;
    this.journal = journal;
    this.declog = this.newDecisionLog(id);
    this.implicitStart = route === "implicit";
    this.ownerSkill = skill;
    this.state = route === "hook" ? "pending" : "active";
    // The prompt before the start counts once; earlier inactive ones are not counted.
    const promptCount = this.promptSeen ? 1 : 0;
    this.hookNotePrompt = promptCount;
    this.promptCount = promptCount;
    this.hookSkillStarted = route === "hook" ? 1 : 0;
    this.hookCheckStop = 0;
    this.promptSeen = false;
    this.blocks = { prompt: 0, finish: 0, unlogged: 0 };
    this.paused = false;
    const session =
      sessionId ?? this.lastSeenSessionId ?? envSessionId(this.env);
    this.boundSession = session;
    this.emit("start", {
      interview_id: id,
      route,
      skill,
      session_id: session,
      implicit: route === "implicit",
      prompt_count: promptCount,
    });
    // The file is created with its first event; later events are write-behind.
    journal.flush();
    return id;
  }

  /** Open, Stale and model-parked items: what `end_interview` calls open (REQ-23). */
  private openItems(): Item[] {
    return this.register.ordered().filter((i) => isOpen(i.status));
  }

  /** Whether any item is not Resolved: Open, Stale or Parked by anyone (REQ-95). */
  private hasUnresolved(): boolean {
    const c = this.register.counts();
    return c.open + c.parked + c.stale > 0;
  }

  /** Writes (replaces) the decision log from the current state (REQ-23, REQ-62). */
  private writeLog(
    state: LogState,
    mode: LogMode,
    endKind: string,
    note: string | null,
  ): void {
    if (this.declog === null || this.interviewId === null) return;
    this.journal?.flush(); // so the logged position is durable
    this.declog.write({
      interviewId: this.interviewId,
      journalPosition: this.journal?.seq ?? 0,
      state,
      mode,
      endKind,
      implicitStart: this.implicitStart,
      note,
      items: this.register.list(),
      reopens: this.reopens,
      hookHealth: {
        note_prompt: this.hookNotePrompt,
        skill_started: this.hookSkillStarted,
        check_stop: this.hookCheckStop,
      },
    });
  }

  /**
   * Ends the interview: the `end` event, the journal archived, the decision log written,
   * then the live state back to `none` (runtime.md "Interview ends and server exit").
   * Returns the log path (null if it could not be written).
   */
  private finish(
    endKind: string,
    journalMode: "register" | "plain" | "not_engaged",
    reason: string | null,
    note: string | null,
  ): string | null {
    const logMode: LogMode =
      journalMode === "not_engaged" ? "not engaged" : journalMode;
    this.emit("end", { end_kind: endKind, mode: journalMode, reason });
    this.journal?.archive();
    this.journal?.removePidFile();
    this.writeLog("ended", logMode, endKind, note);
    const path = this.declog?.path ?? null;
    this.resetInterview();
    return path;
  }

  /** Back to no interview: the in-memory interview fields are cleared. */
  private resetInterview(): void {
    this.register = new Register();
    this.reopens = [];
    this.state = "none";
    this.interviewId = null;
    this.journal = null;
    this.declog = null;
    this.boundSession = null;
    this.implicitStart = false;
    this.ownerSkill = null;
    this.hookNotePrompt = 0;
    this.promptCount = 0;
    this.hookSkillStarted = 0;
    this.hookCheckStop = 0;
    this.paused = false;
  }

  /**
   * Suspends an active or complete interview (REQ-95): the `suspend` event, the journal
   * flushed, the decision log marked suspended, the pid file removed, the live state
   * `none`. No `end` event and the journal stays where it is. Returns false, with nothing
   * changed, when the journal cannot be written (the interview stays live).
   */
  private suspendInterview(by: SuspendedBy): boolean {
    this.emit("suspend", { by });
    this.journal?.flush();
    if (this.journal?.writeError != null) {
      // Not on disk: the journal would not say suspended, so refuse and stay live.
      this.journal.retractLast();
      return false;
    }
    this.writeLog(
      "suspended",
      "register",
      "none",
      `suspended by ${by === "user" ? "the user" : "a session change"}`,
    );
    this.journal?.removePidFile();
    this.resetInterview();
    return true;
  }

  /**
   * Graceful exit on stdin EOF (runtime.md "Interview ends and server exit"): pending is
   * stood down, complete is ended (suspended instead when an item is not Resolved,
   * REQ-23), an active interview keeps its journal unfinished
   * (pid file removed, log flagged `interrupted`), none does nothing.
   */
  onEof(): void {
    if (this.state === "pending") {
      this.finish(
        "stood_down",
        "not_engaged",
        "server exit while pending",
        "server exited before the skill engaged",
      );
    } else if (this.state === "complete") {
      if (this.hasUnresolved()) {
        // REQ-23 (amended): a complete interview with an item not Resolved is
        // suspended on exit, so it can be restored; it is not archived.
        this.suspendInterview("session_change");
      } else {
        this.finish("ended_after_completion", "register", "server exit", null);
      }
    } else if (this.state === "active") {
      this.writeLog(
        "active",
        "register",
        "interrupted",
        "interrupted: the server exited while the interview was running",
      );
      this.journal?.removePidFile();
    }
  }

  /**
   * REQ-26: a hook call whose session id differs from the bound one suspends the
   * interview if it is active or complete with an item not Resolved (REQ-95), else ends it
   * (normal, "ended after completion", or stood down if pending); the caller then
   * behaves as with no interview. An interview with no bound
   * session is bound to this call's id instead, and that is not a session change.
   */
  private sessionChange(sessionId: string): void {
    if (this.state === "none") return;
    if (this.boundSession === null) {
      this.boundSession = sessionId;
      return;
    }
    if (sessionId === this.boundSession) return;
    if (this.state === "pending") {
      this.finish(
        "stood_down",
        "not_engaged",
        "session change",
        "session changed before the skill engaged",
      );
    } else if (this.hasUnresolved()) {
      this.suspendInterview("session_change");
    } else if (this.state === "complete") {
      this.finish("ended_after_completion", "register", "session change", null);
    } else {
      this.finish("normal", "register", "session change", null);
    }
  }

  private endInterview(args: JsonObject): JsonObject {
    checkKnown(args, ["mode", "abandon", "reason"]);
    const mode = strArg(args, "mode");
    const abandon = args["abandon"];
    const reason = strArg(args, "reason");
    if (mode !== undefined) {
      if (mode !== "plain") throw bad("mode must be plain");
      if (abandon !== undefined || reason !== undefined) {
        throw bad("mode plain takes no abandon or reason");
      }
    } else if (abandon !== undefined) {
      if (abandon !== true) throw bad("abandon must be true");
      if (reason === undefined) throw bad("abandon requires reason");
    }
    if (reason !== undefined) {
      if (!isNonblank(reason)) throw bad("reason must not be blank");
      if (abandon === undefined) throw bad("reason requires abandon");
    }
    const id = this.interviewId;
    if (this.state === "none" || id === null) {
      throw new ToolError("no interview to end");
    }
    if (this.state === "pending") {
      if (mode !== "plain") {
        throw new ToolError("pending interview: use mode plain");
      }
      const path = this.finish(
        "stood_down",
        "plain",
        "end_interview mode plain",
        "skill ran in plain mode",
      );
      return this.endResult(id, "stood_down", path);
    }
    if (mode === "plain") {
      throw new ToolError("mode plain applies only to a pending interview");
    }
    if (this.state === "complete") {
      if (abandon === true) {
        throw new ToolError("nothing is open: abandon is not needed");
      }
      const path = this.finish(
        "ended_after_completion",
        "register",
        null,
        null,
      );
      return this.endResult(id, "ended_after_completion", path);
    }
    const open = this.openItems();
    if (abandon === true) {
      if (open.length === 0) {
        throw new ToolError("nothing is open: abandon is not needed");
      }
      const path = this.finish(
        "ended_incomplete_by_model",
        "register",
        reason ?? "",
        "ended incomplete by the model",
      );
      return this.endResult(id, "ended_incomplete_by_model", path);
    }
    if (open.length > 0) {
      const names = open.map((i) => i.id).join(", ");
      throw new ToolError(
        `items are still open: ${names}; resolve or park them, or pass abandon true with a reason`,
      );
    }
    const path = this.finish("normal", "register", null, null);
    return this.endResult(id, "normal", path);
  }

  /**
   * Picks the journal `resume` or `discard` acts on (REQ-52). Errors, in order: wrong
   * state; for an id, live-owned or unknown; without one, none or several.
   */
  private pickUnfinished(
    args: JsonObject,
    allowed: readonly string[],
    { forDiscard = false }: { forDiscard?: boolean } = {},
  ): string {
    checkKnown(args, allowed);
    const id = optIdArg(args, "id");
    if (this.state === "active" || this.state === "complete") {
      throw new ToolError(`wrong state: ${this.state}`);
    }
    const all = scanUnfinished(
      this.projectDir(),
      this.interviewId,
      this.fs,
      this.claims,
    );
    if (id !== null) {
      const sus = scanSuspended(
        this.projectDir(),
        this.interviewId,
        this.fs,
        this.claims,
      ).find((j) => j.id === id);
      if (sus !== undefined) {
        if (!forDiscard) {
          throw new ToolError(`suspended journal: call restore: ${id}`);
        }
        if (sus.alive) throw new ToolError(`journal is live-owned: ${id}`);
        return id;
      }
      const found = all.find((j) => j.id === id);
      if (found === undefined && id !== this.interviewId) {
        throw new ToolError(`unknown interview id: ${id}`);
      }
      if (found === undefined || found.alive) {
        throw new ToolError(`journal is live-owned: ${id}`);
      }
      return id;
    }
    const dead = all.filter((j) => !j.alive);
    const first = dead[0];
    if (first === undefined) throw new ToolError("no unfinished journal");
    if (dead.length > 1) {
      const ids = dead.map((j) => j.id).join(", ");
      throw new ToolError(`several unfinished journals: ${ids}`);
    }
    return first.id;
  }

  /** `discard`: archives an unfinished journal and starts nothing (REQ-52). */
  private discard(args: JsonObject): JsonObject {
    const id = this.pickUnfinished(args, ["id"], { forDiscard: true });
    try {
      archiveJournal(this.projectDir(), id, this.fs);
    } catch (e) {
      log("archive failed", e);
      throw new ToolError(`cannot archive ${id}: ${describeError(e)}`);
    }
    return { interview_id: id, archived: true };
  }

  /**
   * `resume` (REQ-52): claims the journal's pid file (rename-aside, verify, exclusive
   * create), replays it, rebinds to last_seen_session_id and returns to `active`. A
   * replay failure removes the new pid file and leaves the journal unfinished. A pending
   * interview is stood down once the resume has succeeded.
   */
  private resume(args: JsonObject): JsonObject {
    // Argument errors come in the order id, skill, then state (as pickUnfinished checks id first).
    checkKnown(args, ["id", "skill"]);
    optIdArg(args, "id");
    const skill = args["skill"] === undefined ? null : textArg(args, "skill");
    const id = this.pickUnfinished(args, ["id", "skill"]);
    const s = this.claimAndReplay(id);
    this.adopt(id, s, skill === null ? s.skill : skill, "resume", { skill });
    this.restorePresented(s);
    return {
      interview_id: id,
      state: "active",
      last_event: s.lastSeq,
      items: countsJson(s.register.counts()),
    };
  }

  /**
   * After a `resume` (not `restore`), the journal's presented items that are still Open or
   * Stale count once (REQ-32): towards the current prompt's allowance if the latest prompt
   * is a user prompt (never lowered, spent points stay spent), else towards the next one.
   */
  private restorePresented(s: Replayed): void {
    const ids = s.register
      .ordered()
      .filter(
        (i) =>
          s.presented.has(i.id) &&
          (i.status.kind === "Open" || i.status.kind === "Stale"),
      )
      .map((i) => i.id);
    if (this.anyPrompt && !this.lastPromptWasCommand) {
      this.allowance = Math.max(this.allowance, 1, ids.length);
    } else {
      for (const id of ids) this.presented.add(id);
    }
  }

  /**
   * Claims the pid file (rename-aside, verify, exclusive create), then replays the
   * journal. A failure removes the new pid file, so the journal stays as it was. A torn
   * final line is cut off so the next event does not glue to it. Shared by `resume` and
   * `restore`.
   */
  private claimAndReplay(id: string, recheckOwner = false): Replayed {
    const dir = this.projectDir();
    const pid = pidPath(dir, id);
    try {
      const seen = readPid(pid, this.fs);
      // A suspended journal has no pid file, so a live owner's file now there is a competitor
      // that won since the scan: refuse (a dead owner's stale file is still taken over).
      if (recheckOwner && ownerAlive(seen, this.claims.holds(id))) {
        throw new ClaimError("journal already claimed");
      }
      claim(dir, id, seen, undefined, undefined, this.fs);
      this.claimError = null;
    } catch (e) {
      if (e instanceof ClaimError) throw new ToolError(e.message);
      // A ClaimFsError names the fs failure (code and syscall), not "already claimed".
      log("claim failed", e);
      this.claimError = describeError(e);
      throw new ToolError(`cannot claim ${id}: ${describeError(e)}`);
    }
    const file = join(dir, `${id}.jsonl`);
    let result: ReturnType<typeof replay>;
    let text = "";
    try {
      text = this.fs.readFileSync(file, "utf8");
      result = replay(text);
    } catch (e) {
      removeFile(pid, this.fs);
      throw new ToolError(`cannot read ${id}: ${describeError(e)}`);
    }
    if (!result.ok) {
      removeFile(pid, this.fs);
      throw new ToolError(
        `replay failed at line ${result.line}: ${result.why}`,
      );
    }
    try {
      if (text !== "" && !text.endsWith("\n")) {
        this.fs.truncateSync(
          file,
          Buffer.byteLength(text.slice(0, text.lastIndexOf("\n") + 1)),
        );
      }
    } catch (e) {
      // fail open: the append below may then fail and set write_error
      log("truncating the torn final line failed", e);
    }
    return result.state;
  }

  /**
   * Takes over a claimed and replayed journal as the live `active` interview, bound to
   * the last session id seen, and writes the `resume` or `restore` event. A pending
   * interview is stood down first (it holds no items).
   */
  private adopt(
    id: string,
    s: Replayed,
    owner: string | null,
    kind: "resume" | "restore",
    fields: Record<string, unknown>,
  ): void {
    if (this.state === "pending") {
      const why = `replaced by ${kind}`;
      this.finish("stood_down", "not_engaged", why, why);
    }
    this.register = s.register;
    this.reopens = s.reopens;
    this.interviewId = id;
    const journal = this.newJournal(id, s.lastSeq);
    journal.adoptPidFile();
    this.journal = journal;
    this.declog = this.newDecisionLog(id);
    this.state = "active";
    this.implicitStart = s.implicit;
    // The skill the caller names is the owner; else the journal's last recorded owner.
    this.ownerSkill = owner;
    this.boundSession = this.lastSeenSessionId;
    this.promptSeen = false;
    this.hookNotePrompt = s.hookNotePrompt;
    this.promptCount = s.promptCount;
    this.hookSkillStarted = s.hookSkillStarted;
    this.hookCheckStop = s.hookCheckStop;
    this.blocks = { ...s.blocks };
    // restore clears the pause flag (REQ-96); resume of a crash-unfinished journal keeps it.
    this.paused = kind === "resume" && s.paused;
    this.emit(kind, {
      session_id: this.lastSeenSessionId,
      from_seq: s.lastSeq,
      ...fields,
    });
    journal.flush();
  }

  /** Records a typed command's outcome for `status.last_command` (REQ-98). */
  private recordCommand(
    name: string,
    args: string,
    errors: readonly string[],
  ): JsonObject {
    this.lastCommand = {
      name,
      args,
      ok: errors.length === 0,
      errors: [...errors],
    };
    return {};
  }

  /**
   * Hook-facing `suspend` (REQ-95): an active or complete interview with an item not
   * Resolved is suspended by the user; otherwise `nothing to suspend` goes to
   * `status.last_command`. The result is always `{}`.
   */
  private suspendCommand(args: JsonObject): JsonObject {
    checkKnown(args, ["session_id"]);
    const sessionId = textArg(args, "session_id");
    this.sessionChange(sessionId);
    this.lastSeenSessionId = sessionId;
    if (
      (this.state === "active" || this.state === "complete") &&
      this.hasUnresolved()
    ) {
      if (!this.suspendInterview("user")) {
        return this.recordCommand("suspend", "", ["journal write failed"]);
      }
      return this.recordCommand("suspend", "", []);
    }
    return this.recordCommand("suspend", "", ["nothing to suspend"]);
  }

  /**
   * Hook-facing `pause` and `unpause` (REQ-94): only an `active` interview, and only a
   * change of the flag, writes the event; every refusal goes to `status.last_command`.
   * The result is always `{}`.
   */
  private pauseCommand(args: JsonObject, pause: boolean): JsonObject {
    checkKnown(args, ["session_id"]);
    const sessionId = textArg(args, "session_id");
    this.sessionChange(sessionId);
    this.lastSeenSessionId = sessionId;
    const name = pause ? "pause" : "unpause";
    if (this.state !== "active") {
      return this.recordCommand(name, "", ["interview not active"]);
    }
    if (this.paused === pause) {
      return this.recordCommand(name, "", [
        pause ? "already paused" : "not paused",
      ]);
    }
    this.paused = pause;
    this.emit(name, {});
    return this.recordCommand(name, "", []);
  }

  /**
   * Hook-facing `defer` (REQ-97): parks the named items (or `all` Open, Stale and
   * model-Parked ones) with `parked_by: user`, stamped with the prompt count. Partial
   * success: each bad id is listed in `status.last_command.errors`. Outside the answer
   * budget. The result is always `{}`.
   */
  private deferCommand(args: JsonObject): JsonObject {
    checkKnown(args, ["session_id", "args"]);
    const sessionId = textArg(args, "session_id");
    const typed = required("args", strArg(args, "args"));
    this.sessionChange(sessionId);
    this.lastSeenSessionId = sessionId;
    if (this.state === "complete") {
      return this.recordCommand("defer", typed, ["nothing to defer"]);
    }
    if (this.state !== "active") {
      return this.recordCommand("defer", typed, ["interview not active"]);
    }
    const tokens = typed.split(/[\s,]+/).filter((t) => t !== "");
    let ids = [...new Set(tokens)];
    if (tokens.length === 1 && tokens[0] === "all") {
      ids = this.register
        .list()
        .filter((i) => isOpen(i.status))
        .map((i) => i.id);
      if (ids.length === 0) {
        return this.recordCommand("defer", typed, ["nothing to defer"]);
      }
    } else if (ids.length === 0) {
      return this.recordCommand("defer", typed, ["no item ids given"]);
    }
    const errors: string[] = [];
    for (const id of ids) {
      try {
        if (!isValidId(id)) throw new RegisterError(`no such item: ${id}`);
        this.register.assertParkable(id);
        const reason = "deferred by the user";
        this.register.park(id, "user", reason, this.promptCount);
        this.emit("park", {
          id,
          reason,
          parked_by: "user",
          prompts: this.promptCount,
        });
      } catch (e) {
        if (!(e instanceof RegisterError)) throw e;
        errors.push(e.message);
      }
    }
    return this.recordCommand("defer", typed, errors);
  }

  /** Hook-facing `restore` (REQ-96). Refusals go to `status.last_command`; result `{}`. */
  private restoreCommand(args: JsonObject): JsonObject {
    checkKnown(args, ["session_id", "id"]);
    const sessionId = textArg(args, "session_id");
    // The hook syntax cannot omit `id`, so a bare command sends "": empty or blank is absent.
    // A malformed id is a refusal in last_command, after the session-change check.
    const rawId = strArg(args, "id");
    let wanted: string | null = null;
    let badId = false;
    if (rawId !== undefined && rawId.trim() !== "") {
      if (isValidId(rawId)) wanted = rawId;
      else badId = true;
    }
    this.sessionChange(sessionId);
    this.lastSeenSessionId = sessionId;
    const shown = badId ? (rawId ?? "") : (wanted ?? "");
    const refuse = (msg: string): JsonObject =>
      this.recordCommand("restore", shown, [msg]);
    if (badId) return refuse(`id must match ${ID_PATTERN.source}`);
    if (this.state === "active" || this.state === "complete") {
      return refuse("interview active: suspend or end it first");
    }
    const all = scanSuspended(
      this.projectDir(),
      this.interviewId,
      this.fs,
      this.claims,
    );
    let id: string;
    if (wanted !== null) {
      const found = all.find((j) => j.id === wanted);
      if (found === undefined) return refuse(`unknown suspended id: ${wanted}`);
      if (found.alive) return refuse(`journal is live-owned: ${wanted}`);
      id = wanted;
    } else {
      // Only restorable journals count: one live-owned by another server is not a choice.
      const free = all.filter((j) => !j.alive);
      const first = free[0];
      if (first === undefined) {
        const held = all[0];
        return refuse(
          held === undefined
            ? "no suspended journal"
            : `journal is live-owned: ${held.id}`,
        );
      }
      if (free.length > 1) {
        return refuse(
          `several suspended journals: ${free.map((j) => j.id).join(", ")}`,
        );
      }
      id = first.id;
    }
    try {
      const s = this.claimAndReplay(id, true);
      this.adopt(id, s, s.skill, "restore", {});
    } catch (e) {
      if (e instanceof ToolError) return refuse(e.message);
      throw e;
    }
    return this.recordCommand("restore", shown, []);
  }

  private endResult(
    id: string,
    endKind: string,
    path: string | null,
  ): JsonObject {
    return {
      interview_id: id,
      state: "ended",
      end_kind: endKind,
      decision_log: path ?? "",
    };
  }

  /** A successful mutating call engages a pending interview and wakes a complete one. */
  private engage(via: string): void {
    if (this.state === "pending") {
      this.state = "active";
      this.emit("engage", { via, skill: null });
    } else if (this.state === "complete") {
      this.state = "active";
      // A pause does not outlive completion: waking the interview clears it (REQ-94).
      this.paused = false;
    }
  }

  private beginInterview(args: JsonObject): JsonObject {
    checkKnown(args, ["tool_schema", "skill", "mode"]);
    const ts = toolSchemaArg(args);
    const skill = textArg(args, "skill");
    if (required("mode", strArg(args, "mode")) !== "register") {
      throw bad("mode must be register");
    }
    if (ts !== TOOL_SCHEMA) {
      this.versionMismatch = { plugin: ts, server: TOOL_SCHEMA };
      throw new ToolError(
        `tool_schema mismatch: plugin ${ts}, server ${TOOL_SCHEMA}`,
      );
    }
    this.refuseWhileUnfinished();
    this.versionMismatch = null;
    if (this.state === "none") {
      const id = this.startInterview("begin_interview", skill, null);
      return { interview_id: id, state: "active", existing: false };
    }
    // An existing interview: engage it if pending, and CLAIM it for this skill when it is
    // pending under another skill or has no owner (an implicit start). An active interview
    // owned by another skill is left alone: the caller is a guest (REQ-15). One `engage`
    // event records the engage or claim; its `skill` is the claimant, else null.
    const claims =
      this.ownerSkill === null ||
      (this.state === "pending" && this.ownerSkill !== skill);
    if (claims) this.ownerSkill = skill;
    if (this.state === "pending" || claims) {
      if (this.state === "pending") this.state = "active";
      this.emit("engage", {
        via: "begin_interview",
        skill: claims ? skill : null,
      });
    }
    return {
      interview_id: this.interviewId,
      state: this.state === "complete" ? "complete" : "active",
      existing: true,
    };
  }

  /** The user-answer rule for a resolve or park by the user (REQ-32, 33, 44). */
  private checkBudget(): void {
    if (!this.anyPrompt) throw new ToolError(NOT_FIRING);
    if (this.used >= this.allowance) {
      throw new ToolError(
        `user-answer budget spent: ${this.used} of ${this.allowance} used for the current user prompt`,
      );
    }
  }

  /** Rules for a volunteered user answer in log_item (REQ-32). */
  private checkVolunteered(): void {
    if (!this.anyPrompt) throw new ToolError(NOT_FIRING);
    if (!this.promptSinceStop) {
      throw new ToolError(
        "no user prompt since the last Stop check: a volunteered user answer needs a new prompt",
      );
    }
    if (this.volunteered >= VOLUNTEERED_CAP) {
      throw new ToolError(
        `volunteered-answer cap reached: ${VOLUNTEERED_CAP} per user prompt`,
      );
    }
  }

  private logItem(args: JsonObject): JsonObject {
    checkKnown(args, [
      "id",
      "kind",
      "text",
      "parent",
      "depends_on",
      "answer",
      "source",
      "rationale",
      "recommendation",
    ]);
    const id = optIdArg(args, "id");
    const kind: Kind | undefined = parseKind(
      required("kind", strArg(args, "kind")),
    );
    if (kind === undefined)
      throw bad("kind must be one of question, subquestion, decision");
    const text = textArg(args, "text");
    const parent = optIdArg(args, "parent");
    const rawDeps = args["depends_on"];
    let dependsOn: string[] = [];
    if (rawDeps !== undefined) {
      if (!Array.isArray(rawDeps))
        throw bad("depends_on must be an array of ids");
      dependsOn = rawDeps.map((v: unknown) => {
        if (typeof v !== "string")
          throw bad("depends_on must be an array of ids");
        return idValue("depends_on", v);
      });
    }
    const answer = answerGroup(args, false);
    const recommendation =
      args["recommendation"] === undefined
        ? null
        : textArg(args, "recommendation");
    const item: NewItem = {
      id,
      kind,
      text,
      parent,
      dependsOn,
      answer,
      recommendation,
    };
    this.refuseWhileUnfinished();
    // Rule errors, in contract order, leave the state untouched.
    this.register.checkLog(item);
    if (answer !== null) {
      if (kind === "decision" && answer.source === "model") {
        throw new ToolError(
          `decision item can be answered by the user only: ${id ?? "(new item)"}`,
        );
      }
      if (answer.source === "user") this.checkVolunteered();
    }
    const logged = this.register.log(item);
    if (this.state === "none") {
      this.startInterview("implicit", null, null);
    } else {
      this.engage("log_item");
    }
    if (answer?.source === "user") this.volunteered += 1;
    this.emit("item", {
      id: logged.id,
      item_kind: kind,
      text,
      parent,
      depends_on: dependsOn,
      ...(recommendation === null ? {} : { recommendation }),
    });
    if (answer !== null) this.emitResolve(logged.id, answer);
    return { id: logged.id, status: logged.status };
  }

  private resolve(args: JsonObject): JsonObject {
    checkKnown(args, ["id", "answer", "source", "rationale"]);
    const id = idArg(args, "id");
    const answer = answerGroup(args, true);
    if (answer === null) throw bad("answer, source and rationale are required");
    this.refuseWhileUnfinished();
    const item = this.register.assertResolvable(id);
    if (answer.source === "model") {
      this.register.assertParkStampPassed(item, this.promptCount, "resolve");
      if (item.kind === "decision") {
        throw new ToolError(
          `decision item can be answered by the user only: ${id}`,
        );
      }
      const children = this.register.childCount(id);
      if (children > 0 && children < MIN_CHILDREN) {
        throw new ToolError(
          `parent ${id} has ${children} child item(s), fewer than ${MIN_CHILDREN}: only the user may resolve it (REQ-35)`,
        );
      }
    } else {
      this.checkBudget();
    }
    this.register.resolve(id, answer);
    if (answer.source === "user") this.used += 1;
    this.engage("resolve");
    this.emitResolve(id, answer);
    return { id, status: "Resolved" };
  }

  private park(args: JsonObject): JsonObject {
    checkKnown(args, ["id", "reason", "parked_by"]);
    const id = idArg(args, "id");
    const reason = textArg(args, "reason");
    const by = required("parked_by", actorArg(args, "parked_by"));
    this.refuseWhileUnfinished();
    const item = this.register.assertParkable(id);
    if (by === "model") {
      if (item.kind === "decision") {
        throw new ToolError(
          `decision item can be parked by the user only: ${id}`,
        );
      }
    } else {
      this.checkBudget();
    }
    this.register.park(id, by, reason, this.promptCount);
    if (by === "user") this.used += 1;
    this.engage("park");
    this.emit("park", {
      id,
      reason,
      parked_by: by,
      prompts: this.promptCount,
    });
    return { id, status: "Parked" };
  }

  private reopen(args: JsonObject): JsonObject {
    checkKnown(args, ["id", "reason"]);
    const id = idArg(args, "id");
    const reason = textArg(args, "reason");
    this.refuseWhileUnfinished();
    const stale = this.register.reopen(id, this.promptCount);
    this.engage("reopen");
    this.reopens.push({ id, reason, stale });
    this.emit("reopen", { id, reason, stale });
    return { id, status: "Open", stale };
  }

  private status(args: JsonObject): JsonObject {
    checkKnown(args, []);
    return {
      server_version: pkg.version,
      tool_schema: TOOL_SCHEMA,
      journal_schema: JOURNAL_SCHEMA,
      state: this.state,
      interview_id: this.interviewId,
      owner_skill: this.ownerSkill,
      items: countsJson(this.register.counts()),
      tree: this.register.ordered().map(itemJson),
      hook_health: {
        note_prompt: this.hookNotePrompt,
        skill_started: this.hookSkillStarted,
        check_stop: this.hookCheckStop,
        prompt_seen: this.promptSeen,
      },
      last_event: this.journal?.seq ?? 0,
      resumable: this.resumable(),
      version_mismatch:
        this.versionMismatch === null
          ? null
          : {
              plugin_tool_schema: this.versionMismatch.plugin,
              server_tool_schema: this.versionMismatch.server,
            },
      decision_log: this.declog?.written ? this.declog.path : null,
      write_error: this.journal?.writeError ?? this.declog?.writeError ?? null,
      suspended: scanSuspended(
        this.projectDir(),
        this.interviewId,
        this.fs,
        this.claims,
      ).map((j) => ({
        interview_id: j.id,
        last_event: j.lastEvent,
        suspended_by: j.by,
        suspended_at: j.at,
      })),
      last_command: this.lastCommand,
      paused: this.paused,
      classifier_error: this.classifierError,
      claim_error: this.claimError,
    };
  }

  /**
   * Hook-facing. Always records the session id; a user prompt resets the per-prompt
   * allowance, volunteered count and block count (REQ-32, 42). A harness-injected
   * prompt (an agent-message or a task notification) is a complete no-op (REQ-41).
   */
  private notePrompt(args: JsonObject): JsonObject {
    checkKnown(args, ["session_id", "prompt"]);
    const sessionId = textArg(args, "session_id");
    const prompt = required("prompt", strArg(args, "prompt"));
    if (isHarnessInjected(prompt)) return {};
    this.sessionChange(sessionId);
    this.lastSeenSessionId = sessionId;
    // A typed plugin command is not a user prompt (REQ-41): no allowance, no count, no prompt_seen.
    // Its answer allowance is zero, so a stale one cannot resolve a just-deferred item.
    if (prompt.startsWith(COMMAND_PREFIX)) {
      this.allowance = 0;
      this.lastPromptWasCommand = true;
      return {};
    }
    this.anyPrompt = true;
    this.lastPromptWasCommand = false;
    this.allowance = this.presentedUnknown
      ? UNKNOWN_PRESENTED_ALLOWANCE
      : Math.max(1, this.presented.size);
    this.used = 0;
    this.volunteered = 0;
    this.promptSinceStop = true;
    this.presented = new Set();
    this.presentedUnknown = false;
    if (this.state === "none") {
      this.promptSeen = true;
      return this.restartNotice(sessionId);
    }
    this.hookNotePrompt += 1;
    this.promptCount += 1;
    this.blocks.prompt = 0;
    this.emit("hook", { tool: "note_prompt", session_id: sessionId });
    this.emit("prompt", { session_id: sessionId, count: this.promptCount });
    return {};
  }

  /**
   * The `note_prompt` result while no interview is active: the notice when an unfinished
   * journal with no live owner is bound to this session and has not been announced, else
   * `{}`. It resumes and journals nothing, and fails open: a journal that cannot be read
   * or replayed is not announced.
   */
  private restartNotice(sessionId: string): JsonObject {
    const found = this.resumable()
      .map((j) => j.interview_id)
      .filter(
        (id) => !this.announced.has(id) && this.boundTo(id) === sessionId,
      );
    if (found.length === 0) return {};
    for (const id of found) this.announced.add(id);
    return {
      systemMessage: RESTART_NOTICE,
      hookSpecificOutput: {
        hookEventName: "UserPromptSubmit",
        additionalContext: RESTART_NOTICE,
      },
    };
  }

  /**
   * Hook-facing. A listed skill name (exact match) starts a pending interview even on a
   * tool_schema mismatch; the mismatch is only recorded (REQ-77). Never blocks.
   */
  private skillStarted(args: JsonObject): JsonObject {
    checkKnown(args, ["tool_schema", "session_id", "skill"]);
    const ts = toolSchemaArg(args);
    const sessionId = textArg(args, "session_id");
    const skill = textArg(args, "skill");
    this.sessionChange(sessionId);
    this.lastSeenSessionId = sessionId;
    const mismatch = ts !== TOOL_SCHEMA;
    this.versionMismatch = mismatch
      ? { plugin: ts, server: TOOL_SCHEMA }
      : null;
    if (this.state === "none") {
      if (LISTED_SKILLS.includes(skill)) {
        this.startInterview("hook", skill, sessionId);
      }
    } else {
      this.hookSkillStarted += 1;
      this.emit("hook", { tool: "skill_started", session_id: sessionId });
    }
    if (mismatch && this.state !== "none") {
      this.emit("mismatch", {
        plugin_tool_schema: ts,
        server_tool_schema: TOOL_SCHEMA,
      });
    }
    return {};
  }

  /** Open and Stale items, model-parked items and under-sized parents (REQ-35, 43). */
  private gateList(): Item[] {
    return this.register.ordered().filter((i) => {
      const s = i.status;
      if (isOpen(s)) return true;
      if (s.kind !== "Resolved") return false;
      const children = this.register.childCount(i.id);
      return (
        s.answer.source === "model" && children > 0 && children < MIN_CHILDREN
      );
    });
  }

  private blockReason(
    open: readonly Item[],
    lead = "Items are still unresolved in the decision register. Resolve, park or ask about each before finishing:",
  ): string {
    const lines = open
      .slice(0, 10)
      .map((i) => `- ${i.id}: ${truncate(i.text)}`);
    const rest = open.length > 10 ? `\n${open.length - 10} more` : "";
    return `${lead}\n${lines.join("\n")}${rest}`;
  }

  /** A Stop check flushes the journal queue (journal.md). */
  private checkStopAndFlush(args: JsonObject): JsonObject {
    const r = this.checkStop(args);
    this.journal?.flush();
    return r;
  }

  /** Hook-facing. Always returns `{}` or a block decision (REQ-42, 43, 45). */
  private checkStop(args: JsonObject): JsonObject {
    checkKnown(args, [
      "session_id",
      "last_assistant_message",
      "background_tasks",
    ]);
    const sessionId = textArg(args, "session_id");
    const message = required(
      "last_assistant_message",
      strArg(args, "last_assistant_message"),
    );
    const waiting = isWaiting(strArg(args, "background_tasks") ?? "");
    this.sessionChange(sessionId);
    this.lastSeenSessionId = sessionId;
    this.promptSinceStop = false;
    if (this.state === "none") {
      this.promptSeen = false;
      return {};
    }
    this.hookCheckStop += 1;
    this.emit("hook", { tool: "check_stop", session_id: sessionId });
    if (this.state === "pending" && this.hookCheckStop >= 2) {
      // The second Stop check with no engaging call: the skill never engaged (rule 3).
      this.finish(
        "stood_down",
        "not_engaged",
        "skill did not engage",
        "skill did not engage",
      );
      return {};
    }
    if (this.state !== "active") return {};

    const stop = (
      decision: "allow" | "block",
      classification: "finish" | "question" | "unknown",
      presented: string[] | null,
    ): void => {
      this.emit("stop", {
        decision,
        classification,
        presented,
        blocks: { ...this.blocks },
      });
    };
    let cls: Classification;
    try {
      cls = this.classifier(
        message,
        this.register.list().map((i) => ({
          id: i.id,
          text: i.text,
          status: i.status.kind,
        })),
      );
      this.classifierError = null;
    } catch (e) {
      // Fail open (REQ-50): an unclassifiable message is allowed through as "unknown".
      // The log line is the visible signal that the gate degraded.
      log("classifier failed", e);
      const name = e instanceof Error ? e.name : typeof e;
      this.classifierError = `classifier failed (${name})`;
      cls = { kind: "unknown" };
    }
    if (cls.kind === "empty") {
      stop("allow", "question", []);
      return {};
    }
    if (cls.kind === "unknown") {
      this.presentedUnknown = true;
      stop("allow", "unknown", null);
      return {};
    }
    if (cls.kind === "question") {
      if (cls.presented.length > 0) {
        for (const id of cls.presented) this.presented.add(id);
        stop("allow", "question", cls.presented);
        return {};
      }
      if (
        !this.paused &&
        this.blocks.prompt < PROMPT_CAP &&
        this.blocks.unlogged < UNLOGGED_CAP
      ) {
        this.blocks.prompt += 1;
        this.blocks.unlogged += 1;
        stop("block", "question", []);
        const lead =
          this.register.list().length === 0
            ? "That question is not in the decision register. Log it with log_item, then ask it again. No items are logged yet; if this interview is not going ahead, call end_interview."
            : "That question is not in the decision register. Log it with log_item, then ask it again. Open items:";
        return {
          decision: "block",
          reason: this.blockReason(this.gateList(), lead),
        };
      }
      stop("allow", "question", []);
      return {};
    }
    // Nothing asked yet (#223): the turn may end, but the interview is not complete.
    if (this.register.list().length === 0) {
      stop("allow", "finish", []);
      this.writeLog("active", "register", "none", null);
      return {};
    }
    const open = this.gateList();
    if (open.length === 0) {
      stop("allow", "finish", []);
      this.emit("complete", {});
      this.state = "complete";
      this.writeLog("complete", "register", "none", null);
      return {};
    }
    if (
      !this.paused &&
      !waiting &&
      this.blocks.prompt < PROMPT_CAP &&
      this.blocks.finish < FINISH_CAP
    ) {
      this.blocks.prompt += 1;
      this.blocks.finish += 1;
      stop("block", "finish", []);
      return { decision: "block", reason: this.blockReason(open) };
    }
    stop("allow", "finish", []);
    this.writeLog("active", "register", "none", null);
    return {};
  }
}

/**
 * The tool registry: one entry per tool in contract/tools.json (the `Record<ToolName, ...>`
 * type makes a missing or extra entry a type error). Adding a tool means one entry in
 * App.handlers plus the App method it calls. App.call looks every call up here.
 */
export const TOOL_HANDLERS: Record<ToolName, ToolHandler> = App.handlers;

/** Tools this build implements, in registry order. */
export const IMPLEMENTED: readonly string[] = Object.keys(TOOL_HANDLERS);

/** Hook-facing tools reject any call carrying `_meta` `claudecode/toolUseId` (REQ-40). */
export const HOOK_FACING: readonly string[] = IMPLEMENTED.filter(
  (n) => TOOL_HANDLERS[n as ToolName].audience === "hook",
);
