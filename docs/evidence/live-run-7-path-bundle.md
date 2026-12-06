# Live run 7, 2026-11-29 (PATH reach and `REGISTER_TS_BUNDLE` via settings `env`; issue #145 criterion 3)

Runner: `u4-run.sh --yes` (bundled in `run-live-evidence.sh`, an ephemeral run script not kept; exit 0). Every result is a single trial (single-trial label): one interactive session per case, haiku, one prompt each. Raw panes, debug logs and install logs were kept locally only (private and gitignored, not committed, raw output not kept). The verdicts rest on the transcript `status` tool results, the debug-log `serverInfo` and `/proc` data, not on the model's pane reply.

- Claude Code 2.1.332. Plugin: a `git archive` copy of origin/main 7021c0e (plugin 0.1.3) with no `impl/` sibling, so launcher step 2 cannot apply, loaded with `--plugin-dir`.
- Install: mise v0.1.3 into fresh, isolated `MISE_DATA_DIR`, `MISE_CONFIG_DIR`, `MISE_CACHE_DIR` and `MISE_STATE_DIR` (separate data dirs for the Rust and bundle installs), no token (`GITHUB_TOKEN`, `GH_TOKEN`, `MISE_GITHUB_TOKEN` removed). sha256 matched the v0.1.3 `SHA256SUMS`: register-rs `dc771e0c75c38dc5aec829926236c12380a775d9bacc32873f153f5ec2d99c71`, register.mjs `8700d0ec948acdb2198a6aee647f0fcad1af8e9fb44b136ab1f51a3a6bc95249`.
- Command: `claude --model haiku --plugin-dir <plugin copy> --setting-sources project --allowedTools mcp__plugin_decision-register_register__status [--settings <file> (case B)] --debug hooks,mcp --debug-file <log>` in `tmux` on a private socket (`-L u4run`), with `REGISTER_IMPL`, `REGISTER_TS_BUNDLE` and the token variables unset for the child, `PATH` set per case, fresh data root per case. The user's own `~/.claude/settings.json` was not loaded (`--setting-sources project`), and holds no `REGISTER_*` keys.
- Prompt: "Call the decision-register status tool once (the MCP tool named status). Then reply with exactly two lines quoting server_version and tool_schema verbatim from its result. Do nothing else."
- Spend: interactive mode is not metered on this login; estimates at assumed Haiku prices (1.00 / 1.25 / 0.10 / 5.00 USD per million for input, cache write, cache read, output), not billed figures. Case A USD 0.0336, case B USD 0.0310, total USD 0.0646.

## Verdict

Criterion 3: MET for the two cases below, with the limits stated at the end.

| Case | Setup | `status` result | Serving process |
|---|---|---|---|
| A register-rs via `PATH` | child `PATH` = shim dir, the isolated mise install dir for register-rs, `/usr/local/bin:/usr/bin:/bin`; no `REGISTER_*` variables | `server_version` `0.1.3`, `tool_schema` 5 | `exe=.../mise/data-rs/installs/github-kaybenleroll-decision-register/0.1.3/register-rs`; debug log `serverVersion` `register-rs` `0.1.3` |
| B register-ts via `REGISTER_TS_BUNDLE` in settings `env` | child `PATH` = shim dir plus `/usr/local/bin:/usr/bin:/bin` only (`register-rs` and `register.mjs` both resolve to none); `--settings` file with `env` `REGISTER_IMPL=ts` and `REGISTER_TS_BUNDLE=<isolated register.mjs>` | `server_version` `0.1.3`, `tool_schema` 5 | `node <isolated register.mjs>` with `REGISTER_IMPL=ts` and `REGISTER_TS_BUNDLE` in its environment; debug log `serverVersion` `register-ts` `0.1.3` |

## Case A: Rust default, register-rs found on `PATH` (single trial)

Child `PATH` (verbatim):

