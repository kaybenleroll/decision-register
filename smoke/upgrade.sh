#!/usr/bin/env bash
# Pre-release test of scripts/upgrade.sh against the real Claude Code CLI (#202).
#
#   smoke/upgrade.sh <version> [--ref <sha>] [--bundle <register.mjs>]         DRY-RUN (default): prints the plan, starts nothing
#   smoke/upgrade.sh <version> [--ref <sha>] [--bundle <register.mjs>] --run   runs it
#
#   <version>   the server version to upgrade to
#   --ref       before the tag: the pushed commit to install as the plugin; the assets are built locally from --bundle
#               (default impl/ts/dist/register.mjs, which must report <version>; nothing is rebuilt here) and
#               scripts/upgrade.sh. Without --ref the published release v<version> is used, upgrade.sh included.
#
# No model call and no login, so nothing is spent; it needs the network (GitHub). Every claude command and every server
# runs under `env -i` with its own HOME, CLAUDE_CONFIG_DIR and XDG_DATA_HOME in a new directory under
# .scratch/smoke-upgrade/, and the run is refused unless that configuration starts with no install and no marketplace.
# The directory is left in place afterwards.
#
# What it does: installs the released v0.2.0 plugin at user, project and local scope and disables the local one; seeds the v0.2.0 fixture journals
# (conformance/scenarios/S-V20*.json); shows that upgrade.sh refuses the old route and that --dry-run changes nothing;
# stops the upgrade between `marketplace remove` and `marketplace add` and resumes it; compares the journals (sha256,
# mode, mtime) and the backups; restores, resumes and ends the interviews through the installed launcher; then deletes
# the data with `marketplace remove` and rehearses the backup restore of plugin/README.md.
#
# A target below 0.3.0 has no default route (its launcher does not look in current/). Such a run takes the PATH route
# and only shakes out the harness: the checks it cannot make are printed as SKIP, and it is not a release record.
# Requires: bash, claude, node, python3, git, curl, jq, sha256sum (GNU stat).
set -u

root=$(cd "$(dirname "$0")/.." && pwd -P) || exit 1
version='' ref='' bundle='' run=0
usage() { sed -n '2,11p' "$0"; }
while [ $# -gt 0 ]; do
    case $1 in
    --run) run=1 ;;
    --ref) [ $# -gt 1 ] || { echo "--ref needs a value" >&2; exit 2; }; ref=$2; shift ;;
    --bundle) [ $# -gt 1 ] || { echo "--bundle needs a value" >&2; exit 2; }; bundle=$2; shift ;;
    -h | --help) usage; exit 0 ;;
    -*) echo "unknown argument: $1" >&2; exit 2 ;;
    *) [ -z "$version" ] || { echo "more than one version given" >&2; exit 2; }; version=$1 ;;
    esac
    shift
