#!/usr/bin/env python3
"""Write the scenarios S-V20a to S-V20c: journals saved by the released v0.2.0 server still load (issue #202).

Run: python3 -I conformance/tools/make_v020_fixtures.py [--bundle PATH] [--out DIR]

Downloads the v0.2.0 register.mjs (or takes --bundle), checks it against the pinned sha256, drives it over stdio to
write one journal per case, and writes each journal as the `seed` lines of a scenario, with assertions taken from what
v0.2.0 itself reported for it. Run by hand only: CI runs the committed scenarios and never regenerates them.
Standard library only; needs node (26 or newer) and, without --bundle, the network.

The output is reproducible byte for byte: the two values that differ between runs, the interview id and the event
timestamps, are replaced by fixed ones. Everything else in a journal line is as v0.2.0 wrote it.

No session-change suspension is used, because those journals expire 30 days after the suspend event.
"""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
URL = "https://github.com/kaybenleroll/decision-register/releases/download/v0.2.0/register.mjs"
SHA256 = "a722dccb5df5a0f9740515a4c35c8f0776146fdb67664527698f885496001bd9"
OLD, NEW = "sess-v020-old", "sess-v020-new"
FIELDS = ("id", "kind", "text", "parent", "depends_on", "status", "answer", "source", "rationale", "parked_by", "park_reason")


def call(tool, args=None, **rest):
    return {"call": tool, "args": args or {}, **rest}


def answer(session, item):
    return [call("note_prompt", {"session_id": session, "prompt": "answer " + item}),
            call("resolve", {"id": item, "answer": "yes", "source": "user", "rationale": "fixture"})]


def begin():
    return [call("note_prompt", {"session_id": OLD, "prompt": "start"}),
            call("begin_interview", {"tool_schema": 6, "skill": "grill-me", "mode": "register"})]


def log(item):
    return call("log_item", {"id": item, "kind": "question", "text": "fixture question " + item})


