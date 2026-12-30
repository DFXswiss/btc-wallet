#!/bin/sh
# Prints the branch or tag name, as a JSON string, that the About screen shows.
# The result is bundled into index.android.bundle / main.jsbundle, so it must be
# the same on every machine that builds the same release tag (issue #169).

if [ -n "$GITHUB_REF_NAME" ]; then
  echo "\"$GITHUB_REF_NAME\""
  exit
fi

if [ -n "$GITHUB_HEAD_REF" ]; then
  echo \"$GITHUB_HEAD_REF\"
  exit
fi

# A checkout of a release tag (detached HEAD) names the tag, exactly as the
# release workflow does through GITHUB_REF_NAME. Without this, the decoration
# below reads "(HEAD, tag: vX.Y.Z, ...)" and yields the literal "tag:".
TAG=`git describe --tags --exact-match HEAD 2>/dev/null | head -n 1`
if [ -n "$TAG" ]; then
  echo \"$TAG\"
  exit
fi

BRANCH1=`git log -n 1 --pretty=%d HEAD | awk '{print $2}' | sed 's/origin\///' | sed 's/)//'`
if [ "$BRANCH1" = '->' ]
then
  BRANCH1=`git rev-parse --abbrev-ref HEAD`
fi

echo \"$BRANCH1\"
