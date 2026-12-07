#!/usr/bin/env python3
"""Self-test for check_sensitive.py using throwaway git repositories.

Seeds are built at runtime from string fragments, so this file contains no
literal that trips the check.
"""
import hashlib
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
CHECK = os.path.join(HERE, "check_sensitive.py")
REPO = os.path.dirname(HERE)

NAME = "sk" + "ikk"          # a listed token
OTHER = "s3" + "rbase"        # a second listed token
LOGIN = "m" + "cooney"
UUID = "-".join(["1234abcd", "5678", "9abc", "def0", "123456789abc"])
SHORT = "9f8e" + "7d6c"       # a truncated id, listed as a token
AGENT = "a" + "0123456789abcdef"  # 17 characters
EMAIL = "someone" + "@" + "example" + ".org"
HOME = "/ho" + "me/" + "alice"
TOKENS = "".join("%s\t<label-%d>\n" % (hashlib.sha256(t.encode()).hexdigest(), i)
                 for i, t in enumerate([NAME, OTHER, LOGIN, SHORT]))


def run(root, *extra):
    p = subprocess.run([sys.executable, "-I", CHECK, "--root", root, *extra],
                       capture_output=True, text=True, cwd=root)
    return p.returncode, p.stdout + p.stderr


def make(files, tokens=TOKENS):
    d = tempfile.mkdtemp(prefix="sensitive-")
    subprocess.check_call(["git", "-C", d, "init", "-q"])
    files = dict(files)
    if tokens is not None:
        files.setdefault("scripts/sensitive_tokens.tsv", tokens)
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


positives = {
    "uuid": "session " + UUID + " here",
    "email": "write to " + EMAIL,
    "agent-id": "see agent-" + AGENT[1:] + "ff",
    "bare-agent-id": "id " + AGENT + " here",
    "home-path": "cd " + HOME + "/work",
    "token upper-case words": NAME.upper() + " Thor 16",
    "token hyphenated": "wsl-" + NAME,
    "token underscored": NAME + "_thor",
    "token second name": "host " + OTHER,
    "token login name": "user " + LOGIN,
    "token truncated id": "session " + SHORT + " ended",
}
for i, (name, line) in enumerate(positives.items()):
    d = make({"docs/a.md": "ok\n" + line + "\n"})
    rc, out = run(d)
    expect("positive %s exit" % name, rc == 1)
    expect("positive %s listing" % name, "docs/a.md:2:" in out)
    rc, out = run(d, "--count")
    expect("positive %s count" % name, out.strip() == "1")

d = make({"docs/a.md": "see " + NAME.upper() + " here\n"})
rc, out = run(d)
expect("finding prints the label, not the token", "<label-0>" in out and NAME not in out.lower())

d = make({"docs/evidence/data.json": "{}\n", "docs/evidence/ok.md": "x\n", "docs/evidence/gen.py": "x\n"})
rc, out = run(d)
expect("extension rule", rc == 1 and "docs/evidence/data.json:0: extension" in out
       and out.count("extension") == 1)

for i, line in enumerate([
    "see docs/evidence/gone.md for details",
    "see `docs/evidence/gone.py`.",
    "see docs/evidence/nodir/ here",
    "(docs/evidence/gone.md).",
    "see docs/evidence/gone.md:12, and more",
]):
    d = make({"docs/evidence/ok.md": "x\n", "docs/a.md": "ok\n" + line + "\n"})
    rc, out = run(d)
    expect("citation positive %d" % i, rc == 1 and "docs/a.md:2: citation" in out)

d = make({
    "docs/evidence/ok.md": "x\n",
    "docs/evidence/sub/gen.py": "x\n",
    "docs/a.md": "\n".join([
        "see docs/evidence/ok.md.",
        "see `docs/evidence/ok.md#anchor`",
        "see docs/evidence/sub/ and docs/evidence/sub/gen.py,",
        "glob docs/evidence/*.md and docs/evidence/live-run-*",
        "template docs/evidence/<id>.md and docs/evidence/<dir>/",
        "prose docs/evidence/spec and docs/evidence",
        "bare docs/evidence/",
    ]) + "\n",
    "docs/status.md": "removed docs/evidence/gone.md\n",
})
rc, out = run(d)
expect("citation negatives", rc == 0)

d = make({
    "impl/code.py": "p = '/home/u/x'; q = '/home/you/x'; r = '/home/user/x'; s = '/home/<name>/x'\n",
    "docs/ok.md": "thor 16 is generic; agent-1 and a0123 and " + AGENT + "0 and "
                  + "0" * 20 + " and 1234abcd-5678\n",
    "docs/hash.md": "f" * 64 + " and a" + "b" * 40 + "\n",
    "docs/evidence/ok.md": "x\n",
    "reference/armG/x.md": NAME + " " + EMAIL + " " + HOME + "\n",
    "scripts/check_sensitive.py": NAME + "\n",
    "scripts/selftest_sensitive.py": NAME + "\n",
})
rc, out = run(d)
expect("negatives exit", rc == 0)
rc, out = run(d, "--count")
expect("negatives count", out.strip() == "0")

allow = "# comment\ndocs/a.md\tbare-agent-id\n"
d = make({"docs/a.md": "id " + AGENT + "\nid " + AGENT + "\n", "scripts/sensitive_allow.txt": allow})
rc, out = run(d)
expect("allowlist suppresses by file and class", rc == 0 and "allowlist entries: 1" in out
       and "2 findings" in out)

d = make({"docs/a.md": "id " + AGENT + "\nhost " + NAME + "\n", "scripts/sensitive_allow.txt": allow})
rc, out = run(d)
expect("allowlist does not cover other classes", rc == 1 and "docs/a.md:2: token" in out)

d = make({"docs/a.md": "x\n", "scripts/sensitive_allow.txt": allow})
rc, out = run(d)
expect("stale allowlist entry fails", rc == 1 and "stale" in out)

rows = "".join("docs/f%d.md\tuuid\n" % i for i in range(7))
files = {"scripts/sensitive_allow.txt": rows}
for i in range(7):
    files["docs/f%d.md" % i] = UUID + "\n"
d = make(files)
rc, out = run(d)
expect("allowlist cap", rc == 1 and "maximum is 6" in out)

# A missing or unreadable token file is an error, not a silent pass.
d = make({"docs/a.md": "clean\n"}, tokens=None)
rc, out = run(d)
expect("missing token file fails", rc == 1 and "cannot read scripts/sensitive_tokens.tsv" in out)
rc, out = run(d, "--count")
expect("missing token file fails with --count", rc == 1 and "cannot read" in out)
d = make({"docs/a.md": "clean\n", "scripts/sensitive_tokens.tsv": TOKENS})
os.chmod(os.path.join(d, "scripts/sensitive_tokens.tsv"), 0)
if os.access(os.path.join(d, "scripts/sensitive_tokens.tsv"), os.R_OK):
    pass  # running as a user that ignores file modes (root): the case cannot be set up
else:
    rc, out = run(d)
    expect("unreadable token file fails", rc == 1 and "cannot read" in out)

# The real repository is never scanned when --root points elsewhere.
planted = os.path.join(REPO, "docs", "__selftest_planted__.md")
if not os.path.exists(planted):
    with open(planted, "w", encoding="utf-8") as fh:
        fh.write("planted " + UUID + "\n")
    try:
        d = make({"docs/a.md": "clean\n"})
        rc, out = run(d)
        expect("real repo not scanned", rc == 0 and "__selftest_planted__" not in out)
    finally:
        os.remove(planted)

if failures:
    print("%d failure(s)" % len(failures))
    sys.exit(1)
print("selftest_sensitive: ok")
