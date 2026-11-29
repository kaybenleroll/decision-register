# Memo: should the Rust/TypeScript decision stop the five-change count early?

Date: 2026-11-29 (revised). Author: assistant. Proposal only; it decides nothing.

> **Decisions for you**
> (a) End the five-change count now? yes / no (proposal A, section 6).
> (b) The language choice is NOT determined by the evidence (proposal B). Three questions only you can answer: how familiar you are with each language; whether Node 26 is on every target machine (confirmed only on skikk-thor, `docs/status.md:491`; skikklaptop and s3rbase unrecorded); whether non-Linux use matters (REQ-74 builds the Rust asset for Linux x86_64 only "for now", `docs/requirements.md:124`; REQ-6 puts Windows and macOS out of scope, `:46`; CI is ubuntu-24.04 only; nothing tests TypeScript off Linux).
> Your recorded gut-feeling lean is TypeScript (`docs/requirements-inputs.md:16,54`; ADR 0003:9; undated; "a leaning, not a decision"). The Rust tie-break "for type guarantees" is an [assistant] clause in REQ-72 that you confirmed only as a starting value (`docs/requirements.md:122`).

## 1. Status and scope

Nothing is retired, amended or adopted by this memo; merging it is not adopting the proposal. Terms used:
- ADR 0003: `docs/adr/0003-parallel-rust-typescript.md`. EXP: `docs/evidence/language-experiment.md`. E1: issue #33 (the retirement step). Q4, Q8, Q10: numbered items 4, 8, 10 in EXP section 9 (counting rule, E1 timing, early stop).
- I1 to I5: the five build slices before the experiment proper. PARTIAL: token figures from subagents only, main-thread tokens excluded, so lower bounds.
- M2: the milestone "full suite green in both builds". Date used here: 2026-11-19, per issue #79 ("verified met on main at b03446d", committed 2026-11-19; checked with `gh issue view 79`).
- Not edited: `docs/adr/*`, `docs/requirements.md`, any section of EXP, any issue.
- The research reports behind this memo (`.scratch/research-lang-*.md`) are uncommitted and not available to you; where possible this memo cites repo files instead. Figures I could not re-check against the repo or `gh` are marked UNVERIFIED.

## 2. The decision this feeds and the margin rule as written

- ADR 0003 retires one of Rust and TypeScript (ADR:9-17; REQ-70, REQ-72).
- Trigger: both pass the suite and the first five real changes are applied to both (ADR:38). Margin rule (ADR:42): "If mean tokens per change differ by more than 20%, the cheaper language is recommended. Within 20%, Rust is recommended for its type guarantees." The user decides (ADR:43).
- The denominator of "20%" is not defined anywhere (20% of Rust, of TypeScript, of the pair mean?). The ADR also says the test uses paired per-change differences, so "mean tokens" versus "paired differences" is itself ambiguous.
- "Tokens alone fix the recommendation" is EXP item 7 wording (EXP:130), not ADR text. ADR:71-72: the data is "thin", "the decision is the user's, not the arithmetic's", and the Rust tie-break is "a judgement ... not an empirical result".
- Q10 (EXP:133-134, confirmed 2026-11-23): no automatic early stop; you may stop at any time.

## 3. Why the five-change count cannot proceed or carry the decision

(i) Counting position. Zero of five counted changes exist. #80 is named change 1 (EXP:124), but its own issue body says "candidate change ... NOT yet chosen" (checked), its 2026-11-28 comment moves it back to M5, and it is behaviour-neutral ("Behaviour must not change (suite stays 135/135)"), so it fails the literal test "alter suite-covered behaviour" and counts only by designation. The EXP section 5 table is empty.

