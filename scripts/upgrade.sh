#!/usr/bin/env bash
# Upgrade the decision-register plugin and server, keeping interview journals (#202).
#
# usage: upgrade.sh <version> [--dry-run] [--yes] [--allow-live]
#
#   <version>     the release to upgrade to, 0.2.0 or later (for example 0.3.0)
#   --dry-run     run the checks and the download, print what would be done, change nothing
#   --yes         do not ask for confirmation (required without a terminal)
#   --allow-live  go on although a running server still holds an interview
#
# `claude plugin marketplace remove` and a plain `uninstall` delete the plugin data directory, which holds
# every journal. This script only uninstalls with --keep-data, runs `marketplace remove` only when no
# install is listed, and copies the data directory to a backup first (never deleted). If it stops part way,
# run the same command again: it resumes from <data home>/decision-register/upgrade-state.json.
# Reinstalling enables a plugin, so an install that was disabled is disabled again.
#
# Test-only overrides, not for normal use:
#   UPGRADE_ASSET_DIR         take the release assets from this directory instead of GitHub
#   UPGRADE_REF=<sha>         marketplace ref to install instead of the tag v<version>
#   UPGRADE_MANAGED_SETTINGS  managed-settings file to read instead of the platform one
set -euo pipefail

REPO=kaybenleroll/decision-register
MARKET=decision-register
PLUGIN=decision-register@decision-register
TAB=$'\t'
WAYOUT="https://github.com/$REPO/blob/main/plugin/README.md#abandoning-an-unfinished-upgrade"

die() { printf 'upgrade: stopped: %s\n' "$*" >&2; exit 1; }
say() { printf '%s\n' "$*"; }
warn() { printf 'warning: %s\n' "$*" >&2; }
usage() { say "usage: upgrade.sh <version> [--dry-run] [--yes] [--allow-live]"; }

# JSON, journals, pid files and the MCP probe; node is required anyway.
IFS= read -r -d '' JS <<'JSEND' || true
const fs = require("fs"), path = require("path"), cp = require("child_process");
const PLUGIN = "decision-register@decision-register", MARKET = "decision-register";
const REPO = "kaybenleroll/decision-register";
const [cmd, ...a] = process.argv.slice(1);
const die = (m) => { process.stderr.write("upgrade: " + m + "\n"); process.exit(1); };
const out = (s) => process.stdout.write(s + "\n");
const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const parse = (text, what) => { try { return JSON.parse(text); } catch { return die(what + " is not valid JSON"); } };
const field = (s) => {
  if (typeof s !== "string" || /[\t\r\n]/.test(s)) die("unexpected value " + JSON.stringify(s));
  return s;
};
const readObject = (file) => { // {} when the file is absent
  let text;
  try { text = fs.readFileSync(file === "-" ? 0 : file, "utf8"); }
  catch (e) { if (e.code === "ENOENT") return {}; die("cannot read " + file + ": " + e.code); }
  const v = parse(text, file);
  if (!isObj(v)) die(file + " is not a JSON object");
  return v;
};
const stdinList = (what) => {
  const v = parse(fs.readFileSync(0, "utf8"), what);
  if (!Array.isArray(v) || !v.every(isObj)) die(what + " did not print a JSON list");
  return v;
};
const ours = () => {
  const list = stdinList("claude plugin list --json");
  if (!list.every((e) => typeof e.id === "string")) die("claude plugin list --json: an entry has no id");
  return list.filter((e) => e.id === PLUGIN);
};
const core = (v) => v.split("-")[0].split(".").map(Number);
const startTime = (pid) => {
  try {
    const text = fs.readFileSync("/proc/" + pid + "/stat", "utf8");
    const f = text.slice(text.lastIndexOf(")") + 1).trim().split(/\s+/)[19];
    const n = Number(f);
    return f !== undefined && Number.isInteger(n) ? n : null;
  } catch { return null; }
};
const alive = (content) => { // the rule of impl/ts/src/pidfile.ts
  let r;
  try { r = JSON.parse(content); } catch { return false; }
  if (!isObj(r) || !Number.isInteger(r.pid) || r.pid < 1) return false;
  if (r.start !== null && !Number.isInteger(r.start)) return false;
  try { process.kill(r.pid, 0); } catch (e) { if (e.code !== "EPERM") return false; }
  return r.start === null || startTime(r.pid) === r.start;
};