done
[ -n "$version" ] || { usage >&2; exit 2; }
version=${version#v}
[ -n "$ref" ] || [ -z "$bundle" ] || { echo "--bundle only applies with --ref" >&2; exit 2; }
bundle=${bundle:-$root/impl/ts/dist/register.mjs}

repo=kaybenleroll/decision-register
plugin=decision-register@decision-register
release=https://github.com/$repo/releases/download
v020_sha=a722dccb5df5a0f9740515a4c35c8f0776146fdb67664527698f885496001bd9
target_ref=${ref:-v$version}
core=${version%%-*}
route=default
[ "$(printf '%s\n0.3.0\n' "$core" | sort -V | head -n1)" = 0.3.0 ] || route=path

top=$root/.scratch/smoke-upgrade/$(date -u +%Y%m%dT%H%M%SZ)-$$
home=$top/home
cc=$home/.claude
data=$top/data
bin=$top/bin
work=$top/work
p1=$top/project-1
p2=$top/project-2
assets=$top/assets
old=$top/v0.2.0
pathdir=$top/path
dr=$data/decision-register
D=$cc/plugins/data/decision-register-decision-register
flag=$top/inject-before-add
extra_path=''

echo "target server $version, marketplace ref $target_ref, route: $route"
echo "isolated directory: $top"
if [ "$run" != 1 ]; then
    cat <<EOF
DRY-RUN: nothing is started or written. Add --run. The plan, all under env -i with HOME=$home
CLAUDE_CONFIG_DIR=$cc XDG_DATA_HOME=$data:
  pre-check: plugin list and plugin marketplace list show no install and no marketplace
  curl $release/v0.2.0/register.mjs (sha256 pinned)
  assets: $([ -n "$ref" ] && echo "$bundle + scripts/upgrade.sh" || echo "upgrade.sh and SHA256SUMS of release v$version")
  claude plugin marketplace add $repo@v0.2.0
  claude plugin install $plugin --scope user|project|local
  claude plugin disable $plugin --scope local
  seed conformance/scenarios/S-V20*.json into the plugin data directory
  upgrade.sh $version --yes                  must stop: $([ "$route" = default ] && echo "REGISTER_TS_BUNDLE names a v0.2.0 bundle" || echo "no default route below 0.3.0")
  upgrade.sh $version --dry-run              must change nothing
  upgrade.sh $version --yes                  with 'marketplace add' made to fail once
  upgrade.sh $version --yes                  resumes and completes
  restore, resume and end the three interviews through the installed launcher
  claude plugin marketplace remove decision-register, then mkdir -p "\$D" && cp -a "\$BAK/." "\$D/"
EOF
    exit 0
fi

pass=0 fail=0
result() { # <PASS|FAIL> <name>
    echo "$1 $2"
    if [ "$1" = PASS ]; then pass=$((pass + 1)); else fail=$((fail + 1)); fi
}
check() { # <name> <command...>
    local name=$1
    shift
    if "$@"; then result PASS "$name"; else result FAIL "$name"; fi
}
abort() { echo "ABORT: $*" >&2; exit 1; }
blocked() { echo "BLOCKED: $*; nothing was changed by claude" >&2; exit 2; }

iso() {
    env -i PATH="$bin${extra_path:+:$extra_path}:/usr/bin:/bin" HOME="$home" CLAUDE_CONFIG_DIR="$cc" \
        XDG_DATA_HOME="$data" DISABLE_AUTOUPDATER=1 TERM=dumb LANG=C.UTF-8 "$@"
}
cl() { # <directory> <claude arguments...>
    local dir=$1
    shift
    (cd "$dir" && iso claude "$@" </dev/null)
}
manifest() { # sha256, mode, mtime and path of every file; MISSING without the directory
    [ -d "$1" ] || { echo MISSING; return; }
    (cd "$1" && find . -type f | LC_ALL=C sort | while IFS= read -r f; do
        printf '%s %s %s\n' "$(sha256sum <"$f" | cut -c1-64)" "$(stat -c '%a %y' "$f")" "$f"
    done)
}
installs() { # scope, project path and enabled state, as each project directory sees them
    local dir
    for dir in "$work" "$p1" "$p2"; do
        cl "$dir" plugin list --json | jq -r --arg id "$plugin" --arg from "${dir##*/}" \
            '.[] | select(.id == $id) | [$from, .scope, (.projectPath // ""), (.enabled | tostring)] | @tsv' | LC_ALL=C sort
    done
}
market() {
    cl "$work" plugin marketplace list --json |
        jq -r '.[] | select(.name == "decision-register") | "\(.source) \(.repo) \(.ref // "")"'
}
upgrade() { # <log name> <upgrade.sh arguments...>: run it in the isolated configuration; sets rc and out
    out=$top/$1.log
    shift
    local overrides=()
    [ -z "$ref" ] || overrides=(UPGRADE_ASSET_DIR="$assets" UPGRADE_REF="$ref")
    (cd "$work" && iso env "${overrides[@]}" bash "$assets/upgrade.sh" "$version" "$@" </dev/null >"$out" 2>&1)
    rc=$?
}
said() { grep -qF -- "$1" "$out"; }
same() { [ "$1" = "$2" ]; }
data_unchanged() { same "$(manifest "$D")" "$before"; }
untouched() { # nothing changed: journals, marketplace, installs, no state file, no current/
    data_unchanged && same "$(market)" "$market_before" && same "$(installs)" "$installs_before" &&
        [ ! -e "$dr/upgrade-state.json" ] && [ ! -e "$dr/current" ]
}
real_config() { # read-only checksums of the real configuration, to show that it was not written
    local real=${CLAUDE_CONFIG_DIR:-$HOME/.claude} f
    for f in "$real/settings.json" "$real/plugins/installed_plugins.json"; do
        if [ -f "$f" ]; then sha256sum <"$f"; else echo absent; fi
    done
    manifest "$real/plugins/data/decision-register-decision-register"
    manifest "${XDG_DATA_HOME:-$HOME/.local/share}/decision-register"
}

for tool in claude node python3 git curl jq sha256sum timeout; do
    command -v "$tool" >/dev/null 2>&1 || blocked "$tool is not on PATH"
done
claude_bin=$(readlink -f "$(command -v claude)") || blocked "cannot resolve claude"
node_bin=$(node -e 'process.stdout.write(process.execPath)') || blocked "cannot resolve node"
case $top in "$root"/.scratch/?*) ;; *) blocked "unsafe directory $top" ;; esac
[ ! -e "$top" ] || blocked "$top exists already"
real_before=$(real_config)

