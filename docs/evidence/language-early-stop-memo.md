# Memo: should the Rust/TypeScript decision use the early-stop route (Q10)?

Date: 2026-11-29. Author: assistant. Sources: five research reports in `.scratch/` (not committed), re-checked against the repo where cheap. Items I could not re-verify are marked UNVERIFIED.

## 1. Status and scope

Proposal only. It decides nothing, retires nothing and changes no rule. Merging this memo does not adopt the proposal. It asks the user one question: whether to invoke the Q10 early stop and decide at E1 on the wider evidence (section 6), or keep waiting for five counted changes. `docs/adr/*`, `docs/requirements.md` and section 9 of `language-experiment.md` are untouched.

## 2. The decision this feeds

- ADR 0003 retires one of Rust and TypeScript (`docs/adr/0003-parallel-rust-typescript.md:9-17`; REQ-70 and REQ-72, `docs/requirements.md:120,122`).
- Trigger: both pass the suite and the first five real changes are applied to both (ADR:38). Margin rule: mean tokens per change differing by more than 20% recommends the cheaper language, otherwise Rust for type guarantees (ADR:42). The user decides; the recommendation is advisory (ADR:43).
- ADR:71-72: the data is "thin" and "the decision is the user's, not the arithmetic's"; the Rust tie-break is "a judgement ... not an empirical result".
- Q10 (`docs/evidence/language-experiment.md:133`, confirmed 2026-11-23): no automatic early stop; the user may stop at any time.

## 3. Why the five-change test cannot carry the decision

Counting position. Only #80 is counted (EXP:124), and it is not implemented. The section 5 table is empty, so the 20% test has no data. Four more qualifying changes are needed; the project is in a release and docs phase, and none is queued.

Excluded changes, and why per-language cost is not recoverable (research A; subagent-only lower bounds, main-thread tokens excluded, edit order inferred from Bash commands, "post-M2" assumed and not proven):

| Change | Why excluded | Per-language tokens |
|---|---|---|
| #113 owner claim (PRs #118, #120) | no designated first implementer, no at-the-time rows (EXP:126) | Pair-only. One agent edited both languages in the same calls. Rust 8.7k-18.4k vs TS 0.7k-10.3k for #118; the ranges overlap and about half the tokens are unattributable |
| #109 / #110 | same gap (status.md ruling 2026-11-24) | Pair-only; one agent, both languages |
| #114 Phase 1 (#115) | user ruling 2026-11-22; also changed no suite scenario | Pair-only; one commit, both builds |
| #91 | defect fix (ADR defect-fix log) | Recoverable lower bound: Rust 27.8k vs TS 31.1k, with shared agents unsplit; supplementary only |

