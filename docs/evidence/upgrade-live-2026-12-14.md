# Pre-release upgrade test on the default route, 2026-12-14

Date: 2026-12-14. Claude Code 2.1.346, node v26.14.0. Model: none (no login, no model call). Trials: one run of
`smoke/upgrade.sh 0.3.0 --ref 6d73d98527514eca1a4f7f6849b31825405fb757 --bundle <patched-bundle> --run`. At the earlier
head `f85d5b6a433554811fe6a2db2e6f45b4295075ec`: one run of the same test (also 41 passed, 0 failed) and two stopped runs
for the by-hand steps of `plugin/README.md`, which were not repeated at the later head. Every `claude` command ran with
its own home, config and data directories, which started with no install and no marketplace. Logs and the isolated
directories were not kept.

## What was tested

The plugin was installed from commit `6d73d98527514eca1a4f7f6849b31825405fb757`, which is not a published tag. The server
bundle was a copy of `impl/ts/dist/register.mjs` with one line changed, `version: "0.2.0",` to `version: "0.3.0",` in the
embedded package data. The unpatched file is byte-identical to the v0.2.0 release asset. The patched copy has sha256
`4d0b22c2f972275f2ef8f238e0b83890ffd9087db46fd4ec319a657b54367776`; `upgrade.sh` has sha256
`2b65835c55af1c15b99468e979da0ca8e21463f465cc0c2ee808e7227a9c76c8`.

A later rebase renamed `6d73d98` to `ea7b7c9`. The only file difference between them is a three-line shellcheck comment
in `scripts/upgrade.sh`, so the checksum above is that of the script before the comment.

Changed between `f85d5b6` and `6d73d98`: `scripts/upgrade.sh` now also reads `.claude/settings.local.json` at the git
root of a project with an install (with cases added to `scripts/selftest_upgrade.py`), and `plugin/README.md` says so
and gives a corrected reason for setting `REGISTER_TS_BUNDLE` after abandoning. The smoke script did not change. Each of
its project directories is its own git root, so the run does not exercise the new git-root reading.

## Result of the upgrade test

41 checks passed, 0 failed, route `default`. Starting from v0.2.0 installed at user, project and local scope, with the
local install disabled:

- with `REGISTER_TS_BUNDLE` naming the v0.2.0 bundle, the script stopped and changed nothing; `--dry-run` changed nothing;
- with the variable removed, a run stopped between `marketplace remove` and `marketplace add` (injected failure) left the
  journals unchanged and kept the state file, and the same command resumed and completed;
- the same installs came back in the same directories, the disabled one still disabled;
- `current/register.mjs` and `0.3.0/register.mjs` were the target bundle, and the installed launcher reached 0.3.0;
- the three interviews of the v0.2.0 fixtures (suspended, unfinished, paused) were restored or resumed and ended;
- both backups matched the journals (sha256, mode, mtime); `marketplace remove` then deleted the data directory, the
  backup restore of `plugin/README.md` brought it back, and a reinstall left it alone;
- the real settings, plugin list and register data had the same checksums before and after.

## "Abandoning an unfinished upgrade", by hand

Run at head `f85d5b6`, not repeated at `6d73d98`. The commands were taken from the README section and run with `<scope>` filled in from the state file, after two stops:

1. between `marketplace remove` and `marketplace add` (nothing installed, no marketplace);
2. at the project-scope install (user scope installed, marketplace at the new ref), so that the uninstall and
   `marketplace remove` steps also ran.

Both times the steps returned to v0.2.0: the same installs and enabled state in every directory, journals and backup
identical to the originals, state file removed, and the installed launcher reaching server 0.2.0 with
`REGISTER_TS_BUNDLE` set. Without the variable the installed v0.2.0 launcher gave no status reply: it has no `current/`
step, so the `current/register.mjs` the stopped run had written (left in place) does not serve it. The README at
`f85d5b6` gave that file as the reason for setting the variable; setting it is needed, but for this other reason, which
the README at `6d73d98` states.

The script prints a link to this section on the `main` branch, which did not have the section on the day of the test.

## Local scope from a subdirectory of a git repository

Measured separately, with a v0.2.0 local install made from a directory two levels below the repository root:

- `plugin list --json` reported the subdirectory as `projectPath`;
- install and `disable --scope local` wrote `.claude/settings.local.json` at the repository root, none in the
  subdirectory;
- for `enabledPlugins`, `plugin list` took the root file over one in the subdirectory, and used the latter when there
  was no root file;
- for `env`, a session started in the subdirectory (seen through a `SessionStart` hook) read the root file, also when
  both files set the variable, and read the subdirectory file when it was the only one. A session started at the root
  did not read the subdirectory file.

`upgrade.sh` at `f85d5b6` read `.claude/settings.local.json` under `projectPath` only, so for such an install it did
not see `REGISTER_TS_BUNDLE` or `REGISTER_IMPL` set in the root file; at `6d73d98` it reads the root file too. That
change was not run against the real CLI. A marketplace declaration in that file was not measured.

## Not shown

- The published v0.3.0 tag, its assets and its download path: the version string was patched and the assets were local.
- A server with any change from v0.2.0 other than the version string.
- A Claude Code session using the upgraded plugin with a model: the server was driven through the installed launcher.
- That a session passes `REGISTER_TS_BUNDLE` from user settings to the server after abandoning; the launcher was started
  with the variable set directly.
- The by-hand abandon steps at `6d73d98`, and an install made from a subdirectory of a git repository in the upgrade test.
- A non-default `CLAUDE_CONFIG_DIR`, a missing project directory, managed settings, or other platforms.
- The `PATH` and variable routes.
