# Live run 9: release install, v0.2.0 upgraded to v0.3.0, 2026-12-27

Date: 2026-12-27. Claude Code 2.1.358. Model: claude-sonnet-5-6. Trials: one run, a person typing every prompt and
command, in three sessions (`<session-21>` on v0.2.0; `<session-22>` and `<session-23>` on v0.3.0). The session
transcripts, journal snapshots and upgrade log were read for this record and are not kept in the repository. Refs #198.

## Setup and limits

- Plugin installed from the v0.2.0 release tag; the server was the release `register.mjs`, named by
  `REGISTER_TS_BUNDLE`. Upgraded with the `upgrade.sh` of the latest release, target 0.3.0, after a `--dry-run`.
- Isolated configuration and data directories on the usual machine, not a clean machine (#209 is separate). The user's
  own hooks were not copied. The `grill-me` and `query-walkthrough` skills were copies of the user's installed skills,
  not release assets.
- Directories holding a mise-installed `register.mjs` were removed from `PATH`, so the upgrade took the `default`
  route. The test script removed `REGISTER_TS_BUNDLE` before running `upgrade.sh`, so the refusal for a stale value and
  the `PATH` route were not exercised.
- The register tools and `Skill(*)` were pre-allowed, so permission prompts and permission refusals could not show.
- Both suspends were done by command before `/clear`. The automatic suspend of an active interview on a session change
  was not exercised. After the first `/clear` the user exited, so that restore ran in a new process; the second
  `/clear` and restore ran in one process.

## Result per action

Sequence numbers are journal positions in the one interview. Every `status` result reported `tool_schema` 6,
`journal_schema` 3 and `write_error` null.

| Action | Result | Evidence |
|---|---|---|
| Defer | Worked | v0.2.0: `park` seq 32 (Q4, `parked_by` user), `last_command` defer ok, parked 1. v0.3.0: seq 51 (Q5), parked 2. |
| Suspend | Worked | seq 37 and seq 68, `by` user; `status` state `none`, interview listed in `suspended`. |
| `/clear` | Worked (after a suspend) | No journal line written or changed; each restore carried a new session id. |
| Restore | Worked | seq 38 (`from_seq` 37) and seq 69 (`from_seq` 68); `status` active, server 0.3.0. |
| Pause | Worked | seq 56; `paused` true; the reply at seq 61-62 ended with four items open and was not blocked. |
| Unpause | Worked | seq 63; `paused` false; the next finish attempt was blocked (seq 65). |
| Upgrade | Worked | Server 0.2.0 before and 0.3.0 after; journal identical (below). |

## Nothing lost

Checked by script.

- The journal before the upgrade (37 lines), after it, and in the upgrade backup had the same sha256. It is an exact
  prefix of the final journal (75 lines, contiguous sequence numbers).
- The full item tree from `status` (9 items: id, kind, text, parent, dependencies, state, answer, source, rationale,
  parker and reason) was identical between the last v0.2.0 reading and the first v0.3.0 reading, and between the last
  reading before the second suspend and the first after the second restore.
- At the end: 3 resolved (all source `user`), 2 parked by the user, 4 open. The interview was left active.

Not held by the register, so not carried across: recommendations not yet accepted, and the assumption listed in the
overview.

## Answers recorded

Q1 and Q2 were accepted with "Go with your recommendation"; the recorded text is the model's summary of the recommended
option and matches it in substance. Q3 records the person the user said they would ask (name omitted here), reworded
into the third person. Both questions that carry the stop-rule numbers (how many interviews, and what "rarely" means)
were deferred, as the test steps directed, so no numbers were recorded.

## Findings

1. **A command's own report was blocked as an unlogged question** (v0.2.0, seq 34). After `defer`, the reply ended
   "Reply `walk` to carry on with the next question, Q5." The classifier named no item (it wants the form `Q5:`), and
   the block said the question was not in the register, which was false. #307.
2. **`defer` and `unpause` turns were forced to continue** (v0.3.0, seq 53 and 65). The command text says to report and
   do nothing else; with items open the Stop check then blocks, and the user sees hook feedback. The gate behaved as
   required; the two instructions conflict. #308.
3. **Restore did not restore the skill or recommendations.** In `<session-22>` the model chose to load `grill-me` when
   asked to carry on, but not `query-walkthrough`: the question format changed and the recommendation for Q3 differed
   from the one first given. In `<session-23>` no skill was loaded. #229, #203.
4. **A bare listing counts as putting every listed question to the user** (seq 40 names six items, seq 71 four), which
   sizes the next reply's `user` answer allowance although no recommendation was shown. Restore itself does not replay
   the allowance. No misuse occurred. #309; related: #220, #280.
5. **v0.2.0 marked the interview complete with no items** (seq 5), while a subagent was still working. Known: #223,
   fixed in v0.3.0; not re-exercised here.

No hook failed, and no tool call returned an error. The three blocks above are the only forced Stops.
