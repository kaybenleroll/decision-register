# Journal contract (journal_schema 3)

Authority: REQ-60, REQ-61, REQ-27 rule 5, REQ-52, REQ-95, REQ-96. Changing anything here bumps `tool_schema` (see CHANGES).

## File

- One JSON object per line (JSONL), UTF-8, appended; written write-behind. The queue is flushed (written and fsync not required) at every `check_stop` call, at the end of an interview, and on stdin EOF or SIGINT, SIGTERM or SIGHUP before the server exits (REQ-60 says "at least"; EOF is the user decision of 2026-11-16 so a graceful exit loses nothing, extended to the three signals on 2026-11-21). A hard crash can still lose the events since the last flush; `status.last_event` and `resume.last_event` make the loss visible.
- Key order: the order of keys inside a journal line, a tool reply or any other JSON object is not significant; readers and the suite compare parsed JSON, never text. The one exception is the pid file, whose key order is fixed (runtime.md, "Pid file and claim"). This is how REQ-71's "identical journal format" is read: identical events, kinds and field values, not identical bytes.
- Name: `<interview_id>.jsonl` in the data directory's project folder (runtime.md); archived journals move to its `archive/` folder. The pid file `<interview_id>.pid` sits beside it (REQ-52).

The machine-readable form of the envelope and of every kind below is `journal.schema.json`; `check_contract.py` fails if it disagrees with this document, and the conformance suite validates every journal line against it.

## Event envelope

Every event carries:

| Field | Type | Meaning |
|---|---|---|
| `v` | integer | `3`. Events written by a `tool_schema` 6 or later server carry it. Replay treats a missing `v` as 1 and accepts 1, 2 and 3 (a `v` 2 line is valid, so journals written before journal_schema 3 stay replayable); `v` above 3 fails `resume` and `restore`, naming the 1-based line number, with state unchanged. |
| `ts` | string | RFC 3339 UTC. |
| `seq` | integer | 1-based, gapless sequence number; `status.last_event` and `resume.last_event` report the last one. |
| `kind` | string | One of the kinds below. |

Replay applies the REQ-31 checks (non-blank answer and rationale, single-line rationale) and fails `resume` naming the line.

## Event kinds

