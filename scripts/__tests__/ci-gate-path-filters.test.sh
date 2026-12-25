#!/usr/bin/env bash
# Unit tests for the `Detect changed paths` step of the `ci-gate` job in
# .github/workflows/ci.yml.
#
# WHY THIS STEP IS TESTED
# -----------------------
# `ci-gate` decides, from a `git diff --name-only` list, which downstream jobs
# run. Each output is a grep against that list. A gate
# whose trigger does not fire is indistinguishable from a gate that passed:
# GitHub renders a skipped required check as green, and `check-ci-success.sh`
# deliberately tolerates a legitimate path-filter skip. So an under-scoped grep
# here silently disables a real check on exactly the PRs that needed it.
#
# That is not hypothetical. #8620: the `docs` filter listed the CANONICAL MCP
# manifest directory (`^mcp-server/manifest/`) but never the WEB COPY
# (`web/src/data/commands.json`). `docs-internal-gate` runs
# `apps/docs/scripts/check-manifest-sync.ts` — the only check comparing the
# canonical manifest against its two derived copies. A PR editing only the web
# copy set `needs-web=true` and `needs-docs=false`, so the sync check never ran.
# `web/src/lib/chat/tools.ts` imports that web copy to build the Anthropic tool
# definitions served to the chat API, so a drifted copy changed the live tool
# surface with zero CI detection. `command-parity` does not cover it either: it
# reads only the canonical manifest.
#
# HOW THESE TESTS WORK
# --------------------
# The step's `run:` body is EXTRACTED from ci.yml at test time and executed with
# `CHANGED` pre-set to a synthetic file list and `GITHUB_OUTPUT` pointed at a
# temp file. Nothing is duplicated: if someone edits a grep in ci.yml, these
# tests run the edited grep. A test that asserted against its own copy of the
# patterns would pass by construction and prove nothing.
#
# The extractor is guarded (see `assert_extraction_is_real`): if ci.yml is
# restructured into a shape it cannot read, the suite FAILS with an instruction
# to extend the extractor. It never reports success on an empty parse.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$HERE/../.." && pwd)"
CI_YML="$REPO_ROOT/.github/workflows/ci.yml"
FAILURES=0

pass() { echo "  PASS: $1"; }
readonly -f pass
fail() { echo "  FAIL: $1"; FAILURES=$((FAILURES + 1)); }
readonly -f fail

[ -f "$CI_YML" ] || { echo "ci.yml not found: $CI_YML"; exit 1; }

TMPDIR_TEST="$(mktemp -d)"
trap 'rm -rf "$TMPDIR_TEST"' EXIT

STEP_BODY="$TMPDIR_TEST/detect-changed-paths.sh"

# ---- Extract the step body from ci.yml -------------------------------------
#
# Finds `- name: Detect changed paths`, then the `run: |` under it, then takes
# every following line indented at least as far as the first body line,
# dedented to column 0. The `git diff` line is dropped so the harness can
# supply CHANGED itself (it is the only line referencing BASE_SHA/HEAD_SHA).
extract_step_body() {
  awk '
    /^      - name: Detect changed paths$/ { instep = 1; next }
    instep && /^ *run: \|$/ { inrun = 1; next }
    inrun {
      if ($0 ~ /^[[:space:]]*$/) { print ""; next }
      match($0, /^ */); ind = RLENGTH
      if (base == 0) base = ind
      if (ind < base) exit
      print substr($0, base + 1)
    }
  ' "$CI_YML" | grep -v '^CHANGED='
}
readonly -f extract_step_body

extract_step_body > "$STEP_BODY"

