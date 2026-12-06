# Memo: should the Rust/TypeScript decision stop the five-change count early?

Date: 2026-11-29 (revised). Author: assistant. Proposal only; it decides nothing.

> **Decisions for you**
> "The count" is the experiment in ADR 0003: apply the first five real changes made after milestone M2 to both builds, compare tokens, then retire one language (issue #33).
> (a) End the count now? yes / no. Yes ends the count, overrides EXP Q8 ("E1 waits for both, no interim decision"), retires nothing, and each rule edit still needs your later approval (section 8). Recommendation: yes. Nothing counted exists, nothing is queued, and the 20% test cannot resolve a gap below roughly 30% (sections 3, 6).
> (b) The language choice is NOT determined by the evidence. Either answer three questions or choose to defer ("defer the language choice until the next behaviour change or release", section 6 option 3):
> 1. How familiar are you with each language? 2. Is Node 26 on every target machine? REQ-73's launcher needs `node` on the PATH of the Claude Code process, and the bundle does not include it. Confirmed only on skikk-thor (`docs/status.md:491`); skikklaptop and s3rbase unrecorded. 3. Does non-Linux use matter? REQ-74 builds the Rust asset for Linux x86_64 only "for now"; REQ-6 puts "Windows and macOS binaries" out of scope [user, "for now"]; CI is ubuntu-24.04 only and nothing tests TypeScript off Linux.
> Your recorded lean is TypeScript for "type safety, performance" (`docs/requirements-inputs.md:16,54`; ADR 0003:9; undated). "This is a leaning, not a decision" is the assistant's gloss in that file, not your words. The Rust tie-break (REQ-72, `docs/requirements.md:122`; ADR 0003:42) is part of text you confirmed as starting values [user: gate walk 2026-11-16]; its "for type guarantees" rationale carries no separate tag, and ADR:72 calls it "a judgement ... not an empirical result".

## 1. Status and scope

Nothing is retired, amended or adopted by this memo; merging it is not adopting the proposal. Terms:
- ADR 0003: `docs/adr/0003-parallel-rust-typescript.md`. EXP: `docs/evidence/language-experiment.md`. E1: issue #33 (the retirement step). EXP Q4, Q8, Q10: numbered items 4, 8, 10 in EXP section 9 (counting rule, E1 timing, early stop); EXP item 7 is "tokens alone fix the recommendation".
- I1 to I5: the five build slices before the experiment proper. PARTIAL: token figures from subagents only, main-thread tokens excluded, so lower bounds.
- M2: milestone "full suite green in both builds", 2026-11-19 per issue #79 ("verified met on main at b03446d"). M5: the experiment close-out milestone (`docs/build-plan.md:37`).
- Not edited: `docs/adr/*`, `docs/requirements.md`, EXP, any issue.
- The research reports behind this memo (raw notes were not kept) are uncommitted; where possible this memo cites repo files. Figures I could not re-check are marked UNVERIFIED.

## 2. The decision this feeds and the margin rule as written

- ADR 0003 retires one of Rust and TypeScript (ADR:9-17; REQ-70, REQ-72).
- Trigger: both pass the suite and the first five real changes are applied to both (ADR:38). Margin rule (ADR:42): "If mean tokens per change differ by more than 20%, the cheaper language is recommended. Within 20%, Rust is recommended for its type guarantees." The user decides (ADR:43).
- The denominator of "20%" is not defined anywhere (20% of Rust, of TypeScript, of the pair mean?). The ADR also says the test uses paired per-change differences, so "mean tokens" versus "paired differences" is itself ambiguous.
- "Tokens alone fix the recommendation" is EXP item 7 wording (EXP:130), not ADR text. ADR:71-72: the data is "thin", "the decision is the user's, not the arithmetic's", and the Rust tie-break is "a judgement ... not an empirical result".
- Q10 (EXP:133-134, confirmed 2026-11-23): no automatic early stop; you may stop at any time.

## 3. Why the five-change count cannot proceed or carry the decision

(i) Counting position. Zero of five counted changes exist. #80 is named change 1 (EXP:124), but its own issue body says "candidate change ... NOT yet chosen" (checked), its 2026-11-28 comment moves it back to M5, and it is behaviour-neutral ("Behaviour must not change (suite stays 135/135)"), so it fails the literal test "alter suite-covered behaviour" and counts only by the 2026-11-23 default designation. The EXP section 5 table is empty.

(ii) Arrival rate (git log since b03446d, my classification of PRs). Seven server-behaviour PRs from 2026-11-19 to 11-25 (#91, #103, #110, #115, #118, #120, #129), none since 11-25; two later PRs (#151, a contract-doc change; #152) after that. Open issues are #33, #34, #79, #80, #81; only #80 proposes code, and nothing in `docs/release-plan.md` plans a behaviour change. The project is in the release phase and the burst came from live-run discoveries, not a pipeline.

(iii) Excluded changes. Per-language token cost is not recoverable for any of them (subagent-only lower bounds; edit order inferred from Bash commands; heuristic attribution):

| Change | Exclusion | Per-language tokens |
|---|---|---|
| #113 owner claim (PRs #118, #120) | no designated first implementer, no at-the-time rows (EXP:126; the basis is the assistant's interpretation, not text) | One agent edited both languages in the same calls. #118: 28.4k total, Rust 8.8k-18.4k, TS 0.7k-10.3k, about 33% unattributable. #120: 61.1k, Rust 12.0k-16.8k, TS 11.5k-16.3k, about 53% unattributable |
| #109 / #110 | same gap (status.md ruling 2026-11-24); absent from the EXP not-counted list | One agent, both languages: 11.5k, Rust 0-4.7k, TS 0.9k-5.6k |
| #114 Phase 1 (#115) | your ruling 2026-11-22; also appears not to have changed a suite scenario (a research agent's inference; UNVERIFIED) | One commit, both builds: 11.1k plus 19.2k verify |
| #91 | defect fix (ADR defect-fix log) | Separable, but lower bound only: Rust 27.8k, TS 31.1k, with shared agents unsplit |

(iv) Power. `docs/evidence/language-power-simulation/` (seed 20261129, reproducible) simulates four readings of the 20% margin: (a) sum R / sum T; (b) mean of per-change R/T; (c) mean difference over the mean of the two language means; (d) median difference over the median pair mean. Inputs are rough lower bounds from three non-counted slices, so magnitudes are order-of-magnitude only; these are simulation results, not measurements.
- Under all four readings the 20% test is at or below the noise in the three data slices. With truly equal languages the rule recommends TypeScript about 19-38% of the time at moderate noise (29-66% at high noise, including biased reading b). If Rust truly costs 1.3x TypeScript (a 30% gap; TypeScript about 23% cheaper), it recommends TypeScript only about 54-64% of the time at n=5 at moderate noise and 45-55% at high noise (readings a, c, d; `sim_lang_E.out`). The false-recommendation rates count only recommending TypeScript. The output does not print the Rust side; by the symmetry of the simulated noise a false Rust recommendation is about as likely, so a false decisive result is roughly twice the printed rate (UNVERIFIED as a printed figure).
- The limiter is per-change noise in which language is cheaper, not the count and not raw-total weighting. Change-size variance alone is harmless once the test is paired. More changes do not fix it: at high noise, power at a 30% gap moves from about .53 at n=1 to .55 at n=5. "Cannot resolve below roughly 30%" and the noise level rest on only two or three confounded, non-counted slices (I1 order effect; I5 needed no TypeScript change), so they are order-of-magnitude conclusions.
- Reading (b) is biased (Jensen's inequality) and gets worse as n grows (false TypeScript rate .44 at n=1 to .66 at n=5 at high noise). Its apparent extra power is mostly that bias. Avoid it.
- Bias toward TypeScript at odd n exists only if a second-implementer discount exists (Rust goes first at n=1, 3, 5). I4 (lockstep) and I5 (no TypeScript change) do not support a discount; I1 is confounded. Treat it as an assumption: base case no discount, sensitivity 15% and 30%. An even n helps only if that discount exists.

## 4. Evidence dossier (HEAD 94e6f5b; measured today unless stated)

| Dimension | Rust | TypeScript | Lean | Reliability |
|---|---|---|---|---|
| Start time (REQ-90 < 1 s) | 2 ms | 39 ms | Rust | High; both pass 25x or more; irrelevant to users |
| Idle RSS (limit 200 MiB) | 2.9 MiB | 52.2 MiB | Rust | High; both pass |
| Install footprint | 1.13 MB binary, glibc >= 2.34 | 146 KB bundle, needs Node 26 (143 MiB install) | Tie | High; Rust has no prerequisite, TS bundle is 7x smaller |
| Non-test source | 3,410 lines | 2,817 lines (17.4% smaller) | TS | Medium; Rust figure from inline-test brace matching (an earlier draft said 21%, wrong) |
| Dependencies | 3 direct crates (22 locked, including the root crate) | 0 runtime today (61 locked, all dev); #80 would add zod as the first runtime dependency ("will be added when reached") | TS on runtime today, Rust on total tree | High |
| Parity | 158/158 conformance | 158/158 | Tie | Medium; text bodies unpinned; 3 of 4 I5 differences closed by editing a build (2 TS, 1 Rust) |
| Defects (7 found) | Rust-only 2 (#73, #104) | TS-only 1 (#102, the P1) | Tie | Low (tiny n). Both 2 (#90, #113), spec 2. Two reports disagree on #94: one counts it as spec/plugin, the other as TypeScript (labels are `area: typescript` and `area: plugin`) |
| First-submission suite failures | I1 1, I4 27, I5 0 | I1 0, I4 0, I5 0 | Weak TS | Very low; TS built second or in lockstep; Rust I4 failures partly expected-red |
| CI job time (median, n=59) | 54 s | 56 s | Tie | High; jobs run in parallel |
| Conformance step | 16 s | 24 s | Rust, minor | High |
| CI and release failures by language | 0 | 0 | Tie | High (seeded demo excluded) |
| Post-M2 churn (added lines, commits) | 1,079; 13 | 745; 14 | Slight TS on volume | Medium; "since cb8b3ce" is a research agent's proxy for M2 (same day as b03446d); 10 commits touched both |
| Build tokens (I1, I4, I5, lower bounds) | 161k, 53k, 31k | 92k, 61k, 4k | None | Very low: order effect, lockstep, I5 TS needed no change |
| Spike 3 tokens (3 changes, ADR:29) | 54.9k | 38.7k | TS | Very low: n=1 per language, recalled from task notifications, not in the evidence files; ADR:42 cites its "30% gap" as a single trial |
| #91 fix size (research note, raw notes not kept, line 78; from ADR) | +301 lines, +38 KB | +153 lines, +1.5 KB | TS | Low; one change, not repeated |
| 50,000-item register (research-lang-C1.md:19) | status 263 ms, replay 11.1 s | status 72 ms, replay 8.1 s | TS | Medium; not reachable by real interviews |
| 16 MiB prompt RSS (research-lang-C1.md:16) | 6.9 MiB | 149.7 MiB | Rust | Medium; off-profile load |

What favours TypeScript, stated plainly: no runtime dependencies, smaller source, smaller bundle, platform independence on paper, your recorded lean, spike 3 and #91 sizes, and #104 (Rust blocking on a stalled stdout reader) as a Rust-specific defect class. What favours Rust: tiny start and memory footprint (including large payloads), no Node prerequisite (TS needed `libatomic1` for Node 26 in one clean-container trial), and #102 (Node `process.exit` losing queued stdout) as a TS-specific defect class. The #102 and #104 classes offset. Overall: mostly ties; no large, reliable, decision-relevant difference. Your recorded lean rested on "type safety, performance", the same ground the Rust tie-break and the performance rows address; the measured performance rows split both ways.

## 5. Contradictions and gaps

- #80 is "change 1" in EXP:124 and status.md, but its issue body says NOT yet chosen, and it moved back to M5.
- #109 is absent from the EXP not-counted list (EXP:125) and appears only in status.md and REQ-24's note. #104 is also absent from that list but is recorded as "Not one of the five measured changes" (ADR:54; `docs/status.md:632-643`), so it is not a gap.
- No document defines what the 20% is measured against.
- No document records why five. It reads as a starting value that fits the alternation (REQ-72 says only "starting values").
- Q8 (EXP:131, confirmed 2026-11-18): "E1 waits for both ... no interim decision". An early stop would override it.
- No document considers organic changes failing to arrive; the exclusion rulings used up the candidates that did.
- The #113 ruling is tagged [user] in EXP:126 while its own text says the basis is the assistant's interpretation.
- "Type guarantees" has no observed support: ADR:30 records no compiler or type-checker catch in spike 3, and I found no record of one in the I1-I5 builds either (one research report said i5-parity.md records this; I could not find that text: UNVERIFIED).

## 6. Two separate proposals

Proposal A: end the count. Well supported. Reasons: nothing counted exists, nothing is queued, past candidates cannot be re-costed per language, and the 20% test cannot resolve a gap below roughly 30% whatever n is. Strongest counter-argument: waiting is nearly free while nothing is queued. CI is 54 s against 56 s in parallel, and planning, review and scenarios are shared, so there is no demonstrated urgency or running cost to avoid. The real deadline is sequencing: decide before the next behaviour change is built, so it is built once (EXP:127 requires a new behaviour change to be given a slot in EXP section 5, with its first implementer named, before it is built). Ending the count would override Q8 and needs your approval; it does not retire anything.

Proposal B: language. The evidence does not separate them (section 4). Rust is only the ADR's provisional tie-break, designed for a test that ran and landed within 20%; that test did not run. "Type guarantees" has no observed support, and "Rust default" is not evidence of support. Options, neutral:
1. Keep Rust: matches the tie-break, smallest footprint, no Node prerequisite; against your recorded TS lean, and needs a stated reason.
2. Keep TypeScript: matches your recorded lean, 0 runtime dependencies, smaller source; needs Node 26 on every machine and is untested off Linux.
3. Defer the language choice until the next behaviour change or release; end only the count.
This is your preference decision, turning on the three questions in the box.

## 7. Jury questions (appendix, for a later panel; the language itself is excluded)

- J1 The count: (a) end now (section 3); (b) wait for organic changes (sections 3(ii), 6); (c) relax the rule; (d) stop at fewer than five, an even n such as 2 or 4 (helps only if the assumed second-implementer discount exists, section 3(iv)).
- J2 If relaxed, which relaxation (each changes [user]-tagged text, section 8):
  1. count both-build changes as pair-level, flagged "no first implementer" (#113, #109, section 3(iii));
  2. count #113/#109 retroactively as pair-level only (per-language cost not recoverable);
  3. define the 20% on paired differences with a stated denominator, avoiding mean-of-ratios (section 3(iv), reading b);
  4. accept a recommendation not based on tokens alone for the retirement (supersedes EXP:130; the language itself is excluded from the panel).
- J3 Timing: (1) decide before #80 is built so it is built once; (2) let #80 run through the experiment as change 1. #80 is the only queued change, is behaviour-neutral, fails the literal qualification test and counts only by the 2026-11-23 default.

## 8. What adopting a proposal would require (separate steps, NOT done here)

1. Amend the #33 acceptance criteria and drop rule, and EXP section 9 items (Q4, item 7, Q8, Q10), the first-implementer rule, and the [user]-tagged REQ-72 text. Each edit needs your explicit approval.
2. Record that EXP item 7 ("tokens alone") is superseded for this decision.
3. Only then E1 retirement: record the decision and date (ADR step 6), tag the loser (`retired-rust` or `retired-ts`), archive it, remove it from CI and release assets; the suite stays. Reversible only by restoring from the tag.