| kind | Extra fields | Written when |
|---|---|---|
| `start` | `interview_id`, `route` (`hook`, `begin_interview`, `implicit`), `skill` (string; null when route is `implicit`), `session_id` (string, or null if no hook call was seen and `CLAUDE_CODE_SESSION_ID` is unset), `implicit` (boolean, true exactly when route is `implicit`), `prompt_count` (1 if `prompt_seen` was set, else 0) | an interview starts (REQ-20, REQ-21, REQ-22) |
| `engage` | `via` (tool name), `skill` (string, or null) | a pending interview becomes active (REQ-27 rule 3); also a `begin_interview` on an ownerless interview. `skill` is the skill that claimed the interview (REQ-15: `begin_interview` found it pending under another skill, or with no owner), else null |
| `prompt` | `session_id`, `count` (the interview's prompt count after this prompt) | `note_prompt` while an interview is pending, active or complete (written after that call's `hook` event) |
| `hook` | `tool` (`note_prompt`, `skill_started`, `check_stop`), `session_id` | exactly one per hook call while an interview is pending, active or complete, written first; the `skill_started` call that starts the interview writes `start` instead and no `hook`. Hook calls while no interview exists write nothing (there is no journal). |
| `item` | `id`, `item_kind`, `text`, `parent`, `depends_on`, `recommendation` (optional non-blank string: the advice as it stood when the item was logged; absent when none was given) | `log_item` |
| `resolve` | `id`, `answer`, `source`, `rationale` | `resolve`, or `log_item` carrying an answer |
| `park` | `id`, `reason`, `parked_by`, `prompts` (integer: the interview's prompt count at the park; required from `v` 3, absent from `v` 2 lines, which read as 0) | `park`, or the typed `defer` for each id it parks (REQ-97) |
| `reopen` | `id`, `reason`, `stale` (ids made Stale) | `reopen` |
| `stop` | `decision` (`allow`, `block`), `classification` (`finish`, `question`, `unknown`), `presented` (ids or null for unknown), `blocks` (object `{prompt, finish, unlogged}`: the three cap counters, REQ-42, after this decision) | `check_stop` in an active interview, written after that call's `hook` event (REQ-42, REQ-43). In pending the call writes `hook` only, and an `end` if it stands the interview down. |
| `complete` | none | allowed finish attempt with nothing open (REQ-23) and the register has at least one item |
| `mismatch` | `plugin_tool_schema`, `server_tool_schema` | `skill_started` sees a tool_schema mismatch after its interview started or already exists (REQ-77); a `begin_interview` mismatch is an error and a failing call never writes a journal event, even when a pending interview exists; it only sets or clears the in-memory `status.version_mismatch`. With no interview a `skill_started` mismatch is likewise kept in memory for `status.version_mismatch` only. |
| `resume` | `session_id`, `from_seq`, `skill` (string, or null) | `resume` claims the journal (REQ-52). `from_seq` is the `seq` of the last event before this one, equal to the `last_event` in the resume result; `skill` is the `skill` argument of the call (the new owner, REQ-15), null when none was given; the `resume` event itself has `seq` = `from_seq` + 1 and later `status.last_event` includes it. |
| `suspend` | `by` (`user`, `session_change`) | an `active` or `complete` interview with at least one item not Resolved is suspended: by the typed `suspend` command (`by` `user`) or by a session change (REQ-26; `by` `session_change`) (REQ-95). Written before the final journal flush, the decision-log write (marked suspended) and the pid-file removal; no `end` follows, the journal is kept and the live state becomes none. |
| `restore` | `session_id` (string), `from_seq` | `restore` claims a suspended journal (REQ-96). `from_seq` is the `seq` of the last event before this one, normally the `suspend` event's; `session_id` is the session id of the restoring call, to which the interview is bound (REQ-26); the `restore` event itself has `seq` = `from_seq` + 1. The paused flag is cleared and the per-prompt answer allowance is not replayed. |
| `pause` | none | the typed `pause` command on an `active` interview that is not paused (REQ-94); sets the paused flag, which replay rebuilds. |
| `unpause` | none | the typed `unpause` command on a paused `active` interview (REQ-94); clears the paused flag. |
| `end` | `end_kind` (`normal`, `ended_after_completion`, `ended_incomplete_by_model`, `abandoned`, `stood_down`), `mode` (`register`, `plain`, `not_engaged`), `reason` (an end caused by a change of session id, i.e. the bound session differs from the calling one, writes "session change" on every path: `stood_down`, `ended_after_completion`, `abandoned` and `normal`; other ends write the reason of their trigger, or null; pinned by S-26k, #178) | the interview ends (REQ-23, REQ-27). A journal without `end` whose owner is dead is `unfinished`. `interrupted` is not a journal end kind: a crash or a server exit on an active interview writes no `end` event, the journal stays unfinished, and `interrupted` appears only among the decision-log kinds (REQ-62; REQ-27 rule 5). End kinds and triggers are listed below. |

## End kinds (journal `end` event) and their triggers

| `end_kind` | Trigger | `mode` |
|---|---|---|
| `normal` | `end_interview` on an active interview with nothing open; also a session change (REQ-26) on an active interview whose items are all Resolved | `register` |
| `ended_incomplete_by_model` | `end_interview` with `abandon: true` and a non-blank reason while items are open (REQ-23); the log says "ended incomplete by the model" | `register` |
| `abandoned` | not written by a journal_schema 3 writer: a session change on an active interview with an item not Resolved now suspends it (`suspend` event, `by` `session_change`, REQ-26, REQ-95); the kind stays in the enum for journals written before journal_schema 3 | `register` |
| `ended_after_completion` | a complete interview ends by `end_interview`, by server exit or by a session change when all its items are Resolved (REQ-23, REQ-26; a session change or server exit with an item not Resolved suspends it instead); never downgraded | `register` |
| `stood_down` | a pending interview ends by `end_interview` with `mode: plain` (mode `plain`); or, with mode `not_engaged`: by its second Stop check with no model-facing register call, by a session change (REQ-27 rule 3, REQ-26), by being replaced when a `resume` or `restore` succeeds (REQ-52, REQ-96; `reason` "replaced by resume" or "replaced by restore"), or by server exit (stdin EOF, SIGINT, SIGTERM or SIGHUP) while pending (`reason` "server exit while pending") | `plain` or `not_engaged` (`plain` only for `end_interview` with `mode: plain`) |

A pending interview holds no items, so none of its ends is unfinished: every end of a pending interview writes an `end` event with `end_kind` `stood_down` and the journal is archived, including server exit and replacement by `resume`; a pending journal never becomes an unfinished ghost.

A suspended journal is not ended: its last lifecycle event, among `start`, `engage`, `resume`, `restore`, `suspend` and `end`, is `suspend`. It has no live owner (the pid file is removed at the suspend), is not `unfinished` (REQ-52, REQ-27), is never offered for `resume`, does not refuse mutating calls or `begin_interview`, and is listed in `status.suspended` with the `by` and `ts` of that `suspend` event. It leaves that state by `restore` (a `restore` event follows, so the last lifecycle event is no longer `suspend`), by `discard` with its id (archived, no `end` written), or by pruning (runtime.md, REQ-99). A journal whose last lifecycle event is any other kind and which has no `end` is unfinished once its owner is dead, as before.

`interrupted` (server exit or crash on an active, not-complete interview) is a decision-log kind only: no `end` event is written and the journal stays `unfinished` (REQ-27 rule 5, REQ-62). The `end_interview` tool result never returns `interrupted` or `abandoned` (tools.json keeps its own four-value enum; the journal enum has five). After an interview ends, `status.state` is `none`.

Every row and rule of the REQ-27 table maps to at least one of the 17 event names above; the frozen names are checked by `contract/check_lifecycle_events.py`.

The kinds `engage`, `prompt`, `hook`, `stop`, `complete` and `mismatch` carry no register data a replay must reproduce except counters, caps, state and the owner; replay rebuilds those from them:

- `status.hook_health.note_prompt` = `start.prompt_count` + the number of `hook` events with tool `note_prompt`; `skill_started` = 1 if the route was `hook` else 0, + the `hook` events with tool `skill_started`; `check_stop` = the `hook` events with tool `check_stop`. `prompt_seen` is not journalled (it is true only while no interview exists, after a `note_prompt` and before the next start or Stop check; it is false while an interview is pending or active, and false after a resume).
- An `engage` with `skill: null` is the normal row when the pending interview's owner already matched (there is no claimant), not a defect; replay skips it for the owner.
- `status.owner_skill` = the `skill` of the `start` event, replaced by the non-null `skill` of each later `engage` or `resume` event (the last one wins); null if none is non-null. contract/journal.schema.json validates the current writer (engage and resume require `skill`); a v0.1.2 journal lacks the field and replays it as null. A journal written before the `skill` field existed on `engage` and `resume` replays with that field absent, read as null.
- The bound session is the `session_id` of the last `start`, `resume`, `restore` or `hook` event (a hook event is written only by a call from the bound session); the restart notice (REQ-13) compares it with the calling session.
- The cap counters are the last `stop.blocks`; the prompt count is the last `prompt.count` (or `start.prompt_count`). A `note_prompt` whose prompt begins with `/decision-register:` (a command prompt, REQ-41) writes no `hook` and no `prompt` event and does not move the count. The count is the clock of the `park.prompts` stamp (REQ-38): a user-Parked item is reopened, or resolved with source `model`, only when the count is above the stamp of its latest `park` event; replay applies the events without that check.

## Replay failure modes (`resume`)

- Final line torn (no trailing newline and invalid JSON): ignored; replay continues from the lines before it. The result's `last_event` is the last valid event.
- Invalid JSON on any other line, an unknown `kind`, a missing or repeated `seq`, a `seq` not equal to the previous plus one (a gap), or an REQ-31 violation: `resume` fails with `replay failed at line N` (1-based line number, digits) and state unchanged. `ts` is not checked for monotonicity.
- `v` above 3: fails as in the envelope table; the same failure modes apply to `restore`, which replays the suspended journal.

## Compatibility

- v1 lines (spike 3 and earlier) lack `v`, `ts` and `seq`; their `seq` is taken as the 1-based line number. Only the kinds `item`, `resolve`, `park` and `reopen` can occur in v1, with the field names of the v2 kind of the same name; a v1 `kind` outside those four fails replay naming the line. A v1 journal has no `start` event, so its interview id is the journal file name without `.jsonl`, or the `id` argument of `resume` (the two agree).
- A `resume` replay yields `hook_health` counts and finish-gate caps as listed above and sets `prompt_seen` false. `resume` does not reset the per-prompt user-answer allowance (REQ-32): the budget points spent before the interview was suspended stay spent after the replay (ruled D2, #175); `restore` likewise does not replay the allowance (REQ-96). `resume` (not `restore`) does restore the presented set (REQ-32, #225): the ids in `stop.presented` since the last `prompt`, `resume` or `restore` event (since the start of the journal when there is none) whose item is still Open or Stale after replay; a `presented` of null adds none. If the latest prompt the server has received is a user prompt, its allowance becomes max(1, p) over that set, never lowered, with spent points still spent; otherwise the set counts towards the next user prompt. A `resume` or `restore` event empties the set, so it counts once: a later `resume` grants it again only for items presented since. `journal_position` in a decision log written by an allowed finish attempt equals `status.last_event` right after it. A crash while `complete` resumes as `active`. Unfinished journals are listed most recently modified first.
- journal_schema 3 (tool_schema 6) adds the kinds `suspend` and `restore`. Journals written under journal_schema 2 stay valid input to `resume` and `restore`: their `v` 2 lines are accepted unchanged and replay appends `v` 3 lines to them, so one journal can mix `v` 2 and `v` 3 lines (S-60 scenarios seed `v` 2 fixtures). A server that knows only journal_schema 2 cannot replay a `v` 3 line and treats a suspended journal as unfinished; that one-way door is why the bump is a `tool_schema` bump (CHANGES).
- A paused flag (REQ-94) is rebuilt by replay from the last `pause` or `unpause` event, cleared by a later `suspend`, `restore` or `end`, and by the first `item`, `resolve`, `park` or `reopen` event after a `complete` event (the pause does not outlive completion). `resume` of a crash-unfinished journal keeps it as journalled; `restore` always yields it false.
- A `restore` replay yields the same `hook_health` counts, finish-gate caps, items, statuses and answers as at the `suspend`, sets `prompt_seen` false and the paused flag false, and rebinds the interview to the `session_id` of the `restore` event. The `suspend` event itself changes no register data.
- The suite reads journal files only through the data directory it supplied (runtime.md).
