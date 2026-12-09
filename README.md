# decision-register

Structured decision register for the grill-me interview skill: an MCP server with typed calls, a JSONL store, hooks, and plugin packaging.

Status: built and released. One implementation (TypeScript, `impl/ts`) passes the conformance suite; the Rust build was retired in #168 (git tag `retired-rust`); the plugin is in `plugin/`. Releases v0.1.0 to v0.1.3 are published (v0.1.3, `tool_schema` 5, owner-aware register: `owner_skill` on `status`, tagged 2026-11-26; release unit #128). v0.2.0 (TypeScript-only) release prepared (unit #179); tag held until kaybenleroll/dotfiles#750 lands. Unit #187 (merged, in v0.2.0, unreleased) moves the contract to `tool_schema` 6 and `journal_schema` 3: suspend and restore of an interview, pause, defer, with the plugin commands `/decision-register:pause|unpause|suspend|restore|defer` (`plugin/commands/`). Install and release steps: docs/release-plan.md and plugin/README.md. Install order: put `register.mjs` on the Claude process `PATH` (or set `REGISTER_TS_BUNDLE`), then enable the plugin, then restart; with the bundle missing the failure is hidden (plugin/README.md, INSTALL).

- Requirements: docs/requirements.md (inputs: docs/requirements-inputs.md)
- Release and install plan: docs/release-plan.md
- Decision record: docs/adr/0001-structured-decision-register.md
- Build plan of record: docs/plan.md
- Progress log: docs/status.md
- Arm G reference code (read-only snapshot): reference/armG/

MIT (see LICENSE).