switch (cmd) {
  case "market": {
    const m = stdinList("claude plugin marketplace list --json").find((x) => x.name === MARKET);
    if (!m) out("absent");
    else if (m.source === "github") out("github\t" + field(m.repo) + "\t" + field(m.ref ?? ""));
    else out("other\t" + field(String(m.source)));
    break;
  }
  case "installs":
    for (const e of ours()) {
      if (!["user", "project", "local"].includes(e.scope)) die("cannot handle an install with scope " + JSON.stringify(e.scope));
      let dir = "";
      if (e.scope !== "user") {
        dir = field(e.projectPath);
        if (!path.isAbsolute(dir)) die("a " + e.scope + " install has no absolute project path");
      }
      out(e.scope + "\t" + dir);
    }
    break;
  case "off": { // <settings file>: does it disable the plugin
    const on = readObject(a[0]).enabledPlugins;
    out(isObj(on) && on[PLUGIN] === false ? "yes" : "no");
    break;
  }
  case "listoff": // is the plugin disabled in the directory `plugin list` ran in
    out(ours().some((e) => e.enabled === false) ? "yes" : "no");
    break;
  case "launchers":
    for (const p of new Set(ours().map((e) => path.join(field(e.installPath), "bin", "register-launch")))) out(p);
    break;
  case "decl": { // <settings file or -> <target ref>: absent | match | the ref or source declared
    const known = readObject(a[0]).extraKnownMarketplaces;
    const d = isObj(known) ? known[MARKET] : undefined;
    if (d === undefined) { out("absent"); break; }
    const s = isObj(d) && isObj(d.source) ? d.source : {};
    if (s.source !== "github" || s.repo !== REPO) out("another source");
    else if (s.ref === a[1]) out("match");
    else out(s.ref === undefined ? "the default branch" : "ref " + field(String(s.ref)));
    break;
  }
  case "envget": {
    const env = readObject(a[0]).env;
    const v = isObj(env) ? env[a[1]] : undefined;
    if (v !== undefined && v !== null && String(v) !== "") out(field(String(v)));
    break;
  }
  case "gitroot": { // <dir>: the git root above it whose .claude/settings.local.json Claude Code reads there too
    let dir;
    try { dir = fs.realpathSync(a[0]); } catch { break; }
    for (let d = dir; ; d = path.dirname(d)) {
      const git = path.join(d, ".git");
      let stat;
      try { stat = fs.statSync(git); } catch { /* not the top of a work tree */ }
      if (stat) {
        let root = d;
        if (stat.isFile()) {
          try { // a linked worktree uses the main checkout; a bare repository has none
            const own = path.resolve(d, fs.readFileSync(git, "utf8").replace(/^gitdir:/, "").trim());
            const common = path.resolve(own, fs.readFileSync(path.join(own, "commondir"), "utf8").trim());
            root = path.basename(common) === ".git" ? path.dirname(common) : "";
          } catch { /* no commondir: a submodule is its own root */ }
        }
        if (root !== "" && root !== dir) out(field(root));
        break;
      }
      if (d === path.dirname(d)) break;
    }
    break;
  }
  case "maxv": {
    let max = 0;
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith(".jsonl")) {
          for (const line of fs.readFileSync(p, "utf8").split("\n")) {
            let o;
            try { o = JSON.parse(line); } catch { continue; }
            if (!isObj(o)) continue;
            const v = o.v === undefined ? 1 : o.v;
            if (!Number.isInteger(v)) die("unreadable journal version in " + p);
            if (v > max) max = v;
          }
        }
      }
    };
    walk(a[0]);
    out(String(max));
    break;
  }
  case "livepids":
    for (const project of fs.readdirSync(a[0], { withFileTypes: true })) {
      if (!project.isDirectory()) continue;
      const dir = path.join(a[0], project.name);
      for (const name of fs.readdirSync(dir)) {
        if (!name.endsWith(".pid")) continue; // .pid.stale-* files do not end in .pid
        let content;
        try { content = fs.readFileSync(path.join(dir, name), "utf8"); } catch (e) {
          if (e.code === "ENOENT") continue;
          die("cannot read " + path.join(dir, name));
        }
        if (alive(content)) out(path.join(dir, name));
      }
    }
    break;
  case "vlt": {
    const x = core(a[0]), y = core(a[1]);
    let r = 0;
    for (let i = 0; i < 3 && r === 0; i++) r = Math.sign(x[i] - y[i]);
    out(r < 0 ? "yes" : "no");
    break;
  }
  case "probe": { // <command...>: server_version and journal_schema from one status call over stdio
    const env = { ...process.env };
    delete env.REGISTER_CLOCK_OFFSET_SECONDS;
    delete env.CLAUDE_CODE_SESSION_ID;
    const msgs = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {},
        clientInfo: { name: "upgrade", version: "0" } } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "status", arguments: {} } },
    ];
    const r = cp.spawnSync(a[0], a.slice(1), { input: msgs.map((m) => JSON.stringify(m) + "\n").join(""), env,
      encoding: "utf8", timeout: 30000 });
    if (r.error) die("could not run " + a.join(" ") + ": " + r.error.message);
    let status;
    for (const line of r.stdout.split("\n")) {
      try {
        const m = JSON.parse(line);
        if (m.id === 2) status = JSON.parse(m.result.content[0].text);
      } catch { /* not a reply line */ }
    }
    if (!isObj(status)) die("no status reply from " + a.join(" "));
    out(field(String(status.server_version ?? "?")) + "\t" + field(String(status.journal_schema ?? "?")));
    break;
  }
  case "state-get": {
    const v = readObject(a[0])[a[1]];
    if (typeof v !== "string") die(a[0] + " is damaged: no " + a[1]);
    out(field(v));
    break;
  }
  case "state-installs": {
    const list = readObject(a[0]).installs;
    if (!Array.isArray(list) || list.length === 0) die(a[0] + " is damaged: no installs");
    for (const e of list) {
      if (!isObj(e) || !["user", "project", "local"].includes(e.scope)) die(a[0] + " is damaged: bad install");
      const dir = field(e.projectPath);
      if (e.scope !== "user" && !path.isAbsolute(dir)) die(a[0] + " is damaged: bad project path");
      out(e.scope + "\t" + dir);
    }
    break;
  }
  case "state-disabled":
    for (const e of readObject(a[0]).installs) if (e.disabled === true) out(e.scope + "\t" + e.projectPath);
    break;
  case "state-write": { // <file> <configDir> <version> <ref> <serverVersion> <route> <disabled lines>; installs on stdin
    const [file, configDir, version, ref, serverVersion, route, disabled] = a;
    const off = new Set(disabled.split("\n"));
    const installs = fs.readFileSync(0, "utf8").split("\n").filter(Boolean)
      .map((l) => {
        const [scope, projectPath = ""] = l.split("\t");
        return { scope, projectPath, disabled: off.has(l) };
      });
    const tmp = file + ".tmp";
    const fd = fs.openSync(tmp, "w", 0o600);
    fs.writeSync(fd, JSON.stringify({ configDir, version, ref, serverVersion, route, installs }, null, 2) + "\n");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fs.renameSync(tmp, file);
    break;
  }
  default:
    die("unknown helper command " + cmd);
}
JSEND