mkdir -p "$cc" "$data" "$bin" "$work" "$p1" "$p2" "$assets" "$old" "$pathdir" || abort "cannot create $top"
# each directory is its own git root, so that no project file of this repository is read or written
for dir in "$work" "$p1" "$p2"; do git init -q "$dir" || abort "git init failed"; done
ln -s "$node_bin" "$bin/node" || abort "cannot link node"
# claude, with one injected failure of `marketplace add` while the flag file exists
cat >"$bin/claude" <<EOF
#!/bin/sh
if [ -e "$flag" ] && [ "\$1 \$2 \$3" = "plugin marketplace add" ]; then
    rm -- "$flag"
    echo "smoke: injected failure of 'marketplace add'" >&2
    exit 1
fi
exec timeout 600 "$claude_bin" "\$@"
EOF
chmod 755 "$bin/claude" || abort "cannot write $bin/claude"

# Blocking pre-check: the isolated configuration has nothing but built-ins.
listed=$(cl "$work" plugin list --json) || blocked "'plugin list' failed"
jq -e 'all(.[]; .id | endswith("@builtin"))' <<<"$listed" >/dev/null || blocked "the isolated configuration has installs"
listed=$(cl "$work" plugin marketplace list --json) || blocked "'plugin marketplace list' failed"
jq -e 'all(.[]; .source == "builtin")' <<<"$listed" >/dev/null || blocked "the isolated configuration has marketplaces"
echo "pre-check: no install and no marketplace in the isolated configuration"
echo "claude $(cl "$work" --version), node $("$node_bin" --version)"

# --- assets -------------------------------------------------------------------------------------------------

curl -fsSL -o "$old/register.mjs" "$release/v0.2.0/register.mjs" || abort "cannot download v0.2.0"
[ "$(sha256sum <"$old/register.mjs" | cut -c1-64)" = "$v020_sha" ] || abort "the v0.2.0 register.mjs has another checksum"
if [ -n "$ref" ]; then
    cp "$bundle" "$assets/register.mjs" || abort "cannot copy $bundle"
    cp "$root/scripts/upgrade.sh" "$assets/upgrade.sh" || abort "cannot copy upgrade.sh"
    (cd "$assets" && sha256sum register.mjs upgrade.sh >SHA256SUMS) || abort "cannot write SHA256SUMS"
    target_sha=$(sha256sum <"$assets/register.mjs" | cut -c1-64)
