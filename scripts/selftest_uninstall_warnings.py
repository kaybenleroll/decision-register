#!/usr/bin/env python3
"""Self-test for check_uninstall_warnings.py using throwaway directories under .scratch/."""
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
CHECK = os.path.join(HERE, "check_uninstall_warnings.py")
SCRATCH = os.path.join(os.path.dirname(HERE), ".scratch")
IN_SCOPE = ("README.md", "plugin/README.md", "docs/release-plan.md", "plugin/commands/a.md")
WARN = "This deletes the interview journals."
# plugin/README.md as it was before #202: an uninstall with no warning near it
UNWARNED = "- Remove it: `/plugin disable decision-register@decision-register` (or uninstall). Restart the session."

failures = []


def run(files, omit=()):
    with tempfile.TemporaryDirectory(prefix="uninstall-warnings-", dir=SCRATCH) as d:
        for rel in [*IN_SCOPE, *files]:
            if rel in omit:
                continue
            path = os.path.join(d, rel)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w", encoding="utf-8") as fh:
                fh.write(files.get(rel, "nothing here\n"))
        p = subprocess.run([sys.executable, "-I", CHECK, "--root", d], capture_output=True, text=True)
        return p.returncode, p.stdout


def expect(name, rc, text, rel="plugin/README.md", line=None):
    got, out = run({rel: text + "\n"})
    ok = got == rc and (line is None or ("%s:%d:" % (rel, line)) in out)
    if not ok:
        failures.append(name)
        print("FAIL: %s (exit %d)\n%s" % (name, got, out))


os.makedirs(SCRATCH, exist_ok=True)
for rel in IN_SCOPE:
    expect("unwarned uninstall in " + rel, 1, UNWARNED, rel, 1)
for i, line in enumerate([
    "claude plugin uninstall decision-register@decision-register",
    "claude plugin remove decision-register@decision-register",
    "claude plugin marketplace remove decision-register",
    "Run `marketplace remove` first.",
    "then remove the marketplace and add it again",
    "after removing an already configured marketplace",
    "An `uninstall` without `--keep-data` is the usual way.",
    "uninstall it, not with --keep-data",
]):
    expect("unwarned instruction %d" % i, 1, "a\n" + line, line=2)
    expect("warned instruction %d" % i, 0, WARN + "\n" + line)
expect("instruction wrapped over two lines", 1, "a\nso remove the\nmarketplace", line=2)
expect("warning 5 lines below", 0, "uninstall\n" + "x\n" * 4 + WARN)
expect("warning 6 lines below", 1, "uninstall\n" + "x\n" * 5 + WARN, line=1)
expect("warning 5 lines above", 0, WARN + "\n" + "x\n" * 4 + "uninstall")
expect("warning 6 lines above", 1, WARN + "\n" + "x\n" * 5 + "uninstall", line=7)
expect("warning wrapped over two lines", 0, "uninstall deletes the plugin\ndata directory")
expect("--keep-data exempts", 0, "claude plugin uninstall x --scope user --keep-data")
expect("--keep-data on another line does not", 1, "uninstall x\n--keep-data", line=1)
expect("negated is no warning", 1, "uninstall; the script never deletes your data", line=1)
expect("another sentence is no warning", 1, "uninstall. It deletes a file. Your data is safe.", line=1)

rc, out = run({"docs/status.md": UNWARNED, "docs/evidence/README.md": UNWARNED, "scripts/x.sh": "uninstall\n"})
if rc != 0:
    failures.append("records are out of scope")
    print("FAIL: records are out of scope\n" + out)
for rel in IN_SCOPE:
    rc, out = run({}, omit=(rel,))
    if rc != 1 or "error:" not in out:
        failures.append("missing " + rel)
        print("FAIL: a missing %s is an error\n%s" % (rel, out))

print("selftest_uninstall_warnings: %s" % ("%d failed" % len(failures) if failures else "all passed"))
sys.exit(1 if failures else 0)
