# ADR 0003: Build Rust and TypeScript in parallel, then retire one

Date: 2026-11-16. Status: Accepted, 2026-11-18, accepted by the user. Gate decisions folded 2026-11-16. On 2026-11-18 the user also chose to build the remaining slices in both languages in lockstep (build order only; the retirement experiment's change order in section 4 is unchanged).

Tags as in docs/requirements.md: [user], [verified], [assistant], [open]. Evidence and judgement are separated. Depends on ADR 0002 (register design).

## 1. Context

The user would not reuse Python merely because it exists, leaned towards TypeScript, and asked for the choice to be explored (docs/requirements-inputs.md, section A). Spikes could not separate the two leaders, so the user chose to build both and retire one (REQ-70).

## 2. Decision

1. Build Rust and TypeScript on Node (esbuild single-file bundle) in parallel as a time-boxed experiment (REQ-70). [user]
2. Both sit behind one language-neutral black-box conformance suite (a standard-library Python script driving each server over stdio) with identical tool names, schemas and journal format (REQ-71, REQ-80). Each also has its own offline unit tests (REQ-81). [user]
3. After the experiment, one is retired under the procedure in section 4. [user: the rule exists] [user: gate walk 2026-11-16] The values below are confirmed by the user 2026-11-16 as starting values; the user decides either way.
4. Distribution and platform: REQ-73, REQ-74. Names `regspike-rs` and `regspike-ts` are working names [user: gate walk 2026-11-16] parked; decided at the release milestone (slice R1).

## 3. Evidence

Source: docs/evidence/spikes.md. Judgement is labelled.

Spike 2 (docs/evidence/spikes.md; the per-candidate files were removed in #181 and remain under git history and the v0.1.3 tag; five candidates, same spec, six offline tests each, live Stop-hook gate):
- All five passed the live gate. Start median/p95 ms: Rust 2.85/3.21, Go 3.6/4.1, ts-bun 51.1/54.9, ts-node 82.3/85.2, Python 586.7/636.0. Idle RSS MB: Rust 5.04, Go 8.8, ts-bun 42.5, ts-node 67.0, Python 73.5. Start and RSS are 20-run medians but from one build per candidate on one machine. All five meet REQ-90 (start under 1 s, idle memory under 200 MB), so it does not discriminate between them.
- Not like-for-like and must not be used to rank: dependency counts (transitive counts use five different methods), build seconds (different inclusion of downloads), artefact bytes (ts-bun embeds the runtime at 109 MB; ts-node needs Node).
- Type safety (spike 2 table): Rust makes a Resolved item without an answer a compile error, transition legality is runtime; TypeScript makes it a compile error via a discriminated union, but only in tsc, erased at runtime, so journal replay is untyped `JSON.parse`; Go can build empty-string values. Judgement: this is why REQ-31 also requires the check at the interface where the language cannot enforce it.

Spike 3 (docs/evidence/spikes.md and `docs/evidence/spike3/acceptance.py`; the other spike 3 files were removed in #181 and remain under git history and the v0.1.3 tag; Rust vs TypeScript on Node, three changes each):
- Both reached green first time on each change (1/1/1), 0 failing invocations, 7/7 black-box scenarios. The test did not discriminate: both agents batched all three changes into one patch, so fix-cycle counts tie and are not independent.
- Tokens, tool calls and time: Rust 54.9k / 14 / 134 s, TypeScript 38.7k / 7 / 60 s. These came from harness task notifications and are not in the evidence files [recalled]. n = 1 per language. Judgement: they suggest TypeScript was cheaper for this task; they do not establish it.
- No compiler or type-checker catch was observed in either.

What the evidence does not say: nothing here measures long-run maintenance, defect rate after merge, or release friction. That is what the experiment is for.

## 4. Retirement rule (REQ-72), as a checkable procedure

Starting values, confirmed by the user 2026-11-16 as starting values [user: gate walk 2026-11-16] (REQ-72 requires the rule to be fixed before the real build starts). The user decides either way.

1. Trigger. Both implementations pass the conformance suite, and the first five real changes have been applied to both. The five real changes are the first five change requests made after milestone M2 (full suite green in both), not slices I1 to I5. Check: `docs/evidence/language-experiment.md` has five completed change rows, each with both languages filled. [assistant]
2. Order. The language that goes first alternates between changes, Rust, TypeScript, Rust, TypeScript, Rust, because the second agent works from a change already designed once. The file records which went first for each change. [assistant, from REQ-72]
3. Recording. At the time of each change, not reconstructed afterwards from session notifications, the person or agent making the change appends a row to `docs/evidence/language-experiment.md` with: change id, language that went first, tokens used, number of conformance-suite failures on first submission, and date. Defects found after merge and release friction (short free-text note per release) are assessed per language at close-out (slice E1), after the release milestone R1, not at the fifth change. [REQ-72]
4. Measures. Four: tokens per change; conformance-suite failures on first submission; defects after merge; release friction. [REQ-72] [user: gate walk 2026-11-16]
5. Margin rule. The test uses the paired per-change token differences (both languages made the same change), and the report also gives mean tokens by role, first versus second implementer, so a first-mover effect is visible. If mean tokens per change differ by more than 20%, the cheaper language is recommended. Within 20%, Rust is recommended for its type guarantees. The 20% margin and the Rust tie-break are confirmed by the user 2026-11-16 as starting values [user: gate walk 2026-11-16]; no evidence fixes them (spike 3's 30% gap is a single trial). (Margin rule and Rust tie-break superseded on 2026-11-30, see below.)
6. Decision. The user decides; the recommendation is advisory (REQ-72). Record the decision and date in the same file.
7. Retirement action. Tag the loser's last commit (for example `retired-rust` or `retired-ts`), archive its directory (or branch), remove it from CI and from the release assets and from the plugin's selection (REQ-73), and drop its unit tests from CI. The conformance suite stays. Consequence for the winner: `REGSPIKE_IMPL` selection and the launcher may be simplified. [assistant: tag naming]

### Defect-fix log (rule added 2026-11-21, issue #93) [user: decision 6, 2026-11-21]

A defect fix is not one of the five measured changes, so it is not a row in `docs/evidence/language-experiment.md` and does not enter the token comparison. Defect fixes are logged in a separate table with these fields: detection route; lines changed and time to fix, per language; follow-on regression; useful tooling. The table is compared at close-out (slice E1, #33) beside "defects after merge" (step 4). The table lives in this ADR, not in `docs/evidence/`, and close-out issue #33 should cite it here. Numbers are copied from the defect records, not re-measured; where a time was not recorded, the cell says so.

| Defect | Detection route | Lines changed / time to fix: Rust | Lines changed / time to fix: TypeScript | Follow-on regression | Useful tooling |
|---|---|---|---|---|---|
| #91 (fix for #90, signal shutdown). Not one of the five measured changes. | live-run-4 showed Claude Code stops the server with SIGINT; a 16-run reproduction on the unmodified builds confirmed any signal kills the server (no decision log, pid file left); both builds identical | impl/rust 6 files, +301/-3 (main.rs +26/-3, lib.rs +2, Cargo.toml +1, Cargo.lock +1, new signals.rs +48 and shutdown.rs +223); 7 new unit tests (79 to 86). Binary +38,240 B (997,816 to 1,036,056); one new direct dependency (libc, already in the lock). Time to fix not recorded per language | impl/ts 3 files, +153/-4 (main.ts +21/-4, new shutdown.ts +47, unit test +85); 8 new unit tests (103 to 111). Bundle +1,513 B (139,787 to 141,300). Time to fix not recorded per language. Whole unit, not per language: about 1 h 15 min session time for implementation (12:38 to ~13:35) and about 11 min for the live check. Lines from `git show --numstat` of the merged commit cbfbd96: 34 files, +2507/-42 in total, so other (conformance scenarios and tooling, contract, docs) is 25 files, +2053/-35 | Rust: log_item +16% and status +21 to +23% in all 3 paired bench runs, from the process becoming multi-threaded (microseconds per call). TypeScript: EOF-then-SIGTERM exit -15 in ~40% of runs, found in the evidence pass and fixed in-unit with `process.exit(0)` (180/180 exit 0); that `process.exit(0)` is the cause of #102 | conformance driver ops `signal`, `send-partial`, `ignore_signals`; `conformance/sigtest/` (drive, matrix, burst, edge); `strace -f -tt` on claude for signal order and timing; `strace -e rt_sigaction` for the Node tear-down finding; a stub server ignoring all signals to measure Claude Code's grace period |
| #102 (TypeScript stdout lost at stdin EOF). Follow-on regression of #91, TypeScript build only | the phase-3 evidence pass of #91 saw two unreproduced intermittent real-TypeScript `check_launcher` failures; a dedicated stress run (about 38,700 TypeScript runs) reproduced the loss (41-53 of 100 on a 52 KB `tools/list` workload with small pipes; 300 of 300 for 64 KB and 200 KB replies; 2000 pipelined pings 16-20 of 20); Rust comparison pass 55,480 runs. The #90 `pings` edge run missed it because the reader and the default 64 KiB pipe kept up | none: Rust EOF path clean, 0 of 14,420 runs lost (blocking write completes before `exit(0)`) | merged PR #103 (squash a39ba54): 10 files changed, +380/-26 (`git show --numstat` of a39ba54); code: main.ts and shutdown.ts +62/-12, unit test +67/-6, `conformance/check_stdout_drain.py` +209 (new), CI +6; the rest is docs/evidence/spec text. About 1 h 52 min from the base commit (18:05Z) to the first commit (19:57Z), plus about 12 min of review fixup to about 20:09Z (about 2 h 4 min in all), from file and commit timestamps only; the original detection time is not recorded | none recorded in the fix. Known and accepted, not fixed (user decision 2026-11-21): the signal path in both builds may cut a reply the client has not read (journal whole); measured Rust 3,618 / 10,980 lost, TypeScript 3,765 / 10,980 (same cells; figures from the "Signal at fixed time" row of the stalled-reader stress report, raw output not kept (gitignored), copied not re-measured). Rust stalled-reader follow-up: #104 (server blocks without a ceiling when the client closes stdin and never reads stdout) | `fcntl F_SETPIPE_SZ` to force a 4096/8192-byte stdout pipe (deterministic loss); `strace` on the 200 KB reply (`write(1) = 4096`, `write(1) = EAGAIN`, `exit_group(0)`); the stress harness (ephemeral, not kept) and `conformance/sigtest/edge.py`; guard now in CI on both builds: `conformance/check_stdout_drain.py` (0/16 on a bundle built from main, 16/16 on the fix and on Rust) |
| #104 (Rust blocks without a ceiling at EOF when the client never reads stdout). Follow-on of #102, Rust build only. Not one of the five measured changes | follow-on from #102 (issue #104 body: found while measuring #102; measured no exit within 12 s on a 65536-byte reply with a 4096 or 8192-byte pipe; the #102 row names it as the Rust stalled-reader follow-up); reproduced again on a build from origin/main with the pre-change `check_stdout_drain.py --expect-bounded-drain` (16 of 18, both stalled cells fail with no exit within 12 s) | impl/rust 3 files, +214/-6 (main.rs +33/-6, lib.rs +1, new output.rs +180 of which about 65 are source and 115 are the unit-test module); 4 new unit tests (the suite is 99 passed). Binary 1,040,600 to 1,131,376 B (+90,776). Time to fix: implementation 00:38 to 00:42 on 2026-11-25 (4 min, from the session timing note), plus records and the PR by about 00:57 (no review fixups; CI green on the first push) | impl/ts 1 file, +1/-1 (shutdown.ts, a stale comment: Rust no longer lacks the ceiling); no behaviour change, no test lines. Time to fix: included in the Rust figure (one session). Whole unit including conformance, CI, contract and docs: commit 54e560e, 9 files, +309/-18 (`git show --stat`) | none known at commit 1 | `conformance/check_stdout_drain.py` with the new cells: `--expect-bounded-drain` now runs for Rust as well, and a signal-during-the-wait cell (20 of 20 on Rust and on TypeScript); a standalone probe (a session-local script, not kept) for the exit time with and without SIGTERM, the write-error case and the signal before EOF; two revert tests, each making the right cells fail |

Known defect in the starting rule: see section 6 (failed acceptance runs vs fix cycles).

## 5. Alternatives set aside

- Go. Passed the live gate and had the best balance of small binary (8.1 MB) and low RSS (8.8 MB), start 3.6 ms. Set aside because the user's choice was between Rust and TypeScript after spike 2 [user]; the evidence offers no technical disqualifier. Weaker on type safety: `Resolved` can be built with empty strings, and `Stale` existed in the type but no transition produced it (spike 2 notes). Judgement: a legitimate candidate dropped for scope, not on evidence.
- Python as control. 587 ms median start and the largest runtime footprint (73.5 MB, needs Python). Meets REQ-90 but is the slowest by two orders of magnitude, and the user did not want to reuse it merely because the prototype was Python.
- Bun compile (ts-bun). 109 MB artefact embeds the runtime; its start (51 ms) and RSS (42.5 MB) were better than ts-node, but it gives up the 752 KB bundle that needs only Node, which REQ-74 treats as the platform-independent option. Journal replay is untyped JSON.parse, as with Node. Judgement: no advantage worth a third implementation.

## 6. Contradiction found in the requirements (for the user)

REQ-72 lists "failed acceptance runs per change" as a measure but also says "fix-cycle counts are not a measure: the change-request test showed they tie when agents batch changes". These are close to the same quantity. Either drop failed acceptance runs from the measures, or define it narrowly (failures of the conformance suite on first submission of a change, counted by the harness, not by the agent). Resolved at the gate walk [user: gate walk 2026-11-16]: the four confirmed measures use the narrow definition (conformance-suite failures on first submission), which the build plan's one-slice-per-submission rule makes countable. The spike-3 tie came from agents batching, which that rule prevents.

## 7. Consequences

- Double the implementation and review cost for the experiment's duration; drift risk is bounded by the conformance suite (requirements section 12, risk 2).
- The experiment's own data is thin (five changes). The decision is the user's, not the arithmetic's.
- If neither language is clearly better, the Rust tie-break is a judgement favouring type guarantees, not an empirical result.

## 8. Decision of 2026-11-30 [user, 2026-11-30]

- Decision [user, 2026-11-30]: keep TypeScript and retire Rust. The user chose TypeScript because cross-platform use is easier.
- The five-change count in section 4 (and EXP, `docs/evidence/language-experiment.md`) ended early, with zero changes counted. No qualifying change arrived; the per-language token cost of the excluded changes could not be recovered; a power simulation showed the 20% rule cannot resolve gaps below about 30% (the simulation files, removed in #181 and kept in git history only: they were added after the v0.1.3 tag; see section 9.3).
- Evidence: a near-tie. A six-member panel reading only measured facts split 3-3, all low confidence (L2). An earlier panel split 5 Rust, 1 TypeScript but leaned on the Rust tie-break (L1). Per-run jury output was ephemeral and not kept.
- The 20% margin rule (section 4, step 5) and the Rust tie-break were not applied. They are superseded by this decision; the original text above is kept so the history stays visible.
- Retirement is pending. Retirement is reversible only by restoring from a tag. The procedure (section 4, step 7: tag `retired-rust`, archive, remove Rust from CI and the release assets, make TypeScript the launcher default per REQ-73) is not done by this record. It is a later, separate unit with its own approval, after release milestone R1 (#32), under issue #33. Until then REQ-73 is unchanged and the launcher default stays `register-rs`.

## 9. Evidence folded (2026-12-07)

Added 2026-12-07 under #181; no decided text above is altered. This section keeps the findings that appeared only in the evidence files removed in this unit: the performance comparison, the I5 parity check, the early-stop memo and the power-simulation files. Those files remain in git history; the performance comparison and the I5 parity check are also under the v0.1.3 tag, but the early-stop memo and the power-simulation files were added after it and are in git history only. The figures are single measurement sets taken on one development machine (<machine-A>) on a normal desktop session that was not quiesced (load average 4.33 at the start of the full run, no CPU pinning); the client was a Python process over pipes, not Claude Code's MCP client, so absolute figures are lower bounds on what a hook costs end to end. Nothing here changes the retirement rule in section 4 or the decision in section 8.

### 9.1 Performance comparison, measured 2026-11-19 (refs #32)

This was not one of the five counted changes and it does not touch the token test; it informs only which build to run day to day. The first full run overlapped the author's own polling shells and was 1.5 to 4 times slower on warm calls; the cold start, latency and scaling tables used the second run (the third agreed within a few percent), while the RSS, robustness and artefact figures below came from the first, noisy run (not timing-sensitive), and the ranking of the builds was the same in every run.

- Cold start to the `initialize` reply through the launcher, median over 50 starts: Rust 4.1 ms (p95 5.0), TypeScript 41.0 ms (p95 45.8). The launcher adds about 3 ms to the Rust start and about 1.6 ms to the TypeScript one.
- Idle resident memory, median of 30 servers: Rust 2.8 MiB, TypeScript 53.4 MiB, a 19-fold ratio; after a 45-call scripted interview 3.0 and 55.3 MiB.
- Model-facing `status` at about 260 items: median 1.236 ms (Rust) against 0.279 ms (TypeScript). Hook-facing calls stayed under 0.5 ms (maximum over 600 calls) in both builds.
- At 100,000 events with about 50,000 items, replay is 11.1 s (Rust) against 8.1 s (TypeScript), superlinear in the item count, so Rust is slower only at register sizes no interview reaches. At that size Rust's `status` takes 263 ms against 72 ms and `log_item` 8.7 ms against 0.55 ms (TypeScript).
- Large prompt payload: a 16 MiB `note_prompt` takes 71.7 ms (Rust) and 72.4 ms (TypeScript), leaving 6.9 MiB (Rust) against 149.7 MiB (TypeScript) resident.
- Robustness as measured on 2026-11-19, before issue #90: SIGINT, SIGTERM, SIGHUP and SIGKILL (return codes -2, -15, -1, -9) killed both builds, leaving 1 event on disk (7 after one Stop check, 8 on EOF), the pid file and no decision log, and a new server's `resume` succeeded. A signal already ignored by the parent (`nohup`, a trailing `&`) stayed ignored in the Rust build (still running after 2 s) but was reset to default and killed the TypeScript build. Issue #90 superseded this for signals; both builds now handle them like stdin EOF.
- Recommendation recorded then: run Rust first (the launcher default); speed alone is a coin flip, so install footprint (no Node 26 prerequisite) decides, and this says nothing about which language to retire.

### 9.2 I5 parity check, run 2026-11-18 (REQ-71, AC3 of #67)

One 21-call session was sent to the Rust build at the S-90a harness commit and to the TypeScript build of branch issue-68-i5-ts, leaving the contract and both builds unchanged. After normalising only timestamps, the interview id and the scratch path prefix, the results were identical for tool replies on 20 of 21 calls, all 22 events in the journal except the `end.reason` field, the set of files written, the journal file mode and the decision-log header, with empty stderr on both. Four differences were found:

1. For `end_interview` on a complete interview (end_kind `ended_after_completion`), Rust writes `end.reason` as null and TypeScript writes "end_interview".
2. The `check_stop` block reason for a question missing from the register differs in wording (the suite checks the block decision, not the text).
3. The decision-log body differs (Rust one section per item; TypeScript a bullet list plus a hook-health section); only the header is fixed by the contract.
4. JSON key order: Rust sorts keys alphabetically, TypeScript uses schema order; equal as JSON, different as text.

Three of the four were later closed by editing a build (two in TypeScript, one in Rust), and the fourth was ruled not significant on 2026-11-19 (key order is not significant in replies and journals except in the pid file). It was one session, so it is a spot check and not a permanent harness.

### 9.3 Early-stop memo of 2026-11-29 and the power simulation

The memo (2026-11-29, assistant-authored) proposed ending the five-change count (Proposal A) and found the language choice not determined by the evidence (Proposal B). It decided nothing itself: ending the count would override EXP Q8 ("E1 waits for both, no interim decision"), needs the user's approval and retires nothing.

Why the count could not proceed or carry the decision:
- Counting position: zero of five changes were counted. #80 was named change 1 but its issue said "not yet chosen"; it was moved back to M5 and is behaviour-neutral (suite stays 135/135), so it counts only by the 2026-11-23 default designation.
- Arrival rate: seven server-behaviour PRs (#91, #103, #110, #115, #118, #120, #129) from 2026-11-19 to 2026-11-25 and none since, with only #80 queued; the burst came from live-run discoveries, not a pipeline.
- Excluded changes could not be re-costed per language (subagent-only lower bounds, one agent editing both languages in the same calls).
- Power: the limiter is per-change noise in which language is cheaper, not the count or raw-total weighting, and more changes do not fix it (power at a 30% gap about 0.53 at n=1 and 0.55 at n=5 at high noise).

Simulation method: a Python script (stdlib only, seed 20261129, 4000 runs per cell, about 7 s, output reproduced byte for byte on 2026-11-29) compared four readings of the 20% margin: (a) sum R / sum T, (b) mean of per-change R/T, (c) mean difference over the mean of the two language means, (d) median difference over the median pair mean. Inputs were rough lower bounds from three non-counted build slices (I1, I4, I5: subagent tokens only, main-thread tokens excluded), so the magnitudes are order-of-magnitude only and the results are simulation outputs, not measurements. The "cannot resolve below roughly 30%" conclusion rests on two or three confounded slices (I1 order effect; I5 needed no TypeScript change). Reading (b) is biased by Jensen's inequality and worsens as n grows, so it should be avoided.
- With truly equal languages the 20% rule recommends TypeScript in 19-38% of runs at moderate noise and 29-66% at high noise (the top figure from biased reading b).
- A true 30% gap (Rust 1.3x TypeScript) is recommended as TypeScript only 54-64% of the time at n=5 at moderate noise and 45-55% at high noise (readings a, c, d).
- A bias toward TypeScript at odd n exists only if a second-implementer discount exists (Rust goes first at n=1, 3, 5); the I4 and I5 slices do not support one and I1 is confounded, so the base case assumed no discount, with sensitivity at 15% and 30%.

Evidence dossier in the memo (HEAD 94e6f5b, measured on 2026-11-29 unless stated; single measurements):
- Non-test source: Rust 3,410 lines, TypeScript 2,817 lines (17.4% smaller); the Rust figure came from inline-test brace matching, and an earlier draft's 21% was wrong. Dependencies: 3 direct crates (22 locked) against 0 runtime dependencies in TypeScript today (61 locked, all dev), with #80 to add zod as the first runtime dependency.
- Start time 2 ms against 39 ms, idle RSS 2.9 against 52.2 MiB, parity 158/158 on both builds; CI job time median 54 s against 56 s (n=59), conformance step 16 s against 24 s.
- Defects (7 found): Rust-only 2 (#73, #104), TypeScript-only 1 (#102, the P1), both 2 (#90, #113), spec 2; two reports disagreed on #94 (spec/plugin or TypeScript). Tiny n, so low reliability.
- Overall verdict: mostly ties, with no large, reliable, decision-relevant difference; the measured performance rows split both ways, and "type guarantees" had no observed support in the spike or in the I1 to I5 builds.

Caveat on all of 9.3: the per-language token figures behind the dossier and the simulation are partial lower bounds taken from subagent token counts only, which is why they carry the single-run and single-machine caveats above.

## 10. Execution record: Rust retired (2026-12-07, unit #168)

Section 8 recorded the retirement as pending ("Until then REQ-73 is unchanged and the launcher default stays `register-rs`"). That sentence is historical from the date of this record; section 4 step 7 and section 8 are not edited. The retirement ran as unit #168 (closes #33), after release milestone R1 (#32) and the TypeScript live session of #167 (go, 2026-12-07).

- Tag: `retired-rust`, an annotated tag on the last main commit holding `impl/rust` (2f29671). It is the archive; there is no archive branch. The tag also holds the 12 kept evidence files under `docs/evidence/` (the files removed in #181 are not in it).
- Removed from main: `impl/rust/`, the `rust` CI job, the Rust build and glibc-guard steps of the release workflow and its `register-rs-linux-x86_64` asset, `bin/register-use` and `smoke/check_register_use.sh`, `conformance/bench/bench.py` (it built the Rust binary), and the Rust parts of the seeded-failure demo and the sigtest scripts.
- Launcher: `plugin/bin/register-launch` defaults to the TypeScript bundle. `REGISTER_IMPL=rs` serves the no-op stub with a retirement reason and exit 0.
- Naming: the environment variable `REGSPIKE_IMPL` was renamed `REGISTER_IMPL` on 2026-11-21 (set A names, #96), so earlier records that say `REGSPIKE_IMPL` mean `REGISTER_IMPL`.
- Requirements: REQ-70 to REQ-74 and REQ-81 carry dated notes approved by the user on 2026-12-07; the [user] sentences are kept verbatim.
- Reversal: restore from the tag; the release asset `register-rs-linux-x86_64` of v0.1.0 to v0.1.3 stays on those GitHub releases.
