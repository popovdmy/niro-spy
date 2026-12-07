#!/usr/bin/env bash
# Build the app for GitHub Pages (served under /<repo>/) and push it to the gh-pages branch.
# Usage: scripts/deploy-gh-pages.sh            (repo name is taken from the origin remote)
set -euo pipefail

cd "$(dirname "$0")/.."

# Override with DEPLOY_REMOTE (e.g. an https URL) if origin is not pushable.
REMOTE_URL="${DEPLOY_REMOTE:-$(git remote get-url origin)}"
REPO_NAME="$(basename -s .git "$REMOTE_URL")"
COMMIT="$(git rev-parse --short HEAD)"

BASE_PATH="/${REPO_NAME}" npm run build

# SPA fallback: GitHub Pages serves 404.html for unknown paths (deep links like /analytics).
cp build/index.html build/404.html
touch build/.nojekyll

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT
cp -r build/. "$TMP_DIR"

cd "$TMP_DIR"
git init -q -b gh-pages
git add -A
git commit -q -m "Deploy ${COMMIT}"
git push -f "$REMOTE_URL" gh-pages

echo "Deployed ${COMMIT} to gh-pages"
