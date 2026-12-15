#!/usr/bin/env bash
# Build the app for GitHub Pages (served under /<repo>/) and push it to the gh-pages branch.
# Usage: scripts/deploy-gh-pages.sh            (repo name is taken from the origin remote)
set -euo pipefail

cd "$(dirname "$0")/.."

# Override with DEPLOY_REMOTE (e.g. an https URL) if origin is not pushable.
REMOTE_URL="${DEPLOY_REMOTE:-$(git remote get-url origin)}"
REPO_NAME="$(basename -s .git "$REMOTE_URL")"
COMMIT="$(git rev-parse --short HEAD)"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT
git clone -q --depth 1 --branch gh-pages --single-branch "$REMOTE_URL" "$TMP_DIR"

BASE_PATH="/${REPO_NAME}" npm run build

# SPA fallback for deep links. Keep existing hashed assets for installed clients.
cp build/index.html build/404.html
touch build/.nojekyll
cp -r build/. "$TMP_DIR"

git -C "$TMP_DIR" add -A
if git -C "$TMP_DIR" diff --cached --quiet; then
	echo "GitHub Pages already serves this build"
	exit 0
fi
git -C "$TMP_DIR" commit -q -m "Deploy ${COMMIT}"
git -C "$TMP_DIR" push origin HEAD:gh-pages

echo "Deployed ${COMMIT} to gh-pages"
