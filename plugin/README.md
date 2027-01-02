# decision-register plugin

Hooks, five typed commands (`commands/`), an MCP server entry (`register`) and a launcher for the structured decision register. The plugin
contains no skill text and nothing compiled (REQ-12, REQ-15): the `grill-me` skill stays in the user's
dotfiles, and the server is a separate build.

Status: version 0.4.0 released on 2026-12-29, the latest. It declares `tool_schema` 7 and `journal_schema` 3, and its hook pins send 7, so it needs the matching server and a register-mode skill that accepts 7. Version 0.3.0 (released on 2026-12-22) keeps the contract of 0.2.0 (released on 2026-12-09, release unit #179). Version 0.2.0 (unit #187: suspend, restore, pause and defer) declares `tool_schema` 6 and
`journal_schema` 3, and its hook pins send 6, so it needs a register-mode skill that accepts 6 (dotfiles; kaybenleroll/dotfiles#750 is closed, PR #756) and the matching server. Pin 0.1.3 (2026-11-26, `tool_schema` 5; "Pinning v0.1.3" below) only to stay on the older contract. The
TypeScript implementation serves all seventeen tools
(`contract/tools.json`), including the `check_stop` finish gate and hook-started interviews. `status` reports
`owner_skill`, the skill that owns the interview (REQ-15, #113); `begin_interview` and `resume` claim or set it.
The register-mode skills for v0.4.0 (kaybenleroll/dotfiles#955) accept `tool_schema` 7: `grill-me` records only with 7, and `query-walkthrough` has no schema check of its own and records only as part of a recorded `grill-me` interview. Earlier releases used the register-mode skills then in the user's dotfiles, which accepted `tool_schema` 4, 5 and 6 (the dotfiles unit for #187 is kaybenleroll/dotfiles#750, closed; PR #756); a handover from another skill is a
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
mise install was verified on 2026-11-28 (docs/release-plan.md section 5, clean-container run for #145).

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
`last_command`, with one exception: after a successful `restore` of an interview that has an `owner_skill`, the
`restore` body also asks the model to invoke that skill with the Skill tool, args `restored`, and follow it (REQ-98).
The skill is your installed one; the plugin contains no skill text. The model never calls the five tools (a model call is rejected: `_meta` carries `claudecode/toolUseId`). With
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

## Limits of the user-answer check

- `source: user` is not proof. The server checks that you sent a prompt, not that the prompt answered that item, so
  the model can record an answer as yours. Check the decision log.
- One reply of yours can resolve (or park) as `source: user` as many items as were presented since your previous
  prompt, and at least one. On top of that the model can log up to 4 new items per prompt as answers you volunteered.
  If the server could not classify one of the model's messages since your previous prompt, the first number is 4.
  After a restart, `resume` can restore the earlier number. A typed `/decision-register:` command gives none.
- "all" records every recommendation only if every item counted as presented. An item counts when the model's message
  asks something and either cites its `Qn:` label or shares at least three content words with its text. Labelling every
  item `Qn:` is the reliable way; otherwise some items may need a further reply.
- Listing counts as asking. If a message that lists open items also asks a question, or a quoted item text contains
  `?`, the listed items (by `Qn:` label, or by enough of their text) count as presented, even with no recommendation and
  no request to answer. This widens what your next reply can record.

## Installing a release from GitHub

Needed on the machine: Claude Code, `git`, `curl`, `node` (tested with 26.15.0) and `python3`. `python3` runs only the
no-op stub; without it a missing or switched-off server fails to start instead of answering `unavailable`.
No GitHub account or token is needed (`gh release download` does need one, so the commands use `curl`).

Download the server and verify it. Set `v` to a published release (see the status line above; 0.4.0 shown):

    v=0.4.0
    d="$HOME/.local/share/decision-register/$v"
    mkdir -p "$d"
    for f in register.mjs SHA256SUMS; do
        curl -fsSL -o "$d/$f" "https://github.com/kaybenleroll/decision-register/releases/download/v$v/$f"
    done
    (cd "$d" && sha256sum -c SHA256SUMS --ignore-missing)

Make it findable, in one of two ways: copy `register.mjs` into a directory on the `PATH` of the Claude Code process
(for example `~/.local/bin`), or set `REGISTER_TS_BUNDLE` in the `env` block of `~/.claude/settings.json`, with the
absolute path written out (`~` and `$HOME` are not shown to expand there):

    "env": { "REGISTER_TS_BUNDLE": "/home/<user>/.local/share/decision-register/0.4.0/register.mjs" }

Then add the marketplace at the tag, install, and restart the session:

    claude plugin marketplace add kaybenleroll/decision-register@v0.4.0
    claude plugin install decision-register@decision-register

Check that `status` reports `server_version` equal to the version you installed, `journal_schema` 3, and `tool_schema` 6 for 0.2.0 and 0.3.0 or 7 for 0.4.0. If a `decision-register`
marketplace is already configured, read "Upgrading" below first.

Verified on 2026-12-10 (Claude Code 2.1.341, clean Docker container with an empty home directory and no credentials):
these commands, with 0.2.0 in place of the version, install plugin 0.2.0 from GitHub, and its launcher, driven over stdio, reports the values for 0.2.0 with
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

If a `decision-register` marketplace is already configured, read "Upgrading" below first (for 0.1.3, "By hand"):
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

## Upgrading

**Warning: data loss.** `claude plugin marketplace remove`, and `claude plugin uninstall` of the last install without
`--keep-data`, delete the plugin data directory, which holds every interview journal, suspended interviews included.
Changing the version of a tag-pinned marketplace means removing it and adding it again, so upgrade with `upgrade.sh`,
not with those commands by hand.

`upgrade.sh` is published with releases from v0.3.0 (v0.2.0 and earlier have none). It needs `bash`, `claude`, `node`,
`curl`, and `sha256sum` or `shasum`.

### Steps

1. Suspend any interview in progress (`/decision-register:suspend`), then close all Claude Code sessions.
2. If `REGISTER_TS_BUNDLE` points at a versioned `register.mjs`, as "Installing a release from GitHub" sets it up,
   unset it, in your shell and in the `env` block of your settings. If you put the v0.2.0 `register.mjs` on
   `PATH` instead, remove or replace it ("Which server runs afterwards" below).
3. In a new, empty directory, fetch the script from the newest release and verify it:

        curl -fsSLO https://github.com/kaybenleroll/decision-register/releases/latest/download/upgrade.sh
        curl -fsSLO https://github.com/kaybenleroll/decision-register/releases/latest/download/SHA256SUMS
        sha256sum -c SHA256SUMS --ignore-missing

4. Run it with the version you want, first as a dry run:

        bash upgrade.sh <version> --dry-run
        bash upgrade.sh <version>

   It asks for confirmation; without a terminal pass `--yes`.
5. Restart Claude Code, and bring a suspended interview back with `/decision-register:restore <id>`. An interview left
   unfinished instead of suspended is resumed with `resume` ("RECOVER" below).

### What it does

After its checks, which change nothing, it:

1. copies the data directory to `<data home>/decision-register/backups/<time>-<pid>/` (it never deletes a backup);
2. uninstalls every listed install, in every scope and project, with `--keep-data`;
3. moves the marketplace to the tag `v<version>`;
4. installs again at each scope, from its project directory, and disables again each install that was disabled
   (installing enables it);
5. checks that the installed launcher answers with the target version.

`<data home>` is `${XDG_DATA_HOME:-~/.local/share}`. The script does not edit settings files itself; the `claude plugin`
commands it runs do.

If it stops part way, fix the cause and run the same command again: it resumes from
`<data home>/decision-register/upgrade-state.json`. Until it has finished, do not uninstall or touch the marketplace by
hand, which can delete the plugin data. If it cannot be finished, see "Abandoning an unfinished upgrade" below.

The state file records which installs were disabled, so a resumed run disables them too; until then they may be
enabled. If a disable fails, the script installs the rest, prints the `claude plugin disable` command to run and keeps
the state file: run the command, then the script again.

### Which server runs afterwards

The launcher order ("Build the server" above) decides, and the script follows it:

- **Default.** No `REGISTER_TS_BUNDLE`, and either `current/register.mjs` exists or no `register.mjs` is on `PATH`: the
  script writes `<data home>/decision-register/<version>/register.mjs` and
  `<data home>/decision-register/current/register.mjs`. This needs version 0.3.0 or later.
- **`PATH`.** A `register.mjs` on `PATH` and no `current/register.mjs`: the script copies nothing, and that file must
  already be the target version. With mise, set the new version and checksum in `mise.toml` and run `mise install` first.
  A v0.2.0 copy put in, say, `~/.local/bin` is either replaced by the new one or removed, which gives the default route.
- **`REGISTER_TS_BUNDLE`** (shell, user settings, managed settings, or the settings of a project with an install, including `.claude/settings.local.json` at its git root): the
  file it names must already report the target version, otherwise the script stops and prints the line to change. Setting it to the absolute
  path of `<data home>/decision-register/current/register.mjs` is the default route.

### Where it stops

Besides a failed download or checksum, it stops before changing anything when:

- the `decision-register` marketplace is not the GitHub one (for example a local directory on a development machine), or
  there is nothing installed;
- a project with an install no longer has its directory (recreate it as an empty directory);
- `~/.claude/settings.json` is a symlink (make it a plain file for the upgrade);
- chezmoi manages that file and its source declares another marketplace ref: change the source's pin to `v<version>`,
  but do not `chezmoi apply` or start a Claude Code session until the upgrade has finished;
- managed settings declare another marketplace ref (project settings that do only get a warning);
- a running server holds an interview (close its session, or pass `--allow-live`);
- the target is below 0.2.0, or cannot read the journals you have;
- `REGISTER_IMPL` is set to anything other than `ts`.

### Limits

- `<data home>/decision-register/current/register.mjs` is one file for every `CLAUDE_CONFIG_DIR` profile with the same
  data home. Upgrading one profile on the default route changes the server of the others, whose plugins stay at the old
  version until each is upgraded. A run that stops part way can likewise leave the old plugin with the new server.
- Only an install's own scope is disabled again (measured on Claude Code 2.1.346). An entry that disables the plugin
  in a directory with no install there is not the script's to restore; check it if you rely on one.
- An open session with no interview in progress is not detected: close all sessions yourself.
- Settings of projects with no listed install are not checked. A `REGISTER_TS_BUNDLE` there keeps that project on the
  file it names.
- A restore brings back the interview; the plugin holds no skill text. `/decision-register:restore` then asks the model
  to invoke the interview's owning skill ("Commands" above), so what happens next depends on your installed skill and on
  the model following that request.
- A server start prunes old journals: ended and unfinished ones 30 days after their file time, and those suspended by a
  session change 30 days after the suspension. A restored backup is no exception, because `cp -a` keeps file times.
  Interviews you suspended yourself are not pruned.
- A configuration manager that puts an old marketplace pin back reverts the marketplace at the next session.
- `XDG_DATA_HOME`, if you set it, must be the same where Claude Code starts as where you ran the script.

### Restoring a backup

Close all sessions, set `BAK` to the backup directory the script printed, then:

    D="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/plugins/data/decision-register-decision-register"
    mkdir -p "$D" && cp -a "$BAK/." "$D/"

This works before or after the plugin is installed again, and overwrites journals of the same name with the copies from
the backup. Do not use `cp -a "$BAK" "$D"`: when `$D` exists, that puts the backup in a directory inside it, where the
server does not look.

### Abandoning an unfinished upgrade

For a run that keeps failing and cannot be resumed. While the state file exists, `upgrade.sh` refuses every other
version. Close all sessions, then read the state file:

    S="${XDG_DATA_HOME:-$HOME/.local/share}/decision-register/upgrade-state.json"
    cat "$S"

`installs` lists each install the run started with (`scope`, `projectPath` for `project` and `local`, and `disabled`). If
`configDir` is not `~/.claude`, export `CLAUDE_CONFIG_DIR` with that value first. Back the data directory up:

    D="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/plugins/data/decision-register-decision-register"
    BAK="$HOME/decision-register-data-backup-$(date +%Y%m%d-%H%M%S)"
    mkdir -p "$BAK" && cp -a "$D/." "$BAK/"

(With no `$D` there are no journals to copy.) Uninstall each install that is still listed, from its project directory
for `project` and `local`. Without `--keep-data` this deletes the plugin data, interview journals included:

    claude plugin list --json
    claude plugin uninstall decision-register@decision-register --scope <scope> --keep-data

Go on only when no `decision-register` install is listed. **Warning: with an install left, `marketplace remove` deletes
the plugin data.** If `claude plugin marketplace list --json` shows `decision-register`, remove it; then add it at the
version you were on (0.2.0 here):

    claude plugin marketplace remove decision-register
    claude plugin marketplace add kaybenleroll/decision-register@v0.2.0

Install again at each scope in `installs`, from its project directory (recreate a missing one as an empty directory):

    claude plugin install decision-register@decision-register --scope <scope>

Installing enables the plugin. For each entry with `"disabled": true`, disable it again, from the same directory,
straight after its install (before installing another scope there):

    claude plugin disable decision-register@decision-register --scope <scope>

The v0.2.0 launcher does not look in `current/`, so without `REGISTER_TS_BUNDLE` (and with no `register.mjs` on `PATH`)
there is no server at all; a `current/register.mjs` that the run wrote is left behind, unused. Set
`REGISTER_TS_BUNDLE` to a `register.mjs` of the version you installed ("Installing a release from GitHub" above), in the
`env` block of your user settings. Start Claude Code and check that `status` reports that `server_version`. A server
cannot read journals with a newer `journal_schema` than its own. Then remove the state file:

    rm "$S"

### By hand (versions below 0.2.0)

`upgrade.sh` refuses a target below 0.2.0. Close all sessions and back the data directory up:

    D="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/plugins/data/decision-register-decision-register"
    BAK="$HOME/decision-register-data-backup-$(date +%Y%m%d-%H%M%S)"
    mkdir -p "$BAK" && cp -a "$D/." "$BAK/"

List the installs, and uninstall each one with `--keep-data`; a `project` or `local` install needs its scope and has to be
run from its project directory (recreate a missing one as an empty directory first):

    claude plugin list --json
    claude plugin uninstall decision-register@decision-register --scope <scope> --keep-data

Installing again enables the plugin, so first note which installs are disabled: the `enabledPlugins` entry is `false`
in `settings.json` of the config directory (`user`), in `.claude/settings.json` of the project (`project`) or in
`.claude/settings.local.json` at its git root (`local`).

Only when no `decision-register` install is listed any more, move the marketplace. **Warning: with an install left, the
next command deletes the plugin data, interview journals included.**

    claude plugin marketplace remove decision-register

Then add the marketplace at the wanted tag and install again at each scope (the commands under "Pinning v0.1.3").
Disable again each install you noted, from its directory, straight after its install:

    claude plugin disable decision-register@decision-register --scope <scope>

Moving from 0.2.0 down to 0.1.3, a 0.1.3 server cannot replay a journal written by 0.2.0 after a suspend
(`journal_schema` 3): it lists a suspended one as resumable and then fails, and it can delete one by file age after 30
days (`contract/CHANGES`).

Which routes delete the data is measured in `docs/evidence/upgrade-data-routes.md`. `upgrade.sh` is tested offline
against a fake `claude` (`scripts/selftest_upgrade.py`); before a release it is also run against the real CLI
(`smoke/upgrade.sh`, `docs/release-plan.md` section 2).

## DISABLE

- Switch the register off without removing the plugin: start Claude Code with `REGISTER_IMPL=off`. The
  launcher serves the stub (hook tools return `{}`, `status` returns `{"unavailable":"disabled by REGISTER_IMPL=off"}`),
  prints one line to stderr, and the skill falls back to its plain interview (REQ-15).
- Remove it: `/plugin disable decision-register@decision-register` (or uninstall). Restart the session.
  **Warning:** uninstalling the last install without `--keep-data` deletes the plugin data directory, every interview
  journal included.

## RECOVER

An interview that did not end cleanly leaves an unfinished journal (REQ-52). Resume or discard it:

- Resume: call the `resume` tool (optionally with `id`), or answer the skill's resume prompt.
- Discard: call the `discard` tool (optionally with `id`).
- Where files live: the data root is `$CLAUDE_PLUGIN_DATA` when Claude Code sets it, otherwise
  `$TMPDIR/decision-register-data` (`/tmp/decision-register-data` when `TMPDIR` is unset). Journals are
  `<data root>/<project key>/<interview_id>.jsonl` (project key: first 16 hex digits of the SHA-256 of the
  project path); a live server also holds `<interview_id>.pid`; ended interviews move to `archive/`. Files
  older than 30 days are pruned at server start (not one you suspended yourself). Decision logs go to `<project>/.scratch/` if it exists, <!-- scratch-ok: decision log location -->
  else `<project>/decision-logs/` (REQ-62).
- Clear by hand: stop Claude Code, then delete the `.jsonl` (and any `.pid`) for the interview, or the
  whole `<data root>/<project key>` folder to clear every interview of that project.

## Checks

    python3 -I conformance/check_launcher.py                   # static plugin checks (hooks, command files), ts/stub positive checks and the retired `rs` stub
    python3 -I conformance/run.py --only 'S-73*' -- true       # launcher scenarios S-73a and S-73b