js() { node -e "$JS" -- "$@"; }

# lt A B: version A is below version B (numeric parts only).
lt() {
    local r
    r=$(js vlt "$1" "$2") || die "cannot compare versions $1 and $2"
    [ "$r" = yes ]
}

sha() {
    local line
    if command -v sha256sum >/dev/null 2>&1; then
        line=$(sha256sum <"$1") || die "cannot checksum $1"
    else
        line=$(shasum -a 256 <"$1") || die "cannot checksum $1"
    fi
    printf '%s\n' "${line%% *}"
}

# Read-only CLI calls run from / so that no project settings are picked up.
claude_ro() { (cd / && claude "$@" </dev/null); }

list_market() {
    local json
    json=$(claude_ro plugin marketplace list --json) || die "'claude plugin marketplace list --json' failed"
    printf '%s' "$json" | js market
}

# One "scope<TAB>project path" line per install of the plugin; the path is empty for user scope.
list_installs() {
    local json
    json=$(claude_ro plugin list --json) || die "'claude plugin list --json' failed"
    printf '%s' "$json" | js installs
}

merge_installs() { printf '%s\n%s\n' "$1" "$2" | sed '/^$/d' | LC_ALL=C sort -u -r; } # user, project, local

check_dirs() {
    local scope dir
    while IFS=$TAB read -r scope dir; do
        if [ -z "$scope" ] || [ "$scope" = user ]; then continue; fi
        [ -d "$dir" ] || die "the $scope install of $dir has no directory. Recreate it as an empty directory (mkdir -p '$dir'), then run this again."
    done <<<"$1"
}

# in_scope <scope> <project path> <claude arguments...>: run the CLI from the directory the install belongs to.
in_scope() {
    local scope=$1 dir=$2
    shift 2
    [ "$scope" != user ] || dir=$TMP/cwd
    (cd "$dir" && claude "$@" </dev/null)
}

# is_off <scope> <project path>: "yes" if that install, which must be listed, is disabled. `plugin list` gives one
# effective state per directory, not one per scope, so the user and project settings files are read. The local
# file is not always under the project path (the CLI puts it at the git root), but it outranks the others, so the
# listing from that directory shows it.
is_off() {
    local json
    case $1 in
    user) js off "$SETTINGS" ;;
    project) js off "$2/.claude/settings.json" ;;
    *) json=$(in_scope "$1" "$2" plugin list --json) && printf '%s' "$json" | js listoff ;;
    esac
}

# off_installs <installs>: the lines of the listed installs that are disabled now.
off_installs() {
    local scope dir off
    while IFS=$TAB read -r scope dir; do
        [ -n "$scope" ] || continue
        off=$(is_off "$scope" "$dir") || return 1
        [ "$off" = no ] || printf '%s\t%s\n' "$scope" "$dir"
    done <<<"$1"
}

# disable_again <scope> <project path>: a disable that does not take is added to UNDONE as the command to run.
disable_again() {
    local scope=$1 dir=$2 off command
    off=$(is_off "$scope" "$dir") || off=no
    [ "$off" = no ] || return 0
    in_scope "$scope" "$dir" plugin disable "$PLUGIN" --scope "$scope" || true
    off=$(is_off "$scope" "$dir") || off=no
    [ "$off" = no ] || return 0
    command="claude plugin disable $PLUGIN --scope $scope"
    [ "$scope" = user ] || command="(cd '$dir' && $command)"
    UNDONE+=$'\n'"  $command"
}

