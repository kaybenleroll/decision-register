#!/usr/bin/env python3
"""Self-test for check_scratch_refs.py using throwaway git repositories."""
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
CHECK = os.path.join(HERE, "check_scratch_refs.py")
REPO = os.path.dirname(HERE)


def run(root, *extra):
    p = subprocess.run([sys.executable, "-I", CHECK, "--root", root, *extra],
                       capture_output=True, text=True, cwd=root)
    return p.returncode, p.stdout


def make(files):
    d = tempfile.mkdtemp(prefix="scratchref-")
    subprocess.check_call(["git", "-C", d, "init", "-q"])
    for rel, body in files.items():
        p = os.path.join(d, rel)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "w", encoding="utf-8") as fh:
            fh.write(body)
    subprocess.check_call(["git", "-C", d, "add", "-A"])
    return d


failures = []


def expect(name, cond):
    if not cond:
        failures.append(name)
        print("FAIL: " + name)


for i, line in enumerate([
    "see .scratch/foo.md for details",
    "output X in .scratch/",
    "worktree .scratch directories",
    "bare .scratch",
    "raw in .scratch/review-*.md",
    "raw in .scratch/live-run-3/",
]):
    d = make({"docs/a.md": "ok\n" + line + "\n"})
    rc, out = run(d)
    expect("positive %d exit" % i, rc == 1)
    expect("positive %d listing" % i, "docs/a.md:2:" in out)
    rc, out = run(d, "--count")
    expect("positive %d count" % i, out.strip() == "1")

d = make({
    "README.md": "see .scratch/x\n",
    "plugin/README.md": "see .scratch/x\n",
    "conformance/README.md": "see .scratch/x\n",
})
rc, out = run(d, "--count")
expect("readme scope", out.strip() == "3")

d = make({
    "impl/code.py": "p = '.scratch/x'\n",
    ".gitignore": ".scratch/\n",
    "CLAUDE.md": "Temp files in .scratch/\n",
    "docs/ok.md": "from scratch, and a scratchpad\n",
    "docs/marked.md": "writes to .scratch/ <!-- scratch-ok: product behaviour -->\n",
    "docs/allowed.md": "first line\nwrites to .scratch/log here\n",
    "scripts/scratch_refs_allow.txt": "# comment\ndocs/allowed.md\t.scratch/log here\n",
})
rc, out = run(d)
expect("negatives exit", rc == 0)
expect("negatives counts", "allowlist entries: 1" in out and "markers: 1" in out)
rc, out = run(d, "--count")
expect("negatives count", out.strip() == "0")

d = make({"docs/a.md": "x\n", "scripts/scratch_refs_allow.txt": "docs/a.md\t.scratch/gone\n"})
rc, out = run(d)
expect("stale allowlist entry fails", rc == 1 and "stale" in out)

rows = "".join("docs/f%d.md\tpat%d\n" % (i, i) for i in range(56))
files = {"scripts/scratch_refs_allow.txt": rows}
for i in range(56):
    files["docs/f%d.md" % i] = "pat%d .scratch/x\n" % i
d = make(files)
rc, out = run(d)
expect("allowlist cap", rc == 1 and "maximum is 55" in out)

# The real repository is never scanned when --root points elsewhere.
planted = os.path.join(REPO, "docs", "__selftest_planted__.md")
if not os.path.exists(planted):
    with open(planted, "w", encoding="utf-8") as fh:
        fh.write("planted .scratch/zzz\n")
    try:
        d = make({"docs/a.md": "clean\n"})
        rc, out = run(d)
        expect("real repo not scanned", rc == 0 and "__selftest_planted__" not in out)
    finally:
        os.remove(planted)

if failures:
    print("%d failure(s)" % len(failures))
    sys.exit(1)
print("selftest_scratch_refs: ok")
