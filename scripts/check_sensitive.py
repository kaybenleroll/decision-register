#!/usr/bin/env python3
"""Fail if tracked files carry identifiers or break the docs/evidence rules.

Scope: every path in `git ls-files` (repository given by --root, default the
current git toplevel) except reference/ (read-only), this script, its selftest
and the token file. Non-UTF-8 files are skipped.

Checks:
  shape      UUID; email address; `agent-<12+ hex>`; bare `a<16 hex>` (word-bounded,
             exactly 17 characters, never inside a longer hash); `/home/<x>` where
             <x> is not a placeholder (u, you, user, or anything in angle brackets).
  token      each line is lower-cased and split on [a-z0-9]+; the sha256 of each
             token is looked up in scripts/sensitive_tokens.tsv (columns sha256,
             label; never plain text). Findings print the label, never the token.
  extension  tracked files under docs/evidence/ are .md or .py only.
  citation   a token `docs/evidence/<name>.md|.py` or `docs/evidence/<dir>/`
             (trailing punctuation stripped) in a tracked file other than
             docs/status.md must resolve to a tracked file or directory. Globs,
             `<id>` templates and prose such as `docs/evidence/spec` are not citations.

Stated limits: hashes of short names are reversible; a compound word such as
`<name>laptop` is one token and is not caught; only names already listed are known.

Allowlist (scripts/sensitive_allow.txt, read from --root): `path<TAB>class`
suppresses findings of that class (shape name, `token`, `extension` or `citation`)
in that file. One record is one entry; at most MAX_ALLOWLIST entries; a record
that matches nothing is an error (stale).

Exit 0 clean, 1 findings, allowlist errors or a missing or unreadable token file. --count prints only the number
of findings.
"""
import argparse
import hashlib
import os
import re
import subprocess
import sys

MAX_ALLOWLIST = 6
ALLOW_PATH = "scripts/sensitive_allow.txt"
TOKENS_PATH = "scripts/sensitive_tokens.tsv"
SELF_PATHS = {"scripts/check_sensitive.py", "scripts/selftest_sensitive.py", TOKENS_PATH}
EXCLUDED_PREFIX = ("reference/",)
EVIDENCE = "docs/evidence/"
EVIDENCE_EXTS = (".md", ".py")
CITATION_EXEMPT = {"docs/status.md"}

SHAPES = {
    "uuid": re.compile(r"(?<![0-9a-fA-F])[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-"
                       r"[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?![0-9a-fA-F])"),
    "email": re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}"),
    "agent-id": re.compile(r"agent-[0-9a-f]{12,}"),
    "bare-agent-id": re.compile(r"(?<![0-9A-Za-z])a[0-9a-f]{16}(?![0-9A-Za-z])"),
    "home-path": re.compile(r"/home/(?!(?:u|you|user)(?![0-9A-Za-z_])|<)[^\s/]+"),
}
TOKEN_RE = re.compile(r"[a-z0-9]+")
CITE_RE = re.compile(r"docs/evidence/([^\s`'\"()\[\]{}<>*?,;|]*)([<*{?\[]?)")
CLASSES = set(SHAPES) | {"token", "extension", "citation"}


def git(root, *args):
    return subprocess.check_output(["git", "-C", root, *args], text=True)


def in_scope(path):
    return path not in SELF_PATHS and not path.startswith(EXCLUDED_PREFIX)


def load_tokens(root):
    """Return {sha256: label}; the file holds hashes and labels only."""
    out = {}
    path = os.path.join(root, TOKENS_PATH)
    try:
        fh = open(path, encoding="utf-8")
    except OSError as exc:
        print("error: cannot read %s (%s); the name check would pass silently without it"
              % (TOKENS_PATH, exc.strerror or exc), file=sys.stderr)
        sys.exit(1)
    with fh:
        for raw in fh:
            raw = raw.rstrip("\n")
            if not raw.strip() or raw.startswith("#"):
                continue
            h, sep, label = raw.partition("\t")
            if not sep or not re.fullmatch(r"[0-9a-f]{64}", h):
                raise SystemExit("bad token record: %r" % raw[:80])
            out[h] = label
    return out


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
            f, sep, cls = raw.partition("\t")
            if not sep or cls not in CLASSES:
                raise SystemExit("bad allowlist record: %r" % raw)
            entries.append((f, cls))
    return entries


