# Pre-tag upgrade test of v0.3.0, 2026-12-22

Date: 2026-12-22. Claude Code 2.1.356, node v26.15.0. Model: none (no login, no model call). Trials: one run of
`smoke/upgrade.sh 0.3.0 --ref 61cd41daf16cf9a7792813829e4b657eb3a18ef3 --bundle <built-bundle> --run`, started from a
detached worktree of that commit. Every `claude` command ran with its own home, config and data directories, which
started with no install and no marketplace. The log and the isolated directories were not kept.

## What was tested

The plugin was installed from commit `61cd41daf16cf9a7792813829e4b657eb3a18ef3` (main after the version bump, #290),
which is not a published tag. The server bundle was built in the worktree with `npm ci --ignore-scripts && npm run build`
and answers `status` with server 0.3.0 and `tool_schema` 6; its sha256 is
`7717b79b22df9f1959b5fb63c9214c79de1af6d4a9e8b2423d487ff2b3e206d0`. Unlike the 2026-12-14 run
(`docs/evidence/upgrade-live-2026-12-14.md`), the bundle is unpatched. `scripts/upgrade.sh` has sha256
`c7031167b19fc7e4d79a7fcf2ab618683178f79ba78a6e1c506b2fd4ae5e5b7f`.

## Result

41 checks passed, 0 failed, 0 SKIP lines, exit status 0, route `default`. The steps are those of the 2026-12-14 record:
refusal while `REGISTER_TS_BUNDLE` names the v0.2.0 bundle; `--dry-run` changes nothing; a run stopped between
`marketplace remove` and `marketplace add` keeps the journals and the state file, and resumes and completes; the same
installs return, the disabled one still disabled; `current/register.mjs` and `0.3.0/register.mjs` are the target bundle;
the suspended, unfinished and paused v0.2.0 fixture interviews are restored or resumed and ended through the installed
launcher; both backups match (sha256, mode, mtime); the backup restore after `marketplace remove` works; the real
settings, plugin list and register data had the same checksums before and after.

## Not covered

The published-tag rerun (`docs/release-plan.md` section 2, step 6) and the live suspend, upgrade and restore test in a
real session were not part of this run.

## Addendum, 2026-12-22: published-tag run

Date: 2026-12-22, later the same day. Claude Code 2.1.356, node v26.15.0. Model: none (no login, no model call). Trials:
one run of `smoke/upgrade.sh 0.3.0 --run`, started from a detached worktree of main at `cba6632` (after #291), with no
`--ref` or `--bundle`, so the plugin, `register.mjs` and `upgrade.sh` came from the published release v0.3.0 (tag on
`61cd41daf16cf9a7792813829e4b657eb3a18ef3`). Same isolation as above. The log and the isolated directories were not kept.

Result: 41 checks passed, 0 failed, 0 SKIP lines, exit status 0, route `default`; the steps are those of the run above.
The release assets have the same sha256 as the pre-tag run: `register.mjs`
`7717b79b22df9f1959b5fb63c9214c79de1af6d4a9e8b2423d487ff2b3e206d0`, `upgrade.sh`
`c7031167b19fc7e4d79a7fcf2ab618683178f79ba78a6e1c506b2fd4ae5e5b7f`. After the run `git status` was clean and the real
`~/.claude/plugins` directory and `settings.json` had unchanged modification times (settings checksum also unchanged).

Still not covered: the live suspend, upgrade and restore test in a real session (#198).
