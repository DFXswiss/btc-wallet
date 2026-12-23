#!/usr/bin/env bash
# agent-resources: cpus=8
#
# Reproduces the Android release of one tag in the pinned container and writes the
# unsigned APK + AAB to ./reproducible-out/<tag>/. See docs/reproducible-builds.md.
#
# Usage: scripts/reproducible/build.sh vX.Y.Z
#   BREEZ_API_KEY (optional) is passed into the container, see the doc.
#   CONTAINER_ENGINE (optional) docker (default) or podman.
set -euo pipefail

TAG="${1:?usage: $0 vX.Y.Z}"
ENGINE="${CONTAINER_ENGINE:-docker}"
REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT_DIR="$REPO_ROOT/reproducible-out/$TAG"
IMAGE="btc-wallet-android-build:$(sha256sum "$REPO_ROOT/scripts/reproducible/Dockerfile" | cut -c1-12)"

git -C "$REPO_ROOT" rev-parse --verify --quiet "refs/tags/$TAG" >/dev/null \
  || { echo "Tag $TAG is not in $REPO_ROOT; run: git fetch --tags" >&2; exit 1; }
[ "$(git -C "$REPO_ROOT" rev-parse --is-shallow-repository)" = "false" ] \
  || { echo "$REPO_ROOT is a shallow clone; run: git fetch --unshallow --tags" >&2; exit 1; }

# The tools in the image (NDK, hermesc, aapt2) are linux/amd64 binaries.
"$ENGINE" build --platform linux/amd64 -t "$IMAGE" -f "$REPO_ROOT/scripts/reproducible/Dockerfile" "$REPO_ROOT/scripts/reproducible"

mkdir -p "$OUT_DIR"
ENV_ARGS=(-e "RELEASE_TAG=$TAG")
[ -n "${BREEZ_API_KEY:-}" ] && ENV_ARGS+=(-e BREEZ_API_KEY)

# The image always comes from this checkout's Dockerfile. The in-container build
# script comes from the tag when the tag has one; a tag older than this script uses
# this checkout's copy, and the build says so.
"$ENGINE" run --rm --platform linux/amd64 \
  "${ENV_ARGS[@]}" \
  -v "$REPO_ROOT:/src:ro" \
  -v "$OUT_DIR:/out" \
  "$IMAGE" \
  bash -c 'git config --global --add safe.directory "*"
    if git -C /src show "refs/tags/$RELEASE_TAG:scripts/reproducible/build-in-container.sh" > /tmp/build-in-container.sh 2>/dev/null; then
      echo "Using build-in-container.sh of $RELEASE_TAG"
    else
      echo "WARNING: $RELEASE_TAG has no scripts/reproducible/build-in-container.sh; using the copy of this checkout" >&2
      cp /src/scripts/reproducible/build-in-container.sh /tmp/build-in-container.sh
    fi
    bash /tmp/build-in-container.sh'

echo "Outputs: $OUT_DIR"