else
    for f in upgrade.sh SHA256SUMS; do
        curl -fsSL -o "$assets/$f" "$release/v$version/$f" || abort "cannot download $f of v$version"
    done
    (cd "$assets" && sha256sum -c SHA256SUMS --ignore-missing) || abort "checksum mismatch in release v$version"
    target_sha=$(awk '$2 == "register.mjs" { print $1 }' "$assets/SHA256SUMS")
    curl -fsSL -o "$assets/register.mjs" "$release/v$version/register.mjs" || abort "cannot download register.mjs"
    [ "$(sha256sum <"$assets/register.mjs" | cut -c1-64)" = "$target_sha" ] || abort "checksum mismatch for register.mjs"
fi
probed=$(python3 -I "$root/smoke/probe_server.py" "$top/probe-data" "$node_bin" "$assets/register.mjs") ||
    abort "the target bundle does not answer status"
[ "${probed% *}" = "$version" ] || abort "the target bundle reports server ${probed% *}, not $version"
echo "register.mjs sha256 $target_sha; upgrade.sh sha256 $(sha256sum <"$assets/upgrade.sh" | cut -c1-64)"

# --- the v0.2.0 installation --------------------------------------------------------------------------------

cl "$work" plugin marketplace add "$repo@v0.2.0" || abort "marketplace add @v0.2.0 failed"
cl "$work" plugin install "$plugin" --scope user || abort "user install failed"
cl "$p1" plugin install "$plugin" --scope project || abort "project install failed"
cl "$p2" plugin install "$plugin" --scope local || abort "local install failed"

cl "$p2" plugin disable "$plugin" --scope local || abort "local disable failed"

# S-V20a (suspended) and S-V20b (unfinished) in project 1, S-V20c (paused) in project 2.
python3 -I - "$root/conformance/scenarios" "$D" "$p1" "$p2" <<'PY' || abort "cannot seed the journals"
import hashlib, json, os, sys
scenarios, data, p1, p2 = sys.argv[1:]
for name, project in (("S-V20a", p1), ("S-V20b", p1), ("S-V20c", p2)):
    with open(os.path.join(scenarios, name + ".json"), encoding="utf-8") as fh:
        steps = json.load(fh)["steps"]
    seed = next(s for s in steps if s.get("op") == "seed")
    path = os.path.join(data, hashlib.sha256(project.encode()).hexdigest()[:16], seed["path"].split("/", 1)[1])
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as out:
        out.write("".join(json.dumps(line, separators=(",", ":")) + "\n" for line in seed["lines"]))
PY
# one unusual mode and one old mtime (inside the 30 days), so that a copy that drops either shows
first=$(find "$D" -name '*.jsonl' | LC_ALL=C sort | head -n1)
chmod 600 "$first" && touch -d '5 days ago' "$first" || abort "cannot change $first"
before=$(manifest "$D")
market_before=$(market)
installs_before=$(installs)
echo "installed v0.2.0 ($market_before); $(wc -l <<<"$before") journals seeded"
printf '%s\n' "$installs_before"
check "three installs of v0.2.0 (user, project, local)" \
    same "$(cut -f2 <<<"$installs_before" | LC_ALL=C sort -u | tr '\n' ' ')" "local project user "

# --- the refused route and the dry run ------------------------------------------------------------------------

if [ "$route" = default ]; then
    # the v0.2.0 setup of plugin/README.md: a versioned REGISTER_TS_BUNDLE in the user settings
    jq --arg b "$old/register.mjs" '.env.REGISTER_TS_BUNDLE = $b' "$cc/settings.json" >"$top/settings.tmp" &&
        cp "$top/settings.tmp" "$cc/settings.json" || abort "cannot edit the isolated settings"
    upgrade refused --yes
    check "stops while REGISTER_TS_BUNDLE names the v0.2.0 bundle" said "D3: REGISTER_TS_BUNDLE"
    check "  exit status is not 0" [ "$rc" != 0 ]
    check "  nothing changed" untouched
    jq 'del(.env.REGISTER_TS_BUNDLE)' "$cc/settings.json" >"$top/settings.tmp" &&
        cp "$top/settings.tmp" "$cc/settings.json" || abort "cannot edit the isolated settings"
