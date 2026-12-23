# Sourced by setup and ci: where Vite+ and the Node.js it manages live.
# One folder for every worktree of the repository, in git's shared folder:
# Windows Firewall approves a program by its path, and a node.exe inside each
# worktree asked for that approval again in each (the owner, 2026-12-10).
# Still this project's own, so another project's or the machine's vp version
# never decides this one. Under info/, which a sandboxed thread may read but
# not write: the gate runs this node outside the sandbox, in every checkout.
# Without git, inside the project as before.
if common=$(git rev-parse --git-common-dir 2>/dev/null); then
  VP_HOME="$(cd "$common" && pwd)/info/avalon-tools/t3code/vite-plus"
else
  VP_HOME="$PWD/.tools/vite-plus"
fi
export VP_HOME
export PATH="$VP_HOME/bin:$PATH"
# Worktrees share the install: one whose setup ran on another pin must not
# decide the version this one is checked with.
vp_pin=$(sed -nE 's/^  vite-plus: ([0-9][^ ]*)$/\1/p' pnpm-workspace.yaml)
vp_matches_pin() {
  [ "$("$VP_HOME/bin/vp" --version 2>/dev/null | head -n1)" = "vp v$vp_pin" ]
}

# logged <command...>: its output in one piece when it ends, for what runs side by side.
export LOCK="$PWD/.avalon/tools.sh"
logged() {
  local log rc=0
  log=$(mktemp)
  "$@" > "$log" 2>&1 || rc=$?
  flock "$LOCK" cat "$log" 2>/dev/null || cat "$log" # no flock on macOS
  rm -f "$log"
  return "$rc"
}
export -f logged
# Up to four test runs at a time, fewer when each could not get 3 GB of what is free.
slots() {
  local free=4 kb
  kb=$(awk '/^MemAvailable:/ { print $2 }' /proc/meminfo 2>/dev/null || true)
  [ -z "$kb" ] || free=$((kb / 3000000))
  echo "$((free < 1 ? 1 : free > 4 ? 4 : free))"
}
# as_runner <command...>: on a machine as the tests expect it, the official CI's. A cloud container
# runs as root, whom permission bits do not stop, and adds its own certificates and git rewrites:
# six server tests (theme, storageCleanup, outboundHttp, ...) failed there for just that.
as_runner() {
  local caps=-dac_override,-dac_read_search drop=()
  if [ "$(id -u)" = 0 ] && setpriv --bounding-set="$caps" --inh-caps="$caps" true 2>/dev/null; then
    drop=(setpriv --bounding-set="$caps" --inh-caps="$caps")
  fi
  env -u GIT_CONFIG_COUNT -u NODE_OPTIONS -u NODE_EXTRA_CA_CERTS -u SSL_CERT_FILE "${drop[@]}" "$@"
}
# server_tests <files of apps/server...>: a process for each, as the official CI runs them
# (test:cached), the largest first.
server_tests() {
  (cd apps/server && ls -S -- "$@" | as_runner xargs -P "$(slots)" -I{} bash -c 'logged vp test run --passWithNoTests "$1"' _ {})
}