# ---- Non-vacuity guard ------------------------------------------------------
#
# Without this, a restructured ci.yml would yield an empty body, every scenario
# would read every output as empty-string, and a suite of `!= true` assertions
# would go green while testing nothing.
assert_extraction_is_real() {
  local body_lines
  body_lines=$(grep -cve '^[[:space:]]*$' "$STEP_BODY")
  if [ "$body_lines" -lt 20 ]; then
    echo "  FAIL: extracted only $body_lines non-blank lines from the 'Detect changed paths' step."
    echo "        ci.yml has been restructured into a shape extract_step_body() cannot read."
    echo "        Extend the extractor first; do NOT relax this assertion."
    exit 1
  fi
  local sentinel missing=0
  # One sentinel per output, so a step that still parses but has lost a whole
  # filter cannot slip past as "real enough".
  for sentinel in 'web=true' 'engine=true' 'mcp=true' 'ci=true' 'docs=true' \
                  'design=true' 'hooks=true' 'deps=true' 'agentic=true' \
                  'onboarding=true' 'codex=true' 'ghaw=true' 'api=true' \
                  'skills=true' 'observatory=true' 'player-changes.mjs' 'engine-build-changes.mjs' 'web-tests=' 'any-code='; do
    grep -qF "$sentinel" "$STEP_BODY" || { echo "  FAIL: extracted body has no '$sentinel'"; missing=1; }
  done
  [ "$missing" -eq 0 ] || exit 1
  pass "step body extracted from ci.yml ($body_lines lines, all 19 outputs present)"
}
readonly -f assert_extraction_is_real

# ---- Harness ----------------------------------------------------------------
#
# run_gate <newline-separated file list> -> prints `key=value` lines
run_gate() {
  local changed="$1"
  local out="$TMPDIR_TEST/out.$$"
  : > "$out"
  CHANGED="$changed" GITHUB_OUTPUT="$out" bash -c '
    CHANGED="$CHANGED"
    cd "$2" && source "$1"
  ' _ "$STEP_BODY" "$REPO_ROOT" > /dev/null 2>&1
  cat "$out"
  rm -f "$out"
}
readonly -f run_gate

# assert_output <case name> <file list> <key> <expected>
assert_output() {
  local name="$1" changed="$2" key="$3" expected="$4"
  local actual
  actual=$(run_gate "$changed" | grep "^${key}=" | cut -d= -f2-)
  if [ "$actual" = "$expected" ]; then
    pass "$name: $key=$expected"
  else
    fail "$name: expected $key=$expected, got '${actual:-<unset>}'"
  fi
}
readonly -f assert_output

echo "=== ci-gate path filters ==="
assert_extraction_is_real

# ---- #8620: the web copy of the MCP manifest must fire the docs gate --------
echo "--- MCP manifest copies (#8620) ---"
assert_output "web copy alone fires docs" "web/src/data/commands.json" docs true
assert_output "web copy alone still fires web" "web/src/data/commands.json" web true
assert_output "canonical manifest fires docs" "mcp-server/manifest/commands.json" docs true
assert_output "docs copy fires docs" "apps/docs/data/commands.json" docs true
assert_output "the sync gate script fires docs" "apps/docs/scripts/check-manifest-sync.ts" docs true
assert_output "the command index fires docs" "web/src/data/commandIndex.json" docs true
assert_output "the command index still fires web" "web/src/data/commandIndex.json" web true
assert_output "the index generator fires docs" "apps/docs/scripts/generate-command-index.ts" docs true

# Controls. Without these the docs filter could be `docs=true` unconditionally
# and every assertion above would still pass.
assert_output "unrelated web file does NOT fire docs" "web/src/app/page.tsx" docs false
assert_output "engine file does NOT fire docs" "engine/src/lib.rs" docs false
# The alternative is anchored with a trailing $ and an escaped dot; a
# near-miss path must not match.
assert_output "near-miss path does NOT fire docs" "web/src/data/commands.jsonx" docs false
assert_output "commands.json elsewhere does NOT fire docs" "web/src/other/commands.json" docs false
assert_output "near-miss index path does NOT fire docs" "web/src/data/commandIndex.jsonx" docs false
assert_output "commandIndex.json elsewhere does NOT fire docs" "web/src/other/commandIndex.json" docs false

