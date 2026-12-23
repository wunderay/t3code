#!/usr/bin/env bash
# Merges the official main into this fork's main with a real git merge, run
# daily by fork-upstream-sync.yml. A clean merge is pushed to main, where CI
# and fork-release.yml release it. A conflicting one becomes the pull request
# upstream-sync -> main, the official main as it is, for GitHub's own conflict
# editor or a local `git merge`; merging it with a merge commit keeps the
# official history in main, so the next merge starts from there.
#
# .avalon/upstream.rev names the official commit this fork's files are at. A
# publish from Avalon brings files without their history, the first one and any
# that holds an official merge made in Avalon, so a run first joins the history
# at that commit, keeping the files. It then sets the file to the newest
# official commit main holds, which ci-changes diffs against and Avalon reads.
#
# Run from a full clone at main whose origin accepts pushes, including to
# .github/workflows/. UPSTREAM_URL overrides the official repository (tests).
set -euo pipefail
upstream=${UPSTREAM_URL:-https://github.com/pingdotgg/t3code}
branch=upstream-sync
summary=${GITHUB_STEP_SUMMARY:-/dev/stdout}
git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"

git fetch -q --no-tags "$upstream" main
up=$(git rev-parse FETCH_HEAD)
start=$(git rev-parse HEAD)

rev=$(tr -d '[:space:]' <.avalon/upstream.rev)
git cat-file -e "$rev^{commit}" 2>/dev/null || git fetch -q --no-tags "$upstream" "$rev"
if ! git merge-base --is-ancestor "$rev" HEAD; then
  git merge -q -s ours --allow-unrelated-histories -m "Join the official history at ${rev:0:9}" "$rev"
fi

# Exit 1 when the file already names it.
record() {
  local rev
  rev=$(git merge-base HEAD "$up")
  [ "$(tr -d '[:space:]' <.avalon/upstream.rev)" != "$rev" ] || return 1
  echo "$rev" >.avalon/upstream.rev
  git add .avalon/upstream.rev
}

if git merge-base --is-ancestor "$up" HEAD; then
  echo "Up to date with the official main at ${up:0:9}." >>"$summary"
elif out=$(git merge -q --no-edit -m "Merge the official main at ${up:0:9}" "$up" 2>&1); then
  if record; then git commit -q --amend --no-edit; fi
  echo "Merged the official main at ${up:0:9} cleanly." >>"$summary"
else
  conflicts=$(git diff --name-only --diff-filter=U)
  [ -n "$conflicts" ] || { echo "$out" >&2; exit 1; }
  git merge --abort
  # GitHub needs the history join on remote main before it can compare the
  # official branch and open a pull request for the first conflicting sync.
  if [ "$(git rev-parse HEAD)" != "$start" ]; then
    git push -q origin HEAD:main
    start=$(git rev-parse HEAD)
  fi

  # A resolution pushed to the branch is someone's work: overwritten only
  # once main holds it, as after its pull request merged.
  lease=()
  if old=$(git ls-remote --exit-code origin "refs/heads/$branch" | cut -f1) &&
    git fetch -q origin "$old" && git merge-base --is-ancestor "$old" HEAD; then
    lease=(--force-with-lease="refs/heads/$branch:$old")
  fi
  if git push -q "${lease[@]}" origin "$up:refs/heads/$branch" 2>/dev/null; then
    echo "Conflicts: $branch is at the official main ${up:0:9}." >>"$summary"
  else
    echo "Conflicts: $branch holds a resolution in progress; not moved to ${up:0:9}." >>"$summary"
  fi
  if [ -z "$(gh pr list --state open --head "$branch" --json number --jq '.[].number')" ]; then
    body=$(mktemp)
    {
      printf 'The official main does not merge cleanly into `main`. These files conflict:\n\n'
      sed 's/^/- `/; s/$/`/' <<<"$conflicts"
      printf '\nResolve them here with **Resolve conflicts**, or locally: `git merge origin/%s`, fix, push to `%s`.\n' "$branch" "$branch"
      printf '\n**Merge with a merge commit**, never squash or rebase: main must keep the official commits, or the next sync merges them again.\n'
    } >"$body"
    gh pr create --base main --head "$branch" --title "Merge the official main" --body-file "$body"
  fi
fi

# After a merged sync pull request, or on the first join, the file lags.
if record; then git commit -q -m "Record the official main at $(cut -c1-9 .avalon/upstream.rev)"; fi
if [ "$(git rev-parse HEAD)" != "$start" ]; then git push -q origin HEAD:main; fi
