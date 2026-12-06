#!/usr/bin/env python3
"""Fail if tracked docs cite the gitignored scratch directory.

Scope: `git ls-files` paths under docs/ plus README.md, plugin/README.md and
conformance/README.md, in the repository given by --root (default: the current
git toplevel). Every line containing the literal string ".scratch" is a
violation unless it carries a same-line `scratch-ok` marker or matches a record
in scripts/scratch_refs_allow.txt (read from --root).

Allowlist records are `path<TAB>pattern`: a line in `path` that contains the
literal `pattern` is suppressed. One record is one entry; at most MAX_ALLOWLIST
entries are allowed, and a record that matches nothing is an error (stale).
Markers are counted separately and are not allowlist entries.

Exit 0 clean, 1 violations or allowlist errors. --count prints only the number
of violating lines.
"""
import argparse
import os
import subprocess
import sys

MAX_ALLOWLIST = 55
NEEDLE = ".scratch"
MARKER = "scratch-ok"
SCOPE_DIRS = ("docs/",)
SCOPE_FILES = ("README.md", "plugin/README.md", "conformance/README.md")
ALLOW_PATH = "scripts/scratch_refs_allow.txt"


def git(root, *args):
    return subprocess.check_output(["git", "-C", root, *args], text=True)


def scoped_files(root):
    out = git(root, "ls-files").splitlines()
    return [f for f in out if f.startswith(SCOPE_DIRS) or f in SCOPE_FILES]


def load_allowlist(root):
    entries = []
    path = os.path.join(root, ALLOW_PATH)
    if not os.path.exists(path):
        return entries
    with open(path, encoding="utf-8") as fh:
        for raw in fh:
            raw = raw.rstrip("\n")
            if not raw.strip() or raw.startswith("#"):
                continue
            f, sep, pat = raw.partition("\t")
            if not sep or not pat:
                raise SystemExit("bad allowlist record: %r" % raw)
            entries.append((f, pat))
    return entries


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default=None)
    ap.add_argument("--count", action="store_true")
    args = ap.parse_args()
    root = args.root or git(".", "rev-parse", "--show-toplevel").strip()
    allow = load_allowlist(root)
    used = [0] * len(allow)
    violations, markers, allowed_lines = [], 0, 0
    for f in scoped_files(root):
        try:
            with open(os.path.join(root, f), encoding="utf-8") as fh:
                lines = fh.read().splitlines()
        except (OSError, UnicodeDecodeError):
            continue
        for n, text in enumerate(lines, 1):
            if NEEDLE not in text:
                continue
            if MARKER in text:
                markers += 1
                continue
            hit = [i for i, (af, pat) in enumerate(allow) if af == f and pat in text]
            if hit:
                for i in hit:
                    used[i] += 1
                allowed_lines += 1
                continue
            violations.append((f, n, text.strip()))
    errors = []
    if len(allow) > MAX_ALLOWLIST:
        errors.append("allowlist has %d entries, maximum is %d" % (len(allow), MAX_ALLOWLIST))
    for i, (af, pat) in enumerate(allow):
        if not used[i]:
            errors.append("stale allowlist entry (matches nothing): %s\t%s" % (af, pat))
    if args.count:
        print(len(violations))
    else:
        for f, n, text in violations:
            print("%s:%d: %s" % (f, n, text[:120]))
        for e in errors:
            print("error: " + e)
        print("violations: %d; allowlist entries: %d (max %d, %d lines); markers: %d"
              % (len(violations), len(allow), MAX_ALLOWLIST, allowed_lines, markers))
        if violations:
            print("Tracked docs must not cite .scratch/ paths; state the evidence as prose.")
    return 1 if (violations or errors) else 0


if __name__ == "__main__":
    sys.exit(main())