# project_files [<variable>]: the files whose env block or marketplace declaration applies in a listed project.
# Claude Code also reads settings.local.json at the git root, and it wins over the project directory's own, which is
# therefore left out when the root's file sets <variable>.
project_files() {
    local name=${1:-} scope dir root value
    while IFS=$TAB read -r scope dir; do
        if [ -z "$scope" ] || [ "$scope" = user ]; then continue; fi
        printf '%s\n' "$dir/.claude/settings.json"
        root=$(js gitroot "$dir") || die "cannot find the git root of $dir"
        value=''
        if [ -n "$root" ]; then
            printf '%s\n' "$root/.claude/settings.local.json"
            [ -z "$name" ] || value=$(js envget "$root/.claude/settings.local.json" "$name") ||
                die "cannot read $root/.claude/settings.local.json"
        fi
        [ -n "$value" ] || printf '%s\n' "$dir/.claude/settings.local.json"
    done <<<"$ALL" | LC_ALL=C sort -u
}

# env_sources <name>: "where<TAB>value" for each place that sets the variable.
env_sources() {
    local name=$1 file value files projects
    if [ -n "${!name:-}" ]; then printf 'shell\t%s\n' "${!name}"; fi
    projects=$(project_files "$name") || die "cannot list the project settings files"
    files=$(printf '%s\n%s\n%s\n' "$SETTINGS" "$projects" "$MANAGED")
    while IFS= read -r file; do
        [ -n "$file" ] || continue
        value=$(js envget "$file" "$name") || die "cannot read $file"
        if [ -n "$value" ]; then printf '%s\t%s\n' "$file" "$value"; fi
    done <<<"$files"
}

path_bundle() { # the first register.mjs on PATH, as the launcher finds it
    local d IFS=:
    set -f
    # shellcheck disable=SC2086 # word splitting on ":" is the point
    for d in $PATH; do
        if [ -n "$d" ] && [ -f "$d/register.mjs" ]; then
            printf '%s\n' "$d/register.mjs"
            break
        fi
    done
    set +f
}

# probe <command...>: start a server against throwaway directories and print its version and journal schema.
probe() {
    (cd "$TMP/cwd" && CLAUDE_PLUGIN_DATA="$TMP/probe-data" CLAUDE_PROJECT_DIR="$TMP/probe-project" js probe "$@")
}

found() { if [ -n "$1" ]; then printf 'version %s\n' "$1"; else printf 'not a working server\n'; fi; }

bundle_version() { # empty when the file does not answer as a server
    local res
    if [ -f "$1" ] && res=$(probe node "$1" 2>/dev/null); then printf '%s\n' "${res%%"$TAB"*}"; fi
}

fetch() {
    if [ -n "${UPGRADE_ASSET_DIR:-}" ]; then
        cp "$ASSET_DIR/$1" "$TMP/assets/$1" || die "cannot copy $1 from $ASSET_DIR"
    else
        curl -fsSL -o "$TMP/assets/$1" "https://github.com/$REPO/releases/download/v$VERSION/$1" ||
            die "cannot download $1 of release v$VERSION"
    fi
}

listed_sum() { awk -v f="$1" '$2 == f || $2 == "*" f { print $1; exit }' "$TMP/assets/SHA256SUMS"; }

verify() {
    local want
    want=$(listed_sum "$1")
    [ -n "$want" ] || die "SHA256SUMS does not list $1"
    [ "$(sha "$TMP/assets/$1")" = "$want" ] || die "checksum mismatch for $1; nothing was changed"
}

put() { # put <source> <destination>: replace the destination in one rename, unless it already matches
    if [ -f "$2" ] && [ "$(sha "$2")" = "$(sha "$1")" ]; then return 0; fi
    [ ! -d "$2" ] || die "$2 is a directory"
    mkdir -p "$(dirname "$2")" || die "cannot create $(dirname "$2")"
    cp "$1" "$2.tmp" || die "cannot write $2.tmp"
    mv -f "$2.tmp" "$2" || die "cannot write $2"
}

write_state() {
    printf '%s\n' "$ALL" | js state-write "$STATE" "$CC" "$VERSION" "$TARGET_REF" "$TARGET" "$ROUTE" "$DISABLED" ||
        die "cannot write $STATE"
}

# --- arguments ---------------------------------------------------------------------------------------------

VERSION='' DRY=0 YES=0 ALLOW_LIVE=0
for arg in "$@"; do
    case $arg in
    --dry-run) DRY=1 ;;
    --yes) YES=1 ;;
    --allow-live) ALLOW_LIVE=1 ;;
    -h | --help) usage; exit 0 ;;
    -*) die "unknown option $arg" ;;
    *)
        [ -z "$VERSION" ] || die "more than one version given"
        VERSION=$arg
        ;;
    esac
