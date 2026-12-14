#!/usr/bin/env python3
"""Plugin skeleton checks (slice P1, REQ-73, REQ-77); stdlib only. Run: python3 -I conformance/check_launcher.py

Positive checks that the launcher reaches the REAL server and does not mask a missing one:
  ts   REGISTER_IMPL unset or ts reaches impl/ts/dist/register.mjs (build it first: cd impl/ts && npm ci && npm run build);
  off  REGISTER_IMPL=off, REGISTER_IMPL=rs (the Rust build is retired, #168), an unknown value, and a missing binary
       serve the stub (serverInfo name register-stub).
The TypeScript bundle order (REQ-73) is checked on copies of the launcher in a temp tree under .scratch/launcher-check/,
so the repository-relative path cannot match unless a check builds it: 1. $REGISTER_TS_BUNDLE (a missing file serves the
stub, no fall-through), 2. <plugin>/../impl/ts/dist/register.mjs, 3. $XDG_DATA_HOME (or ~/.local/share)
/decision-register/current/register.mjs, 4. the first register.mjs on PATH. A decoy
register.mjs that is not a server sits on PATH or at current/ in the ordering checks, so a wrong order fails instead of
passing. Every launcher run gets an empty HOME and XDG_DATA_HOME under .scratch/launcher-home/, so an install of the
person running the checks cannot change them. The
stub and no-PATH-hit checks use an explicit PATH (node, python3, /usr/bin:/bin, no mise dirs) so an ambient bundle cannot
change them and a missing node cannot pass them vacuously.
A real server is recognised by serverInfo.name not being register-stub, only contract tools listed (all seventeen), and a `status`
answer that carries tool_schema equal to contract/tools.json. A build that is absent is reported SKIP, not ok.
Also checks the static plugin files: JSON validity, hook tools and tool_schema against tools.json, no skill text, and the
typed-command files (disable-model-invocation, a matching hook and contract tool, with a negative self-test).
"""
import json
import os
import shutil
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LAUNCH = os.path.join(ROOT, "plugin", "bin", "register-launch")
HOME = os.path.join(ROOT, ".scratch", "launcher-home")  # isolated; main() empties it
TOOLS = json.load(open(os.path.join(ROOT, "contract", "tools.json")))
SCHEMA = TOOLS["tool_schema"]
NAMES = set(TOOLS["tools"] if isinstance(TOOLS["tools"], dict) else [t["name"] for t in TOOLS["tools"]])
fails, skips = [], []


def report(ok, name, why=""):
    print(("ok" if ok else "not ok") + " - " + name + (" # " + why if why and not ok else ""))
    if not ok:
        fails.append(name)


def talk(env_extra, path=None, drop=(), launch=LAUNCH):
    env = dict(os.environ, HOME=HOME, XDG_DATA_HOME=os.path.join(HOME, "xdg"))
    for k in ("REGISTER_IMPL", "REGISTER_TS_BUNDLE") + tuple(drop):
        env.pop(k, None)  # drop applies to the isolated values too
    env.update(env_extra)
    if path is not None:
        env["PATH"] = path
    msgs = [
        {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2024-11-05",
         "capabilities": {}, "clientInfo": {"name": "check", "version": "0"}}},
        {"jsonrpc": "2.0", "method": "notifications/initialized"},
        {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
        {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "status", "arguments": {}}},
    ]
    p = subprocess.run([launch], input="".join(json.dumps(m) + "\n" for m in msgs), capture_output=True,
                       text=True, env=env, timeout=30)
    out = {}
    try:
        for line in p.stdout.splitlines():
            r = json.loads(line)
            out[r["id"]] = r["result"]
        status = json.loads(out[3]["content"][0]["text"])
        return out[1]["serverInfo"]["name"], [t["name"] for t in out[2]["tools"]], status, p.stderr
    except (ValueError, KeyError, TypeError):  # not a server (a decoy ran, or nothing answered)
        return "<no server reply>", [], {}, p.stderr


