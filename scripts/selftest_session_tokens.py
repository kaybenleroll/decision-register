#!/usr/bin/env python3
"""Self-test of scripts/session_tokens.py on a synthetic fixture (dedupe, cache exclusion, subagents, id lookup).

Usage: python3 -I scripts/selftest_session_tokens.py      (non-zero exit on any failure)
"""
import importlib.util, json, os, shutil, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("session_tokens", os.path.join(HERE, "session_tokens.py"))
st = importlib.util.module_from_spec(spec)
spec.loader.exec_module(st)


def line(mid, rid, i, o, cc, cr, kind="assistant"):
    return json.dumps(dict(type=kind, requestId=rid, message=dict(id=mid, usage=dict(
        input_tokens=i, output_tokens=o, cache_creation_input_tokens=cc, cache_read_input_tokens=cr))))


def write(path, lines):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as fh:
        fh.write("\n".join(lines) + "\n")


def main():
    tmp = tempfile.mkdtemp()
    fails = []
    try:
        proj = os.path.join(tmp, "proj")
        key = os.path.join(proj, "key")
        sid = "11111111-aaaa"
        write(os.path.join(key, sid + ".jsonl"), [
            line("m1", "r1", 2, 10, 500, 1000),      # streamed twice: partial then final usage
            line("m1", "r1", 2, 40, 500, 1000),
            line("m2", "r2", 3, 5, 7, 9),
            json.dumps(dict(type="user", message=dict(id="u", usage=dict(input_tokens=999)))),
            "not json",
        ])
        write(os.path.join(key, sid, "subagents", "agent-x.jsonl"), [line("m3", "r3", 100, 200, 11, 13)])
        rep = st.report(sid, proj)
        t = rep["total"]
        checks = [
            ("input", t["input_tokens"], 2 + 3 + 100),
            ("output (final usage for m1)", t["output_tokens"], 40 + 5 + 200),
            ("cache creation", t["cache_creation_input_tokens"], 500 + 7 + 11),
            ("cache read", t["cache_read_input_tokens"], 1000 + 9 + 13),
            ("headline excludes cache", t["headline_total"], 105 + 245),
            ("messages deduped", t["messages"], 3),
            ("two files", len(rep["files"]), 2),
        ]
        by_path = st.report(os.path.join(key, sid + ".jsonl"), proj)
        checks.append(("path input equals id input", by_path["total"], t))
        for name, got, want in checks:
            if got != want:
                fails.append("%s: got %r, want %r" % (name, got, want))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    for f in fails:
        print("not ok - " + f)
    print("# %s" % ("FAILED" if fails else "all passed"))
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