def citation_target(tail):
    """Return the cited path for a docs/evidence/ tail, or None if not a citation."""
    t = tail.split("#", 1)[0]
    t = re.sub(r":\d+(?:-\d+)?$", "", t)
    t = t.rstrip(".:!'\"")
    if t.endswith("/"):
        return t
    if t.endswith(EVIDENCE_EXTS):
        return t
    return None


def scan_file(f, text_lines, tokens, tracked, dirs):
    found = []  # (line, class, detail)
    cite = f not in CITATION_EXEMPT
    for n, line in enumerate(text_lines, 1):
        for cls, rx in SHAPES.items():
            if rx.search(line):
                found.append((n, cls, ""))
        for tok in set(TOKEN_RE.findall(line.lower())):
            label = tokens.get(hashlib.sha256(tok.encode()).hexdigest())
            if label is not None:
                found.append((n, "token", label))
        if cite and EVIDENCE in line:
            for m in CITE_RE.finditer(line):
                if m.group(2):
                    continue
                tgt = citation_target(m.group(1))
                if tgt is None:
                    continue
                if tgt.endswith("/"):
                    ok = (EVIDENCE + tgt) in dirs
                else:
                    ok = (EVIDENCE + tgt) in tracked
                if not ok:
                    found.append((n, "citation", EVIDENCE + tgt))
    return found


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default=None)
    ap.add_argument("--count", action="store_true")
    args = ap.parse_args()
    root = args.root or git(".", "rev-parse", "--show-toplevel").strip()
    tokens = load_tokens(root)
    allow = load_allowlist(root)
    used = [0] * len(allow)
    all_files = git(root, "ls-files").splitlines()
    tracked = set(all_files)
    dirs = set()
    for p in all_files:
        parts = p.split("/")
        for i in range(1, len(parts)):
            dirs.add("/".join(parts[:i]) + "/")
    findings = []  # (file, line, class, detail)
    for f in all_files:
        if not in_scope(f):
            continue
        if f.startswith(EVIDENCE) and not f.endswith(EVIDENCE_EXTS):
            findings.append((f, 0, "extension", "only .md and .py are allowed here"))
        try:
            with open(os.path.join(root, f), encoding="utf-8") as fh:
                lines = fh.read().splitlines()
        except (OSError, UnicodeDecodeError):
            continue
        for n, cls, detail in scan_file(f, lines, tokens, tracked, dirs):
            findings.append((f, n, cls, detail))
    kept, allowed = [], 0
    for f, n, cls, detail in findings:
        hit = [i for i, (af, ac) in enumerate(allow) if af == f and ac == cls]
        if hit:
            for i in hit:
                used[i] += 1
            allowed += 1
        else:
            kept.append((f, n, cls, detail))
    errors = []
    if len(allow) > MAX_ALLOWLIST:
        errors.append("allowlist has %d entries, maximum is %d" % (len(allow), MAX_ALLOWLIST))
    for i, (af, ac) in enumerate(allow):
        if not used[i]:
            errors.append("stale allowlist entry (matches nothing): %s\t%s" % (af, ac))
    if args.count:
        print(len(kept))
    else:
        for f, n, cls, detail in kept:
            print("%s:%d: %s%s" % (f, n, cls, (" " + detail) if detail else ""))
        for e in errors:
            print("error: " + e)
        print("findings: %d; allowlist entries: %d (max %d, %d findings); token hashes: %d"
              % (len(kept), len(allow), MAX_ALLOWLIST, allowed, len(tokens)))
        if kept:
            print("Tracked files must not carry identifiers; use the labels in the token file.")
    return 1 if (kept or errors) else 0


if __name__ == "__main__":
    sys.exit(main())
