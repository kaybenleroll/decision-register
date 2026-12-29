# Release and CI plan (slice R1, #32)

Status: CI is implemented and runs on every pull request. The release workflow has run on tags: v0.1.0 (tag 860c610,
released 2026-11-21) and v0.1.1 (tag 4cb5f99, released 2026-11-22) and v0.1.2 (tag bbc3da4, released 2026-11-23) each ran `release.yml` to success and are published
releases (none is a draft or pre-release, per `gh release list`). v0.1.3 (`tool_schema` 5, owner tracking; tracking issue #128, release issue #121) follows: tag `v0.1.3` (commit 53576fb), published 2026-11-26T12:13:53Z; the sections below describe the v0.1.2 install tests unless they say v0.1.3. Requirement rules are unchanged; where this
note interprets one, it says so.

Rust retirement (#168, 2026-12-07): the Rust build is removed from main, CI, the release assets and the launcher; the git tag `retired-rust` is the archive (ADR 0003 section 10). v0.2.0 published `register.mjs` and `SHA256SUMS`; from v0.3.0 a release also publishes `upgrade.sh` (#202). Sections below that describe the `register-rs` binary, the glibc guard, the Rust stanza or the `rust` job describe v0.1.0 to v0.1.3 and are kept as history, marked as such; the live parts are sections 1 to 3 and the migration section 6.

## 1. CI (`.github/workflows/ci.yml`)

Runs on `pull_request` and on `push` to `main`. `permissions: contents: read`, no secrets, no `pull_request_target`, every
third-party action pinned by commit SHA with a version comment (`actions/checkout`, `setup-node`, `cache`,
`upload-artifact`, `download-artifact`). Spends nothing: no `claude` session starts; the live smoke suite (`smoke/run.sh`,
paid) stays on demand and is not run here (R1 acceptance).

| Job | Steps |
|---|---|
| `typescript` | Node from `impl/ts/.nvmrc` (26), npm cache, `npm ci`, lint, typecheck, `npm test`, build, `conformance/run.py` against `register.mjs` |
| `offline-checks` | (needs the TypeScript build) `check_contract.py`, `check_lifecycle_events.py`, `run.py --validate`, `selftest.py`, `check_launcher.py` with the build reached through the launcher, S-73a and S-73b, `smoke/check_fixtures.py` |

The required status checks are the two remaining jobs (`TypeScript build, unit tests and conformance suite` and `Contract, launcher and offline smoke checks`); the retired `Rust build, unit tests and conformance suite` check is removed from the branch protection immediately before the merge of #168 (user-run script). Any non-ok step fails the job. Python is the runner's `python3` (the repo pins no Python version; the scripts use the
standard library only). A seeded failure (R1 acceptance: "unit and suite jobs fail on a seeded failure", #146) is shown two ways, neither
touching `ci.yml` or its required checks:

- `.github/workflows/seeded-failure-demo.yml` (`workflow_dispatch` only, so it never runs on a pull request or push):
  `ts-unit` and `conformance` jobs call `.github/scripts/seeded_failure_demo.py`, which runs the `ci.yml` command
  (`npm test`, `conformance/run.py` against the bundle) on a temporary copy of the tree as a control
  (must exit 0), injects one failure into the copy (a failing node test, a failing scenario
  `S-zz-seeded`), and runs it again (must exit non-zero). A green job means the failure turned the command red. Run it from
  the Actions tab or `gh workflow run seeded-failure-demo.yml --ref <branch>`; the workflow file must be on the branch.
  The script runs locally too (`python3 -I .github/scripts/seeded_failure_demo.py ts`, or `conformance -- <server>`).
- The literal demonstration (the #146 acceptance criteria): on a throwaway branch break one unit test and one scenario (when it was done, also one Rust unit test), open a draft PR, confirm the `typescript` job of `ci.yml` goes red (then also the `rust` job), record the run URLs in
  section 5, close the PR unmerged and delete the branch. Done 2026-11-28 (PR #149; run URLs in section 5).

## 2. Release (`.github/workflows/release.yml`)

Trigger: a pushed tag `v*`. Tag style: `vMAJOR.MINOR.PATCH`, with an optional pre-release suffix (for example `v0.1.0-rc.1`;
`check_release.py` accepts it, so such a tag also triggers a draft, and the three versions in the files must then carry the same
suffix). Any other `v*` tag fails the `check_release.py --tag` step. The first tag intended is `v0.1.0`. Procedure (by hand):

1. Make the plugin and package versions equal and bump them together: `plugin/.claude-plugin/plugin.json`,
   `impl/ts/package.json` (and `package-lock.json`). Merge to `main` with CI green.
2. Required before tagging (#202): run the upgrade against the real CLI, `smoke/upgrade.sh X.Y.Z --ref <sha> --run`, where
   `<sha>` is the pushed commit to be tagged. It needs `register.mjs` built from that commit: build in a separate
   worktree (a build in this checkout goes live wherever `REGISTER_TS_BUNDLE` points at it) and pass it with
   `--bundle <path>`. No `SKIP` line and no `FAIL` line may appear. It makes no model call and needs no login.
3. Tag a commit on `main`: `git tag vX.Y.Z <sha> && git push origin vX.Y.Z`.
4. `release.yml` runs `build`, then `publish`, which creates a **draft** release (`gh release create --draft --verify-tag`).
5. Review the draft (the three assets, `register.mjs`, `upgrade.sh` and `SHA256SUMS`, and the notes), then publish it by hand. Nothing is published automatically. The workflow generates the notes (`--generate-notes`); add the text this document gives for that version (below) to the draft before publishing.
6. After publishing, repeat step 2 against the published tag: `smoke/upgrade.sh X.Y.Z --run`. Record each run, this one and
   the one of step 2, in `docs/evidence/upgrade-live-<date>.md`.

`build` job, in order: the tag is an ancestor of `origin/main`; `.github/scripts/check_release.py --tag` (below); Node;
`npm ci && npm run build`; stage the assets; `sha256sum -c`; assert that the staged set is
exactly `SHA256SUMS register.mjs upgrade.sh`; the full conformance suite against the **staged** bundle; `check_release.py` against the
staged bundle; upload them as a workflow artefact. `publish` (tag runs only,
`permissions: contents: write`, no checkout) re-verifies the checksums and creates the draft. Release builds use no caches.

Pull requests that touch `release.yml`, `check_release.py` or `scripts/upgrade.sh` run the `build` job only (same steps, no tag), so everything
except the ancestor check and `publish` is exercised before the first tag.

### v0.4.0 release notes text

This text was added to the generated notes of v0.4.0, published on 2026-12-29 (tag on `202be1ba724de896ac87d6b14dfa2b6a2a397ba8`).
"Known limits" was checked on 2026-12-29 against the record of the live tests
(docs/evidence/live-tests-v040-2026-12-29.md), which were driven and judged by agents under `tmux`, not run by the user.
The upgrade runs before the tag and against the published release are recorded in
docs/evidence/upgrade-live-2026-12-29.md.

> **`tool_schema` is now 7. Move the server, the plugin and your register-mode skills together.** `journal_schema` stays 3.
>
> - **Skills.** A register-mode skill (grill-me, query-walkthrough) has to accept `tool_schema` 7. One that accepts only 6 gets a version mismatch from the register and runs in plain mode. The plugin contains no skill text; the skills are yours.
> - **Server and plugin.** Both must be 0.4.0. A 0.4.0 plugin with a 0.3.0 server leaves the finish gate off, because the server rejects the new argument of the Stop check. `upgrade.sh` moves both; a `REGISTER_TS_BUNDLE` that you set by hand can split them.
>
> **Upgrade with `upgrade.sh`.**
>
> **Warning: data loss.** `claude plugin marketplace remove`, and `claude plugin uninstall` without `--keep-data`, delete the plugin data directory, which holds every interview journal, suspended ones included. This also applies to an upgrade from v0.2.0.
>
> 1. Suspend any interview in progress (`/decision-register:suspend`), then close all Claude Code sessions.
> 2. If `REGISTER_TS_BUNDLE` (your shell, or the `env` block of a settings file) points at an older `register.mjs`, unset it.
> 3. In a new, empty directory, download the script and check it:
>
>    ```
>    curl -fsSLO https://github.com/kaybenleroll/decision-register/releases/download/v0.4.0/upgrade.sh
>    curl -fsSLO https://github.com/kaybenleroll/decision-register/releases/download/v0.4.0/SHA256SUMS
>    sha256sum -c SHA256SUMS --ignore-missing
>    ```
>
> 4. Run `bash upgrade.sh 0.4.0 --dry-run`, then `bash upgrade.sh 0.4.0`. It backs up the data directory first, and says what to change if it cannot go on. If it stops part way, run the same command again. It does not update your skills.
> 5. Restart Claude Code, check that `status` reports `server_version` 0.4.0, `tool_schema` 7 and no `version_mismatch`, and bring a suspended interview back with `/decision-register:restore <id>`.
>
> Unfinished interviews, and those suspended by a session change, are still pruned after 30 days.
>
> **Changes since v0.3.0**
>
> - After a server restart, `resume` restores which items had been presented to you, so one reply can answer them as it could before the restart.
> - After a restart, the next prompt in the same session says that an unfinished interview is not live and the finish gate is off, and asks the model to ask you whether to resume or discard it. Nothing is resumed for you.
> - `log_item` takes an optional `recommendation`: the recommendation as it stood when the item was logged. `status` returns it and the decision log shows it. It is not updated later.
> - The Stop check no longer blocks a finish while a background subagent or workflow is running. Other background tasks, shells included, do not have this effect.
> - `status` reports `classifier_error` and `claim_error`.
> - `/decision-register:restore` asks the model to invoke the interview's owning skill.
> - The limits of the user-answer check are documented (plugin/README.md, "Limits of the user-answer check").
>
> **Known limits**
>
> - An answer recorded as yours is not proof that you gave it. Check the decision log.
> - The restart notice does not find an interview whose only tie to the session was a typed `/decision-register:` command, and suspended interviews give no notice.
> - A model can hold the finish gate open by starting a subagent, and a hung subagent or workflow holds it open while it runs.
> - What happens after a restore depends on your installed skill and on the model following the request. A restored overview shows recommendations as logged, without the effects of your earlier answers, and may not return to the question you were on.
> - A closing message that asks for a reply and cites an item only in mid-sentence or in a list of reply options, whether a command report or not, can be blocked as an unlogged question (#307).
> - The live tests of restore, closing, the Stop check during a subagent, resume after a restart and the version warning were run once each by an agent under `tmux`, on Claude Code 2.1.358 with claude-sonnet-5-6 and the author's skills. Not tested live: closing a host terminal window, `resume` after a close during a turn, a machine restart or crash, the Stop check during a workflow or with a hung subagent, and a 0.4.0 plugin with a 0.3.0 server.
> - After `defer` or `unpause` with items open, the Stop check can block the turn although the command text says to do nothing else (#308).
>
> **Going back to v0.3.0:** `bash upgrade.sh 0.3.0`, and return your skills to versions that accept 6. A v0.3.0 server resumes a journal that holds a recommendation, but its `status` leaves the field out. The downgrade with `upgrade.sh` has not been rehearsed.

### v0.3.0 release notes text

Add this to the generated notes of the v0.3.0 draft.

> **Upgrading from v0.2.0 keeps your interviews only if you use `upgrade.sh`.**
>
> **Warning: data loss.** `claude plugin marketplace remove`, and `claude plugin uninstall` without `--keep-data`, delete the plugin data directory, which holds every interview journal, suspended ones included. Do not use the remove-and-add steps of the v0.2.0 README.
>
> 1. Suspend any interview in progress (`/decision-register:suspend`), then close all Claude Code sessions.
> 2. If `REGISTER_TS_BUNDLE` points at a v0.2.0 `register.mjs` (your shell, or the `env` block of a settings file), unset it.
> 3. In a new, empty directory, download the script and check it:
>
>    ```
>    curl -fsSLO https://github.com/kaybenleroll/decision-register/releases/download/v0.3.0/upgrade.sh
>    curl -fsSLO https://github.com/kaybenleroll/decision-register/releases/download/v0.3.0/SHA256SUMS
>    sha256sum -c SHA256SUMS --ignore-missing
>    ```
>
> 4. Run `bash upgrade.sh 0.3.0 --dry-run`, then `bash upgrade.sh 0.3.0`. It backs up the data directory first, and says what to change if it cannot go on. If it stops part way, run the same command again.
> 5. Restart Claude Code, and bring a suspended interview back with `/decision-register:restore <id>`.
>
> Unfinished interviews, and those suspended by a session change, are still pruned after 30 days.

### glibc guard (historical: v0.1.0 to v0.1.3, removed in #168)

The `build` job runs `file` and `ldd` on the staged Rust binary, then takes the highest `GLIBC_` version from
`objdump -T` and fails when it is above 2.34 (compared with `sort -V`) and when no `GLIBC_` version is found at all (a changed
`objdump` output or a static build would otherwise pass unnoticed). The runner stays `ubuntu-24.04`: the guard, not the runner,
enforces the floor, so a future dependency bump that raises it turns the build red instead of shipping a binary that needs a
newer glibc than the documented 2.34. The 2.34 figure is a measurement of the current binary (local `objdump -T`, 2026-11-21),
not a requirement from REQ-74, which fixes only the platform (Linux x86_64). The same job asserts that the staged directory
holds exactly `SHA256SUMS`, `register-rs-linux-x86_64` and `register.mjs`. Neither check has run on GitHub yet; both were run as
shell, locally, against the real files and against a faked `GLIBC_2.35`, an empty `objdump` output and a missing file (all three
fail as intended).

### Assets (REQ-73, REQ-74)

`register.mjs` is the single server asset; a release also publishes `upgrade.sh`, and `SHA256SUMS` lists both (from v0.3.0, #202; v0.2.0 has `register.mjs` and `SHA256SUMS` only). The `register-rs-linux-x86_64` row is historical (v0.1.0 to v0.1.3; those releases keep the asset).

| Asset | Content | Notes |
|---|---|---|
| `register-rs-linux-x86_64` | Rust release binary | Linux x86_64 only (REQ-74). Dynamically linked against glibc. The floor is set by the `GLIBC_` symbol versions the binary references, not by the runner image (an older runner cannot raise it): measured highest is GLIBC_2.34, so the floor is glibc 2.34. A `build` step enforces it (see "glibc guard"). Install as `register-rs` and `chmod 755` (release downloads do not carry the mode). |
| `register.mjs` | esbuild single-file bundle, ESM, target `node26`, no runtime dependencies | Needs Node 26 or newer (`engines`); platform independent. |
| `upgrade.sh` | the upgrade script, `scripts/upgrade.sh` as tagged | From v0.3.0. Run as `bash upgrade.sh <version>` (release downloads do not carry the mode). |
| `SHA256SUMS` | `sha256sum` lines for the assets | Verify with `sha256sum -c SHA256SUMS --ignore-missing` in the download directory. |

Names carry no version, so `releases/latest/download/<name>` is stable for D1 (the repository is public: downloads need no
credentials; for example `gh release download vX.Y.Z -R kaybenleroll/decision-register`). The name `register.mjs` is final (set A, decided 2026-11-21, G6, #10, #96; `register-rs` and `register-ts` are no longer final names after #168, and `register-ts` was never an asset); it is the public interface, so
renaming after the first release breaks pinned installs. Out of scope (REQ-6, REQ-74, drop rule): macOS, Windows, build provenance attestations (not checked; the repository is public).

### Version and `tool_schema` assertion (REQ-77)

`.github/scripts/check_release.py` asserts: tag (without `v`) = `plugin.json` version =
`package.json` version; the `tool_schema` the plugin hooks send = `contract/tools.json`; and, for the staged bundle, that it
reports that `server_version` and `tool_schema` from a real `status` call. Interpretation to confirm: REQ-77 says plugin and
binary are "versioned separately"; the R1 acceptance asks for the versions asserted equal before release. The script
enforces equality at release time only (one tag is one repository state); CI does not call it with `--tag`. Relax it if
independent versions are wanted.

## 3. Where the launcher finds the server, and choosing an implementation

The plugin always starts `plugin/bin/register-launch` (REQ-73, REQ-77). `REGISTER_IMPL` is read by the launcher from the
environment of the Claude Code process (the start command has no variable expansion, V2 #24; the live run of
2026-11-19 (live run 3; its record was removed in #181 and remains under git history and the v0.1.3 tag, with its findings in ADR 0002 section 7) set it in the shell before `claude`):

| `REGISTER_IMPL` | The launcher runs | Where it looks |
|---|---|---|
| unset or `ts` | `node <bundle>` | the first of: `$REGISTER_TS_BUNDLE` (non-empty), `<plugin>/../impl/ts/dist/register.mjs` (a repository checkout), `${XDG_DATA_HOME:-~/.local/share}/decision-register/current/register.mjs`, the first `register.mjs` on `PATH` |
| `rs` (retired) | the no-op stub, with the reason "Rust build retired" on stderr | `plugin/bin/register-stub.py` |
| `off` or anything else | the no-op stub | `plugin/bin/register-stub.py` |

A missing implementation serves the stub with `register unavailable: binary not found` on stderr; it is never success.

Trying a release: download `register.mjs` and `SHA256SUMS`, check with `sha256sum -c`, keep `register.mjs` somewhere stable, then `REGISTER_TS_BUNDLE=/path/to/register.mjs claude` (with `register.mjs` in a `PATH` directory, no checkout bundle and no `current/register.mjs`, `REGISTER_TS_BUNDLE` can be left out). The choice applies to sessions started afterwards.
The download commands (shown for v0.1.3):

```
d=~/.local/share/decision-register/0.1.3
mkdir -p "$d"
gh release download v0.1.3 -R kaybenleroll/decision-register -p register.mjs -p SHA256SUMS -D "$d"
(cd "$d" && sha256sum -c SHA256SUMS --ignore-missing)
```

The matching plugin comes from the tag-pinned marketplace, `claude plugin marketplace add kaybenleroll/decision-register@v0.1.3`, then `claude plugin install decision-register@decision-register` (verified 2026-12-09 in an isolated config directory; removing an already configured marketplace deletes the plugin data, interview journals included: back it up first, see plugin/README.md, "Upgrading").
The bundle has no `--version` (it starts the server and blocks on stdin), so verify with the `initialize` handshake.

Order for the bundle (`REGISTER_IMPL` unset or `ts`; REQ-73, decided in #94; implemented in `plugin/bin/register-launch`, checked by
`conformance/check_launcher.py` with a decoy `register.mjs` on `PATH` so a wrong order fails):

1. `$REGISTER_TS_BUNDLE`, if set and non-empty. A missing file serves the stub and does not fall through, so an explicit
   override never silently runs another bundle.
2. `<plugin>/../impl/ts/dist/register.mjs`, if it exists. A checkout under development beats an installed release.
3. `${XDG_DATA_HOME:-~/.local/share}/decision-register/current/register.mjs`, if it exists (the default install written
   by `upgrade.sh`).
4. The first `register.mjs` on `PATH` (an installed release). A plugin installed from the marketplace is copied away from
   the repository (assumed from the documented marketplace behaviour; a marketplace update to v0.1.3 on a second clone was observed on 2026-11-28, section 5; REQ-75), so
   it has no repository-relative bundle and step 3 or this step (or step 1) serves it.

Then `node` must be on `PATH`, else the stub. The launcher runs the file as `node <file>`, so it need not be executable.
Whether an environment variable set in `settings.json` `env` reaches the MCP server process is unverified, and so is
whether the Claude Code process carries a `PATH` that includes the directory a release manager (for example `mise`)
installs `register.mjs` into; both are settled by the install test listed in section 5.

## 4. Installing with mise

The parts of this section that name `register-rs` and the Rust stanza are history (v0.1.0 to v0.1.3); the bundle stanza is current. An alternative to downloading the assets by hand (`mise` github backend). Tested on 2026-11-23 against the published v0.1.2 release,
with an isolated `MISE_DATA_DIR` and no token (the repository is public). Observed: `sha256sum -c SHA256SUMS` passes for
`register-rs-linux-x86_64` and `register.mjs`; the Rust binary and `node register.mjs` both complete `initialize` and
`tools/list` (`serverInfo` `register-rs` 0.1.2 and `register-ts` 0.1.2; 12 tools; no `$defs`); the Rust stanza below, with
version `0.1.2` and the real hash, installs `register-rs` with mode 755 (`bin` keeps the file name), and the `v`-prefixed tag is
accepted when `version` is `0.1.2`; the bundle stanza (`format = "raw"`, `bin = "register.mjs"`) installs, runs under `node`,
and the handshake gives 12 tools; an explicit `checksum` is verified (a wrong hash fails with Expected and Actual sha256
lines); `bin-paths` lists the install directory for the Rust install. The v0.1.3 clean-container run (below) later covered the no-token install. Still untested: `PATH` reach into the Claude Code process, `GITHUB_TOKEN` use, and the Claude Code process side of #95's "clean machine" criterion (see "Clean-container result" below). The marketplace route is covered in section 5 (an update to v0.1.3 on a second clone, not a first-time add). Tested on v0.1.0 (see the comments on #95): the launcher finds `register-rs` (default) and `register.mjs` (`REGISTER_IMPL=ts`) on `PATH` from a plugin copy with no `impl/` sibling; mise does not read `SHA256SUMS` by name (it uses an explicit `checksum`, else the GitHub API digest).

Clean-container result (v0.1.3, 2026-11-28, #145): `docker.io/library/ubuntu:22.04` under rootless podman, `mise` 2026.11.14 from
`mise.run`, with `GITHUB_TOKEN`, `GH_TOKEN` and `MISE_GITHUB_TOKEN` all unset, and the v0.1.3 stanzas below with their explicit
checksums. `mise install` exited 0 for both stanzas (the verifying step ran). After `mise activate`, `register-rs` and
`register.mjs` are on `PATH`; `sha256sum` of the installed `register.mjs` is 8700d0ec...5249, matching `SHA256SUMS`; `initialize`
reports `register-rs` 0.1.3 and `register-ts` 0.1.3 (the latter as `node register.mjs` under `node@26.13.1`). The v0.1.3 launcher
(`git archive v0.1.3 plugin`, so no `impl/` sibling) answers `status` with `server_version` 0.1.3 and `tool_schema` 5 by default
(Rust), with `REGISTER_IMPL=ts` finding the bundle on `PATH`, and with `REGISTER_TS_BUNDLE` set and the install directory off
`PATH`. The launcher was driven by piped JSON-RPC, not by a Claude Code process. Findings:

- `node@26` from mise needs `libatomic1` on ubuntu:22.04 (`apt-get install -y libatomic1`); without it the node install fails
  with exit code 127 (`libatomic.so.1: cannot open shared object file`).
- `register.mjs` has no shebang, so it cannot be executed directly (the shell tries to read it as a script); run it as
  `node register.mjs`, as the launcher does.
- The two stanzas share one tool key, so in one `MISE_DATA_DIR` the second `mise install` reports "already installed" and skips
  the other asset's `asset_pattern` and checksum. The bundle run needs its own data directory (or container). Each directory
  also needs `mise trust`.

Open for #145 (pending the user's decisions; not recorded as met):

- A real Claude Code process inheriting the mise `PATH` and `settings.json` `env.REGISTER_TS_BUNDLE`, shown by an `mcp status`
  call reporting `server_version` 0.1.3.
- Whether `GITHUB_TOKEN` or `MISE_GITHUB_TOKEN` use is in scope; the no-token path is tested and the repository is public.
- The schema-4 criterion, whose wording no longer fits (<machine-B> now sends `tool_schema` 5); to be reworded.

Rust (`register-rs`), in a `mise.toml` (historical: v0.1.0 to v0.1.3 only; no later release has this asset):

```toml
[tools."github:kaybenleroll/decision-register"]
version = "0.1.3"          # pin; checksum needs a pinned version (tested with 0.1.2, and with 0.1.3 in the clean-container run)

[tools."github:kaybenleroll/decision-register".platforms]
linux-x64 = { asset_pattern = "register-rs-linux-x86_64", bin = "register-rs", checksum = "sha256:dc771e0c75c38dc5aec829926236c12380a775d9bacc32873f153f5ec2d99c71" }   # v0.1.3 SHA256SUMS
```

- `asset_pattern` picks the one asset of the release by name; `bin = "register-rs"` pins the installed file name (otherwise mise
  derives the name itself and may strip the `-linux-x86_64` suffix).
- `<hash>` is the first column of the `register-rs-linux-x86_64` line of the release's `SHA256SUMS`. Whether mise also reads
  `SHA256SUMS` by name, or GitHub's reported asset digest, is not established, so keep the explicit `checksum`.
- Tag style: tags are `vX.Y.Z`; the entry pins `0.1.3`. mise accepts the leading `v` on the tag when `version` is `0.1.2` (tested on v0.1.2); the clean-container run installed with `version = "0.1.3"` against tag `v0.1.3`.
- `mise activate` (or shims for executables) must put the install directory on the `PATH` of the Claude Code process;
  untested (section 5).

TypeScript bundle, in a `mise.toml` (version and checksum re-checked against the v0.1.3 release `SHA256SUMS` on 2026-12-09; from v0.1.3 on; the only entry once a release after #168 exists, so the "one tool key" limit above no longer applies):

```toml
[tools."github:kaybenleroll/decision-register"]
version = "0.1.3"
format = "raw"
bin = "register.mjs"

[tools."github:kaybenleroll/decision-register".platforms]
linux-x64 = { asset_pattern = "register.mjs", checksum = "sha256:8700d0ec948acdb2198a6aee647f0fcad1af8e9fb44b136ab1f51a3a6bc95249" }   # v0.1.3 SHA256SUMS
```

The launcher then finds `register.mjs` on `PATH` (section 3, step 3), with Node 26 or newer on `PATH`, and no
built `impl/ts/dist/register.mjs` in a checkout (a checkout bundle beats `PATH`). The bundle stanza installs and runs under `node` (tested on v0.1.2 and, in the clean-container run, v0.1.3). Untested: whether
the install directory reaches `PATH` of the Claude Code process. The launcher finding the file on `PATH` was tested on v0.1.0 (see the comments on #95).

Repository visibility: the repository is public, and no token was needed for the test. Whether `GITHUB_TOKEN` or
`MISE_GITHUB_TOKEN` is used was not tested. Do not put a token in a committed `mise.toml`.

Untested, in short: whether the Claude Code process inherits the `mise activate` `PATH` and `settings.json` `env` (#145 criterion 3) and token use. The explicit checksum, `PATH` placement after `mise activate`, the launcher and `REGISTER_IMPL` handling, and the clean-container run were covered by the v0.1.3 run above (driven by piped JSON-RPC, not a Claude Code process). Whether mise reads `SHA256SUMS` by name remains unestablished (the explicit `checksum` is kept).

### Install order (interactive evidence, 2026-11-28)

1. Put `register.mjs` and `node` on the `PATH` of the Claude Code process, for example through `mise activate` or `~/.local/bin`.
2. Then enable the plugin.
3. Restart the Claude Code session after either step.

A plugin enabled before the binary exists runs silently with no record until step 1 is done: the launcher serves the no-op stub, `status` reports `unavailable`, and the failure is hidden in both `claude -p` and interactive sessions (`docs/evidence/live-run-6.md`, single trial each); check with a `status` call. A failed hook (server not connected) does not block the turn; it is shown in an interactive session and, under `claude -p`, only in the stream-json hook events. The launcher is deliberately unchanged: the no-op stub is the intended behaviour for a missing implementation (REQ-13, REQ-77).

## 5. Not verified (needs a tag or a decision)

- (Resolved: `publish` and the tag-on-`main` ancestor check ran for v0.1.0 and v0.1.1, `release.yml` success, and both
  releases are published.)
- (Verified 2026-11-28, #32 close-out, https://github.com/kaybenleroll/decision-register/issues/32#issuecomment-7246883173) Marketplace install on a second clone (R1 acceptance, REQ-75). On <machine-B> (WSL2, Claude Code 2.1.331) a plain `claude plugin update` stayed at 0.1.1 (marketplace pinned to the v0.1.1 ref), so the labelled fallback ran: remove the marketplace, re-add `kaybenleroll/decision-register@v0.1.3`, reinstall. The plugin went 0.1.1 to 0.1.3, was listed, and the marketplace clone was at HEAD 53576fb (tag v0.1.3). Caveats: this is an update by re-add, not a first-time add; the marketplace is now pinned to v0.1.3, so later releases need a re-pin. Still unverified: any background-credential failure.
  **Warning, added 2026-12-14 (#202):** do not repeat this fallback. Removing the marketplace deletes the plugin data,
  interview journals included; upgrade as plugin/README.md, "Upgrading", describes.
- (Verified 2026-11-28, #146) The seeded-failure demonstration on a real CI run. `seeded-failure-demo.yml`, dispatched on `main`
  at 83214fa (PR #148): run https://github.com/kaybenleroll/decision-register/actions/runs/46091772282, all three jobs succeeded
  (`rust-unit`, `ts-unit` and `conformance`), meaning each seeded run exited non-zero and each control run exited zero. Throwaway
  draft PR #149 (closed unmerged, branch deleted) with a seeded failure: `ci.yml` run
  https://github.com/kaybenleroll/decision-register/actions/runs/46091957136. The `rust` job
  (https://github.com/kaybenleroll/decision-register/actions/runs/46091957136/job/140814678079) failed at "Unit tests"; the
  `typescript` job (.../job/140814677652) failed at "Lint", before `npm test`, so in the draft PR the TypeScript unit and
  conformance steps did not run, and `offline-checks` was skipped. Limit: the draft PR shows the Rust unit step and the
  TypeScript Lint step failing the real jobs; the evidence that the TypeScript unit step and the conformance step fail on a
  seeded failure is the dispatch run above, not the draft PR.
- (Verified 2026-11-29, #145 criterion 3, `docs/evidence/live-run-7-path-bundle.md`, single trials, Claude Code 2.1.332) A real interactive Claude Code process reached the isolated mise v0.1.3 install and a `status` call reported `server_version` 0.1.3 and `tool_schema` 5. Case A: `register-rs` found on `PATH` only; the serving process was the isolated `register-rs` (`/proc` and debug-log `serverInfo` `register-rs` 0.1.3). Case B: `REGISTER_IMPL=ts` and `REGISTER_TS_BUNDLE` supplied only through a settings `env` block, the install dir off `PATH`; the serving process was `node <isolated register.mjs>` carrying both variables (`serverInfo` `register-ts` 0.1.3). Limits: the `env` block came from a `--settings` file, not the user-level or project `settings.json`; a `register.mjs` on `PATH` (launcher step 3) is not shown; the plugin was loaded with `--plugin-dir`, not from the marketplace.
- (Verified 2026-11-28, #145) The mise install route for v0.1.3, section 4: the clean-container run (rootless podman,
  `ubuntu:22.04`, no token, v0.1.3 stanzas with explicit checksums; PR #150) installed both stanzas, verified the checksums,
  and the handshakes and launcher `status` reported 0.1.3 and `tool_schema` 5. #95's "verified by installing on a clean
  machine" is met for the no-token path. Still open: the items section 4 lists as untested (`GITHUB_TOKEN` use is out of
  scope per the #145 scope note; the repository is public). The launcher was driven by piped JSON-RPC, not a Claude Code
  process (next item). The commands below are those the run followed:
  ```
  podman run --rm -it docker.io/library/ubuntu:22.04 bash
  apt-get update && apt-get install -y curl ca-certificates      # the base image has neither
  curl https://mise.run | sh && export PATH="$HOME/.local/bin:$PATH"
  mkdir /w && cd /w
  # Historical (v0.1.3 run), Rust: write the Rust stanza to /w/mise.toml (real hash from SHA256SUMS), then
  mise trust && mise install && eval "$(mise activate bash)" && command -v register-rs
  printf '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}\n' | register-rs
  # Bundle: replace /w/mise.toml with the section 4 bundle stanza (Node 26 on PATH, for example `mise use node@26`), then
  mise install && eval "$(mise activate bash)" && command -v register.mjs
  ```

  Then run the same probe through the launcher, with `REGISTER_IMPL=ts plugin/bin/register-launch`. State how the launcher was
  supplied: a clone of the repository at the tag (note the clone's own `impl/ts/dist/register.mjs` must be absent, or step 2 of
  the order wins), or the marketplace install. Pass criteria: `register-rs` and `register.mjs` land on `PATH`, the probe answers `serverInfo` (`register-rs` or `register-ts`)
  with version `0.1.3` (the version the run pins), and the checksum is verified. Afterwards the live checks of unit #92 on the <machine-A> machine.
- (Verified 2026-11-28, #145) The `tool_schema` 4 degradation against the v0.1.3 (schema 5) server: conformance scenario S-77d (PR #152)
  shows `skill_started` does not block and records `version_mismatch`, `begin_interview` returns the mismatch error naming 4
  and 5, `check_stop` does not block, and the interview ends in plain mode. Scripted JSON-RPC, not a real schema-4 Claude Code
  session; <machine-B> was updated to the 0.1.3 hooks (`tool_schema` 5) on 2026-11-28.
- (Verified 2026-11-28, #23 and #141) Interactive hook-error visibility (`docs/evidence/live-run-6.md`, PR #153, single trials):
  server not connected is visible and does not block; binary missing is hidden and does not block. The install order in
  section 4 follows from it. The #142 live claim and switch runs are verified: see the next item.
- (Verified 2026-11-29, #142, `docs/evidence/live-run-6b-claim-switch.md`, single trials, haiku, Claude Code 2.1.332, plugin via `--plugin-dir`) The live `query-walkthrough` `switch`: the offer appeared, the reply `switch` made query-walkthrough call `Skill grill-me` with args `from query-walkthrough (ownership handed over)`, with no `end_interview` or further `begin_interview`, grill-me stated "Register role: OWNER (grill-me, handover)", and the journal ends with one `end` row (`normal`); `owner_skill` stayed `query-walkthrough`. The end was driven by two scripted nudge prompts. The cross-skill claim of a pending interview (`start` skill grill-me, `engage` skill query-walkthrough, derived `owner_skill` query-walkthrough) is verified by the Esc method only; the permission-gate method was not run (runner readiness defect under `--permission-mode default`).
- The glibc guard and the staged-asset-set assertion on a GitHub runner (the pull request run of `release.yml` exercises both;
  they were run only as local shell until then).

## 6. Migration from a v0.1.3 `register-rs` install (#168)

The launcher default is now the TypeScript bundle. A machine installed from v0.1.3 (or earlier) runs `register-rs` by default; after the plugin updates past #168 that default is gone, and the launcher serves the no-op stub (`register unavailable: binary not found`, hidden failure: section 4, install order) until the bundle is found. Per machine:

(If moving the plugin off a tag-pinned marketplace means removing the marketplace, that deletes the interview journals: back them up first, see plugin/README.md, "Upgrading".)

1. Get `register.mjs`: the v0.1.3 release carries it (`gh release download v0.1.3 -R kaybenleroll/decision-register -p register.mjs -p SHA256SUMS`, then `sha256sum -c SHA256SUMS --ignore-missing`), or build it (`cd impl/ts && npm ci && npm run build`). Node 26 or newer must be on the `PATH` of the Claude Code process.
2. Put `register.mjs` on the `PATH` of the Claude Code process (for example the mise `register.mjs` stanza in section 4), or set `REGISTER_TS_BUNDLE=/path/to/register.mjs` in the environment of the Claude Code process.
3. Remove any `REGISTER_IMPL=rs` or `REGISTER_IMPL=ts` setting that is no longer wanted (unset and `ts` now mean the same; `rs` serves the stub). Remove stale `register-rs` links (for example from the removed `bin/register-use`).
4. Restart the Claude Code session and check with a `status` call that `server_version` and `tool_schema` are reported (a stub reports `unavailable`).
