# Unit #187 Step 0: typed plugin command route

Recorded 2026-12-08. Claude Code 2.1.339, headless `claude -p`, model haiku. A throwaway plugin with a stdio stub server that logged every tool call, its arguments and its raw `_meta`, and a command hook that logged the raw hook input. The command carried `disable-model-invocation: true`. Trials: three for the core measurement (M1), plus one each with empty arguments and with awkward arguments, and single runs for `/clear`, resume and `_meta`. Not kept: the stub and hook logs, the plugin and the run scripts. The interactive terminal session was not tested; an earlier step used it.

## M1: typed `/mt:cmd Q3 Q4`

1. A UserPromptSubmit hook fired for a typed plugin command in every trial (3 of 3, and the empty and awkward runs): `note_prompt` reached the server each time.
2. Order, 5 of 5 runs: SessionStart, then UserPromptSubmit (`note_prompt`), then UserPromptExpansion (the command's tool call). The gap from `note_prompt` to the command's tool call was 21 to 25 ms. Both hooks carried the same prompt id.
3. `${prompt}` is the typed text verbatim, including the leading slash and the plugin prefix (`/mt:cmd Q3 Q4`; `/mt:cmd` with no arguments). It is also available in the UserPromptExpansion hook.
4. Variables: `${command_name}` is plugin-qualified without a slash (`mt:cmd`); `${command_args}` is `Q3 Q4`; `${session_id}` works. `${args}` and `${arguments}` are not variables: they are substituted to the empty string with no error. The raw hook input carries `expansion_type` (`slash_command`) and `command_source` (`plugin`).
5. Empty arguments: `command_args` is the empty string and the hook still fires. Awkward arguments (quotes, apostrophe, `$HOME`, backticks, braces, backslash, ampersand, semicolon, pipe, an accented letter, angle brackets and a literal `${args}`) arrive byte-exact in `command_args` and `prompt`, with no shell or variable re-expansion. Newlines in arguments were not tested.
6. The session id was the same in both hooks in every trial. `/clear` works headless: it gives a new session id, and UserPromptSubmit did not fire for it. Later `--continue` commands carried the new id in both hooks. `--resume` of a session with a command keeps the id.

## M2: `_meta`

A model-initiated tool call carried `claudecode/toolUseId` and a progress token (1 call). Hook-initiated calls carried no `_meta` (12 or more calls). So a hook-originated call is distinguishable from a model call by the absence of `toolUseId`.

## M3: SessionStart after `/clear`

SessionStart fires with source `clear` and the new session id; its input holds no prompt or arguments. This is testable headless. An mcp_tool hook on SessionStart was skipped at process start and resume ("no MCP client context") but did reach the server for the in-session clear. Not tested in the interactive terminal session.

## Conclusion and caveats

Because `note_prompt` reaches the server before the command's own tool call (5 of 5, about 20 ms, same prompt id), the typed command's prompt is already counted when the command runs, so the stamp is the prompt count, not count plus one. Caveats:

1. The ordering is observed, not documented as guaranteed.
2. `/clear` fires no UserPromptSubmit, so a session change is detected at the next hook call.
3. If `note_prompt` is skipped because the server is not connected, the count lags by one.

## Addendum 2026-12-08: unqualified command name and a newline in the arguments

Recorded 2026-12-08. Claude Code 2.1.340, headless `claude -p`, model haiku, a throwaway plugin (name `mt`, one command with `disable-model-invocation: true`, command hooks that logged the raw hook input on UserPromptSubmit and UserPromptExpansion). Four runs: one qualified control, one with a newline, two unqualified. The plugin, the hook logs and the run directory were not kept. The interactive terminal session was not tested.

1. Control: `/mt:cmd Q3 Q4` fired both hooks; UserPromptExpansion carried `command_name` `mt:cmd`, `command_args` `Q3 Q4` and `prompt` as typed (1 of 1).
2. Newline: `/mt:cmd Q3 Q4` followed by a newline and `second line Q5` fired both hooks and the command ran (1 of 1). `command_args` and `prompt` both held the newline and the second line intact; UserPromptSubmit's `prompt` held the same text.
3. Unqualified: `/cmd Q3 Q4` and a bare `/cmd`, with `cmd` unique among the loaded plugin's commands, were not resolved as a command in headless mode (2 of 2): UserPromptSubmit fired with `prompt` verbatim (`/cmd Q3 Q4`), UserPromptExpansion did not fire (0 of 2), and the model answered the text as an ordinary message saying it was not an installed command.
4. So headless, the unqualified form never reaches a command hook, and `note_prompt` would receive it as an ordinary prompt (it starts `/cmd`, not `/decision-register:`), counted as a user prompt with an allowance. Whether an interactive session resolves an unqualified name, and what `command_name` and `prompt` then carry, was not measured.