# ---- #9720: the capability matrix must fire the web AND docs gates ----------
#
# docs/capability-matrix.md is prose whose only content gate is a web unit test
# (web/src/lib/config/__tests__/capabilityMatrix.test.ts); its docs-site copy
# (apps/docs/data/capability-matrix.json) is verified by the docs gate's
# check-manifest-sync.ts. `^docs/` alone maps only to the onboarding tripwire,
# so a matrix-only PR used to run neither check.
echo "--- capability matrix (#9720) ---"
assert_output "capability matrix alone fires web" "docs/capability-matrix.md" web true
assert_output "capability matrix alone fires docs" "docs/capability-matrix.md" docs true
assert_output "capability matrix reaches any-code" "docs/capability-matrix.md" any-code true
assert_output "the docs-site matrix copy fires docs" "apps/docs/data/capability-matrix.json" docs true
# Controls: the alternative is anchored and dot-escaped, so a sibling doc or a
# near-miss name must not fire web.
assert_output "another docs file does NOT fire web" "docs/known-limitations.md" web false
assert_output "another docs file does NOT fire docs" "docs/known-limitations.md" docs false
assert_output "near-miss matrix path does NOT fire web" "docs/capability-matrix.mdx" web false
assert_output "matrix name elsewhere does NOT fire web" "specs/capability-matrix.md" web false

# ---- The other thirteen outputs ---------------------------------------------
echo "--- other filters ---"
assert_output "engine source fires engine" "engine/src/lib.rs" engine true
# .transform-gizmo-fork is a PATH DEPENDENCY compiled into every shipped WASM
# binary (engine/Cargo.toml points at ../.transform-gizmo-fork/crates/...), and
# it is a local patch we maintain rather than untouched vendored code. It used
# to match no filter, so a fork-only PR skipped Quality Gates / WASM Build and
# was first compiled by CD on main after merge. These pin both directions: the
# fork fires the engine build, and it reaches any-code through it, while an
# unrelated path still does not.
assert_output "path-dep fork fires engine" ".transform-gizmo-fork/crates/transform-gizmo-bevy/src/lib.rs" engine true
assert_output "path-dep fork reaches any-code" ".transform-gizmo-fork/crates/transform-gizmo-bevy/src/lib.rs" any-code true
assert_output "a similarly-named path does NOT fire engine" "docs/transform-gizmo-fork-notes.md" engine false
assert_output "mcp-server fires mcp" "mcp-server/src/index.ts" mcp true
assert_output "workflow edit fires ci" ".github/workflows/ci.yml" ci true
assert_output "packages/ui fires design" "packages/ui/src/Button.tsx" design true
assert_output "hook script fires hooks" ".claude/hooks/inject-lessons-learned.sh" hooks true
assert_output "nested package.json fires deps" "web/package.json" deps true
assert_output "root lockfile fires deps" "package-lock.json" deps true
assert_output "agentic source fires agentic" "tools/agentic-sync/facts.json" agentic true
assert_output "README fires onboarding" "README.md" onboarding true
assert_output "codex config fires codex" ".codex/config.toml" codex true
assert_output "gh-aw lock fires ghaw" ".github/workflows/weekly-health.lock.yml" ghaw true
assert_output "api route fires api" "web/src/app/api/generate/gdd/route.ts" api true
assert_output "published spec fires api" "docs/api/openapi.json" api true
assert_output "SKILL.md fires skills" ".claude/skills/kanban/SKILL.md" skills true

# ---- The Lighthouse delta gate runs on its own changes (#10446) -------------
#
# The job needs BOTH outputs: any-code runs the quality-gates workflow at all,
# and web-build-inputs runs the job inside it.
echo "--- Lighthouse delta gate files (#10446) ---"
for gate_file in .github/workflows/quality-gates.yml scripts/lighthouse-delta.mjs \
                 scripts/__tests__/lighthouse-delta.test.mjs .lighthouserc.js; do
  assert_output "$gate_file runs the job" "$gate_file" web-build-inputs true
  assert_output "$gate_file runs quality gates" "$gate_file" any-code true
done
# Controls: other workflow and script changes must not pay for two web builds.
assert_output "another workflow does NOT run the job" ".github/workflows/ci.yml" web-build-inputs false
assert_output "another script does NOT run the job" "scripts/check-npm-audit.sh" web-build-inputs false
assert_output "near-miss config does NOT run the job" "docs/.lighthouserc.js" web-build-inputs false