done
[ -n "$VERSION" ] || { usage >&2; exit 2; }
VERSION=${VERSION#v}

TMP='' CHANGING=0 DONE=0 BAK='' MADE_DR=0 DR=''
# shellcheck disable=SC2317 # reached through the EXIT trap
cleanup() {
    local rc=$?
    # False positive: rm without -f reads stdin to confirm removing a write-protected file when stdin is a terminal;
    # /dev/null stops that prompt.
    # shellcheck disable=SC2217
    if [ -n "$TMP" ] && [ -d "$TMP" ]; then rm -r -- "$TMP" </dev/null || warn "could not remove $TMP"; fi
    if [ "$MADE_DR" = 1 ] && [ -d "$DR" ]; then rmdir "$DR" 2>/dev/null || true; fi
    if [ "$CHANGING" = 1 ] && [ "$DONE" = 0 ]; then
        printf '%s\n' "The upgrade did not finish." \
            "  data directory: $D" \
            "  backup of this run: ${BAK:-none}" \
            "  state file: $STATE" \
            "Fix the cause, then run the same command again to resume. Do not remove the marketplace or uninstall without --keep-data." \
            "If it cannot be finished: $WAYOUT" >&2
    fi
    exit "$rc"
}
trap cleanup EXIT

# --- pre-flight, local and read-only (L1-L9) ---------------------------------------------------------------

# L1: tools, version argument, paths, terminal.
for tool in claude node curl; do
    command -v "$tool" >/dev/null 2>&1 || die "$tool is not on PATH"
done
command -v sha256sum >/dev/null 2>&1 || command -v shasum >/dev/null 2>&1 || die "neither sha256sum nor shasum is on PATH"
[[ $VERSION =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] || die "not a version: $VERSION"
if lt "$VERSION" 0.2.0; then die "$VERSION is below 0.2.0; follow the manual route in plugin/README.md"; fi
[ -n "${HOME:-}" ] || die "HOME is not set"
DATA_HOME=${XDG_DATA_HOME:-$HOME/.local/share}
CC=${CLAUDE_CONFIG_DIR:-$HOME/.claude}
while [ "$CC" != / ] && [ "${CC%/}" != "$CC" ]; do CC=${CC%/}; done
case $DATA_HOME in /*) ;; *) die "XDG_DATA_HOME must be an absolute path" ;; esac
case $CC in /*) ;; *) die "CLAUDE_CONFIG_DIR must be an absolute path" ;; esac
DR=$DATA_HOME/decision-register
D=$CC/plugins/data/decision-register-decision-register
SETTINGS=$CC/settings.json
STATE=$DR/upgrade-state.json
CURRENT=$DR/current/register.mjs
TARGET_REF=${UPGRADE_REF:-v$VERSION}
ASSET_DIR=''
if [ -n "${UPGRADE_ASSET_DIR:-}" ]; then
    ASSET_DIR=$(CDPATH='' cd -- "$UPGRADE_ASSET_DIR" >/dev/null && pwd) || die "UPGRADE_ASSET_DIR is not a directory"
fi
if [ "$DRY" = 0 ] && [ "$YES" = 0 ] && [ ! -t 0 ]; then
    die "there is no terminal to confirm on; pass --yes"
fi

# A state file left by an unfinished run makes this run a resume.
RESUME=0 RECORDED='' RECORDED_OFF='' STATE_SERVER=''
if [ -e "$STATE" ]; then
    s_cc=$(js state-get "$STATE" configDir) || die "cannot read $STATE"
    s_version=$(js state-get "$STATE" version) || die "cannot read $STATE"
    s_ref=$(js state-get "$STATE" ref) || die "cannot read $STATE"
    STATE_SERVER=$(js state-get "$STATE" serverVersion) || die "cannot read $STATE"
    [ "$s_cc" = "$CC" ] ||
        die "$STATE records an unfinished upgrade of the config directory $s_cc, not $CC. Finish that one first, with CLAUDE_CONFIG_DIR=$s_cc. If it cannot be finished: $WAYOUT"
    if [ "$s_version" != "$VERSION" ] || [ "$s_ref" != "$TARGET_REF" ]; then
        die "$STATE records an unfinished upgrade to $s_version (ref $s_ref). Finish that one first. If it cannot be finished: $WAYOUT"
    fi
    RECORDED=$(js state-installs "$STATE") || die "cannot read $STATE"
    RECORDED_OFF=$(js state-disabled "$STATE") || die "cannot read $STATE"
    RESUME=1
    say "Resuming the unfinished upgrade recorded in $STATE."
fi

# L2: the marketplace must be the GitHub one.
market=$(list_market) || die "cannot list marketplaces"
IFS=$TAB read -r kind repo _ <<<"$market"
case $kind in
github) [ "$repo" = "$REPO" ] || die "L2: the $MARKET marketplace points at $repo, not $REPO" ;;
absent) [ "$RESUME" = 1 ] || die "L2: no $MARKET marketplace is configured; there is nothing to upgrade (install first: plugin/README.md)" ;;
*) die "L2: the $MARKET marketplace source is '$repo', not GitHub (a development machine?). Nothing was changed." ;;
esac

# L3: every install, and on a resume every recorded one.
LISTED=$(list_installs) || die "cannot list installs"
ALL=$(merge_installs "$LISTED" "$RECORDED")
[ -n "$ALL" ] || die "L3: no install of $PLUGIN is listed; there is nothing to upgrade"
check_dirs "$ALL"
# A recorded "disabled" stays: after a reinstall the listing says enabled.
off=$(off_installs "$LISTED") || die "L3: cannot tell which installs are disabled"
DISABLED=$(merge_installs "$RECORDED_OFF" "$off")

# L4: anything that would make `marketplace add` fail or be reverted.
[ ! -L "$SETTINGS" ] ||
    die "L4: $SETTINGS is a symlink. Make it a plain file for the upgrade (how the CLI writes through a symlink is not known)."
if command -v chezmoi >/dev/null 2>&1 && chezmoi source-path "$SETTINGS" </dev/null >/dev/null 2>&1; then
    rendered=$(chezmoi cat "$SETTINGS" </dev/null) || die "L4: $SETTINGS is chezmoi-managed and 'chezmoi cat' failed"
    pin=$(printf '%s' "$rendered" | js decl - "$TARGET_REF") || die "L4: cannot read the chezmoi source of $SETTINGS"
    case $pin in
    absent | match) ;;
    *) die "L4: the chezmoi source of $SETTINGS declares $pin for the marketplace. Change the source's pin to $TARGET_REF, but do not 'chezmoi apply' or start a Claude Code session until the upgrade finishes; apply afterwards." ;;
    esac
fi
if [ "$(uname -s)" = Darwin ]; then
    MANAGED='/Library/Application Support/ClaudeCode/managed-settings.json'
else
    MANAGED=/etc/claude-code/managed-settings.json
fi
MANAGED=${UPGRADE_MANAGED_SETTINGS:-$MANAGED}
pin=$(js decl "$MANAGED" "$TARGET_REF") || die "L4: cannot read $MANAGED"
case $pin in
absent | match) ;;
*) die "L4: the managed settings $MANAGED declare $pin for the marketplace; they must declare $TARGET_REF (or nothing) first" ;;
esac
FILES=$(project_files)
while IFS= read -r file; do
    [ -n "$file" ] || continue
    pin=$(js decl "$file" "$TARGET_REF") || die "L4: cannot read $file"
    case $pin in
    absent | match) ;;
    *) warn "$file declares $pin for the marketplace; it does not block the upgrade but will be stale" ;;
    esac
done <<<"$FILES"

# L5, L6: the data directory and the newest journal version in it.
HAVE_DATA=0 MAX_V=0
if [ -d "$D" ]; then
    HAVE_DATA=1
    MAX_V=$(js maxv "$D") || die "L6: cannot read the journals under $D"
else
    say "No data yet at $D; there is nothing to back up."
fi

# L7: a running server that holds an interview.
say "Close all Claude Code sessions before the upgrade, and restart them afterwards. A session with no open interview is not detected."
if [ "$HAVE_DATA" = 1 ]; then
    live=$(js livepids "$D") || die "L7: cannot check the pid files under $D"
    if [ -n "$live" ]; then
        if [ "$ALLOW_LIVE" = 1 ]; then
            warn "going on although a running server holds an interview (--allow-live): $live"
        else
            die "L7: a running server holds an interview. Close its session, or pass --allow-live. Pid files: $live"
        fi
    fi
fi

# L8: what decides which server a session starts.
BUNDLES=$(env_sources REGISTER_TS_BUNDLE) || die "L8: cannot read the settings"
IMPLS=$(env_sources REGISTER_IMPL) || die "L8: cannot read the settings"

# L9: only the TypeScript implementation exists.
while IFS=$TAB read -r where value; do
    if [ -z "$where" ] || [ "$value" = ts ]; then continue; fi
    die "L9: REGISTER_IMPL is '$value' ($where); remove it, so that the register is not switched off"
done <<<"$IMPLS"

# --- pre-flight, download (D1-D3) --------------------------------------------------------------------------

# D1: download into a new temporary directory and verify.
[ -d "$DR" ] || MADE_DR=1
mkdir -p "$DR" || die "cannot create $DR"
TMP=$(mktemp -d "$DR/.upgrade.XXXXXX") || die "cannot create a temporary directory under $DR"
mkdir "$TMP/assets" "$TMP/cwd" "$TMP/probe-data" "$TMP/probe-project"
fetch SHA256SUMS
fetch register.mjs
verify register.mjs
# releases before 0.3.0 publish no upgrade.sh
if [ -n "$(listed_sum upgrade.sh)" ]; then
    fetch upgrade.sh
    verify upgrade.sh
fi

# D2: what the verified bundle is. It is never run against the real data directory.
res=$(probe node "$TMP/assets/register.mjs") || die "D2: the downloaded register.mjs does not answer"
IFS=$TAB read -r TARGET SCHEMA <<<"$res"
[[ $TARGET =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] || die "D2: the downloaded server reports no usable version"
[[ $SCHEMA =~ ^[0-9]+$ ]] || die "D2: the downloaded server reports no journal schema"
[ "$SCHEMA" -ge "$MAX_V" ] ||
    die "D2: server $TARGET reads journal schema $SCHEMA, but your journals use $MAX_V; choose a newer version"
if lt "$TARGET" 0.2.0; then die "D2: the downloaded server is $TARGET, below 0.2.0"; fi
if [ "$RESUME" = 1 ] && [ "$STATE_SERVER" != "$TARGET" ]; then
    die "D2: the unfinished upgrade was to server $STATE_SERVER, but the download is $TARGET. If it cannot be finished: $WAYOUT"
fi

# D3: the route, decided in the launcher's order: REGISTER_TS_BUNDLE, current/, PATH.
bundle_advice() { # <where>
    local line="\"REGISTER_TS_BUNDLE\": \"$CURRENT\""
    if lt "$TARGET" 0.3.0; then line="\"REGISTER_TS_BUNDLE\": \"<a register.mjs of version $TARGET>\""; fi
    if [ "$1" = shell ]; then
        say "unset REGISTER_TS_BUNDLE in your shell, or set it to the value in: $line"
    else
        say "in the env block of $1, remove the REGISTER_TS_BUNDLE line or change it to: $line"
    fi
}
GLOBAL_BUNDLE='' WANTS_CURRENT=0
while IFS=$TAB read -r where value; do
    [ -n "$where" ] || continue
    # in order of precedence: user settings win over the shell, managed settings (listed last) over both
    if [ "$where" = shell ] || [ "$where" = "$SETTINGS" ] || [ "$where" = "$MANAGED" ]; then GLOBAL_BUNDLE=$value; fi
    if [ "$value" = "$CURRENT" ]; then
        WANTS_CURRENT=1
    else
        have=$(bundle_version "$value")
        [ "$have" = "$TARGET" ] ||
            die "D3: REGISTER_TS_BUNDLE ($where) is $value: $(found "$have"), not $TARGET. To go on, $(bundle_advice "$where")"
    fi
done <<<"$BUNDLES"
if [ "$WANTS_CURRENT" = 1 ]; then
    ROUTE=default
elif [ -n "$GLOBAL_BUNDLE" ]; then
    ROUTE=variable
elif [ -f "$CURRENT" ]; then
    ROUTE=default
else
    on_path=$(path_bundle)
    if [ -z "$on_path" ]; then
        ROUTE=default
    else
        have=$(bundle_version "$on_path")
        [ "$have" = "$TARGET" ] ||
            die "D3: the register.mjs on PATH ($on_path): $(found "$have"), not $TARGET. Upgrade it first (mise users: set the version in mise.toml and run 'mise install'), then run this again."
        ROUTE=path
    fi
fi
if [ "$ROUTE" = default ] && lt "$TARGET" 0.3.0; then
    die "D3: a $TARGET launcher does not look in $DR/current/. Put a $TARGET register.mjs on PATH, or point REGISTER_TS_BUNDLE at one, then run this again."
fi

say "Target: server $TARGET, marketplace ref $TARGET_REF, route: $ROUTE."
say "Installs:"
while IFS=$TAB read -r scope dir; do
    note=''
    if grep -Fxq -- "$scope$TAB$dir" <<<"$DISABLED"; then note=' (disabled; stays disabled)'; fi
    say "  $scope ${dir}$note"
done <<<"$ALL"

if [ "$DRY" = 1 ]; then
    say "Dry run. An upgrade would:"
    [ "$HAVE_DATA" = 0 ] || say "  back up $D under $DR/backups/"
    [ "$ROUTE" != default ] || say "  write $DR/$TARGET/register.mjs and $CURRENT"
    say "  uninstall each install with --keep-data, move the marketplace to $TARGET_REF, and install again"
    say "Nothing was changed."
    exit 0
fi
if [ "$YES" = 0 ]; then
    read -r -p "Proceed? [y/N] " answer || answer=''
    case $answer in
    y | Y | yes) ;;
    *) die "not confirmed; nothing was changed" ;;
    esac
fi

# --- changes (C1-C9) ---------------------------------------------------------------------------------------

# C1: record what is being done, before anything changes.
CHANGING=1
write_state

# C2: back up the data directory. Backups are never deleted.
if [ "$HAVE_DATA" = 1 ]; then
    new=$DR/backups/$(date -u +%Y%m%dT%H%M%SZ)-$$
    { mkdir -p "$new" && cp -a "$D/." "$new/"; } || die "C2: the backup of $D failed; $new is incomplete, do not restore from it"
    BAK=$new
    say "Backup: $BAK"
fi

# C3: the default install, before the plugin is swapped.
if [ "$ROUTE" = default ]; then
    put "$TMP/assets/register.mjs" "$DR/$TARGET/register.mjs"
    put "$TMP/assets/register.mjs" "$CURRENT"
fi

# C4: uninstall every listed install, keeping the data.
LISTED=$(list_installs) || die "C4: cannot list installs"
ALL=$(merge_installs "$ALL" "$LISTED")
check_dirs "$ALL"
off=$(off_installs "$LISTED") || die "C4: cannot tell which installs are disabled"
DISABLED=$(merge_installs "$DISABLED" "$off")
write_state
while IFS=$TAB read -r scope dir; do
    [ -n "$scope" ] || continue
    in_scope "$scope" "$dir" plugin uninstall "$PLUGIN" --scope "$scope" --keep-data ||
        die "C4: uninstall of the $scope install failed ${dir}"
done <<<"$LISTED"

# C5: removing the marketplace while an install remains deletes the data.
left=$(list_installs) || die "C5: cannot list installs; the marketplace was not removed"
[ -z "$left" ] || die "C5: an install is still listed, so the marketplace was not removed: $left"

# C6: the marketplace at the target ref.
market=$(list_market) || die "C6: cannot list marketplaces"
IFS=$TAB read -r kind repo ref <<<"$market"
add=0
case $kind in
absent) add=1 ;;
github)
    [ "$repo" = "$REPO" ] || die "C6: the $MARKET marketplace points at $repo, not $REPO"
    if [ "$ref" != "$TARGET_REF" ]; then
        in_scope user '' plugin marketplace remove "$MARKET" || die "C6: 'marketplace remove' failed"
        add=1
    fi
    ;;
*) die "C6: the $MARKET marketplace source is '$repo', not GitHub" ;;
esac
if [ "$add" = 1 ]; then
    in_scope user '' plugin marketplace add "$REPO@$TARGET_REF" || die "C6: 'marketplace add $REPO@$TARGET_REF' failed"
fi
pin=$(js decl "$SETTINGS" "$TARGET_REF") || die "C6: cannot read $SETTINGS"
[ "$pin" = match ] ||
    die "C6: $SETTINGS declares '$pin' for the marketplace, not $TARGET_REF. Something rewrites it (a configuration manager?). Stop that, then run this again. Your data is kept; backup: ${BAK:-none}; state: $STATE."

# C7: install again at every recorded scope, and disable again what was disabled. Each is disabled straight after
# its install: the CLI refuses once another scope of the same directory has turned the plugin off.
UNDONE=''
LISTED=$(list_installs) || die "C7: cannot list installs"
while IFS=$TAB read -r scope dir; do
    [ -n "$scope" ] || continue
    if ! grep -Fxq -- "$scope$TAB$dir" <<<"$LISTED"; then
        in_scope "$scope" "$dir" plugin install "$PLUGIN" --scope "$scope" ||
            die "C7: install at $scope scope failed ${dir}"
    fi
    if grep -Fxq -- "$scope$TAB$dir" <<<"$DISABLED"; then disable_again "$scope" "$dir"; fi
done <<<"$ALL"
[ -z "$UNDONE" ] || die "C7: installed again, but could not disable what was disabled before. Run:$UNDONE
then run this again. If the CLI says it is already disabled, another settings file of that directory turns it off: remove that line, run this again, and put it back."

# C8: the installed launcher must reach the target server.
json=$(claude_ro plugin list --json) || die "C8: cannot list installs"
launchers=$(printf '%s' "$json" | js launchers) || die "C8: cannot find the installed launcher"
[ -n "$launchers" ] || die "C8: no install is listed after installing"
while IFS= read -r launcher; do
    res=$(
        unset REGISTER_IMPL REGISTER_TS_BUNDLE
        if [ -n "$GLOBAL_BUNDLE" ]; then export REGISTER_TS_BUNDLE="$GLOBAL_BUNDLE"; fi
        probe "$launcher"
    ) || die "C8: the installed launcher $launcher does not answer"
    [ "${res%%"$TAB"*}" = "$TARGET" ] ||
        die "C8: the installed launcher reaches server '${res%%"$TAB"*}', not $TARGET"
done <<<"$launchers"

# C9: done.
rm -- "$STATE" || die "C9: cannot delete $STATE"
DONE=1
say "Upgraded to $TARGET."
say "- Restart all Claude Code sessions."
[ -z "$DISABLED" ] || say "- Disabled before the upgrade, and disabled again: $(tr '\t\n' ' ;' <<<"$DISABLED")"
say "- Restore anything suspended before the upgrade with /decision-register:restore <id>."
[ -z "$BAK" ] || say "- Backup of the data directory (kept): $BAK"
say "- Settings of projects with no listed install were not checked."
say "- A configuration manager that restores an old marketplace pin reverts the marketplace at the next session."
say "- XDG_DATA_HOME must be the same in the environment Claude Code starts from (here: ${XDG_DATA_HOME:-unset})."
