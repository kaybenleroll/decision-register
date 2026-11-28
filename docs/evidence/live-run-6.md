# Live run 6, 2026-11-28 (interactive hook error visibility; issues #23 and #141, criterion 1)

Interactive half of V1. The `claude -p` half was recorded on 2026-11-25 in `docs/evidence/v1-v5-verification.md`. Every result below is a single trial (single-trial label): one interactive session per case, haiku, one prompt each. Raw panes and debug logs are in `.scratch/u2run-20261128T232555Z/` (case 1) and `.scratch/u2run-20261128T233824Z/` (case 2), private and gitignored, not committed.

- Claude Code 2.1.332. Plugin: a copy of origin/main 02b39d7 (plugin 0.1.3) loaded with `--plugin-dir`.
- Command: `claude --model haiku --plugin-dir <plugin copy> --setting-sources project --debug hooks,mcp --debug-file <log>`, in a `tmux` session on a private socket (`-L u2run`), run from a directory outside the plugin. Prompt: "Reply with the single word: ok".
- Data root: a fresh directory per case under the run directory; the runner counted journals before and after. Journals written: 0 under each fresh root; 20 before and 20 after under `~/.claude/plugins/data/decision-register-inline` (no journal written to the user's data roots).
- Spend: interactive mode is not metered on this login. Estimates from transcript token counts at assumed Haiku prices (1.00 / 1.25 / 0.10 / 5.00 USD per million for input, cache write, cache read, output); estimates, not billed figures. Case 1 USD 0.0259, case 2 USD 0.0143, total USD 0.0402, under the USD 0.05 criterion of #23.

## Results

| Case | Setup | Normal view | Transcript view (ctrl+o) | Reply | Outcome |
|---|---|---|---|---|---|
| 1 server not connected | `.mcp.json` command `/nonexistent/register-launch` | `UserPromptSubmit hook failed` and, after the reply, `Stop hook failed`, each with the not-connected message | same lines | `ok`, turn completed | VISIBLE, not blocking |
| 2 binary missing | `register-rs` off `PATH`; the launcher serves the stub | only `ok` shows | no hook line | `ok`, turn completed | HIDDEN, not blocking |

### Case 1: server not connected

Pane lines after the prompt (verbatim):

```
❯ Reply with the single word: ok
  ⎿  UserPromptSubmit hook failed
     MCP server 'plugin:decision-register:register' not connected
● ok
● Ran 1 stop hook
  ⎿  plugin:decision-register:register/check_stop
  ⎿  Stop hook failed
     MCP server 'plugin:decision-register:register' not connected
✻ Cogitated for 1s · done 23:26
```

Debug log (verbatim):

```
[WARN] Hooks: mcp_tool hook skipped — MCP server 'plugin:decision-register:register' not connected
[ERROR] "Hook UserPromptSubmit (UserPromptSubmit) error: status code 1\nstderr:\nMCP server 'plugin:decision-register:register' not connected"
```

The error is shown in the normal view next to the reply, as a `⎿` line under the prompt and again under the Stop hook. It does not block: the reply was delivered and the turn ended normally.

### Case 2: binary missing

Pane lines after the prompt (verbatim, complete):

```
❯ Reply with the single word: ok
● ok
✻ Baked for 1s · done 23:38
```

A search of the three saved panes (ready, after the prompt, transcript view) finds no line containing "hook" or "failed". The debug log shows the stub starting and the connection succeeding (so the hooks succeed with `{}`):

```
[ERROR] MCP server "plugin:decision-register:register" Server stderr: register unavailable: binary not found
[DEBUG] MCP server "plugin:decision-register:register": Connection established with capabilities: {"hasTools":true, ... "serverVersion":{"name":"register-stub","version":"0"} ...}
```

The launcher's one stderr line reaches only the debug log, not the screen. The missing binary is invisible to the user and does not block.

Correction to the runner's draft: the script's automatic guess for case 2 ("VISIBLE?", a string match for "hook" or MCP text) was a false positive. It matched text in a header path, not a hook error line. The human read of the panes gives HIDDEN.

Limits: the runner's other output (an unrelated "Teach auto mode about your environment?" dialog after the case 1 reply) did not affect the result. One trial per case on one Claude Code version; a later version may display hook failures differently.

## Comparison with the `claude -p` half (2026-11-25, single trials, haiku, 2.1.332)

| Case | `claude -p` | `claude -p` cost USD | Interactive | Interactive cost USD (estimate) |
|---|---|---|---|---|
| Server not connected | visible only as a `hook_response` `error` event with `--output-format stream-json --verbose --include-hook-events`; plain `-p` output shows nothing; not blocking | 0.00293 | visible in the normal view as `UserPromptSubmit hook failed` and `Stop hook failed`; not blocking | 0.0259 |
| Binary missing | hidden (hooks succeed with `{}`) | 0.00291 | hidden; only the reply shows | 0.0143 |

The `-p` V1 total was USD 0.0103 including the baseline (USD 0.00449).

Conclusion for #23: outcome recorded. Visible and non-blocking when the server is not connected (interactive and `-p` with hook events); hidden and non-blocking when the binary is missing (both modes). Neither case blocks a turn.