Power and confound (research D; the noise inputs come from three PARTIAL build points and one n=1 spike, so magnitudes are rough, about 50% confidence; the qualitative findings held in both noise scenarios):
- At n=5 a true 15% gap is close to a coin flip, and about a 30% gap is detected with 70-80% power. The 20% margin is below the noise floor of the data.
- Order R,T,R,T,R puts TS second on 3 of 5 changes. Under a plausible second-implementer discount equal languages yield a TS recommendation about 27% of the time at n=5, against 18% without it; at n=1 (#80 alone) it is 61%. The bias runs against the Rust tie-break.
- Returns are nearly flat beyond n=2; even n is cleaner than odd n.

The metric also leaves out cache tokens (about 1% of processed context in I4: 53k headline vs 5.4M cache read), defects, release friction and install footprint. EXP:130 makes tokens alone fix the recommendation.

## 4. Evidence dossier (research C1 and C2, HEAD 05c5af0)

| Dimension | Rust | TypeScript | Lean | Reliability |
|---|---|---|---|---|
| Start time (REQ-90 < 1 s) | 1-4 ms | 39-46 ms | Rust | High; both pass by 25x or more; irrelevant to users |
| Idle RSS (limit 200 MiB) | 2.7-3.0 MiB | 52-53 MiB | Rust | High; both pass |
| 16 MiB prompt RSS | 6.9 MiB | 149.7 MiB | Rust | High; off-profile load |
| Artefact size | 1.13 MB binary, glibc >= 2.34 | 146 KB bundle, needs Node >= 26 (about 143 MiB) | Tie; Rust has no prerequisite | High |
| Parity (shared suite, run today) | 158/158 | 158/158 | Tie | Medium; text bodies unpinned. I5 walk: 3 of 4 differences closed by editing builds (2 TS, 1 Rust) |
| Defects (7 total) | Rust-only 2 (#73, #104) | TS-only 1 (#102, the P1) | Tie | Low (tiny n); both 2 (#90, #113), spec 2 |
| CI job time (median, n=59) | 54 s | 56 s | Tie | High |
| Conformance step | 16 s | 24 s | Rust, minor | High |
| CI and release failures by language | 0 | 0 | Tie | High (seeded demo excluded) |
| Non-test source lines | about 3,410 | 2,817 | TS, about 21% smaller | Medium (inline-test brace match) |
| Dependencies | 3 runtime crates, 22 locked | 0 runtime, 61 locked (dev) | Opposed | High |
| Churn since cb8b3ce (commits, added lines) | 13, 1,079 | 14, 745 | Slight TS on volume | Medium; most changes lockstep |
| Build tokens (I1, I4, I5, lower bounds) | 161k, 53k, 31k | 92k, 61k, 4k | None | Very low: order effect, lockstep, I5 TS needed no change |

Overall: mostly ties; no large, reliable, decision-relevant signal. Build tokens are no signal. Clean-container install needed `libatomic1` for Node 26 (TS only; one trial). Per-release mise and marketplace re-pin friction applies to both.

## 5. Contradictions and gaps (research B)

- #80 is "change 1" in EXP:124 and status.md, but its issue body says "candidate change ... NOT yet chosen" (re-checked with `gh issue view 80`). Its 2026-11-28 comment moves it back to M5.
- #109 and #104 are absent from the EXP:125 not-counted list. #109 appears only in status.md and REQ; #104 is covered only by the ADR defect-fix class.
- No document defines which language the 20% is measured against (mean R/T? pair mean? paired differences relative to what?).
- No document records why five. It reads as a starting value that fits the R,T,R,T,R alternation.
- Exclusion rulings (#113, #109, #114) used up the organic candidates, and no document considers organic changes failing to arrive.
- Tag flips between assistant interpretation and [user] on the #113 ruling (status.md vs EXP:126).

## 6. The proposal (assistant recommendation, about 65% confidence)

Invoke Q10 now: do not wait for four more changes and do not manufacture them. Decide at E1 on the wider evidence in section 4, with the ADR's Rust tie-break as the default. State plainly that the 20% test did not run. The reasoning: the test cannot resolve a gap below about 30%, it is biased toward TS at odd n, and the dossier shows no large reliable difference. The sunk cost of dual CI and release maintenance keeps accruing.

Main risk: the default is a judgement, not a measurement, and ADR 0003 section 1 records a user lean toward TS. A Rust decision against that lean needs a stated reason; type guarantees and install footprint (no Node prerequisite) are candidates.

What would change it. The dossier does not cover these: contributor familiarity, Node already being standard for users, a plugin audience that needs the TypeScript path (platform independence; REQ-74 is out of scope for Rust). Any of these favouring TS could outweigh the Rust default. Research D ranks the alternatives (wait for n=2 or 4; back-fill as labelled supplementary work with approval; manufacture changes) below stopping early.

## 7. What adopting it would require (separate steps, NOT done here)

1. Amend #33 acceptance criteria and drop rule, and section 9 of `language-experiment.md` (the Q4/Q10 items). REQ-72 and EXP rules are user-tagged, so each edit needs explicit user approval.
2. Add a note that ADR 0003's "tokens alone fix the recommendation" (step 5; EXP:130) is superseded for this decision. Do not edit the user decisions silently.
3. E1 retirement: record the decision and date (ADR step 6), tag the loser (`retired-rust` or `retired-ts`), archive it, remove it from CI and release assets, and keep the suite. Retirement is reversible only by restoring from the tag.
