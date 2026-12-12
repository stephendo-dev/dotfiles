#!/bin/sh
# Commit and push Herdr config changes to this dotfiles repo.
# ~/.config/herdr-app is a symlink to .config/herdr-app here, so Herdr's edits land in git directly.
# Usage: scripts/herdr-sync.sh ["commit message"]
set -eu

repo=$(cd "$(dirname "$0")/.." && pwd)
dir=.config/herdr-app
msg=${1:-"chore(herdr): sync config"}

git -C "$repo" add -A "$dir"
if git -C "$repo" diff --cached --quiet -- "$dir"; then
  echo "herdr-sync: nothing changed in $dir"
  exit 0
fi

git -C "$repo" diff --cached --stat -- "$dir"
git -C "$repo" commit -q -m "$msg" -- "$dir"
git -C "$repo" pull -q --rebase origin main
git -C "$repo" push -q origin main
echo "herdr-sync: pushed $(git -C "$repo" rev-parse --short HEAD) to origin/main"