```
<run>/shim:<run>/mise/data-rs/installs/github-kaybenleroll-decision-register/0.1.3:/usr/local/bin:/usr/bin:/bin
  register-rs -> <run>/mise/data-rs/installs/github-kaybenleroll-decision-register/0.1.3/register-rs; register.mjs -> none
```

`status` tool result from the session transcript (verbatim):

```
{"decision_log":null,"hook_health":{"check_stop":0,"note_prompt":0,"prompt_seen":true,"skill_started":0},"interview_id":null,"items":{"open":0,"parked":0,"resolved":0,"stale":0},"journal_schema":2,"last_event":0,"owner_skill":null,"resumable":[],"server_version":"0.1.3","state":"none","tool_schema":5,"tree":[],"version_mismatch":null,"write_error":null}
```

Debug log and `/proc` while the session was open (verbatim; `<run>` is `.scratch/u4run-20261129T000429Z`):

```
"serverVersion":{"name":"register-rs","version":"0.1.3"}
pid 1276271: exe=<run>/mise/data-rs/installs/github-kaybenleroll-decision-register/0.1.3/register-rs cmd=register-rs
    env PATH=<run>/shim:<run>/mise/data-rs/installs/github-kaybenleroll-decision-register/0.1.3:/usr/local/bin:/usr/bin:/bin
```

Model reply: `server_version: "0.1.3"` and `tool_schema: 5`, matching the tool result.

## Case B: register-ts via `REGISTER_TS_BUNDLE` from settings `env`, install dir off `PATH` (single trial)

Settings file passed with `--settings` (verbatim):

```
{
  "env": {
    "REGISTER_IMPL": "ts",
    "REGISTER_TS_BUNDLE": "<run>/mise/data-ts/installs/github-kaybenleroll-decision-register/0.1.3/register.mjs"
  }
}
```

Child `PATH`: `<run>/shim:/usr/local/bin:/usr/bin:/bin` (register-rs -> none; register.mjs -> none; `node` resolves to the shim).

`status` tool result from the session transcript (verbatim):

```
{"server_version":"0.1.3","tool_schema":5,"journal_schema":2,"state":"none","interview_id":null,"owner_skill":null,"items":{"open":0,"resolved":0,"parked":0,"stale":0},"tree":[],"hook_health":{"note_prompt":0,"skill_started":0,"check_stop":0,"prompt_seen":true},"last_event":0,"resumable":[],"version_mismatch":null,"decision_log":null,"write_error":null}
```

Debug log and `/proc` (verbatim):

```
"serverVersion":{"name":"register-ts","version":"0.1.3"}
pid 1280416: exe=/home/mcooney/.local/share/mise/installs/node/26.10.0/bin/node cmd=node <run>/mise/data-ts/installs/github-kaybenleroll-decision-register/0.1.3/register.mjs
    env REGISTER_IMPL=ts
    env REGISTER_TS_BUNDLE=<run>/mise/data-ts/installs/github-kaybenleroll-decision-register/0.1.3/register.mjs
```

Model reply: `server_version: "0.1.3"` and `tool_schema: 5`, matching the tool result.

## Journals

A `status` call with no interview writes no journal (`contract/journal.md`, "Hook calls while no interview exists write nothing"): the fresh data roots held no files, and the user's own roots were unchanged (inline 22 before and after, marketplace 29 before and after).

## Limits

- Case B supplied the `env` block through a `--settings <file>`, which is a different settings source from the user-level or project `settings.json`; the `env` mechanism is the same but loading from those two files is not shown here.
- A `register.mjs` found on `PATH` (launcher step 3) is not shown: case B takes the bundle through `REGISTER_TS_BUNDLE` with the install dir off `PATH`, and case A uses `register-rs` on `PATH`. Neither case shows `mise activate` or shims placing the install on `PATH`.
- The plugin was loaded with `--plugin-dir`, not from the marketplace; a clean machine and token use are not covered.
- One trial per case, one Claude Code version (2.1.332). The model's reply is a claim; the transcript result, debug-log `serverInfo` and `/proc` lines are the independent evidence.