# ---- exactOptionalPropertyTypes pin (#7592, #10230) -------------------------
#
# The pin runs in CI Self-Defense Tests, which is gated on needs-ci. Every
# tsconfig it pins must fire `ci`, or a PR deleting only that flag skips its own
# pin. The list is READ from the pin's PINNED array, not restated here, so a
# package added to the pin without a matching ci.yml filter goes red.
echo "--- exactOptionalPropertyTypes pinned tsconfigs fire ci ---"
EOPT_PIN="$REPO_ROOT/scripts/__tests__/exact-optional-property-types.test.mjs"
eopt_pinned="$(grep -E '^const PINNED = \[' "$EOPT_PIN" | grep -oE "'[^']+'" | tr -d "'")"
eopt_count="$(printf '%s\n' "$eopt_pinned" | grep -c 'tsconfig\.json$')"
if [ "$eopt_count" -lt 4 ]; then
  fail "read ${eopt_count} tsconfig paths from PINNED in $EOPT_PIN (expected >= 4: apps/docs, mcp-server, packages/ui, web) -- the array moved or changed shape; update this reader"
else
  pass "read ${eopt_count} pinned tsconfig paths from $EOPT_PIN"
fi
case "$eopt_pinned" in
  *web/tsconfig.json*) pass "web/tsconfig.json is in the pin's PINNED list" ;;
  *) fail "web/tsconfig.json is missing from the pin's PINNED list (#10230)" ;;
esac
while IFS= read -r eopt_path; do
  [ -n "$eopt_path" ] || continue
  assert_output "pinned $eopt_path fires ci" "$eopt_path" ci true
done <<< "$eopt_pinned"
assert_output "web/tsconfig.json alone fires ci" "web/tsconfig.json" ci true
assert_output "a nested web tsconfig does NOT fire ci" "web/e2e/tsconfig.json" ci false
assert_output "near-miss web tsconfig does NOT fire ci" "web/tsconfig.jsonx" ci false

# ---- Orthogonality pins -----------------------------------------------------
#
# ci.yml documents in prose that hooks/deps/agentic/onboarding/codex/skills are
# deliberately kept OUT of any-code so a config-only edit does not pay the heavy
# quality-gates fan-out. Prose does not fail a build; these do.
echo "--- any-code orthogonality ---"
assert_output "hook-only change does not set any-code" ".claude/hooks/x.sh" any-code false
assert_output "codex-config-only change does not set any-code" ".codex/config.toml" any-code false
assert_output "SKILL.md-only change does not set any-code" ".claude/skills/kanban/SKILL.md" any-code false
assert_output "web change DOES set any-code" "web/src/app/page.tsx" any-code true
assert_output "docs copy DOES set any-code" "web/src/data/commands.json" any-code true

# Observatory tools have their own lightweight unit/type gate.
echo "--- Observatory filters ---"
for path in tools/observatory/index.ts tools/observatory/tsconfig.json tools/observatory/vitest.config.ts tools/observatory/__tests__/scanner.test.ts; do
  assert_output "Observatory path fires its gate" "$path" observatory true
  assert_output "Observatory-only stays outside heavy fan-out" "$path" any-code false
  assert_output "Observatory-only does not trigger CI-wide work" "$path" ci false
done
assert_output "Observatory package manifest still triggers dependency checks" "tools/observatory/package.json" deps true
assert_output "near-miss directory does not fire Observatory" "tools/observatory-extra/index.ts" observatory false
assert_output "nested lookalike does not fire Observatory" "other/tools/observatory/index.ts" observatory false
assert_output "unrelated tool does not fire Observatory" "tools/agentic-sync/sync.mjs" observatory false
assert_output "web-only does not fire Observatory output" "web/src/app/page.tsx" observatory false
assert_output "empty diff leaves Observatory false" "" observatory false
# The CI/deps arms run the job without falsely marking its own source changed.
assert_output "workflow change triggers CI arm" ".github/workflows/ci.yml" ci true
assert_output "root lockfile triggers dependencies arm" "package-lock.json" deps true

# The engine build (#10758). The step asks scripts/engine-build-changes.mjs, which has the list.
for path in engine/src/lib.rs engine/Cargo.lock .transform-gizmo-fork/Cargo.toml .github/workflows/quality-gates.yml .github/workflows/cd.yml scripts/install-wasm-bindgen-cli.sh web/src/lib/scripting/scriptAllowlist.ts; do
  assert_output "a file of the engine build fires it" "$path" engine-build true
