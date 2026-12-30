#!/usr/bin/env bash
# Tests for the check after the upload in
# .claude/skills/deploy-engine/scripts/build-and-upload.sh: every package must be
# served with HTTP 200 AND application/wasm, at /<sha>/ and at /latest/.
#
# Hermetic: a throwaway repository with stubs for wasm-bindgen, aws and curl.
# Nothing is built, uploaded or requested.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$ROOT/.claude/skills/deploy-engine/scripts/build-and-upload.sh"
[ -f "$SCRIPT" ] || { echo "FAIL script not found: $SCRIPT"; exit 1; }

FAILED=0
pass() { echo "  PASS: $1"; }
readonly -f pass
fail() { echo "  FAIL: $1"; FAILED=1; }
readonly -f fail

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
REPO="$TMP/repo"
mkdir -p "$TMP/bin" "$REPO/scripts" "$REPO/.claude/skills/build/scripts"
cp "$ROOT/scripts/generate-wasm-manifests.sh" "$ROOT/scripts/upload-wasm-to-r2.sh" "$REPO/scripts/"
printf 'exit 0\n' > "$REPO/.claude/skills/build/scripts/build-wasm.sh"
for variant in webgl2 webgpu; do
  mkdir -p "$REPO/web/public/engine-pkg-$variant"
  printf 'wasm\n' > "$REPO/web/public/engine-pkg-$variant/forge_engine_bg.wasm"
  printf 'js\n' > "$REPO/web/public/engine-pkg-$variant/forge_engine.js"
done
git -C "$REPO" init -q
git -C "$REPO" -c user.name=fixture -c user.email=fixture@example.invalid commit -q --allow-empty -m fixture
SHA="$(git -C "$REPO" rev-parse HEAD)"

printf '#!/usr/bin/env bash\necho "wasm-bindgen 0.2.127"\n' > "$TMP/bin/wasm-bindgen"
printf '#!/usr/bin/env bash\nexit 0\n' > "$TMP/bin/aws"
# Answers every address well, except the one that contains $BAD_URL. The status
# line ends in a space, as curl prints it for HTTP/2.
cat > "$TMP/bin/curl" <<'CURL'
#!/usr/bin/env bash
url="${!#}"
printf '%s\n' "$url" >> "$CURL_LOG"
status=200 type=application/wasm
case "$url" in *"$BAD_URL"*) status="$BAD_STATUS" type="$BAD_TYPE" ;; esac
printf 'HTTP/2 %s \r\n' "$status"
if [ -n "$type" ]; then printf 'Content-Type: %s\r\n' "$type"; fi
CURL
chmod +x "$TMP/bin/"*

# deploy <address that answers badly> <its status> <its content type> - sets RC and OUT.
deploy() {
  : > "$TMP/curl.log"
  OUT="$(cd "$REPO" && PATH="$TMP/bin:$PATH" CURL_LOG="$TMP/curl.log" BAD_URL="$1" BAD_STATUS="$2" BAD_TYPE="$3" \
    R2_ACCOUNT_ID=fake R2_ACCESS_KEY_ID=fake R2_SECRET_ACCESS_KEY=fake bash "$SCRIPT" 2>&1)"
  RC=$?
}
readonly -f deploy

echo "=== deploy-engine upload check tests ==="

deploy "no-such-address" 200 application/wasm
if [ "$RC" -eq 0 ]; then pass "all packages served as wasm: exit 0"; else fail "a good deploy exits $RC: $OUT"; fi
want="$(for prefix in "$SHA" latest; do for variant in webgl2 webgpu; do
  echo "https://engine.spawnforge.ai/$prefix/engine-pkg-$variant/forge_engine_bg.wasm"
done; done)"
if [ "$(cat "$TMP/curl.log")" = "$want" ]; then pass "both packages are asked for at /<sha>/ and /latest/"; else fail "asked for: $(cat "$TMP/curl.log")"; fi

# rejects <what is wrong> <prefix> <status> <content type>
rejects() {
  deploy "/$2/engine-pkg-webgpu/" "$3" "$4"
  if [ "$RC" -ne 0 ] && grep -qF "FAIL: $2/engine-pkg-webgpu (HTTP $3, content-type ${4:-none})" <<<"$OUT"; then
    pass "$1 is refused and named"
  else
    fail "$1 - exit $RC: $OUT"
  fi
}
readonly -f rejects

rejects "a 404 at /<sha>/" "$SHA" 404 application/wasm
rejects "a 404 at /latest/" latest 404 application/wasm
rejects "a 200 of another type" "$SHA" 200 application/octet-stream
rejects "a 200 without a type" latest 200 ""

[ "$FAILED" -eq 0 ] && echo "SUITE PASSED"
exit "$FAILED"
