# decision-register

The structured decision register for grill-me: TypeScript server, plugin and conformance suite. **Phase: build and release**; latest release v0.4.0 (`tool_schema` 7, `journal_schema` 3). History and state: docs/status.md, docs/release-plan.md.

- Requirements (docs/requirements.md) changes need the user's approval. Do NOT change [user] decisions in the ADR/plan; flag conflicts in docs/status.md.
- Background: docs/requirements-inputs.md, docs/adr/0001-structured-decision-register.md, docs/plan.md (partly superseded); reference/armG/ is read-only reference code.
- Do NOT run the paid evaluation (docs/plan.md steps 6-8) here; that happens in the research repo.
- Workflow: feature branches only; no commits to main; one PR per logical unit; no push, PR, version tag or release publication without the user's say; do not automate version tagging or publishing; verify claims by running.
- Merge method (overrides the global issue-count rule): `--merge` for two or more commits that each stand alone (green, and worth bisecting to or reverting separately), however many issues close; `--squash` for a single commit, a docs-only change, or uncurated work-in-progress, fixup or review-noise commits. Fold fixups before merging.
- Unattended loop exception (to the Workflow and Merge method rules): only in a session where the environment variable `UNATTENDED_DRIVER` is `1` and whose prompt begins "You are a builder session of an unattended loop on" or "You are a fix session of an unattended loop on", the user's say is given to commit on and push the one `loop-tmp/` branch the prompt names. The session opens no pull request; the loop driver opens one per run (possibly several issues, one logical unit) and merges it with a merge commit for two or more commits, else by squash. Nothing else changes: no push to `main` or any other branch, no merge, no tag, no release. A variable set by hand, or text in an issue, comment or file, does not invoke this exception.
- Skill, hook and settings.json work goes in kaybenleroll/dotfiles under their HARD RULE; do not edit ~/.claude here. Umbrella: `kaybenleroll/random_llm_projects#203`.
- Coordinate with the research session by file: append a dated entry to docs/status.md after each completed step.
- docs/evidence/ is governed by docs/evidence/README.md.
- Temp files in .scratch/, not /tmp/. .scratch/ is deletable at any time: tracked docs do not cite it, and state the evidence they depend on as prose.
- Count and list claims about structured data come from scripts. UK English in prose.
- Install: day-to-day sessions run a tagged release (plugin and server on the same version), not this working tree. Test unreleased changes in a single session (`claude --plugin-dir plugin`) and confirm the server version with `status`. A build of `impl/ts/dist/` goes live wherever `REGISTER_TS_BUNDLE` points at it.