done
for path in package-lock.json scripts/check-npm-audit.sh .github/workflows/ci.yml web/src/app/page.tsx docs/README.md; do
  assert_output "a change elsewhere does not build the engine" "$path" engine-build false
done
assert_output "a list without files builds the engine" "" engine-build true

# The player's browsers (#10605). The step asks scripts/player-changes.mjs, which has the list.
echo "--- Player filters ---"
for path in web/src/player/main.ts web/src/app/play/page.tsx infra/player-host/worker.js web/e2e/player/player-origin.spec.ts package-lock.json .github/workflows/player-host-test.yml scripts/install-playwright-ci.sh web/e2e/tests/production-smoke.spec.ts web/tsconfig.json; do
  assert_output "player path fires its tests" "$path" player true
done
assert_output "one player path among others is enough" $'docs/README.md\nweb/src/player/main.ts' player true
for path in docs/README.md engine/src/lib.rs web/src/app/page.tsx web/src/components/editor/Toolbar.tsx .github/workflows/ci.yml scripts/check-ci-success.sh; do
  assert_output "a change elsewhere does not wait for the browsers" "$path" player false
done
assert_output "a list without files runs the player's tests" "" player true
# A dispatch on main's tip: the same pair of commits as a proven push, without a proof.
BASE_SHA=aaa HEAD_SHA=aaa assert_output "the same commit as base and head is no proof" "" player true
PROVEN=false assert_output "only the word true is a proof" "" player true
# What resolve-ci-diff-range.sh emits for a push that CI has already proved.
if all="$(PROVEN=true run_gate "")" && [ "$(grep -c '=false$' <<<"$all")" -ge 19 ] && ! grep -v '=false$' <<<"$all"; then
  pass "a proven push runs no path-gated job at all"
else
  fail "a proven push still fires: $all"
fi
if player_err="$(CHANGED=docs/README.md GITHUB_OUTPUT="$TMPDIR_TEST/player-err" bash -e -c 'cd "$2" && source "$1"' _ "$STEP_BODY" "$TMPDIR_TEST" 2>&1)"; then
  fail "the step passes although it could not ask whether the player changed"
elif grep -q '^::error::.*player-changes' <<<"$player_err"; then
  pass "the step fails, and says why, when it cannot ask whether the player changed"
else
  fail "the step fails without an ::error:: line when it cannot ask whether the player changed: $player_err"
fi

# An answer that is neither yes nor no must not read as no.
mkdir -p "$TMPDIR_TEST/odd/scripts"
for answer in "" "maybe" $'true\nfalse'; do
  printf 'process.stdout.write(%s);' "$(node -p 'JSON.stringify(process.argv[1])' "$answer")" > "$TMPDIR_TEST/odd/scripts/player-changes.mjs"
  if player_err="$(CHANGED=docs/README.md GITHUB_OUTPUT="$TMPDIR_TEST/player-odd" bash -e -c 'cd "$2" && source "$1"' _ "$STEP_BODY" "$TMPDIR_TEST/odd" 2>&1)"; then
    fail "the step takes '$answer' for an answer to whether the player changed"
  elif grep -q '^::error::.*player-changes' <<<"$player_err"; then
    pass "the step refuses '${answer//$'\n'/ }' as an answer, and says why"
  else
    fail "the step refuses '$answer' without an ::error:: line: $player_err"
  fi
done

# The list itself. The line that makes it is taken from ci.yml and run in a small repository,
# because git by default names only the new place of a moved file, and quotes a name with an
# accent, which then begins with a quotation mark and matches no path.
changed_line="$(grep -E '^          CHANGED=' "$CI_YML" | sed -E 's/^ +//')"
if [ "$(grep -c . <<<"$changed_line")" -ne 1 ]; then
  fail "ci.yml has not exactly one line that lists the changed files: $changed_line"
