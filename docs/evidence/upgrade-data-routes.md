# Plugin data across uninstall and marketplace removal, 2026-12-13 (Refs #202)

Claude Code 2.1.346, no model turns that completed, isolated config directories, one trial per case. Two sets of cases: a directory-source marketplace (copy of main f580d91) with a sentinel file in the plugin data directory, run from a scrubbed environment (`env -i`, own `HOME`); and real GitHub tags with a placeholder journal. **No real journal was run through any upgrade sequence**, so replay after an upgrade is not shown. The scripts and raw logs are not kept.

## Directory-source marketplace: what happens to the plugin data

| Case | Data |
|---|---|
| `marketplace remove` with the plugin installed | deleted |
| plain `uninstall` | deleted |
| `uninstall --keep-data`, then `marketplace remove` | kept; re-add and install used the same data directory |
| project-scope install, `marketplace remove` | deleted |
| project-scope install: default-scope `uninstall` fails (exit 1); `--scope project --keep-data`, then remove | kept |
| user plus project, or user plus local: user-scope `uninstall --keep-data` only, then remove | deleted |
| project only, or local only: user-scope uninstall exits 1, then remove | deleted |
| user plus project, no `--keep-data`: uninstall one scope / then the last | kept / deleted |
| `marketplace remove --scope project` (also declared in user settings) / then remove all | kept / deleted |
| every listed scope uninstalled with `--keep-data` in its own directory, then remove, add, install | kept, unchanged |
| listed project directory moved away: `uninstall` fails with a misleading message, then remove | deleted |
| same, with an empty directory recreated at the old path before the uninstall | kept |

`installed_plugins.json` (a CLI-internal file) and `plugin list --json` list every user, project and local install with its project path. A directory that only holds a copied `.claude/settings.json` enabling the plugin was not listed. `uninstall --keep-data` exits 1 when nothing is installed.

## GitHub tags, placeholder journal, from v0.1.3 to v0.2.0

| Sequence | Journal | Version after |
|---|---|---|
| `marketplace remove` | deleted | none |
| plain `uninstall` | deleted | none |
| `uninstall --keep-data`, remove, add `@v0.2.0`, install | kept | 0.2.0 |
| `marketplace add @v0.2.0` over `@v0.1.3` | kept; add refused | 0.1.3 |
| `marketplace update` and `plugin update` while pinned | kept | 0.1.3 (no change) |
| edit the ref in `settings.json`, `marketplace update` | kept; fails `Marketplace not found` | 0.1.3 |
| edit the ref in `settings.json`, `marketplace add @v0.2.0`, `plugin update` | kept | 0.2.0 |

## Not measured

A GitHub-sourced marketplace for the scope cases; the interactive `/plugin` UI; a logged-in or trusted session; symlinked or reused paths, subdirectories and worktrees; a partly completed sequence re-run.
