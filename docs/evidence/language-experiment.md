# Language experiment record (X1, REQ-72)

Status: header and empty tables, written in slice X1 (Refs #16). Rule source: ADR 0003 section 4 (Accepted by the user 2026-11-18), REQ-72, docs/build-plan.md section 4 (X1, E1). Tags as in docs/requirements.md. The OPEN questions in the final section were resolved or given a decision point on 2026-11-18.

## 1. Experiment

Rust (`impl/rust/`) and TypeScript on Node with an esbuild single-file bundle (`impl/ts/`) are built in parallel (REQ-70). Both pass the same language-neutral black-box conformance suite (`conformance/`, REQ-71, REQ-80), expose identical tool names, schemas and journal format, and have their own offline unit tests (REQ-81). After the experiment one is retired under the rule in section 3. Product and binary names (`regspike-rs`, `regspike-ts`) are working names; gate G6 stays parked until R1 and nothing here depends on them.

## 2. What is recorded where

- Build table (section 4): one row per slice I1 to I5 and language. Build order only; these slices are not the experiment's changes.
- Change table (section 5): the experiment proper. The first five change requests made after milestone M2 (full suite green in both languages), not slices I1 to I5 (REQ-72, build plan section 4).
- Rows are appended at the time of each change by the person or agent making it, never reconstructed from session notifications (REQ-72). One slice or change per submission, so conformance failures on first submission are countable (ADR 0003 section 6).
- Defects after merge and release friction are assessed per language at close-out (slice E1), after release milestone R1, not at the fifth change (REQ-72, ADR 0003 section 4 step 3). They are recorded in section 6.

## 3. Pre-build retirement rule values (G3, confirmed 2026-11-16 as starting values; the user decides either way)

| Item | Value |
|---|---|
| Trigger | Both pass the conformance suite, and the first five change requests made after M2 have been applied to both; this file has five completed change rows, each with both languages filled |
| Order of first implementer | Change 1 Rust, 2 TypeScript, 3 Rust, 4 TypeScript, 5 Rust (the second agent works from a change already designed once) |
| Measures (four) | Tokens per change; conformance-suite failures on first submission per change; defects found after merge; release friction |
| Margin test | Paired per-change token differences (both languages made the same change); the report also gives mean tokens by role (first versus second implementer) |
| Margin | Mean tokens differ by more than 20%: the cheaper language is recommended. Within 20%: Rust is recommended for its type guarantees |
| Decision | The user decides; the recommendation is advisory. Decision and date go in section 7 |
| Retirement action | Tag the loser's last commit (`retired-rust` or `retired-ts`, [assistant] naming), archive its directory or branch, remove it from CI, release assets and the plugin's selection (REQ-73), drop its unit tests from CI; the suite stays |
| Not a measure | Fix-cycle counts (they tie when agents batch changes) |

Build order (build plan section 1; user decision 2026-11-18): the remaining slices (I2 to I5 and later pairs) are built in both languages in lockstep, one PR per language, possibly in parallel worktrees. This supersedes the earlier per-slice Rust-first/TypeScript-first alternation (I1 was built Rust then TypeScript). The change-table order in section 3 (Rust, TypeScript, Rust, TypeScript, Rust) is unchanged. Every later slice therefore appends rows for both languages.

## 4. Build table (slices I1 to I5)

Columns are settled by OPEN 1 (resolved 2026-11-18): tokens, date and first-submission suite failures, as context only, outside the 20% margin test. Tokens are total input plus output for the session that made the change, including subagents, from the output of `scripts/session_tokens.py`, with the source named in each row (OPEN 3). Every later slice appends one row per language.

| Slice | Language | First or second | Date merged | Tokens | Suite failures on first submission | Note |
|---|---|---|---|---|---|---|
| I1 | Rust | First | 2026-11-18 (PR #44) | PARTIAL, at least 161,333 (lower bound): phase 0 38,363 plus phase 1 122,970, subagent-reported totals only. Main-thread share not yet measured. | 1 of 6 (S-30b, expected red: needs `check_stop` and the journal) | Source: subagent usage reports (harness task notifications). Not input plus output from a session report. Facts: 1350 lines in `impl/rust/src` incl. unit tests (20 `#[test]`); runtime dependency serde_json only; release build 1.6 s; toolchain 1.93.0. |
| I1 | TypeScript | Second | 2026-11-18 (PR #48) | PARTIAL, at least 92,445 (lower bound): phase 1 subagent-reported total only. Main-thread share not yet measured. | 0 of 6 in scope (S-30b red as expected) | Source: subagent usage report (harness task notification). Facts: TS src 645 lines, tests 310 (19 `node:test` cases); runtime dependencies 0, dev 3; esbuild bundle 0.05 to 0.07 s; Node 26.10.0, TypeScript 7.0.2. Rust and TypeScript passed the same 12 of 129 suite scenarios. Two test/regex slips were fixed before any commit. |
| I4 | Rust | First | 2026-11-18 (branch issue-20-i4-rs, merged in PR #65 on 2026-11-18; context only, outside the 20% margin test) | PARTIAL, at least 53,071 (lower bound; input plus output, cache excluded): phase A 42,569 (<agent-01>) plus phase B 10,502 (<agent-02>). Cache excluded: 197,429 creation, 5,423,598 read. Main-thread share not measured, so this is a lower bound and not comparable with whole-change figures. Source: `scripts/session_tokens.py` on those two subagent transcripts in session <session-04>. | 27 of 134 across three families, counted at the first suite run after each family landed: 19 pid file / unfinished refusal / resumable / exit table; 7 resume and discard; 1 pruning (S-62a, decision log, unimplemented at that point) | Facts: 4694 lines in `impl/rust/src` incl. unit tests (79 `#[test]`); runtime dependency serde_json only; toolchain 1.93.0; no libc crate, so pid liveness reads `/proc` (Linux only, `start` is field 22 of `/proc/<pid>/stat`); serde_json sorts object keys, so the pid file is formatted by hand to keep the order pid, start, interview_id. Four contract ambiguities logged in `docs/status.md` (2026-11-18, I4 Rust). |
| I4 | TypeScript | Parallel with Rust (lockstep) | branch `issue-64-i4-ts`, 2026-11-18, merged in PR #66 on 2026-11-18; context only, outside the 20% margin test | PARTIAL, at least 60,949 (lower bound; input plus output, cache excluded): phase A 39,254 (<agent-03>) plus phase B 19,837 (<agent-04>) plus PR #66 conflict resolver 1,858 (<agent-05>). Cache excluded: 223,686 creation, 6,391,712 read. Main-thread share not measured, so this is a lower bound and not comparable with whole-change figures. Source: `scripts/session_tokens.py` on those three subagent transcripts in session <session-04>. | 0 suite regressions in 10 steps. Per family, first full run after each step: pid file at start and end 0 (8 scenarios green at once); `status.resumable` and the refusal guard 0 (1 unit-test isolation slip: shared default data root); discard 0 (1 I3 unit test expectation changed); resume 0; EOF exit 0 (130 of 134, the other 4 expected red); pruning 0 (132 of 134); write-behind queue 0 on the suite (1 unit-test slip: asserted a file that a failed first write never creates); decision-log reopen history 0 (134 of 134). | Source: none for tokens. Facts: suite 105 to 134 of 134 (runner reports 134/134 passed); TS src 2634 lines, tests 2072 lines (103 `node:test` cases); 10 commits before this row (6 phase A, 4 phase B); runtime dependencies 0. Pid-file start time read from `/proc/<pid>/stat` field 22; the non-Linux fallback (null start) is implemented but untested here. Two contract ambiguities are recorded in docs/status.md. |
| I5 | Rust | Parallel with TypeScript (lockstep) | branch `issue-67-i5-rs`, 2026-11-18, merged in PR #70 on 2026-11-18; context only, outside the 20% margin test | PARTIAL, at least 30,614 (lower bound; input plus output, cache excluded): subagent <agent-06> (issue #67). Cache excluded: 101,951 creation, 4,202,132 read. Main-thread share not measured, so this is a lower bound and not comparable with whole-change figures. Source: `scripts/session_tokens.py` on that subagent transcript in session <session-05>. | S-90a is new in this slice; passes first time (135/135) | Facts: REQ-90 measured by S-90a, section 4a. Parity check against the TypeScript build (REQ-71, AC3): the I5 parity record (4 differences), removed in #181 and kept under git history and the v0.1.3 tag, with its findings in ADR 0003 section 9.2. |
| I5 | TypeScript | Parallel with Rust (lockstep) | branch `issue-68-i5-ts`, 2026-11-18, merged in PR #69 on 2026-11-19; context only, outside the 20% margin test | PARTIAL, at least 4,083 (lower bound; input plus output, cache excluded): subagent <agent-07> (issue #68). Cache excluded: 31,438 creation, 356,072 read. Main-thread share not measured, so this is a lower bound and not comparable with whole-change figures. Source: `scripts/session_tokens.py` on that subagent transcript in session <session-05>. | 0 suite regressions; S-90a passed on first run, no TypeScript change needed. | REQ-90 measured by S-90a (thresholds: median of 5 cold starts to the initialize reply under 1000 ms; median idle RSS of the process group, sampled after 1 s without traffic, under 200 MiB). Three full runs, each the median of 5 starts: start 39, 43, 40 ms (median of runs 40 ms); idle RSS 53.3, 53.3, 53.3 MiB. Machine: <machine-A>, a 16-core x86-64 laptop-class CPU, Linux 7.0.0-43-generic, Node v26.10.0, esbuild single-file bundle (`dist/regspike.mjs`), measured 2026-11-18. Suite 135 of 135 (134 plus S-90a). No bundle or startup change. Source for tokens: see the tokens column. |

ESTIMATE (not a measurement; pair level only; 2026-11-29, #82). Windowed estimates that add the main thread and shared subagents to the PARTIAL lower bounds above, by timestamp window, input plus output, cache excluded:

- I4 pair (Rust plus TypeScript): lower bound 114,020 (53,071 plus 60,949), upper about 134.7k (adds 5,849 for the shared issue-split subagent and 14,840 main-thread tokens in the window).
- I5 pair: lower bound 34,697 (30,614 plus 4,083), upper about 48.8k for the build window; 98.4k if the research phase is counted.
- Per-language costs are not recoverable: the Rust and TypeScript builds shared main-thread turns, so any split is an allocation, not a measurement.
- I5 TypeScript 4,083 is unrepresentative: no TypeScript change was needed.
- The window edges are judgement calls. Context only, outside the 20% margin test.

## 4a. REQ-90 measurements (slice I5, scenario S-90a)

Scenario `conformance/scenarios/S-90a.json`, step `measure_start` (`conformance/run.py`; thresholds `START_MAX_SECONDS` and `IDLE_RSS_MAX_KIB`). Method: median of 5 starts, each on fresh data, project and working directories; start-to-ready is process launch to the `initialize` reply; idle RSS is the summed `VmRSS` of the server's process group read 1 s after the reply with no traffic. The page cache is not dropped. The scenario hard-fails if either median misses its threshold.

| Language | Build command | Median start to ready | Max start | Median idle RSS | Max idle RSS | Start threshold | RSS threshold | Result |
|---|---|---|---|---|---|---|---|---|
| Rust | `cargo build --release` (rustc 1.93.0), binary 996,696 bytes | 1 ms | 1 ms | 2.7 MiB | 2.8 MiB | under 1000 ms | under 200 MiB | pass |

Date 2026-11-18. Machine: <machine-A>, a 16-core x86-64 laptop-class CPU, Linux 7.0.0-43-generic. Values are millisecond and 0.1 MiB resolution as printed by the scenario; a single run, not a benchmark. Tokens: not yet measured.


## 5. Change table (retirement experiment)

Columns from ADR 0003 section 4 step 3 (change id, language that went first, tokens used, conformance-suite failures on first submission, date). Each change has one row per language so that the paired differences can be computed; the first-language column repeats on both rows. See OPEN 2 for the row layout.

| Change id | Order (1 to 5) | Language | Went first | Tokens used | Suite failures on first submission | Date |
|---|---|---|---|---|---|---|
| #80 (change 1) | 1 | Rust | Rust |  |  |  |
| #80 (change 1) | 1 | TypeScript | Rust |  |  |  |
| (change 2) | 2 | Rust | TypeScript |  |  |  |
| (change 2) | 2 | TypeScript | TypeScript |  |  |  |
| (change 3) | 3 | Rust | Rust |  |  |  |
| (change 3) | 3 | TypeScript | Rust |  |  |  |
| (change 4) | 4 | Rust | TypeScript |  |  |  |
| (change 4) | 4 | TypeScript | TypeScript |  |  |  |
| (change 5) | 5 | Rust | Rust |  |  |  |
| (change 5) | 5 | TypeScript | Rust |  |  |  |

Baseline caveat [assistant]: from #118 and #120 the builds serve `tool_schema` 5 (`owner_skill` on `status`, and claim semantics on `begin_interview` and `resume`). Rows measured after those PRs are comparable with each other, not with measurements taken on schema 4 (for example the section 4 build rows).

### By-role summary (filled after change 5)

| Role | Mean tokens | Mean suite failures on first submission |
|---|---|---|
| First implementer |  |  |
| Second implementer |  |  |

| Language | Mean tokens per change | Paired difference (Rust minus TypeScript), mean and per change | Within 20%? |
|---|---|---|---|
| Rust |  |  |  |
| TypeScript |  |  |  |

## 6. Close-out assessment (slice E1, after R1)

| Language | Defects found after merge | Release friction (short note per release) |
|---|---|---|
| Rust |  |  |
| TypeScript |  |  |

## 7. Recommendation and decision

Outcome (added 2026-12-07, unit #168): the experiment ended on 2026-11-30 with TypeScript kept and Rust retired, by user decision with zero changes counted (ADR 0003 section 8). The retirement was executed on 2026-12-07 (ADR 0003 section 10): the Rust build is removed from main and archived in the git tag `retired-rust`. The tables below are kept as written. Historical evidence in this directory that cites `impl/rust` refers to the content of that tag, not to a path on main.

Recommendation by the rule: (blank until the table is complete). Decision by the user and date: (blank). ADR 0003 was accepted by the user on 2026-11-18; this file does not change it.

## 8. Out of scope

- Behaviour parity with the Python prototype (REQ-81).
- Go, Python and Bun compile as candidates (ADR 0003 section 5).
- The paid evaluation (research repo).
- MacOS and Windows builds, Rust cross-build (REQ-74).
- Naming (gate G6, parked to R1).
- Changing the 20% margin, the Rust tie-break or the measures: they are the user's to change; this file only applies them.

## 9. OPEN questions (user decisions of 2026-11-18 recorded per item)

Questions 1, 2, 3, 5, 7, 8, 9 and 11 are settled; 4 and 10 are decided at M2; 6 is decided at E1. Nothing here is still undecided without a named decision point.

1. RESOLVED 2026-11-18 (user): record tokens, date and first-submission suite failures for each slice, as context only, outside the 20% margin test. Every later slice appends rows for both languages. Question: Build-table columns for slices I1 to I5, and whether tokens and suite failures are recorded for them at all (recommendation: record tokens, date and first-submission failures with the same definitions as section 5, as context only; they do not enter the margin test).
2. RESOLVED 2026-11-18 (user): accepted as recommended. Question: Change table layout, one row per language per change (as above) versus one row per change with both languages in columns (recommendation: one row per language, as above; the pairing is by change id).
3. RESOLVED 2026-11-18 (user): tokens = total input plus output for the session that made the change, including subagents, from the output of `scripts/session_tokens.py`; the source is named in each row. Question: How tokens are counted and from where (input plus output, cached tokens, subagent tokens, session versus change boundary), recorded at the time of the change (recommendation: total input plus output tokens for the agent session that made the change, including subagents, from the harness usage report at the end of that session, with the source named in the row). From change 1 onward each experiment change must run in its own Claude Code session, so that `scripts/session_tokens.py` gives a clean per-change total.
   - OPERATIONALISED [assistant, 2026-11-29, method approved by the user; Refs #80]: the "harness usage report" is the output of `python3 -I scripts/session_tokens.py <session-id>` (`--json` for machine output). Token definition: headline total = `input_tokens` + `output_tokens`, summed over the session transcript under `~/.claude/projects/<key>/` and its subagent transcripts (`<session-id>/subagents/`), each assistant message counted once by message id (last usage for that id). Cache tokens (`cache_creation_input_tokens`, `cache_read_input_tokens`) are reported separately and excluded from the headline. Each row's Tokens cell must name the session id as its source, and the script's per-file lines are the audit trail.
4. DECIDED AT M2 (user, 2026-11-18): as recommended; the user confirms the list at M2. Question: What counts as a change request and who picks the five (recommendation: the first five requests after M2 that alter behaviour covered by the suite, listed by issue number in the order raised; the user confirms the list at M2).
   - CONFIRMED [user, 2026-11-23, accepted via /proceed of the assistant's recommended defaults]: Q4 stands as written. The five counted changes are the first five requests after M2 that alter suite-covered behaviour, in the order raised. First-implementer order: Rust, TypeScript, Rust, TypeScript, Rust.
   - Change 1 is #80 (schema validation at boundaries). Changes 2 to 5 are named as they are raised and qualify, so the section 5 table is filled one row at a time. Only #80 exists today, so the experiment waits for four more qualifying requests.
   - Not counted: P4 (#31), #91, #102, #114 Phase 1, and anything that is docs, tooling or release only.
   - Not counted, also: the owner-claim change (#113; PRs #118 and #120, which changed both builds and moved `tool_schema` 4 to 5) [user, 2026-11-24, confirmed: 'I am going with whatever you and the jury recommend'; the basis is the assistant's interpretation of sections 2 and 3 and the jury's advice, not an explicit rule in the text]. Basis: section 2 says rows are appended at the time of each change, never reconstructed, and section 3 gives a first-implementer order and paired per-change token differences. The ruling is inference from them: nothing says a change without a designated first implementer is excluded. #113 had no designated first implementer and no at-the-time token rows, so a row for it could not be filled honestly. The P4 comparison holds only partly: P4 (#79 comment of 2026-11-19) was a language-neutral Python replay suite with no paired token measurement, whereas #113 was implemented in both languages; the shared ground is only the missing paired at-the-time token record. #80 stays change 1.
   - Forward guard [user, 2026-11-24, confirmed: 'I am going with whatever you and the jury recommend'; the basis is the assistant's interpretation of sections 2 and 3 and the jury's advice, not an explicit rule in the text]: a post-M2 behaviour change is assigned a slot in section 5 (first implementer designated) before it is implemented; otherwise it is listed under "Not counted".
   - SUPERSEDED [user, 2026-11-30]: the five-change count was ended early with zero changes counted (no qualifying change arrived). See ADR 0003, section 'Decision of 2026-11-30'.
5. RESOLVED 2026-11-18 (user): accepted as recommended. Question: Treatment of a change that fails the suite on first submission and is resubmitted (recommendation: count only the first submission's failures; tokens cover the whole change to green).
6. DECIDED AT E1 (user, 2026-11-18): as recommended, to be settled at E1. Question: Definition of a defect after merge and of release friction, and how each is scored at E1 (recommendation: defect is a confirmed bug in merged code of one language that the suite and unit tests missed, counted per language; friction is a free-text note per release, compared qualitatively).
7. RESOLVED 2026-11-18 (user): accepted as recommended. Question: How the four measures combine when they disagree with the token rule (recommendation: tokens alone fix the recommendation as ADR 0003 section 4 step 5 says; the other measures are reported and the user weighs them).
   - SUPERSEDED [user, 2026-11-30]: the count ended early, so the token rule did not fix a recommendation; the decision was not based on tokens alone. See ADR 0003, section 'Decision of 2026-11-30'.
8. RESOLVED 2026-11-18 (user): accepted as recommended. Question: Sequencing of E1 relative to the fifth change if R1 is later (recommendation: E1 waits for both, as the build plan states; no interim decision).
   - SUPERSEDED [user, 2026-11-30]: the count ended early, so there was no wait for the fifth change before the decision. See ADR 0003, section 'Decision of 2026-11-30'.
9. RESOLVED 2026-11-18 (user): accepted as recommended; no cost ceiling. Question: Cost and time budget for the experiment (the plan and issue set none; recommendation: no cap beyond the five changes, with the user able to stop early; a token ceiling per change only if the user wants one).
10. DECIDED AT M2 (user, 2026-11-18): as recommended; user decision at M2. Question: Early-stop or abandonment conditions, for example one implementation failing to pass the suite by M2 (recommendation: user decision at M2; no automatic rule).
    - CONFIRMED [user, 2026-11-23, accepted via /proceed of the assistant's recommended defaults]: no automatic early stop; the user may stop at any time.
   - SUPERSEDED [user, 2026-11-30]: the user exercised the early stop. The count ended with zero changes counted; the decision was not based on tokens alone. See ADR 0003, section 'Decision of 2026-11-30'.
11. RESOLVED 2026-11-18 (user): accepted as recommended. Question: Whether differing change sizes are normalised (changes may differ in size; recommendation: no normalisation, the paired design and the five-change limit are accepted as thin data per ADR 0003 section 7).
