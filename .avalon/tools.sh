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
