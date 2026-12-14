#!/usr/bin/env python3
"""Offline test of scripts/upgrade.sh (#202); Python standard library and node only; no network, no Claude Code.

Run: python3 -I scripts/selftest_upgrade.py [--script PATH] [--only SUBSTRING]

`claude` is a fake (this file, run as `--fake-claude`) that keeps a JSON state and copies the measured rules of the
real CLI (docs/evidence/upgrade-data-routes.md): a plain uninstall of the last scope deletes the plugin data
directory; `marketplace remove` while any install remains deletes it; `uninstall` defaults to user scope and exits 1
for an install of another scope, from another directory, or when nothing is installed; `marketplace add` is refused
over a different configured ref and fails when the user settings declare something else; `install` fails on the same
mismatch. Enabled state follows Claude Code 2.1.346: `enabledPlugins` in the user settings, in `.claude/settings.json`
of the directory, and in `.claude/settings.local.json` at its git root (local over project over user); `plugin list`
shows that one effective value for every install; `install` writes true and `uninstall` drops the entry; `disable`
writes false at its scope, and fails if the plugin is already off in that directory. `curl` and `chezmoi` are fakes too, and the server bundles are small stand-ins that answer `status`.
Every case runs with its own HOME under .scratch/upgrade-selftest/ and PATH = the fakes, /usr/bin and /bin.

Every run is checked for the data-safety rules: the journals are byte for byte and mtime for mtime unchanged, the
fake never deleted the data directory, every `uninstall` carried --keep-data, `marketplace remove` ran only with no
install left, and no probe was pointed at the real data directory.
"""
import hashlib
import json
import os
import pty
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
TMP = os.path.join(ROOT, ".scratch", "upgrade-selftest")
REPO = "kaybenleroll/decision-register"
MARKET = "decision-register"
PLUGIN = "decision-register@decision-register"
DATA_NAME = "decision-register-decision-register"
MUTATING = ("uninstall", "marketplace remove", "marketplace add", "install", "disable")


def read_json(path, default=None):
    if not os.path.exists(path):
        return default
    with open(path) as f:
        return json.load(f)


def write(path, text, mode=None):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        f.write(text)
    if mode is not None:
        os.chmod(path, mode)


def write_json(path, value):
    write(path, json.dumps(value, indent=1) + "\n")