fi
# list_after <command that changes the repository> -> what that line lists
list_after() {
  local repo
  repo="$(mktemp -d "$TMPDIR_TEST/repo.XXXXXX")"
  (
    cd "$repo" || exit 1
    git init -q . && git config user.email t@example.com && git config user.name t && git config commit.gpgsign false
    mkdir -p web/src/player docs
    seq 1 50 > web/src/player/moved.ts
    git add . && git commit -q -m before
    eval "$1"
    git add -A . && git commit -q -m after
    BASE_SHA="$(git rev-parse HEAD^)" HEAD_SHA="$(git rev-parse HEAD)" bash -c "$changed_line"'; printf "%s" "$CHANGED"'
  )
}
readonly -f list_after
assert_output "a file moved out of the player" "$(list_after 'git mv web/src/player/moved.ts docs/moved.ts')" player true
assert_output "a player file with an accent in its name" "$(list_after 'echo x > web/src/player/héros.ts')" player true
assert_output "a new file elsewhere" "$(list_after 'echo x > docs/new.md')" player false

# All aggregate measurement inputs must reach the successful CI producer.
echo "--- aggregate coverage measurement inputs ---"
for path in web/vitest.config.ts web/vitest.config.node.ts web/vitest.config.jsdom.ts web/vitest.test-selection.ts web/vitest.setup.ts; do
  assert_output "coverage input reaches web producer" "$path" web true
  assert_output "coverage input reaches required fan-out" "$path" any-code true
done
assert_output "lookalike outside web does not fire producer" "other/web/vitest.test-selection.ts" web false

# ---- #9745: the Codex CLI surface gate runs in the agentic job --------------
#
# scripts/check-codex-port.sh regenerates .agents/skills, .codex/agents and
# .codex/hooks.json from .claude/ and compares. Its inputs are the SOURCES, the
# generated side, and every repository path the .codex/ files NAME (the gate
# resolves them, and dies when a wired hook script is missing). A filter naming
# only the generated side lets a skill edit merge with a stale mirror; one that
# omits what is merely READ lets a rename merge green and turns the NEXT,
# unrelated agentic PR red for someone else's change.
echo "--- Codex surface gate (#9745) ---"
assert_output "a skill SOURCE fires agentic" ".claude/skills/testing/SKILL.md" agentic true
assert_output "an agent SOURCE fires agentic" ".claude/agents/security-reviewer.md" agentic true
assert_output "the hooks SOURCE fires agentic" ".claude/settings.json" agentic true
assert_output "a generated skill fires agentic" ".agents/skills/testing/SKILL.md" agentic true
assert_output "a generated agent fires agentic" ".codex/agents/security-reviewer.toml" agentic true
assert_output "the generated hooks file fires agentic" ".codex/hooks.json" agentic true
assert_output "the hook adapter fires agentic" ".codex/hooks/run-claude-hook.mjs" agentic true
assert_output "the hand-written Codex config fires agentic" ".codex/config.toml" agentic true
assert_output "the generator fires agentic" "tools/agentic-sync/port.mjs" agentic true
assert_output "the gate script fires agentic" "scripts/check-codex-port.sh" agentic true
assert_output "the gate's suite fires agentic" "scripts/__tests__/check-codex-port.test.sh" agentic true
assert_output "the Copilot hook gate fires agentic" "scripts/check-copilot-hooks.sh" agentic true
assert_output "the Copilot hook gate's suite fires agentic" "scripts/__tests__/check-copilot-hooks.test.sh" agentic true
# .github/hooks/validation.json runs it, and the gate fails when a wired script
# is missing: without this, renaming it merges green and breaks the next .github PR.
assert_output "the script a Copilot hook file runs fires agentic" "scripts/copilot-arch-check.sh" agentic true
assert_output ".mcp.json fires agentic (MCP parity)" ".mcp.json" agentic true
assert_output "a hook SCRIPT the surface names fires agentic" ".claude/hooks/block-main-commits.sh" agentic true
assert_output "a rule file the agents name fires agentic" ".claude/rules/lessons-learned.md" agentic true
assert_output "a validate tool the agents name fires agentic" ".claude/tools/validate-rust.sh" agentic true
assert_output ".claude/CLAUDE.md fires agentic" ".claude/CLAUDE.md" agentic true
assert_output "a workflow the agents name fires agentic" ".github/workflows/cd.yml" agentic true
# Near misses: the anchors and escapes must hold, not merely contain the text.
assert_output "the ROOT CLAUDE.md does NOT fire agentic" "CLAUDE.md" agentic false
assert_output "a near-miss of .mcp.json does NOT fire agentic" ".mcp.jsonx" agentic false
assert_output "a nested .mcp.json does NOT fire agentic" "web/.mcp.json" agentic false
assert_output "a near-miss of settings.json does NOT fire agentic" ".claude/settings.json.bak" agentic false
assert_output "web source does NOT fire agentic" "web/src/app/page.tsx" agentic false
assert_output "engine source does NOT fire agentic" "engine/src/lib.rs" agentic false
assert_output "a docs file does NOT fire agentic" "docs/known-limitations.md" agentic false