else
    upgrade refused --yes
    check "stops: a $version launcher does not look in current/" said "launcher does not look in"
    check "  exit status is not 0" [ "$rc" != 0 ]
    check "  nothing changed" untouched
    cp "$assets/register.mjs" "$pathdir/register.mjs" || abort "cannot copy the bundle"
    extra_path=$pathdir
    echo "SKIP first move from v0.2.0 (unset REGISTER_TS_BUNDLE): needs the default route"
    echo "SKIP current/register.mjs and <version>/register.mjs written by upgrade.sh: needs the default route"
    echo "SKIP installed launcher reaching current/: needs the default route and a plugin with that step"
fi

upgrade dry-run --dry-run
check "--dry-run succeeds" [ "$rc" = 0 ]
check "  and says that nothing was changed" said "Nothing was changed."
check "  nothing changed" untouched

# --- the upgrade, stopped between remove and add, then resumed ------------------------------------------------

: >"$flag"
upgrade stopped --yes
check "the injected failure stops the upgrade" said "C6: 'marketplace add"
check "  exit status is not 0" [ "$rc" != 0 ]
check "  the marketplace is absent" same "$(market)" ""
check "  no install is listed" same "$(installs)" ""
check "  the journals are unchanged (sha256, mode, mtime)" data_unchanged
check "  the state file is kept" [ -f "$dr/upgrade-state.json" ]

upgrade resumed --yes
check "the second run resumes" said "Resuming the unfinished upgrade"
check "  and completes" said "Upgraded to $version."
check "  exit status 0" [ "$rc" = 0 ]
check "  marketplace at $target_ref" same "$(market)" "github $repo $target_ref"
check "  the same installs as before, in the same directories" same "$(installs | cut -f1-3)" "$(cut -f1-3 <<<"$installs_before")"
check "  enabled and disabled as before, in every directory" same "$(installs)" "$installs_before"
check "  the local install is still disabled" same "$(installs | awk -F'\t' '$1 == "project-2" { print $4 }' | sort -u)" "false"
check "  the journals are unchanged (sha256, mode, mtime)" data_unchanged
check "  the state file is deleted" [ ! -e "$dr/upgrade-state.json" ]
if [ "$route" = default ]; then
    check "  current/register.mjs is the target bundle" \
        same "$(sha256sum <"$dr/current/register.mjs" | cut -c1-64)" "$target_sha"
    check "  $version/register.mjs is the target bundle" \
        same "$(sha256sum <"$dr/$version/register.mjs" | cut -c1-64)" "$target_sha"
fi
backups=("$dr"/backups/*)
check "a backup for each of the two runs that changed things" [ "${#backups[@]}" = 2 ]
for b in "${backups[@]}"; do
    check "  backup ${b##*/}: not nested, same files, sha256, mode and mtime" same "$(manifest "$b")" "$before"
done
BAK=${backups[0]}

# --- the interviews through the installed launcher ------------------------------------------------------------

launcher=$(cl "$work" plugin list --json |
    jq -r --arg id "$plugin" '[.[] | select(.id == $id and .scope == "user")][0].installPath')/bin/register-launch
