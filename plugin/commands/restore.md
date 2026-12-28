---
description: Restore a suspended interview (optionally by id) into this session
argument-hint: "[interview id]"
allowed-tools: mcp__plugin_decision-register_register__status
disable-model-invocation: true
---
The user typed the `/decision-register:restore` command. A hook has already carried it out against the decision register; you do not carry it out.

1. Call the decision register `status` tool once.
2. If `status` is unavailable, errors, or answers `unavailable`, say plainly that the decision register is switched off (or not reachable) and that nothing was done. Stop.
3. Otherwise report in two or three lines: the interview state (paused or not, the suspended interviews if any, the open questions), and the `last_command` result (`ok`, or its `errors`). If `last_command` is null or its name is not `restore`, say the command did not reach the register. The expected outcome: the interview is restored or the refusal.

After status shows the restored tree, list the open questions (id and one-line text each).

4. Only if `last_command` is named `restore` with `ok` true, and `owner_skill` is not null: after the list, invoke the skill named by `owner_skill` with the Skill tool, args `restored`, and follow it. Record no answer with `source: user` in this turn: the typed command is not an answer.

Do nothing else; step 4 is the only exception. Never call the `suspend`, `restore`, `pause`, `unpause` or `defer` tools yourself (they are for hooks and are rejected for models), and, apart from the skill of step 4 and what it asks for, call no tool other than `status`.
