# decision-register

Structured decision register for the grill-me interview skill: an MCP server with typed calls, a JSONL store, hooks, and plugin packaging.

Status: built and released. One implementation (TypeScript, `impl/ts`) passes the conformance suite; the Rust build was retired in #168 (git tag `retired-rust`); the plugin is in `plugin/`. Releases v0.1.0 to v0.1.3, v0.2.0, v0.3.0 and v0.4.0 are published; v0.4.0 (tagged and released on 2026-12-29, `tool_schema` 7, `journal_schema` 3) is the latest: plugin, server and register-mode skills have to move together. v0.3.0 (tagged and released on 2026-12-22, `tool_schema` 6, `journal_schema` 3) made no contract change from v0.2.0. (v0.1.3, `tool_schema` 5, owner-aware register: `owner_skill` on `status`, tagged 2026-11-26; release unit #128). v0.2.0 (TypeScript-only, `tool_schema` 6) was released on 2026-12-09 (unit #179); grill-me was in plain mode against it until kaybenleroll/dotfiles#750 (closed; PR kaybenleroll/dotfiles#756), so the register-mode skills of that time accepted `tool_schema` 6 and v0.2.0 (plugin and server) records; v0.1.3 stays pinnable (plugin/README.md, "Pinning v0.1.3"). Unit #187 (in v0.2.0) moves the contract to `tool_schema` 6 and `journal_schema` 3: suspend and restore of an interview, pause, defer, with the plugin commands `/decision-register:pause|unpause|suspend|restore|defer` (`plugin/commands/`). Install and release steps: docs/release-plan.md and plugin/README.md. To upgrade an install, use `upgrade.sh` (plugin/README.md, "Upgrading"). Install order: put `register.mjs` on the Claude process `PATH` (or set `REGISTER_TS_BUNDLE`), then enable the plugin, then restart; with the bundle missing the failure is hidden (plugin/README.md, INSTALL).

Skills for v0.4.0 (kaybenleroll/dotfiles#955): `grill-me` records only with register `tool_schema` 7; `query-walkthrough` has no schema check of its own and records only as part of a recorded `grill-me` interview.

- Limits of the user-answer check: an answer recorded as yours is not proof that you gave it (plugin/README.md, "Limits of the user-answer check").
- Requirements: docs/requirements.md (inputs: docs/requirements-inputs.md)
- Release and install plan: docs/release-plan.md
- Decision record: docs/adr/0001-structured-decision-register.md
- Build plan: docs/build-plan.md (draft for review; carries the lifecycle revision of 2026-11-16 and later changes); docs/plan.md (earlier plan, superseded in part 2026-11-15)
- Progress log: docs/status.md
- Arm G reference code (read-only snapshot): reference/armG/

MIT (see LICENSE).
