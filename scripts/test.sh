#!/usr/bin/env bash
# The project's tests, as the unattended loop runs them. Mirrors
# .github/workflows/ci.yml except scripts/selftest_upgrade.py, which is slow
# and which CI runs on every pull request.
set -euo pipefail
cd "$(dirname "$0")/.."

(
  cd impl/ts
  npm ci --ignore-scripts
  npm run lint
  npm run typecheck
  npm test
  npm run build
)

server=(node impl/ts/dist/register.mjs)
python3 -I conformance/run.py -- "${server[@]}"
python3 -I conformance/check_stdout_drain.py --expect-bounded-drain -- "${server[@]}"

python3 -I contract/check_contract.py
python3 -I contract/check_lifecycle_events.py
python3 -I conformance/run.py --validate
python3 -I conformance/selftest.py
for name in selftest_session_tokens selftest_scratch_refs selftest_sensitive \
  selftest_uninstall_warnings check_scratch_refs check_sensitive \
  check_uninstall_warnings; do
  python3 -I "scripts/$name.py"
done
python3 -I conformance/check_launcher.py
python3 -I conformance/run.py --only 'S-73*' -- true
shellcheck scripts/test.sh scripts/upgrade.sh plugin/bin/register-launch
python3 -I smoke/check_fixtures.py
