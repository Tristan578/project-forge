#!/usr/bin/env bash
# upload-player-to-r2.sh
# Upload a build of the published-game player that `web/scripts/build-player.cjs` has made.
#
# cd.yml builds it in a step of its own without secrets, runs this, and then checks the
# host (scripts/check-player-host.mjs). It never deletes an old build: a rollback of the
# site needs the one it was deployed with.
#
# Setup: docs/operations/player-host.md
set -euo pipefail

: "${PLAYER_BUILD:?PLAYER_BUILD is required}"
: "${R2_ACCOUNT_ID:?R2_ACCOUNT_ID is required}"
AWS="${AWS_CLI:-aws}"
BUCKET="${PLAYER_R2_BUCKET:-spawnforge-player}"
SOURCE="${PLAYER_DIST:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/web/player-dist}/$PLAYER_BUILD"

if ! [[ "$PLAYER_BUILD" =~ ^[0-9a-f]{40}$ ]]; then
  echo "::error::upload-player: PLAYER_BUILD must be a full commit id" >&2
  exit 1
fi

# The same advice as in scripts/check-player-host.mjs.
STOP="Every production deployment stops here while the repository variable PLAYER_ORIGIN is set. To deploy before this is fixed, delete that variable: games then run in our own page. See docs/operations/player-host.md."
if [ -z "${AWS_ACCESS_KEY_ID:-}" ] || [ -z "${AWS_SECRET_ACCESS_KEY:-}" ]; then
  echo "::error::upload-player: the secrets PLAYER_R2_ACCESS_KEY_ID and PLAYER_R2_SECRET_ACCESS_KEY are not both set. $STOP" >&2
  exit 1
fi

for file in script-worker.js player.js player.css index.html; do
  if ! "$AWS" s3 cp "$SOURCE/$file" "s3://$BUCKET/$PLAYER_BUILD/$file" \
    --endpoint-url "https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com" --no-progress; then
    echo "::error::upload-player: $file could not be uploaded to $BUCKET. Check that the build exists and that the key in PLAYER_R2_ACCESS_KEY_ID may write to that bucket. $STOP" >&2
    exit 1
  fi
done