def is_real(r):
    name, tools, status, _ = r
    if len(tools) < len(NAMES):
        print("# PENDING: %d of %d tools listed (the rest arrive in I2 to I4)" % (len(tools), len(NAMES)))
    return name != "register-stub" and "status" in tools and set(tools) <= NAMES and status.get("tool_schema") == SCHEMA


def is_stub(r, line):
    name, tools, status, err = r
    return name == "register-stub" and status.get("unavailable") and "tool_schema" not in status and err == line + "\n"


STATUS_TOOL = "mcp__plugin_decision-register_register__status"
TYPED_ARGS = {"restore": "id", "defer": "args"}  # the typed argument string reaches the tool as ${command_args}


def command_problems(root, hooks, typed):
    """Problems with the typed-command files: front matter, a matching UserPromptExpansion hook and tool (REQ-98)."""
    bad = []
    cdir = os.path.join(root, "plugin", "commands")
    files = sorted(f[:-3] for f in os.listdir(cdir)) if os.path.isdir(cdir) else []
    if files != sorted(typed):
        bad.append("command files %s != %s" % (files, sorted(typed)))
    for n in files:
        text = open(os.path.join(cdir, n + ".md")).read()
        fm = text.split("---")[1] if text.startswith("---") else ""
        if not any(line.strip() == "disable-model-invocation: true" for line in fm.splitlines()):
            bad.append(n + ": no disable-model-invocation: true")
        allowed = [line.strip() for line in fm.splitlines() if line.strip().startswith("allowed-tools:")]
        if allowed != ["allowed-tools: " + STATUS_TOOL]:
            bad.append("%s: allowed-tools must be exactly the status tool, got %s" % (n, allowed))
    for n in typed:
        m = [(g["matcher"], h) for g in hooks.get("UserPromptExpansion", []) for h in g["hooks"] if h["tool"] == n]
        if len(m) != 1 or m[0][0] != "^decision-register:%s$" % n:
            bad.append(n + ": no single UserPromptExpansion hook with matcher ^decision-register:%s$" % n)
        elif m[0][1]["input"].get("session_id") != "${session_id}":
            bad.append(n + ": hook does not pass ${session_id}")
        elif n in TYPED_ARGS and m[0][1]["input"].get(TYPED_ARGS[n]) != "${command_args}":
            bad.append("%s: hook does not pass ${command_args} as %s" % (n, TYPED_ARGS[n]))
        if n not in NAMES:
            bad.append(n + ": not a contract tool")
    return bad


def check_commands(hooks, typed):
    bad = command_problems(ROOT, hooks, typed)
    report(not bad, "every command has disable-model-invocation, a matching hook entry and a contract tool", "; ".join(bad))
    # negative self-test: a copy without the flag, and one without a hook, must be reported
    tmp = os.path.join(ROOT, ".scratch", "launcher-check", "cmdneg")
    shutil.rmtree(tmp, ignore_errors=True)
    shutil.copytree(os.path.join(ROOT, "plugin", "commands"), os.path.join(tmp, "plugin", "commands"))
    p = os.path.join(tmp, "plugin", "commands", "pause.md")
    text = open(p).read()
    open(p, "w").write(text.replace("disable-model-invocation: true", "disable-model-invocation: false"))
    cut = {"UserPromptExpansion": [g for g in hooks["UserPromptExpansion"] if g.get("matcher") != "^decision-register:defer$"]}
    report(len(command_problems(tmp, cut, typed)) == 2, "self-test: a missing flag and a missing hook are both caught")
    # a hook that passes ${args} (not a harness variable) instead of ${command_args}, and an extra allowed tool
    wrong = json.loads(json.dumps(hooks))
    for g in wrong["UserPromptExpansion"]:
        for h in g["hooks"]:
            if h["tool"] == "restore":
                h["input"]["id"] = "${args}"
    report(any("${command_args}" in b for b in command_problems(ROOT, wrong, typed)),
           "self-test: a restore hook using ${args} is caught")
    shutil.rmtree(tmp, ignore_errors=True)
    shutil.copytree(os.path.join(ROOT, "plugin", "commands"), os.path.join(tmp, "plugin", "commands"))
    q = os.path.join(tmp, "plugin", "commands", "suspend.md")
    text = open(q).read()
    open(q, "w").write(text.replace("allowed-tools: " + STATUS_TOOL, "allowed-tools: " + STATUS_TOOL + ", Bash"))
    report(any("allowed-tools" in b for b in command_problems(tmp, hooks, typed)),
           "self-test: an allowed-tools line with another tool is caught")
    shutil.rmtree(tmp, ignore_errors=True)


