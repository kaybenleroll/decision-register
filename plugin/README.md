# decision-register plugin

Hooks, five typed commands (`commands/`), an MCP server entry (`register`) and a launcher for the structured decision register. The plugin
contains no skill text and nothing compiled (REQ-12, REQ-15): the `grill-me` skill stays in the user's
dotfiles, and the server is a separate build.

Status: version 0.2.0 released on 2026-12-09 (release unit #179). The grill-me skill does not yet accept its `tool_schema` 6 (kaybenleroll/dotfiles#750), so to record an interview today pin 0.1.3 (2026-11-26, `tool_schema` 5; "Pinning v0.1.3" below). Version 0.2.0 (unit #187: suspend, restore, pause and defer) declares `tool_schema` 6 and
`journal_schema` 3, and its hook pins send 6, so it needs a register-mode skill that accepts 6 (dotfiles) and the matching server. The
TypeScript implementation serves all seventeen tools
(`contract/tools.json`), including the `check_stop` finish gate and hook-started interviews. `status` reports
`owner_skill`, the skill that owns the interview (REQ-15, #113); `begin_interview` and `resume` claim or set it.
The register-mode skills in the user's dotfiles accept `tool_schema` 4 and 5 now, and 6 once the dotfiles unit for #187 lands; a handover from another skill is a
skill-side exception (docs/status.md, 2026-11-24).

## Build the server

The launcher starts the TypeScript implementation (the only one; the Rust build was retired in #168, git tag
`retired-rust`), selected by `REGISTER_IMPL`:

| `REGISTER_IMPL` | Starts |
|---|---|
| unset or `ts` | `node <bundle>`, the first bundle of this order: 1. `$REGISTER_TS_BUNDLE` (non-empty), 2. `impl/ts/dist/register.mjs` relative to the repository, 3. `${XDG_DATA_HOME:-~/.local/share}/decision-register/current/register.mjs`, 4. the first `register.mjs` on `PATH` |
| `off`, the retired `rs` (the stub says so), or any other value | the no-op stub (`plugin/bin/register-stub.py`, Python standard library only) |

Build: `cd impl/ts && npm ci && npm run build` (Node 26). When the chosen
implementation is missing the launcher prints `register unavailable: binary not found` to stderr and serves
the stub, so hooks never block; this is a degraded state, not success. `status` then answers
`{"unavailable":"binary not found"}`.

TypeScript bundle order (`REGISTER_IMPL` unset or `ts`), first match wins; `node` must be on `PATH` too, else the stub:

1. `REGISTER_TS_BUNDLE`, when set and non-empty. A path that does not exist serves the stub; the launcher does not
   fall through to the other sources, so an explicit override never silently runs something else.
2. `impl/ts/dist/register.mjs` relative to the plugin (`<plugin>/../impl/ts/dist/register.mjs`), when it exists:
   a repository checkout (`--plugin-dir`) under development.
3. `${XDG_DATA_HOME:-~/.local/share}/decision-register/current/register.mjs`, when it exists: the default install
   written by `upgrade.sh`.
4. The first `register.mjs` on `PATH` (an installed release, for example from a GitHub release placed on `PATH`).

A plugin installed from a marketplace is copied away from the repository, so it has no repository-relative bundle and
step 3 or 4 (or step 1) serves it. Consequence for development runs: while a built `impl/ts/dist/register.mjs` exists in
the checkout, step 2 wins over any installed `register.mjs`; to run the installed bundle from a checkout, set
`REGISTER_TS_BUNDLE` to it. Only a
`PATH` that the Claude Code process itself carries counts (a shell without `mise activate`, or a GUI launch, may not
have the install directory on it; untested, see `docs/release-plan.md` section 5).

## Retired working names and Rust installs

`REGSPIKE_IMPL` and `REGSPIKE_TS_BUNDLE` (the working names before 2026-11-21, issue #96) are ignored: set
`REGISTER_IMPL` and `REGISTER_TS_BUNDLE`. `bin/register-use`, which switched `register-rs` between the two builds,
was removed with the Rust build (#168); remove any `~/.local/bin/register-rs` or `regspike-rs` link it created.
`REGISTER_IMPL=rs` now serves the stub with a retirement reason. An install made from the v0.1.3 `register-rs`
release asset needs the migration in `docs/release-plan.md` (put `register.mjs` on `PATH` or set `REGISTER_TS_BUNDLE`).

Installing a release with mise (the `github:` backend, a `mise.toml` entry for `register.mjs`, with `asset_pattern`, `bin`, the `SHA256SUMS` checksum and the tag style; the repository is public, so no token
is needed) is described in `docs/release-plan.md` section 4. Tested against the published v0.1.2 release; the v0.1.3
mise install is not yet run (release-plan section 5).

## INSTALL

Local, from a clone (no marketplace needed):

    claude --plugin-dir /path/to/decision-register/plugin

Run it from a directory outside the plugin. Sessions opened at the repository root do not load
`plugin/.mcp.json` as a project server (REQ-12).

Through the marketplace in a local clone (root `.claude-plugin/marketplace.json`; for an install from GitHub see
"Installing a release from GitHub" below):

    /plugin marketplace add /path/to/decision-register
    /plugin install decision-register@decision-register

The enabled-plugin key is `decision-register@decision-register`. Model-facing tools appear as
`mcp__plugin_decision-register_register__<tool>`; the hook-facing tools (`note_prompt`, `skill_started`,
`check_stop`, and from `tool_schema` 6 `suspend`, `restore`, `pause`, `unpause` and `defer`) are called by hooks and need no permission rule.

## Commands (REQ-98)

Five typed commands, `/decision-register:pause`, `unpause`, `suspend`, `restore [id]` and `defer <ids|all>`. Each command file
has `disable-model-invocation: true` and `allowed-tools` for `status` only; a `UserPromptExpansion` hook (matcher
`^decision-register:<name>$`) calls the matching tool with `${session_id}` and, for `restore` (`id`) and `defer` (`args`),
`${command_args}`. The command body only asks the model to call `status` and report the interview state and
`last_command`; the model never calls the five tools (a model call is rejected: `_meta` carries `claudecode/toolUseId`). With
the register off (`REGISTER_IMPL=off`, or the stub) the hooks succeed silently and the body tells the model to say the
register is switched off. A hook whose tool fails (for example a server not connected) does not block the turn; the body
then finds `last_command` null or naming another command and reports that the command did not reach the register.
Known limitation: `last_command` is in-memory and carries no stamp, so a hook that failed after an earlier command of the same name leaves that earlier result in place, and the body cannot tell it from this command's result. The body reports what `status` holds; a stale `ok` for the same name is possible but rare (the server must have been reachable for the earlier command and not for this one).
A bare `/decision-register:restore` sends `id` as an empty string (the hook syntax cannot omit the field); the server
treats an empty or whitespace-only `id` as absent, so it restores the one suspended journal or records `several suspended
journals` or `no suspended journal` in `status.last_command`. A bare `/decision-register:defer` records `no item ids given`.

Install order: (1) put `register.mjs` and `node` on the `PATH` of the
Claude Code process, for example through `mise activate` or `~/.local/bin`; (2) then enable the plugin; (3) restart the
session after either step. A plugin enabled before the binary exists runs silently with no record: the launcher serves
the no-op stub, `status` reports `unavailable`, and the failure is hidden in both `claude -p` and interactive sessions
(`docs/evidence/live-run-6.md`, single trial each). Check with a `status` call. A failed hook (server not connected) does
not block the turn.

## Installing a release from GitHub

Needed on the machine: Claude Code, `git`, `curl`, `node` (tested with 26.15.0) and `python3`. `python3` runs only the
no-op stub; without it a missing or switched-off server fails to start instead of answering `unavailable`.
No GitHub account or token is needed (`gh release download` does need one, so the commands use `curl`).

Download the server and verify it (v0.2.0 shown):

    v=0.2.0
    d="$HOME/.local/share/decision-register/$v"
    mkdir -p "$d"
    for f in register.mjs SHA256SUMS; do
        curl -fsSL -o "$d/$f" "https://github.com/kaybenleroll/decision-register/releases/download/v$v/$f"
    done
    (cd "$d" && sha256sum -c SHA256SUMS --ignore-missing)

Make it findable, in one of two ways: copy `register.mjs` into a directory on the `PATH` of the Claude Code process
(for example `~/.local/bin`), or set `REGISTER_TS_BUNDLE` in the `env` block of `~/.claude/settings.json`, with the
absolute path written out (`~` and `$HOME` are not shown to expand there):

    "env": { "REGISTER_TS_BUNDLE": "/home/<user>/.local/share/decision-register/0.2.0/register.mjs" }

Then add the marketplace at the tag, install, and restart the session:

    claude plugin marketplace add kaybenleroll/decision-register@v0.2.0
    claude plugin install decision-register@decision-register

Check that `status` reports `server_version` 0.2.0, `tool_schema` 6 and `journal_schema` 3. If a `decision-register`
marketplace is already configured, read "Switching or re-pinning versions" below first.

Verified on 2026-12-10 (Claude Code 2.1.341, clean Docker container with an empty home directory and no credentials):
these commands install plugin 0.2.0 from GitHub, and its launcher, driven over stdio, reports the values above with
either way of finding the bundle. Not run there: a Claude Code session (it needs a login), so the session's reading of
the `env` block and its `PATH` is not covered by this test.

## Pinning v0.1.3

Plugin and server must both be 0.1.3. Download the server and verify it:

    d=~/.local/share/decision-register/0.1.3
    mkdir -p "$d"
    for f in register.mjs SHA256SUMS; do
        curl -fsSL -o "$d/$f" "https://github.com/kaybenleroll/decision-register/releases/download/v0.1.3/$f"
    done
    (cd "$d" && sha256sum -c SHA256SUMS --ignore-missing)

If a `decision-register` marketplace is already configured, read "Switching or re-pinning versions" below first:
removing it deletes your interview journals.

Add the marketplace at the tag and install:

    claude plugin marketplace add kaybenleroll/decision-register@v0.1.3
    claude plugin install decision-register@decision-register

Then set, in the `env` block of the Claude Code settings, `REGISTER_TS_BUNDLE` to the absolute path of that
`register.mjs` and `REGISTER_IMPL` to `ts` (in 0.1.3 an unset `REGISTER_IMPL` means the Rust build, not the bundle).
Restart the session and check that `status` reports `server_version` 0.1.3 and `tool_schema` 5.

Verified on 2026-12-09 (Claude Code 2.1.341, isolated config directory): the `claude plugin` commands install plugin
0.1.3, and its launcher with the downloaded bundle reports `server_version` 0.1.3 and `tool_schema` 5. The `curl`
download was run and its checksum verified on 2026-12-10.

## Switching or re-pinning versions

**Warning: `claude plugin marketplace remove decision-register` uninstalls the plugin and deletes its data directory,
which holds the interview journals, suspended interviews included.** Changing the version of a tag-pinned
marketplace means removing it and adding it again, so back the data directory up first. End any session that is using
the plugin, then:

    src="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/plugins/data/decision-register-decision-register"
    bak="$HOME/decision-register-data-backup-$(date +%Y%m%d-%H%M%S)"
    cp -a "$src" "$bak" &&
    claude plugin marketplace remove decision-register

Add the marketplace at the wanted version and install the plugin (the commands under "Pinning v0.1.3", with that tag;
no `@<tag>` for the default branch), then copy the data back:

    mkdir -p "$src" && cp -a "$bak/." "$src/"

Keep the backup. Moving from 0.2.0 down to 0.1.3, a 0.1.3 server cannot replay a journal written by 0.2.0 after a
suspend (`journal_schema` 3): it lists a suspended one as resumable and then fails, and it can delete one by file age
after 30 days (`contract/CHANGES`).

Verified on 2026-12-10 (Claude Code 2.1.341, isolated config directory, local-path marketplace, a placeholder file as
the journal): `marketplace remove` deleted the file, and the backup and copy-back commands restored it.

## DISABLE

- Switch the register off without removing the plugin: start Claude Code with `REGISTER_IMPL=off`. The
  launcher serves the stub (hook tools return `{}`, `status` returns `{"unavailable":"disabled by REGISTER_IMPL=off"}`),
  prints one line to stderr, and the skill falls back to its plain interview (REQ-15).
- Remove it: `/plugin disable decision-register@decision-register` (or uninstall). Restart the session.

## RECOVER

An interview that did not end cleanly leaves an unfinished journal (REQ-52). Resume or discard it:

- Resume: call the `resume` tool (optionally with `id`), or answer the skill's resume prompt.
- Discard: call the `discard` tool (optionally with `id`).
- Where files live: the data root is `$CLAUDE_PLUGIN_DATA` when Claude Code sets it, otherwise
  `$TMPDIR/decision-register-data` (`/tmp/decision-register-data` when `TMPDIR` is unset). Journals are
  `<data root>/<project key>/<interview_id>.jsonl` (project key: first 16 hex digits of the SHA-256 of the
  project path); a live server also holds `<interview_id>.pid`; ended interviews move to `archive/`. Files
  older than 30 days are pruned at server start. Decision logs go to `<project>/.scratch/` if it exists, <!-- scratch-ok: decision log location -->
  else `<project>/decision-logs/` (REQ-62).
- Clear by hand: stop Claude Code, then delete the `.jsonl` (and any `.pid`) for the interview, or the
  whole `<data root>/<project key>` folder to clear every interview of that project.

## Checks

    python3 -I conformance/check_launcher.py                   # static plugin checks (hooks, command files), ts/stub positive checks and the retired `rs` stub
    python3 -I conformance/run.py --only 'S-73*' -- true       # launcher scenarios S-73a and S-73b
