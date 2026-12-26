#!/usr/bin/env bash
set -euo pipefail

version=$1
summary=$2
branch=t3-nightly
bot="41898282+github-actions[bot]@users.noreply.github.com"
title="Update T3 Code to $version"

ours() {
  gh pr list --head "$branch" --state "$1" --json number,headRefOid,isCrossRepository --jq "[.[] | select(.isCrossRepository | not)] | $2"
}

pushed=""
if git fetch -q --depth 1 origin "$branch" 2>/dev/null; then pushed=$(git rev-parse FETCH_HEAD); fi
open=$(ours open '.[0].number // empty')

if [ -n "$open" ] && [ -n "$pushed" ] && [ "$(git show -s --format=%ae "$pushed")" != "$bot" ]; then
  echo "::notice::Pull request #$open has commits from a person. Nightly updates will resume after you merge or close it."
  exit 0
fi

if [ -n "$pushed" ] && [ "$(git show "$pushed:T3_PIN")" = "$(cat T3_PIN)" ]; then
  if [ "$(ours all "any(.headRefOid == \"$pushed\")")" = true ]; then
    echo "$branch already proposed $version"
    exit 0
  fi
else
  git config user.name "github-actions[bot]"
  git config user.email "$bot"
  git switch -qC "$branch"
  git commit -qm "$title"
  git push -q --force-with-lease="$branch:$pushed" origin "$branch"
fi

if [ -n "$open" ]; then gh pr edit "$open" --title "$title" --body-file "$summary"
else gh pr create --base "${GITHUB_REF_NAME:-main}" --head "$branch" --title "$title" --body-file "$summary"; fi
gh workflow run ci.yml --ref "$branch"