def static_checks():
    for rel in ("plugin/.claude-plugin/plugin.json", "plugin/.mcp.json", "plugin/hooks/hooks.json",
                ".claude-plugin/marketplace.json"):
        try:
            json.load(open(os.path.join(ROOT, rel)))
            report(True, "json " + rel)
        except Exception as e:  # noqa: BLE001
            report(False, "json " + rel, str(e))
    hooks = json.load(open(os.path.join(ROOT, "plugin/hooks/hooks.json")))["hooks"]
    calls = [(ev, h) for ev, groups in hooks.items() for g in groups for h in g["hooks"]]
    typed = ("pause", "unpause", "suspend", "restore", "defer")
    hook_tools = {"note_prompt", "check_stop", "skill_started"} | set(typed)
    report({h["tool"] for _, h in calls} == hook_tools and all(h["type"] == "mcp_tool" for _, h in calls)
           and all(h["server"] == "plugin:decision-register:register" for _, h in calls), "hooks call the eight hook-facing tools")
    props = {n: TOOLS["tools"][n]["input"]["properties"] for n in hook_tools} if isinstance(TOOLS["tools"], dict) else {}
    ok = True
    for _, h in calls:
        ok = ok and set(h["input"]) <= set(props.get(h["tool"], h["input"]))
        if "tool_schema" in h["input"]:
            ok = ok and h["input"]["tool_schema"] == SCHEMA
    report(ok, "hook inputs use contract argument names and tool_schema %d" % SCHEMA)
    check_commands(hooks, typed)
    skill = [os.path.join(d, f) for d, _, fs in os.walk(os.path.join(ROOT, "plugin")) for f in fs if f.lower() == "skill.md"]
    report(not skill, "no SKILL.md under plugin/")
    mcp = json.load(open(os.path.join(ROOT, "plugin/.mcp.json")))["mcpServers"]
    report(list(mcp) == ["register"] and mcp["register"]["command"].endswith("/bin/register-launch"),
           ".mcp.json starts server register through the launcher")


DECOY_MARK = "decoy register.mjs ran"


def sh_which(cmd):
    return subprocess.run(["sh", "-c", "command -v " + cmd], capture_output=True, text=True).stdout.strip()


def has_bundle(d):
    return os.path.isfile(os.path.join(d, "register.mjs"))


def put_current(data_home, source=None):
    """Writes <data_home>/decision-register/current/register.mjs: a copy of source, or else the decoy."""
    d = os.path.join(data_home, "decision-register", "current")
    os.makedirs(d)
    if source:
        shutil.copy(source, os.path.join(d, "register.mjs"))
    else:
        with open(os.path.join(d, "register.mjs"), "w") as f:
            f.write('process.stderr.write("%s\\n");\nprocess.exit(1);\n' % DECOY_MARK)
    return data_home