verify=$(cd "$work" && iso /usr/bin/python3 -I - "$launcher" "$D" "$p1" "$p2" "$version" <<'PY'
import json, os, subprocess, sys

launcher, data, p1, p2, version = sys.argv[1:]
A, B, C = ("iv-20261209T090000Z-0200000" + x for x in "abc")
SID = "sess-smoke"


def check(name, ok):
    print(("PASS " if ok else "FAIL ") + name, flush=True)


class Server:
    def __init__(self, project):
        env = dict(os.environ, CLAUDE_PLUGIN_DATA=data, CLAUDE_PROJECT_DIR=project)
        self.p = subprocess.Popen([launcher], env=env, cwd=project, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  text=True)
        self.n = 0
        self.rpc("initialize", {"protocolVersion": "2024-11-05", "capabilities": {},
                                "clientInfo": {"name": "smoke-upgrade", "version": "0"}})

    def rpc(self, method, params):
        self.n += 1
        self.p.stdin.write(json.dumps({"jsonrpc": "2.0", "id": self.n, "method": method, "params": params}) + "\n")
        self.p.stdin.flush()
        return json.loads(self.p.stdout.readline())["result"]

    def call(self, name, **args):
        res = self.rpc("tools/call", {"name": name, "arguments": args})
        text = res["content"][0]["text"]
        if res.get("isError"):
            raise RuntimeError("%s: %s" % (name, text[:200]))
        return json.loads(text)

    def answer(self, item):
        self.call("note_prompt", session_id=SID, prompt="answer " + item)
        self.call("resolve", id=item, answer="yes", source="user", rationale="smoke")

    def close(self):
        self.p.stdin.close()
        self.p.wait(timeout=30)


def ids(entries):
    return [e["interview_id"] for e in entries]


def active(server, iid):
    status = server.call("status")
    return status["state"] == "active" and status["interview_id"] == iid


s = Server(p1)
s.call("note_prompt", session_id=SID, prompt="after the upgrade")
status = s.call("status")
check("installed launcher reaches server " + version, status.get("server_version") == version)
check("project 1 lists the suspended and the unfinished interview",
      ids(status["suspended"]) == [A] and ids(status["resumable"]) == [B])
s.call("restore", session_id=SID, id=A)
check("the suspended interview is restored", active(s, A))
s.answer("s3")
s.call("end_interview")
check("  and ends", s.call("status")["state"] == "none")
s.call("resume", id=B)
check("the unfinished interview is resumed", active(s, B))
s.answer("u3")
s.call("log_item", id="u4", kind="question", text="added after the upgrade")
s.answer("u4")
s.call("end_interview")
check("  takes a new item and ends", s.call("status")["state"] == "none")
s.close()
s = Server(p2)
s.call("note_prompt", session_id=SID, prompt="after the upgrade")
s.call("resume", id=C)
check("the paused interview is resumed, still paused", active(s, C) and s.call("status")["paused"] is True)
s.call("unpause", session_id=SID)
s.answer("p1")
s.call("end_interview")
check("  is unpaused and ends", s.call("status")["state"] == "none")
s.close()
PY
)
verify_rc=$?
printf '%s\n' "$verify"
pass=$((pass + $(grep -c '^PASS ' <<<"$verify")))
fail=$((fail + $(grep -c '^FAIL ' <<<"$verify")))
check "the launcher checks ran to the end" [ "$verify_rc" = 0 ]

# --- the data-loss route, then the backup restore of plugin/README.md ------------------------------------------

check "the installs are listed before the removal" [ -n "$(installs)" ]
cl "$work" plugin marketplace remove decision-register
check "marketplace remove deletes the data directory (the warned data loss)" [ ! -e "$D" ]
mkdir -p "$D" && cp -a "$BAK/." "$D/"
check "mkdir -p and cp -a from the backup bring it back (sha256, mode, mtime)" data_unchanged
cl "$work" plugin marketplace add "$repo@$target_ref" || abort "marketplace add @$target_ref failed"
cl "$work" plugin install "$plugin" --scope user || abort "reinstall failed"
check "  and the reinstall leaves it alone" data_unchanged

check "the real settings, plugin list and register data are unchanged" same "$(real_config)" "$real_before"

echo "summary: $pass passed, $fail failed (route: $route; logs in $top)"
[ "$route" = default ] || echo "harness shake-out only, not a release record: see the SKIP lines"
[ "$fail" = 0 ]