(ii) Arrival rate (git log since b03446d, my classification of PRs). Seven server-behaviour PRs from 2026-11-19 to 11-25 (#91, #103, #110, #115, #118, #120, #129), none since 11-25; two scenario-only PRs (#151, #152) after that. Open issues are #33, #34, #79, #80, #81; only #80 proposes code, and nothing in `docs/release-plan.md` plans a behaviour change. The project is in the release phase and the burst came from live-run discoveries, not a pipeline.

(iii) Excluded changes. Per-language token cost is not recoverable for any of them (subagent-only lower bounds; edit order inferred from Bash commands; heuristic attribution):

| Change | Exclusion | Per-language tokens |
|---|---|---|
| #113 owner claim (PRs #118, #120) | no designated first implementer, no at-the-time rows (EXP:126; the basis is the assistant's interpretation, not text) | One agent edited both languages in the same calls. #118: 28.4k total, Rust 8.8k-18.4k, TS 0.7k-10.3k, about 33% unattributable. #120: 61.1k, Rust 12.0k-16.8k, TS 11.5k-16.3k, about 53% unattributable |
| #109 / #110 | same gap (status.md ruling 2026-11-24); absent from the EXP not-counted list | One agent, both languages: 11.5k, Rust 0-4.7k, TS 0.9k-5.6k |
| #114 Phase 1 (#115) | your ruling 2026-11-22; also appears not to have changed a suite scenario (the research agent's inference from S-71a unchanged; UNVERIFIED) | One commit, both builds: 11.1k plus 19.2k verify |
| #91 | defect fix (ADR defect-fix log) | Separable, but lower bound only: Rust 27.8k, TS 31.1k, with shared agents unsplit |

(iv) Power. `docs/evidence/language-power-simulation/` (seed 20261129, reproducible) simulates four readings of the 20% margin: (a) sum R / sum T; (b) mean of per-change R/T; (c) mean difference over the mean of the two language means; (d) median difference over the median pair mean. Inputs are rough lower bounds from three non-counted slices, so magnitudes are order-of-magnitude only; these are simulation results, not measurements.
- "The 20% test is below the noise floor" holds under all four readings. With truly equal languages the rule recommends TypeScript about 20-38% of the time at moderate noise (about 29-66% at high noise). With TypeScript truly 30% cheaper it detects it only about 55-65% of the time at n=5 (readings a, c, d).
- The limiter is per-change noise in which language is cheaper, not the count and not raw-total weighting. Change-size variance alone is harmless once the test is paired. The earlier claim that raw-total weighting was the problem does not hold. More changes do not fix it: at high noise power at a 30% gap moves from about .53 at n=1 to .55 at n=5.
- Reading (b) is biased (Jensen's inequality) and gets worse as n grows (false TypeScript rate .44 at n=1 to .66 at n=5 at high noise). Its apparent extra power is mostly that bias. Avoid it.
- "Bias toward TypeScript at odd n" exists only if a second-implementer discount exists (Rust goes first at n=1, 3, 5). I4 (lockstep) and I5 (no TS change) do not support a discount; I1 is confounded. Treat it as an assumption: base case no discount, sensitivity 15% and 30%.

## 4. Evidence dossier (HEAD 94e6f5b; measured today unless stated)

| Dimension | Rust | TypeScript | Lean | Reliability |
|---|---|---|---|---|
| Start time (REQ-90 < 1 s) | 2 ms | 39 ms | Rust | High; both pass 25x or more; irrelevant to users |
| Idle RSS (limit 200 MiB) | 2.9 MiB | 52.2 MiB | Rust | High; both pass |
| Install footprint | 1.13 MB binary, glibc >= 2.34 | 146 KB bundle, needs Node 26 (143 MiB install) | Tie | High; Rust has no prerequisite, TS bundle is 7x smaller |
| Non-test source | 3,410 lines | 2,817 lines (17.4% smaller) | TS | Medium; Rust figure from inline-test brace matching (an earlier draft said 21%, wrong) |
| Dependencies | 3 direct crates (22 locked) | 0 runtime (61 locked, all dev) | TS on runtime, Rust on total tree | High |
| Parity | 158/158 conformance | 158/158 | Tie | Medium; text bodies unpinned; 3 of 4 I5 differences closed by editing a build (2 TS, 1 Rust) |
| Defects (7 found) | Rust-only 2 (#73, #104) | TS-only 1 (#102, the P1) | Tie | Low (tiny n). Both 2 (#90, #113), spec 2. Two reports disagree on #94: one counts it as spec/plugin, the other as TypeScript (labels are `area: typescript` and `area: plugin`) |
| First-submission suite failures | I1 1, I4 27, I5 0 | I1 0, I4 0, I5 0 | Weak TS | Very low; TS built second or in lockstep; Rust I4 failures partly expected-red |
| CI job time (median, n=59) | 54 s | 56 s | Tie | High; jobs run in parallel |
| Conformance step | 16 s | 24 s | Rust, minor | High |
| CI and release failures by language | 0 | 0 | Tie | High (seeded demo excluded) |
| Post-M2 churn (added lines, commits) | 1,079; 13 | 745; 14 | Slight TS on volume | Medium; "since cb8b3ce" is a research agent's proxy for M2 (same day as b03446d); 10 commits touched both |
| Build tokens (I1, I4, I5, lower bounds) | 161k, 53k, 31k | 92k, 61k, 4k | None | Very low: order effect, lockstep, I5 TS needed no change |

What favours TypeScript, stated plainly: no runtime dependencies, smaller source, smaller bundle, platform independence on paper, your recorded lean, and #104 (Rust blocking on a stalled stdout reader) as a Rust-specific defect class. What favours Rust: tiny start and memory footprint, no Node prerequisite (TS needed `libatomic1` for Node 26 in one clean-container trial), and #102 (Node `process.exit` losing queued stdout) as a TS-specific defect class. The #102 and #104 classes offset. Overall: mostly ties; no large, reliable, decision-relevant difference.

## 5. Contradictions and gaps

- #80 is "change 1" in EXP:124 and status.md, but its issue body says NOT yet chosen, and it moved back to M5.
- #109 and #104 are absent from the EXP not-counted list (EXP:125); #109 appears only in status.md and REQ-24's note, #104 only in the ADR defect-fix log.
- No document defines what the 20% is measured against.
- No document records why five. It reads as a starting value that fits the alternation (REQ-72 says only "starting values").
- Q8 (EXP:131, confirmed 2026-11-18): "E1 waits for both ... no interim decision". An early stop would override it.
- No document considers organic changes failing to arrive; the exclusion rulings used up the candidates that did.
- The #113 ruling is tagged [user] in EXP:126 while its own text says the basis is the assistant's interpretation.
- "Type guarantees" has no observed support: ADR:30 records no compiler or type-checker catch in spike 3, and I found no record of one in the I1-I5 builds either (one research report said i5-parity.md records this; I could not find that text: UNVERIFIED).

## 6. Two separate proposals

Proposal A: end the count. Well supported (about 85% on one independent review's estimate, that reviewer's number, not mine). Reasons: nothing counted exists, nothing is queued, past candidates cannot be re-costed per language, and the 20% test cannot resolve a gap below roughly 30% whatever n is. Strongest counter-argument: waiting is nearly free while nothing is queued. CI is 54 s against 56 s in parallel, and planning, review and scenarios are shared, so there is no demonstrated urgency or running cost to avoid. The real deadline is sequencing: decide before the next behaviour change is built, so it is built once (the forward guard, EXP:127, otherwise forces a section 5 slot first). Ending the count would override Q8 and needs your approval; it does not retire anything.

Proposal B: language. The evidence does not separate them (section 4). Rust is only the ADR's provisional tie-break, designed for a test that ran and landed within 20%; that test did not run. "Type guarantees" has no observed support, and "Rust default" is not evidence of support. Options, neutral:
1. Keep Rust: matches the tie-break, smallest footprint, no Node prerequisite; against your recorded TS lean, and needs a stated reason.
2. Keep TypeScript: matches your recorded lean, 0 runtime dependencies, smaller source; needs Node 26 on every machine and is untested off Linux.
3. Defer the language choice, end only the count.
This is your preference decision, turning on the three questions in the box.

## 7. Jury questions (appendix, for a later panel; language choice excluded)

- Q1 The count: (a) end now (section 3); (b) wait for organic changes (sections 3(ii), 6); (c) relax the rule.
- Q2 If relaxed, which relaxation (each is a change to [user]-tagged text, section 8):
  - count both-build changes as pair-level, flagged "no first implementer" (section 3(iii) #113, #109);
  - count #113 or #109 retroactively (per-language costs are NOT recoverable, section 3(iii));
  - stop at an even n, 2 or 4, where the order effect is smaller (section 3(iv));
  - define the 20% on paired differences with a stated denominator, avoiding mean-of-ratios (section 3(iv), reading b);
  - let the decision rest on the wider evidence as well as tokens (section 4; supersedes EXP:130).
- Q3 Timing: decide before #80 is built so it is built once, or let #80 run through the experiment as change 1 (section 6; #80 is the only queued change and is behaviour-neutral).

## 8. What adopting a proposal would require (separate steps, NOT done here)

1. Amend the #33 acceptance criteria and drop rule, and EXP section 9 items (Q4, Q7, Q8, Q10), the first-implementer rule, and the [user]-tagged REQ-72 text. Each edit needs your explicit approval.
2. Record that EXP item 7 ("tokens alone") is superseded for this decision.
3. Only then E1 retirement: record the decision and date (ADR step 6), tag the loser (`retired-rust` or `retired-ts`), archive it, remove it from CI and release assets; the suite stays. Reversible only by restoring from the tag.