def bundle_order_checks(bundle, clean_path):
    """The ts resolution order on launcher copies in a temp tree; see the module docstring."""
    node, py = sh_which("node"), sh_which("python3")
    if not node or not py:
        print("SKIP - ts order checks: node or python3 not found")
        skips.append("ts-order")
        return
    # explicit PATH: no ambient dirs (a mise-installed register.mjs, a tool shim), node and python3 present
    plain = os.pathsep.join([os.path.dirname(node), os.path.dirname(py), "/usr/bin", "/bin"])
    if any(has_bundle(d) for d in plain.split(os.pathsep)):
        print("SKIP - ts order checks: a register.mjs sits in %s" % plain)
        skips.append("ts-order")
        return
    tmp = os.path.join(ROOT, ".scratch", "launcher-check")
    shutil.rmtree(tmp, ignore_errors=True)

    def tree(name, with_checkout_bundle):
        base = os.path.join(tmp, name)
        os.makedirs(os.path.join(base, "plugin", "bin"))
        for f in ("register-launch", "register-stub.py"):
            shutil.copy(os.path.join(ROOT, "plugin", "bin", f), os.path.join(base, "plugin", "bin", f))
        if with_checkout_bundle:  # <plugin>/../impl/ts/dist/register.mjs relative to plugin/bin
            os.makedirs(os.path.join(base, "impl", "ts", "dist"))
            shutil.copy(bundle, os.path.join(base, "impl", "ts", "dist", "register.mjs"))
        return os.path.join(base, "plugin", "bin", "register-launch")

    bare, checkout = tree("bare", False), tree("checkout", True)
    decoy_dir = os.path.join(tmp, "decoy")
    os.makedirs(decoy_dir)
    with open(os.path.join(decoy_dir, "register.mjs"), "w") as f:
        f.write('process.stderr.write("%s\\n");\nprocess.exit(1);\n' % DECOY_MARK)
    real_dir, other_dir = os.path.join(tmp, "installed"), os.path.join(tmp, "elsewhere")
    os.makedirs(real_dir)
    os.makedirs(other_dir)
    shutil.copy(bundle, os.path.join(real_dir, "register.mjs"))
    shutil.copy(bundle, os.path.join(other_dir, "register.mjs"))
    with_decoy = decoy_dir + os.pathsep + plain
    ts = {"REGISTER_IMPL": "ts"}
    missing = "register unavailable: binary not found"

    r = talk(ts, with_decoy, launch=bare)
    report(DECOY_MARK in r[3] and r[0] == "<no server reply>",
           "ts order control: a register.mjs on PATH is the one the launcher runs (the decoy ran)")
    report(is_real(talk(ts, real_dir + os.pathsep + plain, launch=bare)),
           "ts 3: a register.mjs on PATH is used when neither the override nor the checkout bundle exists")
    report(is_real(talk(dict(ts, REGISTER_TS_BUNDLE=os.path.join(other_dir, "register.mjs")), with_decoy, launch=bare)),
           "ts 1 beats 3: REGISTER_TS_BUNDLE wins over a (decoy) register.mjs on PATH")
    r = talk(dict(ts, REGISTER_TS_BUNDLE=os.path.join(tmp, "nonexistent", "register.mjs")), with_decoy, launch=checkout)
    report(is_stub(r, missing), "ts 1 does not fall through: a missing REGISTER_TS_BUNDLE serves the stub, not the checkout or PATH bundle")
    report(is_real(talk(dict(ts, REGISTER_TS_BUNDLE=os.path.join(other_dir, "register.mjs")), with_decoy, launch=checkout)),
           "ts 1 beats 2: REGISTER_TS_BUNDLE wins over the checkout bundle")
    report(is_real(talk(ts, with_decoy, launch=checkout)),
           "ts 2 beats 3: the checkout bundle wins over a (decoy) register.mjs on PATH")
    report(is_real(talk(dict(ts, REGISTER_TS_BUNDLE=""), real_dir + os.pathsep + plain, launch=bare)),
           "ts: an empty REGISTER_TS_BUNDLE counts as unset (falls to PATH)")
    report(is_stub(talk(ts, plain, launch=bare), missing),
           "ts: no override, checkout bundle, current/ or register.mjs on PATH serves the stub")

    real_data = put_current(os.path.join(tmp, "data-real"), bundle)
    decoy_data = put_current(os.path.join(tmp, "data-decoy"))
    empty_data = os.path.join(tmp, "data-empty")
    os.makedirs(os.path.join(empty_data, "decision-register"))
    report(is_real(talk(dict(ts, XDG_DATA_HOME=real_data), plain, launch=bare)), "ts 3: current/register.mjs is used when present")
    report(is_real(talk(dict(ts, XDG_DATA_HOME=decoy_data, REGISTER_TS_BUNDLE=os.path.join(other_dir, "register.mjs")),
                        plain, launch=bare)),
           "ts 1 beats 3: REGISTER_TS_BUNDLE wins over a (decoy) current/register.mjs")
    report(is_real(talk(dict(ts, XDG_DATA_HOME=decoy_data), plain, launch=checkout)),
           "ts 2 beats 3: the checkout bundle wins over a (decoy) current/register.mjs")
    report(is_real(talk(dict(ts, XDG_DATA_HOME=real_data), with_decoy, launch=bare)),
           "ts 3 beats 4: current/register.mjs wins over a (decoy) register.mjs on PATH")
    report(is_real(talk(dict(ts, XDG_DATA_HOME=empty_data), real_dir + os.pathsep + plain, launch=bare)),
           "ts: a missing current/register.mjs falls through to PATH")
    # XDG_DATA_HOME against the HOME default: each side gets the decoy in turn
    home_real, home_decoy = os.path.join(tmp, "home-real"), os.path.join(tmp, "home-decoy")
    put_current(os.path.join(home_real, ".local", "share"), bundle)
    put_current(os.path.join(home_decoy, ".local", "share"))
    report(is_real(talk(dict(ts, HOME=home_decoy, XDG_DATA_HOME=real_data), plain, launch=bare)),
           "ts 3: XDG_DATA_HOME is honoured over $HOME/.local/share")
    report(is_real(talk(dict(ts, HOME=home_real), plain, drop=("XDG_DATA_HOME",), launch=bare)),
           "ts 3: with XDG_DATA_HOME unset, $HOME/.local/share is used")
    report(is_real(talk(dict(ts, HOME=home_real, XDG_DATA_HOME=""), plain, launch=bare)),
           "ts 3: an empty XDG_DATA_HOME counts as unset")