def sha(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def local_root(directory):
    """Where the CLI keeps the local settings of a directory: the git root, if there is one."""
    probe = directory
    while probe != ROOT and probe != os.path.dirname(probe):
        if os.path.isdir(os.path.join(probe, ".git")):
            return probe
        probe = os.path.dirname(probe)
    return directory


def scope_file(cc, scope, directory):
    if scope == "user":
        return os.path.join(cc, "settings.json")
    if scope == "project":
        return os.path.join(directory, ".claude", "settings.json")
    return os.path.join(local_root(directory), ".claude", "settings.local.json")


def get_enabled(path):
    return read_json(path, {}).get("enabledPlugins", {}).get(PLUGIN)


def set_enabled(path, value):
    """value None drops the entry."""
    settings = read_json(path, {})
    known = settings.setdefault("enabledPlugins", {})
    if value is None:
        known.pop(PLUGIN, None)
    else:
        known[PLUGIN] = value
    write_json(path, settings)


def effective(cc, directory):
    for scope in ("local", "project", "user"):
        value = get_enabled(scope_file(cc, scope, directory))
        if value is not None:
            return value
    return True


# --- the fake claude ---------------------------------------------------------------------------------------------

def fake_claude(argv):
    cc = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(os.environ["HOME"], ".claude")
    settings_path = os.path.join(cc, "settings.json")
    data = os.path.join(cc, "plugins", "data", DATA_NAME)
    state = read_json(os.environ["FAKE_STATE"])
    cwd = os.getcwd()
    assert argv[0] == "plugin", argv
    verb = " ".join(argv[1:3]) if argv[1] == "marketplace" else argv[1]
    state["counts"][verb] = count = state["counts"].get(verb, 0) + 1
    how = None
    for rule in state["inject"]:
        if rule["verb"] == verb and rule["nth"] == count:
            how = rule["how"]
    entry = {"verb": verb, "argv": argv, "cwd": cwd, "installs_before": len(state["installs"]), "deleted": False}

    def finish(code, message=""):
        write_json(os.environ["FAKE_STATE"], state)
        with open(os.environ["FAKE_LOG"], "a") as f:
            f.write(json.dumps(entry) + "\n")
        if message:
            print(message, file=sys.stderr)
        sys.exit(code)

    def delete_data():
        if os.path.isdir(data):
            shutil.rmtree(data)
            entry["deleted"] = True

    def declared():
        return read_json(settings_path, {}).get("extraKnownMarketplaces", {}).get(MARKET, {}).get("source")

    def declare(source):
        settings = read_json(settings_path, {})
        known = settings.setdefault("extraKnownMarketplaces", {})
        if source is None:
            known.pop(MARKET, None)
        else:
            known[MARKET] = {"source": source}
        write_json(settings_path, settings)

    def scope_of():
        return argv[argv.index("--scope") + 1] if "--scope" in argv else "user"

    def version():
        ref = (state["marketplace"] or {}).get("ref", "")
        return ref[1:] if ref.startswith("v") else "0.3.0"

    if how == "fail":
        finish(1, "fake: injected failure")
    if how == "swallow":
        finish(0)
    if how == "garbage":
        print("Something went wrong")
        finish(0)

    if verb == "marketplace list":
        m = state["marketplace"]
        print(json.dumps([] if m is None else [dict({"name": MARKET, "installLocation": cc + "/plugins/x"}, **m)]))
        finish(0)
    if verb == "list":
        base = os.path.join(cc, "plugins", "cache", MARKET, MARKET, version())
        out = []
        for i in state["installs"]:
            e = {"id": PLUGIN, "version": version(), "scope": i["scope"], "enabled": effective(cc, cwd),
                 "installPath": base}
            if i["scope"] != "user":
                e["projectPath"] = i["projectPath"]
            out.append(e)
        out.append({"id": "cc-plugin-verbs@builtin", "version": "unknown", "scope": "user", "enabled": True})
        print(json.dumps(out, indent=2))
        finish(0)
    if verb == "uninstall":
        assert argv[2] == PLUGIN
        scope = scope_of()
        match = [i for i in state["installs"] if i["scope"] == scope and (scope == "user" or i["projectPath"] == cwd)]
        if not match:
            finish(1, "Plugin %s is not found in installed plugins" % PLUGIN)
        state["installs"].remove(match[0])
        set_enabled(scope_file(cc, scope, cwd), None)
        if "--keep-data" not in argv and not state["installs"]:
            delete_data()
        finish(0)
    if verb == "marketplace remove":
        if state["marketplace"] is None:
            finish(1, "Marketplace not found")
        if state["installs"]:
            delete_data()
            state["installs"] = []
        old = dict(state["marketplace"])
        state["marketplace"] = None
        declare(None)
        for scope in ("user", "project", "local"):
            if get_enabled(scope_file(cc, scope, cwd)) is not None:
                set_enabled(scope_file(cc, scope, cwd), None)
        if how == "manager_rewrites_pin":
            declare(old)
        finish(0)
    if verb == "marketplace add":
        repo, _, ref = argv[3].partition("@")
        source = {"source": "github", "repo": repo, "ref": ref}
        if state["marketplace"] is not None and state["marketplace"] != source:
            finish(1, "Marketplace '%s' is already added with a different source" % MARKET)
        if declared() not in (None, source):
            finish(1, "the source doesn't match its extraKnownMarketplaces entry")
        state["marketplace"] = source
        declare(source)
        if how == "manager_rewrites_pin":
            declare(dict(source, ref="v0.2.0"))
        finish(0)
    if verb == "install":
        assert argv[2] == PLUGIN
        if state["marketplace"] is None:
            finish(1, "Plugin not found in any marketplace")
        if declared() not in (None, state["marketplace"]):
            finish(1, "the source doesn't match its extraKnownMarketplaces entry")
        scope = scope_of()
        item = {"scope": scope, "projectPath": "" if scope == "user" else cwd}
        if item not in state["installs"]:
            state["installs"].append(item)
        set_enabled(scope_file(cc, scope, cwd), True)
        bindir = os.path.join(cc, "plugins", "cache", MARKET, MARKET, version(), "bin")
        os.makedirs(bindir, exist_ok=True)
        for name in ("register-launch", "register-stub.py"):
            shutil.copy(os.path.join(ROOT, "plugin", "bin", name), os.path.join(bindir, name))
        if how == "broken_launcher":
            write(os.path.join(bindir, "register-launch"), "#!/bin/sh\nexit 1\n", 0o755)
        finish(0)
    if verb == "disable":
        assert argv[2] == PLUGIN
        scope = scope_of()
        if not effective(cc, cwd):
            finish(1, 'Plugin "%s" is already disabled at %s scope' % (PLUGIN, scope))
        set_enabled(scope_file(cc, scope, cwd), False)
        finish(0)
    finish(2, "fake: unknown command %s" % argv)


# --- the case fixture --------------------------------------------------------------------------------------------

BUNDLE = """import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";
if (process.env.FAKE_PROBE_LOG) appendFileSync(process.env.FAKE_PROBE_LOG, process.env.CLAUDE_PLUGIN_DATA + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  const status = { server_version: "%s", journal_schema: %d };
  const result = m.id === 2 ? { content: [{ type: "text", text: JSON.stringify(status) }] } : {};
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");
});
"""


def bundle(path, version="0.3.0", schema=3):
    write(path, BUNDLE % (version, schema))
    return path


class Case:
    script = os.path.join(HERE, "upgrade.sh")

    def __init__(self, name, installs=("user", "project", "local"), data=True, version="0.3.0", schema=3,
                 config_dir=None, xdg=None, off=()):
        self.name = name
        self.dir = os.path.join(TMP, name)
        shutil.rmtree(self.dir, ignore_errors=True)
        self.home = os.path.join(self.dir, "home")
        self.cc = config_dir and os.path.join(self.dir, config_dir) or os.path.join(self.home, ".claude")
        data_home = xdg and os.path.join(self.dir, xdg) or os.path.join(self.home, ".local", "share")
        self.dr = os.path.join(data_home, "decision-register")
        self.d = os.path.join(self.cc, "plugins", "data", DATA_NAME)
        self.state_file = os.path.join(self.dr, "upgrade-state.json")
        self.current = os.path.join(self.dr, "current", "register.mjs")
        self.settings = os.path.join(self.cc, "settings.json")
        self.bin = os.path.join(self.dir, "bin")
        self.assets = os.path.join(self.dir, "assets")
        self.log = os.path.join(self.dir, "calls.jsonl")
        self.probes = os.path.join(self.dir, "probes.log")
        self.fake_state = os.path.join(self.dir, "fake.json")
        os.makedirs(self.home)
        os.makedirs(self.cc)
        os.makedirs(self.bin)
        self.env = {"PATH": os.pathsep.join([self.bin, "/usr/bin", "/bin"]), "HOME": self.home, "LANG": "C.UTF-8",
                    "FAKE_STATE": self.fake_state, "FAKE_LOG": self.log, "FAKE_PROBE_LOG": self.probes,
                    "UPGRADE_ASSET_DIR": self.assets,
                    "UPGRADE_MANAGED_SETTINGS": os.path.join(self.dir, "managed.json")}
        if config_dir:
            self.env["CLAUDE_CONFIG_DIR"] = self.cc
        if xdg:
            self.env["XDG_DATA_HOME"] = data_home
        os.symlink(shutil.which("node"), os.path.join(self.bin, "node"))
        self.shim("claude", 'exec "%s" -I "%s" --fake-claude "$@"' % (sys.executable, os.path.abspath(__file__)))
        self.shim("curl", 'echo "$@" >> "%s/curl.log"\n[ -n "$FAKE_CURL_DIR" ] || exit 22\n'
                  'out= url=\nwhile [ $# -gt 0 ]; do case $1 in -o) out=$2; shift ;; http*) url=$1 ;; esac; shift; done\n'
                  'cp "$FAKE_CURL_DIR/${url##*/}" "$out"' % self.dir)
        self.installs = []
        for scope in installs:
            project = ""
            if scope != "user":
                project = os.path.join(self.dir, "proj-" + scope)
                os.makedirs(os.path.join(project, ".git"))  # its own root, not this repository's
            self.installs.append({"scope": scope, "projectPath": project})
        old = {"source": "github", "repo": REPO, "ref": "v0.2.0"}
        write_json(self.fake_state, {"marketplace": old, "installs": list(self.installs), "inject": [], "counts": {}})
        write_json(self.settings, {"extraKnownMarketplaces": {MARKET: {"source": old}},
                                   "enabledPlugins": {PLUGIN: True}})
        self.off = set()
        for i in self.installs:
            set_enabled(self.file_of(i), True)
        for scope in off:
            self.disable(scope)
        self.make_assets(version, schema)
        self.key = hashlib.sha256(os.path.join(self.dir, "proj-project").encode()).hexdigest()[:16]
        if data:
            write(os.path.join(self.d, self.key, "iv-open.jsonl"), '{"v":3,"event":"start"}\n{"event":"item"}\n')
            write(os.path.join(self.d, self.key, "archive", "iv-done.jsonl"), '{"v":2,"event":"end"}\n')
            os.utime(os.path.join(self.d, self.key, "iv-open.jsonl"), (1_700_000_000, 1_700_000_000))
            os.chmod(os.path.join(self.d, self.key, "iv-open.jsonl"), 0o600)
        self.before = self.snapshot()

    def file_of(self, install):
        return scope_file(self.cc, install["scope"], install["projectPath"])

    def disable(self, scope):
        for i in self.installs:
            if i["scope"] == scope:
                set_enabled(self.file_of(i), False)
                self.off.add(scope)

    def off_now(self):
        return {i["scope"] for i in self.installs if get_enabled(self.file_of(i)) is False}

    def shim(self, name, body):
        write(os.path.join(self.bin, name), "#!/bin/sh\n" + body + "\n", 0o755)

    def make_assets(self, version, schema, upgrade_sh=None):
        bundle(os.path.join(self.assets, "register.mjs"), version, schema)
        names = ["register.mjs"]
        if upgrade_sh if upgrade_sh is not None else version != "0.2.0":  # 0.2.0 published no upgrade.sh
            shutil.copy(Case.script, os.path.join(self.assets, "upgrade.sh"))
            names.append("upgrade.sh")
        self.sums(names)

    def sums(self, names):
        write(os.path.join(self.assets, "SHA256SUMS"),
              "".join("%s  %s\n" % (sha(os.path.join(self.assets, n)), n) for n in names))

    def snapshot(self, root=None):
        root = root or self.d
        out = {}
        for base, _, files in os.walk(root):
            for f in files:
                p = os.path.join(base, f)
                st = os.lstat(p)
                if f.endswith(".pid") or ".pid.stale-" in f:
                    continue
                out[os.path.relpath(p, root)] = (sha(p), st.st_mode, st.st_mtime_ns)
        return out

    def fake(self):
        return read_json(self.fake_state)

    def set_fake(self, **changes):
        state = self.fake()
        state.update(changes)
        write_json(self.fake_state, state)

    def inject(self, verb, how="fail", nth=1):
        self.set_fake(inject=[{"verb": verb, "nth": nth, "how": how}], counts={})

    def set_env_block(self, path, **env):
        settings = read_json(path, {})
        settings["env"] = env
        write_json(path, settings)

    def set_pin(self, path, ref):
        settings = read_json(path, {})
        settings["extraKnownMarketplaces"] = {MARKET: {"source": {"source": "github", "repo": REPO, "ref": ref}}}
        write_json(path, settings)

    def calls(self):
        if not os.path.exists(self.log):
            return []
        with open(self.log) as f:
            return [json.loads(line) for line in f]

    def mutations(self):
        return [c for c in self.calls() if c["verb"] in MUTATING]

    def pid(self, name, pid, start):
        write_json(os.path.join(self.d, self.key, name), {"pid": pid, "start": start, "interview_id": "iv-open"})

    def run(self, *args, version="0.3.0", yes=True, tty=None, **env):
        cmd = ["bash", Case.script, version] + (["--yes"] if yes else []) + list(args)
        full = dict(self.env, **env)
        full = {k: v for k, v in full.items() if v is not None}
        if tty is None:
            p = subprocess.run(cmd, env=full, cwd=self.dir, stdin=subprocess.DEVNULL, capture_output=True,
                               text=True, timeout=120)
        else:
            master, slave = pty.openpty()
            try:
                os.write(master, tty.encode())
                p = subprocess.run(cmd, env=full, cwd=self.dir, stdin=slave, capture_output=True, text=True,
                                   timeout=120)
            finally:
                os.close(master)
                os.close(slave)
        self.out, self.rc = p.stdout + p.stderr, p.returncode
        self.safety()
        return p.returncode

    def safety(self):
        check(self.snapshot() == self.before, "journals unchanged (sha256, mode, mtime)")
        calls = self.calls()
        check(not any(c["deleted"] for c in calls), "the data directory is never deleted")
        check(all("--keep-data" in c["argv"] for c in calls if c["verb"] == "uninstall"),
              "every uninstall carries --keep-data")
        check(all(c["installs_before"] == 0 for c in calls if c["verb"] == "marketplace remove"),
              "marketplace remove only with no install left")
        if os.path.exists(self.probes):
            with open(self.probes) as f:
                used = f.read().splitlines()
                check(all(u.startswith(os.path.join(self.dr, ".upgrade.")) and u.endswith("/probe-data") for u in used),
                      "every probe gets a throwaway data directory", "\n".join(used))
        if os.path.isdir(self.dr):
            check(not [n for n in os.listdir(self.dr) if n.startswith(".upgrade.")], "no temporary directory is left")

    # --- outcomes

    def stopped(self, text, untouched=True):
        """The run failed with `text`; untouched: nothing was changed by it."""
        check(self.rc != 0 and text in self.out, "stops with %r" % text, self.out)
        if untouched:
            check(not self.mutations(), "no mutating claude command", self.out)
            check(not os.path.exists(self.state_file), "no state file")
            check(not os.path.exists(self.backups()), "no backup")

    def backups(self):
        return os.path.join(self.dr, "backups")

    def completed(self, ref="v0.3.0", route="default", version="0.3.0"):
        check(self.rc == 0 and "Upgraded to %s." % version in self.out, "completes", self.out)
        fake = self.fake()

        def key(i):
            return (i["scope"], i["projectPath"])

        check(sorted(fake["installs"], key=key) == sorted(self.installs, key=key), "every install is back",
              json.dumps(fake["installs"]))
        check((fake["marketplace"] or {}).get("ref") == ref, "marketplace at " + ref)
        check(self.off_now() == self.off, "disabled installs stay disabled, the others enabled",
              "was %s, is %s" % (sorted(self.off), sorted(self.off_now())))
        check(not os.path.exists(self.state_file), "state file deleted")
        if route == "default":
            asset = sha(os.path.join(self.assets, "register.mjs"))
            for p in (self.current, os.path.join(self.dr, version, "register.mjs")):
                check(os.path.isfile(p) and sha(p) == asset, "written: " + os.path.relpath(p, self.dir))
        else:
            check(not os.path.exists(self.current), "current/ not written on the %s route" % route)
        if self.before:
            names = sorted(os.listdir(self.backups())) if os.path.isdir(self.backups()) else []
            check(any(os.listdir(os.path.join(self.backups(), n)) for n in names), "a backup exists")
            for n in names:
                if not os.listdir(os.path.join(self.backups(), n)):
                    continue  # left by a run whose copy failed
                check(self.snapshot(os.path.join(self.backups(), n)) == self.before,
                      "backup %s holds <key>/... exactly, not nested" % n)


fails = []
current_case = [""]
passed = [0]


def check(ok, what, detail=""):
    if ok:
        passed[0] += 1
        return
    fails.append("%s: %s" % (current_case[0], what))
    print("not ok - %s: %s" % (current_case[0], what))
    if detail:
        print("".join("#   %s\n" % line for line in detail.splitlines()[-12:]), end="")


# --- cases -------------------------------------------------------------------------------------------------------

def case_happy():
    c = Case("happy")
    c.run()
    c.completed()
    verbs = [x["verb"] for x in c.mutations()]
    check(verbs == ["uninstall"] * 3 + ["marketplace remove", "marketplace add"] + ["install"] * 3,
          "command order", str(verbs))
    for x in c.mutations():
        if x["verb"] in ("uninstall", "install"):
            scope = x["argv"][x["argv"].index("--scope") + 1]
            if scope != "user":
                check(x["cwd"] == os.path.join(c.dir, "proj-" + scope), "%s %s runs in its project" % (x["verb"], scope))
    check("restore" in c.out and "Backup of the data directory" in c.out and "no listed install" in c.out,
          "final advice", c.out)


def rerun_after(name, setup, repair, text, **kwargs):
    """An injected failure stops the run; after `repair` the same command completes."""
    def run():
        c = Case(name, **kwargs)
        setup(c)
        c.run()
        check(c.rc != 0 and text in c.out, "first run stops with %r" % text, c.out)
        repair(c)
        c.run()
        c.completed()
    return run


def nothing(c):
    pass


def block_state(c):
    os.makedirs(c.state_file + ".tmp")


def unblock_state(c):
    check(not c.mutations(), "nothing changed when the state file cannot be written")
    os.rmdir(c.state_file + ".tmp")


def fail_backup(c):
    c.shim("cp", 'case "$*" in */backups/*) exit 1 ;; esac\nexec /bin/cp "$@"')


def heal_backup(c):
    check(not c.mutations(), "nothing changed when the backup fails")
    os.remove(os.path.join(c.bin, "cp"))


def block_current(c):
    write(os.path.join(c.dr, "current"), "in the way\n")


def unblock_current(c):
    check(not c.mutations(), "nothing uninstalled when current/ cannot be written")
    os.remove(os.path.join(c.dr, "current"))


def fail_state_delete(c):
    c.shim("rm", 'case "$*" in *upgrade-state.json*) exit 1 ;; esac\nexec /bin/rm "$@"')


def heal_state_delete(c):
    os.remove(os.path.join(c.bin, "rm"))


def injected(verb, how="fail", nth=1):
    return lambda c: c.inject(verb, how, nth)


def no_remove(c):
    check(not [x for x in c.calls() if x["verb"] == "marketplace remove"], "marketplace remove never ran")


def case_between_remove_and_add():
    c = Case("fail-c6-add")
    c.inject("marketplace add")
    c.run()
    fake = c.fake()
    check(c.rc != 0 and fake["marketplace"] is None and fake["installs"] == [],
          "stops between remove and add with nothing configured", c.out)
    check(os.path.exists(c.state_file) and "did not finish" in c.out, "state kept and reported", c.out)
    check("#abandoning-an-unfinished-upgrade" in c.out, "names the way out", c.out)
    c.run()
    c.completed()
    check("Resuming" in c.out and len(os.listdir(c.backups())) == 2, "the resume makes a second backup", c.out)


def case_manager_before_add():
    c = Case("manager-before-add")
    c.inject("marketplace remove", "manager_rewrites_pin")
    c.run()
    check(c.rc != 0 and "marketplace add" in c.out, "the add fails on the rewritten pin", c.out)
    c.set_pin(c.settings, "v0.3.0")
    c.run()
    c.completed()


def case_manager_after_add():
    c = Case("manager-after-add")
    c.inject("marketplace add", "manager_rewrites_pin")
    c.run()
    check(c.rc != 0 and "C6:" in c.out and "rewrites it" in c.out, "the re-read of the declaration stops", c.out)
    check(not [x for x in c.calls() if x["verb"] == "install"], "nothing installed after the mismatch")
    c.set_pin(c.settings, "v0.3.0")
    c.run()
    c.completed()


def case_state_from_elsewhere():
    c = Case("state-other-config")
    write_json(c.state_file, {"configDir": "/elsewhere/.claude", "version": "0.3.0", "ref": "v0.3.0",
                              "serverVersion": "0.3.0", "route": "default",
                              "installs": [{"scope": "user", "projectPath": ""}]})
    c.run()
    check(c.rc != 0 and "/elsewhere/.claude" in c.out and not c.mutations(), "stops", c.out)
    check(os.path.exists(c.state_file), "the other state file is left alone")
    c = Case("state-other-target")
    c.inject("marketplace add")
    c.run()
    seen = len(c.mutations())
    c.make_assets("0.4.0", 3)
    c.run(version="0.4.0")
    check(c.rc != 0 and "unfinished upgrade to 0.3.0" in c.out and len(c.mutations()) == seen,
          "another target stops", c.out)
    check("#abandoning-an-unfinished-upgrade" in c.out, "names the way out", c.out)


def case_no_marketplace():
    c = Case("no-marketplace")
    c.set_fake(marketplace=None, installs=[])
    c.run()
    c.stopped("L2:")


def case_directory_marketplace():
    c = Case("directory-marketplace")
    c.set_fake(marketplace={"source": "directory", "path": ROOT})
    c.run(UPGRADE_ASSET_DIR=None)
    c.stopped("L2:")
    check(not os.path.exists(os.path.join(c.dir, "curl.log")) and not os.path.exists(c.dr), "nothing was downloaded")


def case_other_repo():
    c = Case("other-repo")
    c.set_fake(marketplace={"source": "github", "repo": "someone/fork", "ref": "v0.2.0"})
    c.run()
    c.stopped("L2:")


def case_nothing_installed():
    c = Case("nothing-installed", installs=())
    c.run()
    c.stopped("L3:")


def case_moved_project():
    c = Case("moved-project")
    project = os.path.join(c.dir, "proj-project")
    os.rename(project, project + "-moved")
    c.run()
    c.stopped("Recreate it as an empty directory")
    os.makedirs(project)
    c.run()
    c.completed()
    c = Case("moved-project-on-resume")
    project = os.path.join(c.dir, "proj-local")
    c.inject("marketplace add")
    c.run()
    seen = len(c.mutations())
    os.rename(project, project + "-moved")
    c.run()
    check(c.rc != 0 and "Recreate it" in c.out and len(c.mutations()) == seen,
          "a recorded directory that is gone stops the resume", c.out)
    os.makedirs(project)
    c.run()
    c.completed()


def case_odd_listing():
    for name, how, nth in (("list-fails-at-c5", "fail", 5), ("list-garbage-at-c5", "garbage", 5)):
        c = Case(name)
        current_case[0] = name
        c.inject("list", how, nth)
        c.run()
        check(c.rc != 0 and "C5:" in c.out, "stops at C5", c.out)
        no_remove(c)
        c.run()
        c.completed()
    c = Case("managed-scope")
    current_case[0] = "managed-scope"
    c.set_fake(installs=c.installs + [{"scope": "managed", "projectPath": ""}])
    c.run()
    c.stopped("scope")


def case_swallowed_uninstall():
    c = Case("fail-c5")
    c.inject("uninstall", "swallow")
    c.run()
    check(c.rc != 0 and "C5:" in c.out, "stops at C5", c.out)
    no_remove(c)
    c.run()
    c.completed()


def case_live_pid():
    with open("/proc/self/stat") as f:
        start = int(f.read().rsplit(")", 1)[1].split()[19])
    for name, value in (("live-pid", start), ("live-pid-no-start", None)):
        current_case[0] = name
        c = Case(name)
        c.pid("iv-open.pid", os.getpid(), value)
        c.run()
        c.stopped("L7:")
        check("not detected" in c.out, "says idle sessions are not detected", c.out)
        c.run("--allow-live")
        c.completed()
        check("--allow-live" in c.out, "warns", c.out)
    current_case[0] = "dead-and-stale-pid"
    dead = subprocess.Popen(["true"])
    dead.wait()
    c = Case("dead-and-stale-pid")
    c.pid("iv-open.pid", dead.pid, 1)
    c.pid("iv-reused.pid", os.getpid(), start + 1)
    c.pid("iv-open.pid.stale-1-abcd", os.getpid(), start)
    c.run()
    c.completed()


def case_versions():
    c = Case("target-below-020")
    c.run(version="0.1.3")
    c.stopped("below 0.2.0")
    check(not c.calls(), "no claude command at all")
    c = Case("asset-below-020", version="0.1.3")
    current_case[0] = "asset-below-020"
    c.run()
    c.stopped("below 0.2.0")
    c = Case("schema-too-old", schema=2)
    current_case[0] = "schema-too-old"
    c.run()
    c.stopped("journal schema 2")
    c = Case("leading-v")
    current_case[0] = "leading-v"
    c.run(version="v0.3.0")
    c.completed()


def case_checksums():
    c = Case("checksum-mismatch")
    with open(os.path.join(c.assets, "register.mjs"), "a") as f:
        f.write("// altered\n")
    c.run()
    c.stopped("checksum mismatch for register.mjs")
    check(not os.path.exists(c.probes), "the unverified bundle was never run")
    c = Case("checksum-mismatch-script")
    current_case[0] = "checksum-mismatch-script"
    with open(os.path.join(c.assets, "upgrade.sh"), "a") as f:
        f.write("# altered\n")
    c.run()
    c.stopped("checksum mismatch for upgrade.sh")
    c = Case("not-listed")
    current_case[0] = "not-listed"
    c.sums(["upgrade.sh"])
    c.run()
    c.stopped("does not list register.mjs")


def case_download():
    c = Case("download")
    c.run(UPGRADE_ASSET_DIR=None, FAKE_CURL_DIR=c.assets)
    c.completed()
    with open(os.path.join(c.dir, "curl.log")) as f:
        log = f.read()
    base = "https://github.com/%s/releases/download/v0.3.0/" % REPO
    check(all(base + n in log for n in ("register.mjs", "SHA256SUMS", "upgrade.sh")), "release URLs", log)
    c = Case("download-fails")
    current_case[0] = "download-fails"
    c.run(UPGRADE_ASSET_DIR=None)
    c.stopped("cannot download")


def case_symlinked_settings():
    c = Case("symlinked-settings")
    os.rename(c.settings, c.settings + ".real")
    os.symlink(c.settings + ".real", c.settings)
    c.run()
    c.stopped("is a symlink")


def case_pins():
    c = Case("chezmoi-old-pin")
    source = os.path.join(c.dir, "chezmoi.json")
    c.set_pin(source, "v0.2.0")
    c.shim("chezmoi", 'case $1 in source-path) echo src ;; cat) cat "%s" ;; *) exit 1 ;; esac' % source)
    c.run()
    c.stopped("do not 'chezmoi apply' or start a Claude Code session")
    c.set_pin(source, "v0.3.0")
    c.run()
    c.completed()
    c = Case("chezmoi-unmanaged")
    current_case[0] = "chezmoi-unmanaged"
    c.shim("chezmoi", "exit 1")
    c.run()
    c.completed()
    c = Case("managed-pin")
    current_case[0] = "managed-pin"
    c.set_pin(c.env["UPGRADE_MANAGED_SETTINGS"], "v0.2.0")
    c.run()
    c.stopped("managed settings")
    c = Case("project-pin")
    current_case[0] = "project-pin"
    pinned = os.path.join(c.dir, "proj-local", ".claude", "settings.local.json")
    c.set_pin(pinned, "v0.2.0")
    c.run()
    c.completed()
    check("warning: %s declares ref v0.2.0" % pinned in c.out, "warns about the project pin", c.out)


def case_impl():
    for name, where in (("impl-rs-shell", "shell"), ("impl-off-settings", "settings")):
        current_case[0] = name
        c = Case(name)
        if where == "shell":
            c.run(REGISTER_IMPL="rs")
        else:
            c.set_env_block(c.settings, REGISTER_IMPL="off")
            c.run()
        c.stopped("L9:")
    current_case[0] = "impl-ts"
    c = Case("impl-ts")
    c.run(REGISTER_IMPL="ts")
    c.completed()


def case_stale_variable():
    for name, where in (("stale-variable-settings", "user"), ("stale-variable-project", "project"),
                        ("stale-variable-shell", "shell")):
        current_case[0] = name
        c = Case(name)
        old = bundle(os.path.join(c.dr, "0.2.0", "register.mjs"), "0.2.0")
        if where == "shell":
            c.run(REGISTER_TS_BUNDLE=old)
            c.stopped("D3:")
            check(": version 0.2.0, not 0.3.0." in c.out, "says which version it found", c.out)
            check("unset REGISTER_TS_BUNDLE" in c.out, "says what to change", c.out)
            continue
        path = c.settings if where == "user" else os.path.join(c.dir, "proj-local", ".claude", "settings.local.json")
        c.set_env_block(path, REGISTER_TS_BUNDLE=old)
        c.run()
        c.stopped("D3:")
        check('"REGISTER_TS_BUNDLE": "%s"' % c.current in c.out and path in c.out, "names the line and file", c.out)
    current_case[0] = "stale-variable-missing-file"
    c = Case("stale-variable-missing-file")
    c.run(REGISTER_TS_BUNDLE=os.path.join(c.dir, "gone", "register.mjs"))
    c.stopped("not a working server")


def case_managed_env():
    managed = "UPGRADE_MANAGED_SETTINGS"
    c = Case("managed-stale-variable")
    old = bundle(os.path.join(c.dr, "0.2.0", "register.mjs"), "0.2.0")
    c.set_env_block(c.env[managed], REGISTER_TS_BUNDLE=old)
    c.set_env_block(c.settings, REGISTER_TS_BUNDLE=c.current)
    c.run()
    c.stopped("D3:")
    check(c.env[managed] in c.out, "names the managed file", c.out)
    current_case[0] = "managed-impl-off"
    c = Case("managed-impl-off")
    c.set_env_block(c.env[managed], REGISTER_IMPL="off")
    c.run()
    c.stopped("L9:")
    current_case[0] = "managed-variable-route"
    c = Case("managed-variable-route")
    target = bundle(os.path.join(c.dir, "admin", "register.mjs"))
    c.set_env_block(c.env[managed], REGISTER_TS_BUNDLE=target)
    c.run()
    c.completed(route="variable")


def case_variable_route():
    c = Case("variable-route")
    target = bundle(os.path.join(c.dir, "mine", "register.mjs"))
    c.set_env_block(c.settings, REGISTER_TS_BUNDLE=target)
    c.run()
    c.completed(route="variable")
    c = Case("variable-is-current")
    current_case[0] = "variable-is-current"
    c.set_env_block(c.settings, REGISTER_TS_BUNDLE=c.current)
    c.run()
    c.completed()


def on_path(c, version):
    where = os.path.join(c.dir, "path")
    bundle(os.path.join(where, "register.mjs"), version)
    return os.pathsep.join([c.env["PATH"], where])


def case_path_route():
    c = Case("path-route")
    c.run(PATH=on_path(c, "0.3.0"))
    c.completed(route="path")
    c = Case("path-route-mismatch")
    current_case[0] = "path-route-mismatch"
    c.run(PATH=on_path(c, "0.2.0"))
    c.stopped("register.mjs on PATH")
    check(": version 0.2.0, not 0.3.0." in c.out, "says which version it found", c.out)
    c = Case("path-shadowed-by-current")
    current_case[0] = "path-shadowed-by-current"
    bundle(c.current, "0.2.0")
    c.run(PATH=on_path(c, "0.2.0"))
    c.completed()


def case_target_020():
    c = Case("020-default-route", version="0.2.0")
    c.run(version="0.2.0")
    c.stopped("does not look in")
    check(not os.path.exists(c.current), "current/ not written")
    c = Case("020-path-route", version="0.2.0")
    current_case[0] = "020-path-route"
    c.run(version="0.2.0", PATH=on_path(c, "0.2.0"))
    c.completed(ref="v0.2.0", route="path", version="0.2.0")


def case_missing_data():
    c = Case("missing-data", data=False)
    c.run()
    c.completed()
    check("No data yet" in c.out and not os.path.exists(c.backups()), "no backup, and says so", c.out)


def case_directories():
    c = Case("xdg-data-home", xdg="xdg")
    c.run()
    c.completed()
    check(not os.path.exists(os.path.join(c.home, ".local")), "nothing under $HOME/.local")
    check("(here: %s)" % c.env["XDG_DATA_HOME"] in c.out, "advice", c.out)
    c = Case("config-dir", config_dir="cc")
    current_case[0] = "config-dir"
    c.run()
    c.completed()
    c = Case("relative-xdg")
    current_case[0] = "relative-xdg"
    c.run(XDG_DATA_HOME="relative")
    c.stopped("absolute path")


def case_commit_ref():
    c = Case("commit-ref")
    ref = "0123456789abcdef0123456789abcdef01234567"
    c.run(UPGRADE_REF=ref)
    c.completed(ref=ref)


def case_dry_run():
    c = Case("dry-run")
    before = c.snapshot(c.home), c.fake()["installs"], c.fake()["marketplace"]
    c.run("--dry-run", yes=False)
    check(c.rc == 0 and "Nothing was changed." in c.out, "succeeds", c.out)
    check(before == (c.snapshot(c.home), c.fake()["installs"], c.fake()["marketplace"]), "nothing differs")
    check(not c.mutations() and not os.path.exists(c.dr), "no mutating command, no directory left")


def case_confirmation():
    c = Case("no-tty-no-yes")
    c.run(yes=False)
    c.stopped("--yes")
    check(not c.calls(), "no claude command at all")
    c = Case("tty-no")
    current_case[0] = "tty-no"
    c.run(yes=False, tty="n\n")
    c.stopped("not confirmed")
    c = Case("tty-yes")
    current_case[0] = "tty-yes"
    c.run(yes=False, tty="y\n")
    c.completed()


def case_real_bundle():
    """The probe against the built server, on the variable route."""
    built = os.path.join(ROOT, "impl", "ts", "dist", "register.mjs")
    if not os.path.isfile(built):
        print("SKIP - real-bundle: %s not built" % built)
        return
    version = read_json(os.path.join(ROOT, "impl", "ts", "package.json"))["version"]
    c = Case("real-bundle")
    shutil.copy(built, os.path.join(c.assets, "register.mjs"))
    c.sums(["register.mjs", "upgrade.sh"])
    c.run(version=version, REGISTER_TS_BUNDLE=built)
    c.completed(ref="v" + version, route="variable", version=version)


def case_disabled():
    for name, off in (("disabled-all", ("user", "project", "local")), ("disabled-user", ("user",)),
                      ("disabled-project", ("project",)), ("disabled-local", ("local",))):
        current_case[0] = name
        c = Case(name, off=off)
        c.run()
        c.completed()
        ran = [(x["argv"][x["argv"].index("--scope") + 1], x["cwd"]) for x in c.mutations() if x["verb"] == "disable"]
        check(sorted(s for s, _ in ran) == sorted(off), "disables only what was disabled", str(ran))
        check(all(s == "user" or d == os.path.join(c.dir, "proj-" + s) for s, d in ran), "from its project", str(ran))
        check("disabled again" in c.out, "says so", c.out)


def case_disabled_dry_run():
    c = Case("disabled-dry-run", off=("local",))
    c.run("--dry-run", yes=False)
    check("(disabled; stays disabled)" in c.out and not c.mutations() and c.off_now() == {"local"},
          "shows it and changes nothing", c.out)


def case_disabled_shared_directory():
    """Project and local installs of one directory: the listing shows only the local state."""
    for name, off in (("shared-project-off", ("project",)), ("shared-local-off", ("local",)),
                      ("shared-both-off", ("project", "local"))):
        current_case[0] = name
        c = Case(name)
        shared = os.path.join(c.dir, "proj-project")
        set_enabled(c.file_of(c.installs[2]), None)
        c.installs[2]["projectPath"] = shared
        set_enabled(c.file_of(c.installs[2]), True)
        c.set_fake(installs=c.installs)
        for scope in off:
            c.disable(scope)
        c.run()
        c.completed()


def case_disabled_subdirectory():
    """A local install made below the git root: its setting is at the root."""
    c = Case("disabled-subdirectory")
    sub = os.path.join(c.dir, "proj-local", "sub")
    os.makedirs(sub)
    set_enabled(c.file_of(c.installs[2]), None)
    c.installs[2]["projectPath"] = sub
    set_enabled(c.file_of(c.installs[2]), True)
    c.set_fake(installs=c.installs)
    c.disable("local")
    c.run()
    c.completed()


def below_root(name, worktree=None):
    """A case whose local install is in a subdirectory of proj-local, or of a worktree of it. Returns the case, the
    root's local settings file and the directory's own."""
    current_case[0] = name
    c = Case(name)
    root = os.path.join(c.dir, "proj-local")
    top = root
    if worktree:  # the files `git worktree add` leaves; a bare repository's directory is not called .git
        top = os.path.join(c.dir, "wt")
        common = os.path.join(root, ".git") if worktree == "main" else os.path.join(c.dir, "bare.git")
        own = os.path.join(common, "worktrees", "wt")
        write(os.path.join(own, "commondir"), "../..\n")
        write(os.path.join(top, ".git"), "gitdir: %s\n" % own)
    sub = os.path.join(top, "sub")
    os.makedirs(sub)
    set_enabled(c.file_of(c.installs[2]), None)
    c.installs[2]["projectPath"] = sub
    if worktree != "bare":
        set_enabled(os.path.join(root, ".claude", "settings.local.json"), True)
    else:
        set_enabled(os.path.join(sub, ".claude", "settings.local.json"), True)
    c.set_fake(installs=c.installs)
    return (c, os.path.join(root, ".claude", "settings.local.json"),
            os.path.join(sub, ".claude", "settings.local.json"))


def case_git_root_settings():
    """Claude Code reads settings.local.json at the git root too, and it wins over the directory's own."""
    for worktree, name in ((None, "root-env"), ("main", "worktree-env")):
        c, at_root, _ = below_root(name, worktree)
        c.set_env_block(at_root, REGISTER_IMPL="off")
        c.run()
        c.stopped("L9:")
        check(at_root in c.out, "names the file at the root", c.out)
    c, at_root, own = below_root("root-env-wins")
    c.set_env_block(at_root, REGISTER_IMPL="ts")
    c.set_env_block(own, REGISTER_IMPL="off")
    c.run()
    c.completed()
    c, at_root, _ = below_root("root-bundle")
    c.set_env_block(at_root, REGISTER_TS_BUNDLE=bundle(os.path.join(c.dr, "0.2.0", "register.mjs"), "0.2.0"))
    c.run()
    c.stopped("D3:")
    c, at_root, _ = below_root("root-pin")
    c.set_pin(at_root, "v0.2.0")
    c.run()
    check("warning: %s declares ref v0.2.0" % at_root in c.out, "warns about the pin at the root", c.out)
    c, at_root, _ = below_root("bare-worktree", "bare")
    c.set_env_block(at_root, REGISTER_IMPL="off")
    c.run()
    c.completed()


def case_disabled_resume():
    """Stopped part way, at each step: the resume still knows what was disabled."""
    for name, verb, how, nth in (("disabled-stop-uninstall", "uninstall", "fail", 2),
                                 ("disabled-stop-add", "marketplace add", "fail", 1),
                                 ("disabled-stop-install", "install", "fail", 2),
                                 ("disabled-stop-launcher", "install", "broken_launcher", 3)):
        current_case[0] = name
        c = Case(name, off=("user", "local"))
        c.inject(verb, how, nth)
        c.run()
        check(c.rc != 0, "first run stops", c.out)
        state = read_json(c.state_file, {})
        check({i["scope"] for i in state.get("installs", []) if i.get("disabled")} == c.off, "recorded", str(state))
        c.run()
        c.completed()


def case_disable_fails():
    for name, how in (("disable-fails", "fail"), ("disable-swallowed", "swallow")):
        current_case[0] = name
        c = Case(name, off=("user", "local"))
        c.inject("disable", how)
        c.run()
        check(c.rc != 0 and "claude plugin disable %s --scope user" % PLUGIN in c.out and "did not finish" in c.out,
              "stops and gives the command", c.out)
        check(os.path.exists(c.state_file), "state file kept")
        check(len(c.fake()["installs"]) == 3 and c.off_now() == {"local"}, "the rest is installed and disabled")
        c.run()
        c.completed()
    current_case[0] = "disable-fails-local"
    c = Case("disable-fails-local", off=("local",))
    c.inject("disable")
    c.run()
    check("(cd '%s' && claude plugin disable" % os.path.join(c.dir, "proj-local") in c.out,
          "the command names the directory", c.out)
    c.run()
    c.completed()


CASES = [
    ("happy", case_happy),
    ("fail-c1", rerun_after("fail-c1", block_state, unblock_state, "cannot write")),
    ("fail-c2", rerun_after("fail-c2", fail_backup, heal_backup, "C2:")),
    ("fail-c3", rerun_after("fail-c3", block_current, unblock_current, "cannot create")),
    ("fail-c4", rerun_after("fail-c4", injected("uninstall", nth=2), nothing, "C4:")),
    ("fail-c5", case_swallowed_uninstall),
    ("fail-c6-remove", rerun_after("fail-c6-remove", injected("marketplace remove"), nothing, "C6:")),
    ("fail-c6-add", case_between_remove_and_add),
    ("fail-c7", rerun_after("fail-c7", injected("install", nth=2), nothing, "C7:")),
    ("fail-c8", rerun_after("fail-c8", injected("install", "broken_launcher", nth=3), nothing, "C8:")),
    ("fail-c9", rerun_after("fail-c9", fail_state_delete, heal_state_delete, "C9:")),
    ("manager-before-add", case_manager_before_add),
    ("manager-after-add", case_manager_after_add),
    ("state-from-elsewhere", case_state_from_elsewhere),
    ("no-marketplace", case_no_marketplace),
    ("directory-marketplace", case_directory_marketplace),
    ("other-repo", case_other_repo),
    ("nothing-installed", case_nothing_installed),
    ("moved-project", case_moved_project),
    ("odd-listing", case_odd_listing),
    ("live-pid", case_live_pid),
    ("versions", case_versions),
    ("checksums", case_checksums),
    ("download", case_download),
    ("symlinked-settings", case_symlinked_settings),
    ("pins", case_pins),
    ("impl", case_impl),
    ("stale-variable", case_stale_variable),
    ("variable-route", case_variable_route),
    ("managed-env", case_managed_env),
    ("path-route", case_path_route),
    ("target-020", case_target_020),
    ("missing-data", case_missing_data),
    ("directories", case_directories),
    ("commit-ref", case_commit_ref),
    ("dry-run", case_dry_run),
    ("confirmation", case_confirmation),
    ("real-bundle", case_real_bundle),
    ("disabled", case_disabled),
    ("disabled-dry-run", case_disabled_dry_run),
    ("disabled-shared-directory", case_disabled_shared_directory),
    ("disabled-subdirectory", case_disabled_subdirectory),
    ("git-root-settings", case_git_root_settings),
    ("disabled-resume", case_disabled_resume),
    ("disable-fails", case_disable_fails),
]


def main():
    args = sys.argv[1:]
    only = None
    while args:
        flag = args.pop(0)
        if flag == "--script":
            Case.script = os.path.abspath(args.pop(0))
        elif flag == "--only":
            only = args.pop(0)
        else:
            sys.exit("unknown argument " + flag)
    if not shutil.which("node"):
        sys.exit("not ok - node is not on PATH")
    for name, run in CASES:
        if only and only not in name:
            continue
        current_case[0] = name
        before = len(fails)
        try:
            run()
        except Exception as e:  # noqa: BLE001 (a broken script under test must not stop the other cases)
            check(False, "raised %s: %s" % (type(e).__name__, e))
        print(("ok" if len(fails) == before else "not ok") + " - " + name, flush=True)
    print("# %d assertions passed, %d failed" % (passed[0], len(fails)))
    return 1 if fails else 0


if __name__ == "__main__":
    if sys.argv[1:2] == ["--fake-claude"]:
        fake_claude(sys.argv[2:])
    sys.exit(main())
