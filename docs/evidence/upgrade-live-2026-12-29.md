# Upgrade tests of v0.4.0, 2026-12-29

Date: 2026-12-29. Claude Code 2.1.358, node v26.15.0. Model: none (no login, no model call). Trials: two runs of
`smoke/upgrade.sh`, one before the tag and one against the published release. Every `claude` command ran with its own
home, config and data directories, which started with no install and no marketplace. The logs and the isolated
directories are not kept in the repository.

## Before the tag

Started at 10:04 UTC with `--ref 202be1ba724de896ac87d6b14dfa2b6a2a397ba8` (main after #315), a bundle built locally and
`scripts/upgrade.sh`. The plugin was installed from that commit. The bundle is unpatched; its sha256 is
`34a6b144f061ea2eb1f4d2afbc049fb0d5323583fb499b1867e91748b7c6b4a5`, and that of `upgrade.sh` is
`c7031167b19fc7e4d79a7fcf2ab618683178f79ba78a6e1c506b2fd4ae5e5b7f`.

Result: 41 checks passed, 0 failed, 0 SKIP lines, route `default`. The starting point was the released v0.2.0, installed
at user, project and local scope with the local install disabled, and seeded with three journals. The run showed:
refusal while `REGISTER_TS_BUNDLE` names the v0.2.0 bundle; `--dry-run` changes nothing; a run stopped between
`marketplace remove` and `marketplace add` keeps the journals and the state file, and resumes and completes; the same
installs return, the disabled one still disabled; `current/register.mjs` and `0.4.0/register.mjs` are the target bundle;
the suspended, unfinished and paused v0.2.0 fixture interviews are restored or resumed and ended through the installed
launcher; both backups match (sha256, mode, mtime); the backup restore after `marketplace remove` works; the real
settings, plugin list and register data are unchanged.

## Published release

Started at 10:22 UTC with `smoke/upgrade.sh 0.4.0 --run`, with no `--ref` or `--bundle`, so the plugin (marketplace ref
`v0.4.0`), `register.mjs` and `upgrade.sh` came from the published release
(https://github.com/kaybenleroll/decision-register/releases/tag/v0.4.0, published 2026-12-29T10:22:00Z, tag on
`202be1ba724de896ac87d6b14dfa2b6a2a397ba8`). The download of `upgrade.sh` passed its checksum.

Result: 41 checks passed, 0 failed, 0 SKIP lines, exit status 0, route `default`; the steps are those of the run above.
The release assets have the same sha256 as before the tag, as `SHA256SUMS` of the release and the asset digests on
GitHub also give them.

## Not covered

An upgrade from v0.3.0 (both runs start from v0.2.0), the downgrade to v0.3.0, and a suspend, upgrade and restore in a
real session.
