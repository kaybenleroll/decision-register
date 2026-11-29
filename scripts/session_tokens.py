#!/usr/bin/env python3
"""Token usage of a Claude Code session, for the language-experiment usage report (REQ-72, OPEN 3).

Headline total = input_tokens + output_tokens, summed over the session transcript and its subagent transcripts.
Cache tokens (cache_creation_input_tokens, cache_read_input_tokens) are reported separately and excluded from it.
Assistant messages repeated across transcript lines (same message id, else requestId) are counted once, using the
last usage seen for that id. Stdlib only.

Usage: python3 -I scripts/session_tokens.py [--json] [--projects-dir DIR] <session-id | path-to-.jsonl | session dir>
A session id is looked up as <projects-dir>/*/<id>.jsonl (default projects dir: ~/.claude/projects); the subagent
transcripts are <id>/subagents/*.jsonl next to it (all *.jsonl below <id>/ are included).
"""
import argparse, glob, json, os, sys

FIELDS = ("input_tokens", "output_tokens", "cache_creation_input_tokens", "cache_read_input_tokens")


def resolve(arg, projects_dir):
    """Return (session_id, [transcript paths]); main transcript first, then the subagent ones, sorted."""
    if os.path.isdir(arg):
        sdir = arg.rstrip("/")
        main = sdir + ".jsonl"
    elif arg.endswith(".jsonl") or os.path.sep in arg:
        main = arg
        sdir = arg[:-len(".jsonl")] if arg.endswith(".jsonl") else arg
    else:
        hits = glob.glob(os.path.join(projects_dir, "*", arg + ".jsonl"))
        sdir = None
        if not hits:
            hits = [h[:-1] + ".jsonl" for h in glob.glob(os.path.join(projects_dir, "*", arg, ""))]
        if not hits:
            raise SystemExit("no transcript for session id %r under %s" % (arg, projects_dir))
        if len(hits) > 1:
            raise SystemExit("session id %r matches several transcripts: %s" % (arg, ", ".join(sorted(hits))))
        main = hits[0]
        sdir = main[:-len(".jsonl")]
    paths = [main] if os.path.isfile(main) else []
    paths += sorted(glob.glob(os.path.join(sdir, "**", "*.jsonl"), recursive=True))
    if not paths:
        raise SystemExit("no transcripts found for %r" % arg)
    return os.path.basename(sdir), paths


def file_usage(path):
    """Sum usage per unique assistant message in one transcript; the last usage for an id wins."""
    by_id = {}
    with open(path, encoding="utf-8") as fh:
        for n, line in enumerate(fh):
            line = line.strip()
            if not line:
                continue
            try:
                rec = json.loads(line)
            except ValueError:
                continue
            msg = rec.get("message") if isinstance(rec, dict) else None
            if not isinstance(msg, dict) or rec.get("type") != "assistant" or not isinstance(msg.get("usage"), dict):
                continue
            key = msg.get("id") or rec.get("requestId") or ("line-%d" % n)
            by_id[key] = msg["usage"]
    tot = dict.fromkeys(FIELDS, 0)
    for u in by_id.values():
        for f in FIELDS:
            v = u.get(f)
            tot[f] += v if isinstance(v, int) else 0
    tot["messages"] = len(by_id)
    return tot


def report(arg, projects_dir):
    sid, paths = resolve(arg, projects_dir)
    files = [dict(path=p, **file_usage(p)) for p in paths]
    total = {k: sum(f[k] for f in files) for k in FIELDS + ("messages",)}
    total["headline_total"] = total["input_tokens"] + total["output_tokens"]
    for f in files:
        f["headline_total"] = f["input_tokens"] + f["output_tokens"]
    return dict(session_id=sid, headline="input_tokens + output_tokens; cache tokens excluded", files=files, total=total)


def text(rep):
    cols = ("input_tokens", "output_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "messages", "headline_total")
    out = ["session: %s" % rep["session_id"], "headline: %s" % rep["headline"], ""]
    for f in rep["files"] + [dict(rep["total"], path="TOTAL")]:
        out.append(f["path"])
        out.append("  " + "  ".join("%s=%d" % (c, f[c]) for c in cols))
    return "\n".join(out)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("session", help="session id, transcript .jsonl path, or session directory")
    ap.add_argument("--json", action="store_true", help="emit JSON instead of text")
    ap.add_argument("--projects-dir", default=os.path.expanduser("~/.claude/projects"))
    a = ap.parse_args(argv)
    rep = report(a.session, a.projects_dir)
    print(json.dumps(rep, indent=2) if a.json else text(rep))
    return 0


if __name__ == "__main__":
    sys.exit(main())