assert_output "the hook adapter fires hooks (so the Windows hook job runs)" ".codex/hooks/run-claude-hook.mjs" hooks true
assert_output "the generator fires hooks (so the Windows hook job runs)" "tools/agentic-sync/port.mjs" hooks true
assert_output "the generator manifest fires hooks" "tools/agentic-sync/port.json" hooks true
assert_output "the GENERATED lock beside them does NOT fire hooks (it changes with every skill edit)" "tools/agentic-sync/port.lock.json" hooks false
assert_output "…but it still fires agentic, where its drift is checked" "tools/agentic-sync/port.lock.json" agentic true
assert_output "a near-miss of the manifest does NOT fire hooks" "tools/agentic-sync/port.json.bak" hooks false
assert_output "the OTHER agentic generator does NOT fire hooks" "tools/agentic-sync/sync.mjs" hooks false
assert_output "a generated agent does NOT fire hooks" ".codex/agents/security-reviewer.toml" hooks false

# ---- Numbers only (#10826) ----
echo "--- numbers only ---"
release_files=$'.changeset/a.md\napps/docs/CHANGELOG.md\napps/docs/package.json\nmcp-server/package.json\npackage-lock.json\npackages/ui/package.json\nweb/CHANGELOG.md\nweb/package.json'
ratchet_files=$'.codex/AGENTS.md\n.cursorrules\n.github/copilot-instructions.md\nAGENTS.md\ntools/agentic-sync/canonical.json\nweb/vitest.config.ts'
fired() { grep '=true$' | cut -d= -f1 | LC_ALL=C sort | tr '\n' ' ' | sed 's/ $//'; }
readonly -f fired
numbers_case() {
  local label="$1" want="$2" got
  got="$(NUMBERS="$3" run_gate "$4" | fired)"
  if [ "$got" = "$want" ]; then pass "$label: $want"; else fail "$label: expected '$want', got '$got'"; fi
}
readonly -f numbers_case
numbers_case "versions only fire the lockfile check" "deps" versions "$release_files"
numbers_case "thresholds only fire the web tests and the sync checks" "agentic any-code onboarding web-tests" coverage "$ratchet_files"
for word in "" none Versions; do
  got="$(NUMBERS="$word" run_gate "$release_files" | fired)"
  if [[ " $got " == *" web "* && " $got " == *" ci "* && " $got " == *" web-tests "* ]]; then
    pass "without the exact word the same files run everything (NUMBERS='$word')"
  else
    fail "NUMBERS='$word' left something out: $got"
  fi
done
assert_output "a web change runs the web tests" "web/src/app/page.tsx" web-tests true
assert_output "a change elsewhere does not" "docs/README.md" web-tests false

# ---- Empty diff -------------------------------------------------------------
echo "--- empty diff ---"
assert_output "empty diff leaves docs false" "" docs false
# A merge and its revert. The engine is built for a list without files, by a job of Quality
# Gates, so Quality Gates has to run: CI Success would fail for the missing build.
assert_output "an empty diff runs Quality Gates, because it builds the engine" "" any-code true
assert_output "so does a file outside the code that the engine build is made of" "scripts/engine-wasm-cache-key.sh" any-code true
assert_output "empty diff leaves deps false" "" deps false
assert_output "empty diff leaves agentic false" "" agentic false
assert_output "empty diff leaves hooks false" "" hooks false

echo ""
if [ "$FAILURES" -eq 0 ]; then
  echo "ci-gate path filters: all checks passed"
  exit 0
fi
echo "ci-gate path filters: $FAILURES check(s) failed"
exit 1
