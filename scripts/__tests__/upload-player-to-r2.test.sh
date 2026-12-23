#!/usr/bin/env bash
# The player's upload: nothing gives the site a build id unless the host serves that
# build safely. No network: `aws` and `curl` are stand-ins.
# shellcheck disable=SC2016  # workflow expressions are matched literally
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SHA="0123456789012345678901234567890123456789"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK" "$ROOT/web/player-dist/$SHA"' EXIT
PASS=0
FAIL=0
pass() { echo "  PASS: $1"; PASS=$((PASS + 1)); }
fail() { echo "  FAIL: $1"; FAIL=$((FAIL + 1)); }

cat > "$WORK/aws" <<'EOF'
#!/usr/bin/env bash
[ -f "$3" ] || exit 1
echo "$4" >> "$WORK/uploaded"
exit "${AWS_EXIT:-0}"
EOF
cat > "$WORK/curl" <<'EOF'
#!/usr/bin/env bash
url="${*: -1}"
case "$url" in
  */index.html) printf 'HTTP/2 200\r\nContent-Security-Policy: %s\r\n' "${PAGE_POLICY-connect-src 'self' https://engine.test; frame-ancestors https://site.test}" ;;
  */script-worker.js) printf 'HTTP/2 200\r\nContent-Security-Policy: %s\r\n' "${WORKER_POLICY-default-src 'none'; connect-src 'none'}" ;;
  https://engine.test/*) printf 'HTTP/2 200\r\nAccess-Control-Allow-Origin: %s\r\n' "${ENGINE_ALLOWS-*}" ;;
esac
exit "${CURL_EXIT:-0}"
EOF
chmod +x "$WORK/aws" "$WORK/curl"

# run NAME EXPECTED [VAR=value...]
run() {
  local name="$1" expected="$2"
  shift 2
  : > "$WORK/uploaded"
  : > "$WORK/output"
  env WORK="$WORK" AWS_CLI="$WORK/aws" CURL_CLI="$WORK/curl" GITHUB_OUTPUT="$WORK/output" \
    PLAYER_ORIGIN=https://player.test PLAYER_BUILD="$SHA" R2_ACCOUNT_ID=a AWS_ACCESS_KEY_ID=b AWS_SECRET_ACCESS_KEY=c \
    "$@" bash "$ROOT/scripts/upload-player-to-r2.sh" > "$WORK/log" 2>&1
  local code=$? build
  build="$(cat "$WORK/output")"
  if [ "$expected" = ok ]; then
    if [ "$code" -eq 0 ] && [ "$build" = "build=$SHA" ]; then pass "$name"; else fail "$name ($code): $(tail -2 "$WORK/log")"; fi
  elif [ "$code" -ne 0 ] && [ -z "$build" ] && grep -q "$expected" "$WORK/log"; then
    pass "$name"
  else
    fail "$name ($code, '$build'): $(tail -2 "$WORK/log")"
  fi
}

run "a build that is served well gives its id" ok
if [ "$(sort "$WORK/uploaded" | tr '\n' ' ')" = "s3://spawnforge-player/$SHA/index.html s3://spawnforge-player/$SHA/player.css s3://spawnforge-player/$SHA/player.js s3://spawnforge-player/$SHA/script-worker.js " ]; then
  pass "all four files are uploaded under the commit"
else
  fail "uploaded: $(cat "$WORK/uploaded")"
fi
run "an engine that names the player's origin is enough" ok ENGINE_ALLOWS=https://player.test
run "a failed upload" "" AWS_EXIT=1
run "a host that does not answer" "does not serve the page" CURL_EXIT=22
run "a host that lets no site frame the player" "SITE_ORIGINS" "PAGE_POLICY=connect-src 'self' https://engine.test; frame-ancestors 'none'"
run "a script worker without its policy" "keeps it off the network" WORKER_POLICY=
run "a host without an engine origin" "ENGINE_ORIGIN" "PAGE_POLICY=connect-src 'self'; frame-ancestors https://site.test"
run "an engine that allows only our own pages" "infra/engine-cdn" ENGINE_ALLOWS=https://site.test
run "a build that is not a commit" "full commit id" PLAYER_BUILD=latest

echo "=== cd.yml ==="
JOB="$(awk '/^  deploy-production:/{f=1; next} f && /^  [a-z][a-z0-9-]*:$/{exit} f' "$ROOT/.github/workflows/cd.yml" | grep -v '^ *#')"
line_of() { grep -nF -- "$1" <<<"$JOB" | head -1 | cut -d: -f1; }
upload="$(line_of 'run: bash scripts/upload-player-to-r2.sh')"
deploy="$(line_of 'url=$(vercel deploy --prod')"
if [ -n "$upload" ] && [ -n "$deploy" ] && [ "$upload" -lt "$deploy" ]; then
  pass "the player is uploaded before the site is deployed"
else
  fail "the player is not uploaded before the site is deployed (upload: ${upload:-none}, deploy: ${deploy:-none})"
fi
if grep -qF 'PLAYER_BUILD: ${{ steps.player.outputs.build }}' <<<"$JOB" && grep -qF "if: vars.PLAYER_ORIGIN != ''" <<<"$JOB"; then
  pass "the deployment gets the id that the upload gave, and nothing without PLAYER_ORIGIN"
else
  fail "the deployment does not take the player's build id from the upload"
fi

echo "$PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