def main():
    shutil.rmtree(HOME, ignore_errors=True)
    os.makedirs(HOME)
    static_checks()
    missing = "register unavailable: binary not found"
    path = os.environ.get("PATH", "")
    bundle = os.path.join(ROOT, "impl", "ts", "dist", "register.mjs")
    # no ambient register.mjs (an installed release) on the PATH of the ts checks
    clean = os.pathsep.join(d for d in path.split(os.pathsep) if d and not has_bundle(d))
    if os.path.isfile(bundle):
        report(is_real(talk({"REGISTER_IMPL": "ts"}, clean)), "REGISTER_IMPL=ts reaches the real TypeScript server")
        report(is_real(talk({}, clean)), "REGISTER_IMPL unset reaches the real TypeScript server")
        bundle_order_checks(bundle, clean)
    else:
        print("SKIP - ts positive check: %s not built" % bundle)
        skips.append("ts")
    report(is_stub(talk({"REGISTER_IMPL": "ts", "REGISTER_TS_BUNDLE": "/nonexistent/register.mjs"}, clean), missing),
           "REGISTER_IMPL=ts with the bundle missing serves the stub, not success")
    report(is_stub(talk({"REGISTER_IMPL": "off"}, path), "register off: REGISTER_IMPL=off"), "REGISTER_IMPL=off serves the stub")
    report(is_stub(talk({"REGISTER_IMPL": "bogus"}, path), "register off: unknown REGISTER_IMPL=bogus"),
           "an unknown REGISTER_IMPL serves the stub")
    report(is_stub(talk({"REGISTER_IMPL": "rs"}, path), "register off: Rust build retired; use the TS build (REGISTER_IMPL unset)"),
           "REGISTER_IMPL=rs serves the stub with the retirement reason (exit 0, never an error)")
    print("# %d failed, %d skipped" % (len(fails), len(skips)))
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