def run_server(bundle, work, calls, then=None):
    """Start v0.2.0 on fresh directories, make the calls, take a status, make the call `then`, and stop it cleanly.

    Returns that status and the journal lines left behind."""
    data, project = os.path.join(work, "data"), os.path.join(work, "project")
    os.makedirs(data)
    os.makedirs(project)
    env = {"PATH": os.environ["PATH"], "HOME": work, "CLAUDE_PLUGIN_DATA": data, "CLAUDE_PROJECT_DIR": project}
    p = subprocess.Popen(["node", bundle], env=env, cwd=project, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    n = 0

    def rpc(method, params):
        nonlocal n
        n += 1
        p.stdin.write(json.dumps({"jsonrpc": "2.0", "id": n, "method": method, "params": params}) + "\n")
        p.stdin.flush()
        return json.loads(p.stdout.readline())["result"]

    def tool(name, args):
        res = rpc("tools/call", {"name": name, "arguments": args})
        text = res["content"][0]["text"]
        if res.get("isError"):
            raise SystemExit("%s failed: %s" % (name, text))
        return json.loads(text)

    rpc("initialize", {"protocolVersion": "2024-11-05", "capabilities": {},
                       "clientInfo": {"name": "make_v020_fixtures", "version": "0"}})
    for step in calls:
        tool(step["call"], step["args"])
    before = tool("status", {})
    if then:
        tool(then["call"], then["args"])
    p.stdin.close()
    if p.wait(timeout=30) != 0:
        raise SystemExit("the v0.2.0 server exited with status %d" % p.returncode)
    if before["server_version"] != "0.2.0":
        raise SystemExit("expected server 0.2.0, got %r" % before["server_version"])
    paths = [os.path.join(d, f) for d, _, files in os.walk(data) for f in files if f.endswith(".jsonl")]
    if len(paths) != 1:
        raise SystemExit("expected one journal, found %d" % len(paths))
    with open(paths[0], encoding="utf-8") as fh:
        return before, [json.loads(line) for line in fh if line.strip()]


def normalise(lines, iid):
    for line in lines:
        line["ts"] = "2026-12-09T09:00:%02d.000Z" % line["seq"]
        if "interview_id" in line:
            line["interview_id"] = iid
    return lines


def same_items(before):
    """Assertions that the tree shows what v0.2.0 showed, field by field (a later server may add fields)."""
    out = [{"path": "items", "eq": before["items"]}, {"path": "tree", "len": len(before["tree"])}]
    for i, item in enumerate(before["tree"]):
        out += [{"path": "tree.%d.%s" % (i, k), "eq": item[k]} for k in FIELDS]
    return out


def status(*assertions, **rest):
    return call("status", **{"assert": list(assertions)}, **rest)


def seeded(iid, lines):
    """Put the v0.2.0 journal in place and start the server on it, as after an upgrade."""
    return [{"op": "seed", "path": "$key/%s.jsonl" % iid, "lines": lines}, {"op": "restart"}]


def loaded(iid):
    return status({"path": "state", "eq": "active"}, {"path": "interview_id", "eq": iid})


def finish(at):
    """End the interview and check that the archived journal still starts with every v0.2.0 line."""
    return [call("end_interview"),
            status({"path": "state", "eq": "none"}),
            {"op": "journal", "action": "load", "where": "archive"},
            {"op": "journal", "action": "check_events", "ended": True},
            {"op": "journal", "action": "assert_events", "at": at}]


def original(lines):
    """`at` of assert_events: every v0.2.0 line, at its position."""
    return {str(i + 1): line for i, line in enumerate(lines)}


def scenarios(bundle, work):
    cases = []

    # a: suspended by the user, with a resolved, a deferred and an open item
    calls = begin() + [log("s1"), log("s2"), log("s3")] + answer(OLD, "s1")
    calls += [call("defer", {"session_id": OLD, "args": "s2"})]
    cases.append(("S-V20a", "a journal that v0.2.0 suspended at the user's request loads: listed as suspended, restored with "
                  "the same items, then resolved and ended", ["REQ-60", "REQ-95", "REQ-96"], "iv-20261209T090000Z-0200000a",
                  calls, call("suspend", {"session_id": OLD})))
    # b: unfinished (server exit), with a deferred item
    calls = begin() + [log("u1"), log("u2"), log("u3")] + answer(OLD, "u1")
    calls += [call("defer", {"session_id": OLD, "args": "u2"})]
    cases.append(("S-V20b", "a journal that v0.2.0 left unfinished, with a deferred item, loads: resumed with the same items, "
                  "then resolved, added to and ended", ["REQ-60", "REQ-22", "REQ-98"], "iv-20261209T090000Z-0200000b", calls, None))
    # c: unfinished while paused
    calls = begin() + [log("p1"), call("pause", {"session_id": OLD})]
    cases.append(("S-V20c", "a journal that v0.2.0 left unfinished while paused loads: resumed still paused, with no Stop "
                  "block until unpaused", ["REQ-60", "REQ-22", "REQ-97"], "iv-20261209T090000Z-0200000c", calls, None))

    out = []
    for sid, title, req, iid, calls, then in cases:
        before, lines = run_server(bundle, os.path.join(work, sid), calls, then)
        last = {"S-V20a": "suspend", "S-V20b": "park", "S-V20c": "pause"}[sid]
        if lines[-1]["kind"] != last:
            raise SystemExit("%s: the journal does not end with %s" % (sid, last))
        lines = normalise(lines, iid)
        steps = seeded(iid, lines) + [call("note_prompt", {"session_id": NEW, "prompt": "after the upgrade"})]
        check_stop = {"session_id": NEW, "last_assistant_message": "all done"}
        if sid == "S-V20a":
            steps += [status({"path": "state", "eq": "none"}, {"path": "suspended", "len": 1},
                             {"path": "suspended.0.interview_id", "eq": iid}, {"path": "suspended.0.suspended_by", "eq": "user"}),
                      call("restore", {"session_id": NEW, "id": iid}),
                      loaded(iid), status(*same_items(before), save={"iid": "interview_id"})]
            steps += answer(NEW, "s3")
        elif sid == "S-V20b":
            steps += [status({"path": "state", "eq": "none"}, {"path": "resumable", "len": 1},
                             {"path": "resumable.0.interview_id", "eq": iid}),
                      call("resume", {"id": iid}),
                      loaded(iid), status(*same_items(before), save={"iid": "interview_id"})]
            steps += answer(NEW, "u3") + [log("u4")] + answer(NEW, "u4")
        else:
            steps += [status({"path": "resumable", "len": 1}, {"path": "resumable.0.interview_id", "eq": iid}),
                      call("resume", {"id": iid}),
                      loaded(iid), status(*same_items(before), {"path": "paused", "eq": True}, save={"iid": "interview_id"}),
                      call("check_stop", check_stop, **{"assert": [{"decision_block": False}]}),
                      call("unpause", {"session_id": NEW}),
                      status({"path": "paused", "eq": False}),
                      call("check_stop", check_stop, **{"assert": [{"decision_block": True}]})]
            steps += answer(NEW, "p1")
        steps += finish(original(lines))
        out.append({"id": sid, "title": title, "req": req, "steps": steps})
    return out


def render(scenario):
    """One step per line, so that a regenerated file diffs by step."""
    one = lambda v: json.dumps(v, ensure_ascii=False)
    head = "".join(" %s: %s,\n" % (one(k), one(scenario[k])) for k in ("id", "title", "req"))
    return "{\n%s \"steps\": [\n%s\n ]\n}\n" % (head, ",\n".join("  " + one(s) for s in scenario["steps"]))


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--bundle", help="a local copy of the v0.2.0 register.mjs (the sha256 is still checked)")
    ap.add_argument("--out", default=os.path.join(ROOT, "conformance", "scenarios"))
    a = ap.parse_args()

    scratch = os.path.join(ROOT, ".scratch")
    os.makedirs(scratch, exist_ok=True)
    work = tempfile.mkdtemp(prefix="v020-fixtures-", dir=scratch)
    try:
        # the downloaded file is alone in its own new directory
        bundle = os.path.join(work, "bundle", "register.mjs")
        os.mkdir(os.path.dirname(bundle))
        if a.bundle:
            shutil.copyfile(a.bundle, bundle)
        else:
            urllib.request.urlretrieve(URL, bundle)
        with open(bundle, "rb") as fh:
            got = hashlib.sha256(fh.read()).hexdigest()
        if got != SHA256:
            raise SystemExit("register.mjs has sha256 %s, expected %s (v0.2.0)" % (got, SHA256))
        os.makedirs(a.out, exist_ok=True)
        for s in scenarios(bundle, work):
            path = os.path.join(a.out, s["id"] + ".json")
            with open(path, "w", encoding="utf-8") as fh:
                fh.write(render(s))
            print("wrote " + os.path.relpath(path, ROOT))
    finally:
        shutil.rmtree(work)
    return 0


if __name__ == "__main__":
    sys.exit(main())
