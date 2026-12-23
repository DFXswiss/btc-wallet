#!/usr/bin/env bash
# agent-resources: cpus=8
#
# Builds the unsigned Android release (APK + AAB) of one release tag inside the
# pinned container of scripts/reproducible/Dockerfile. Run it through
# scripts/reproducible/build.sh; see docs/reproducible-builds.md.
#
# Inputs (environment):
#   RELEASE_TAG     vX.Y.Z tag to build (required)
#   SRC             git repository to clone the tag from (default /src)
#   OUT             directory for the outputs (default /out)
#   BREEZ_API_KEY   optional; the key the published app embeds (see the doc)
set -euo pipefail

: "${RELEASE_TAG:?set RELEASE_TAG to the vX.Y.Z tag to build}"
SRC="${SRC:-/src}"
OUT="${OUT:-/out}"
# Fixed build path, so nothing derived from the caller's checkout location can
# leak into the outputs even if a tool records an absolute path.
WORK="${WORK:-/build/btc-wallet}"

# A full clone of the tag: scripts/release-notes.sh reads the commit log since the
# previous tag into release-notes.json, which is bundled into the app.
rm -rf "$WORK"
git -c advice.detachedHead=false clone --quiet --no-local "$SRC" "$WORK"
cd "$WORK"
git -c advice.detachedHead=false checkout --quiet "refs/tags/$RELEASE_TAG"

# The tag's own version generator, as the release workflow runs it.
INFO="$(bash scripts/release-version.sh "$RELEASE_TAG")"
VERSION_NAME="$(echo "$INFO" | sed -n 's/^marketing_version=//p')"
VERSION_CODE="$(echo "$INFO" | sed -n 's/^version_code=//p')"
[ "$VERSION_CODE" != "0" ] || { echo "RELEASE_TAG must be a vX.Y.Z release tag" >&2; exit 1; }

# The release workflow runs on the tag push, so GITHUB_REF_NAME is the tag; it ends
# up in current-branch.json (About screen).
export GITHUB_REF_NAME="$RELEASE_TAG"
unset GITHUB_HEAD_REF

# Same install as the release workflow (npm ci --omit=dev runs the postinstall
# that writes release-notes.json and current-branch.json).
npm ci --omit=dev --no-audit --no-fund

# react-native-config reads ENVFILE; like the release, point it at a temporary copy
# of .env.prd with BREEZ_API_KEY appended.
ENVFILE_PATH="$(mktemp /tmp/repro-env.XXXXXX)"
cp .env.prd "$ENVFILE_PATH"
if [ -n "${BREEZ_API_KEY:-}" ]; then
  printf '\nBREEZ_API_KEY=%s\n' "$BREEZ_API_KEY" >> "$ENVFILE_PATH"
else
  echo "WARNING: BREEZ_API_KEY is not set. The published app embeds it in BuildConfig and" >&2
  echo "resources.arsc, so those files (and the dex/baseline.prof that hold them) will differ." >&2
fi
export ENVFILE="$ENVFILE_PATH"

# No Sentry upload: it needs a token and does not change the app's bytes.
export SENTRY_DISABLE_AUTO_UPLOAD=true

cd android
./gradlew --no-daemon --console=plain \
  -PMYAPP_VERSION_CODE="$VERSION_CODE" -PMYAPP_VERSION_NAME="$VERSION_NAME" \
  assembleRelease bundleRelease
cd ..

mkdir -p "$OUT"
cp android/app/build/outputs/apk/release/app-release-unsigned.apk "$OUT/app-release-unsigned.apk"
cp android/app/build/outputs/bundle/release/app-release.aab "$OUT/app-release.aab"
cp release-notes.json current-branch.json "$OUT/"
(cd "$OUT" && sha256sum app-release-unsigned.apk app-release.aab > SHA256SUMS)
rm -f "$ENVFILE_PATH"
echo "Built $RELEASE_TAG (versionCode $VERSION_CODE) into $OUT"
