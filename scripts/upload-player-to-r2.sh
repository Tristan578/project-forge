#!/usr/bin/env bash
# upload-player-to-r2.sh
# Build the published-game player, upload it, and check that its host serves it.
#
# cd.yml runs this before the site is deployed, and gives the deployment the build id
# only when it succeeds, so the site never refers to a player that is not there. It never
# deletes an old build: a rollback of the site needs the one it was deployed with.
#
# Setup: docs/operations/player-host.md
set -euo pipefail

: "${PLAYER_ORIGIN:?PLAYER_ORIGIN is required}"
: "${PLAYER_BUILD:?PLAYER_BUILD is required}"
: "${R2_ACCOUNT_ID:?R2_ACCOUNT_ID is required}"
: "${AWS_ACCESS_KEY_ID:?AWS_ACCESS_KEY_ID is required}"
: "${AWS_SECRET_ACCESS_KEY:?AWS_SECRET_ACCESS_KEY is required}"
AWS="${AWS_CLI:-aws}"
CURL="${CURL_CLI:-curl}"
BUCKET="${PLAYER_R2_BUCKET:-spawnforge-player}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

fail() {
  echo "::error::upload-player: $1" >&2
  exit 1
}

if ! [[ "$PLAYER_BUILD" =~ ^[0-9a-f]{40}$ ]]; then
  fail "PLAYER_BUILD must be a full commit id"
fi

(cd "$ROOT/web" && node scripts/build-player.cjs "$PLAYER_BUILD")

for file in script-worker.js player.js player.css index.html; do
  "$AWS" s3 cp "$ROOT/web/player-dist/$PLAYER_BUILD/$file" "s3://$BUCKET/$PLAYER_BUILD/$file" \
    --endpoint-url "https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com" --no-progress
done

# The host's answers decide what a game can reach, so look at them and not at the bucket.
headers_of() {
  "$CURL" -fsS --max-time 20 --retry 3 -o /dev/null -D - "$@" | tr -d '\r' | tr '[:upper:]' '[:lower:]'
}

page="$(headers_of "$PLAYER_ORIGIN/$PLAYER_BUILD/index.html")" || fail "the host does not serve the page of this build"
policy="$(grep '^content-security-policy:' <<<"$page" || true)"
if ! grep -q "frame-ancestors https://" <<<"$policy"; then
  fail "the host lets no site of ours frame the player: check SITE_ORIGINS in infra/player-host/wrangler.toml"
fi

worker="$(headers_of "$PLAYER_ORIGIN/$PLAYER_BUILD/script-worker.js")" || fail "the host does not serve the script worker"
if ! grep '^content-security-policy:' <<<"$worker" | grep -q "connect-src 'none'"; then
  fail "the script worker is served without the policy that keeps it off the network"
fi

# The player loads the engine from another origin, which has to allow it.
engine="$(sed -n "s/.*connect-src 'self' \(https:[^ ;]*\).*/\1/p" <<<"$policy")"
if [ -z "$engine" ]; then
  fail "the host names no engine origin: check ENGINE_ORIGIN in infra/player-host/wrangler.toml"
fi
glue="$(headers_of -H "Origin: $PLAYER_ORIGIN" "$engine/$PLAYER_BUILD/engine-pkg-webgl2/forge_engine.js")" \
  || fail "$engine does not serve the engine of this build"
allowed="$(sed -n 's/^access-control-allow-origin: *//p' <<<"$glue")"
if [ "$allowed" != '*' ] && [ "$allowed" != "$PLAYER_ORIGIN" ]; then
  fail "$engine allows '$allowed' and not the player, so no game would start: deploy infra/engine-cdn"
fi

echo "build=$PLAYER_BUILD" >> "${GITHUB_OUTPUT:-/dev/null}"
echo "Player $PLAYER_BUILD is served by $PLAYER_ORIGIN."
