#!/usr/bin/env python3
"""Fail if an instruction that can delete the interview journals has no data-loss warning beside it (#202).

`claude plugin marketplace remove`, and `claude plugin uninstall` without `--keep-data`, delete the plugin data
directory. Scope (in --root, default the repository of this script): README.md, plugin/README.md,
docs/release-plan.md and the plugin commands (plugin/commands/*.md). Records (docs/status.md, docs/evidence/,
contract/CHANGES), scripts and tests are not instructions and are not checked.

Checked: every `uninstall` (and `plugin remove`), every `marketplace remove` and every "remove the ... marketplace",
also across a line break. An `uninstall` is exempt when `--keep-data` follows it on the same line with no "without" or
"not" between. Every other one needs a warning at most WINDOW lines above or below the line it starts on.

A warning is "delete", "deletes" or "deleting" followed in the same sentence, within 80 characters, by "data",
"journal(s)" or "interview(s)", and not preceded by "not" or "never". It is a text match: it does not judge the wording.

Exit 0 clean, 1 an instruction without a warning or a file in scope that is missing.
"""
import argparse
import glob
import os
import re
import sys

WINDOW = 5
FILES = ("README.md", "plugin/README.md", "docs/release-plan.md")
COMMANDS = "plugin/commands"

INSTRUCTION = re.compile(
    r"\b(?P<uninstall>uninstall(?:s|ed|ing)?|plugin\s+(?:remove|rm))\b"
    r"|\bmarketplace[\s`]+(?:remove|rm)\b"
    r"|\bremov(?:e|es|ed|ing)\s+(?:[\w`'\"@-]+\s+){0,4}?`?marketplace\b",
    re.IGNORECASE)
WARNING = re.compile(
    r"(?<!not )(?<!never )\bdelet(?:e|es|ing)\b(?:(?!\.\s).){0,80}?\b(?:data|journals?|interviews?)\b",
    re.IGNORECASE)


def keeps_data(rest_of_line):
    before, flag, _ = rest_of_line.partition("--keep-data")
    return bool(flag) and not re.search(r"\b(?:without|not)\b", before)


def check(text):
    """Return (number of instructions that need a warning, [(line number, line) without one])."""
    lines = text.split("\n")
    needing, bare = 0, []
    for match in INSTRUCTION.finditer(text):
        n = text.count("\n", 0, match.start())
        if match.group("uninstall"):
            end = text.find("\n", match.end())
            if keeps_data(text[match.end():None if end < 0 else end]):
                continue
        needing += 1
        window = " ".join(lines[max(0, n - WINDOW):n + WINDOW + 1])
        if not WARNING.search(window) and (n + 1, lines[n].strip()) not in bare:
            bare.append((n + 1, lines[n].strip()))
    return needing, bare


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default=os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    root = ap.parse_args().root
    commands = sorted(os.path.relpath(p, root) for p in glob.glob(os.path.join(glob.escape(root), COMMANDS, "*.md")))
    errors = [] if commands else ["no file in scope under %s/" % COMMANDS]
    total, found = 0, 0
    for name in [*FILES, *commands]:
        try:
            with open(os.path.join(root, name), encoding="utf-8") as fh:
                text = fh.read()
        except OSError as exc:
            errors.append("cannot read %s: %s" % (name, exc.strerror))
            continue
        needing, bare = check(text)
        total += needing
        found += len(bare)
        for n, line in bare:
            print("%s:%d: no data-loss warning within %d lines: %s" % (name, n, WINDOW, line[:120]))
    for e in errors:
        print("error: " + e)
    print("instructions checked: %d; without a warning: %d" % (total, found))
    return 1 if (found or errors) else 0


if __name__ == "__main__":
    sys.exit(main())
