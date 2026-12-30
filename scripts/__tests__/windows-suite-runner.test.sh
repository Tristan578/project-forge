#!/usr/bin/env bash
# Unit tests for the `Run this part of the bash suites on Windows (Git Bash)`
# step in .github/workflows/ci.yml (#9611), and for the division of the suites
# over the parts of that job, scripts/windows-suite-part.sh (#10696).
#
# The bug class this suite locks down: GitHub Actions runs a `shell: bash` step
# as `bash --noprofile --norc -eo pipefail {0}`, so ERREXIT IS ON. The step's
# loop was written as
#
#     bash "$suite"
#     code=$?
#
# which under errexit never reaches `code=$?` — the first suite to exit non-zero
# kills the whole step. That silently destroys both behaviours the loop exists
# for: the exit-3 UNSUPPORTED tolerance never fires (a suite that correctly
# declares itself unsupported on Windows fails the job), and a real failure
# stops the sweep, so the run reports one broken suite when several are broken.
# Nothing about that is visible by reading the block — it is valid shell either
# way, and the only difference is which shell flags the runner supplies.
#
# So this suite does not grep the YAML for a pattern. It EXTRACTS the step's
# real `run:` body out of ci.yml and executes it under the exact interpreter
# GitHub uses, against fixture suites whose exit codes are the three cases that
# matter. A structural pin would pass on any rewrite that happens to avoid the
# one spelling it knows; running the block cannot.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$HERE/../.." && pwd)"
CI_YML="$REPO_ROOT/.github/workflows/ci.yml"
STEP_NAME='Run this part of the bash suites on Windows (Git Bash)'
FAILURES=0
TMPDIR_T="$(mktemp -d)"
SUMMARY="$TMPDIR_T/summary.md"
trap 'rm -rf "$TMPDIR_T"' EXIT

pass() { echo "  PASS: $1"; }
readonly -f pass
fail() { echo "  FAIL: $1"; FAILURES=$((FAILURES + 1)); }
readonly -f fail

[ -f "$CI_YML" ] || { echo "ci.yml not found: $CI_YML"; exit 1; }

echo "=== windows suite-runner step tests ==="

# ---------------------------------------------------------------------------
# Extract the step body. Walk to the named step, then to its `run: |`, then take
# every following line indented deeper than the `run:` key itself, dedenting by
# that key's indent + 2. A blank line inside the body is kept verbatim.
# ---------------------------------------------------------------------------
BLOCK="$TMPDIR_T/step.sh"
awk -v want="$STEP_NAME" '
  index($0, "- name: " want) { instep = 1; next }
  instep && !inrun {
    if ($0 ~ /^[[:space:]]*run:[[:space:]]*\|[[:space:]]*$/) {
      match($0, /^[[:space:]]*/)
      body_indent = RLENGTH + 2
      inrun = 1
    }
    next
  }
  inrun {
    if ($0 ~ /^[[:space:]]*$/) { print ""; next }
    match($0, /^[[:space:]]*/)
    if (RLENGTH < body_indent) exit
    print substr($0, body_indent + 1)
  }
' "$CI_YML" > "$BLOCK"

if [ ! -s "$BLOCK" ]; then
  echo "  FAIL: could not extract the '$STEP_NAME' step body from ci.yml"
  echo "        (the step was renamed or removed — update STEP_NAME)"
  exit 1
fi
pass "extracted the step body ($(wc -l < "$BLOCK" | tr -d ' ') lines)"

# A body that does not actually invoke the suites would extract fine and prove
# nothing, so assert the loop is in there before trusting any run below.
if grep -q 'for suite in' "$BLOCK" && grep -q 'suites: ' "$BLOCK"; then
  pass "extracted body contains the suite loop and its summary line"
else
  fail "extracted body does not look like the suite loop — extraction is wrong"
  exit 1
fi

# ---------------------------------------------------------------------------
# Fixtures. mkworld <name> <exitcode>... — one fixture suite per exit code,
# alternating between the two globbed directories so both are exercised.
# ---------------------------------------------------------------------------
mkworld() {
  local name="$1"; shift
  local dir="$TMPDIR_T/$name"
  mkdir -p "$dir/.claude/hooks/__tests__" "$dir/scripts/__tests__"
  cp "$REPO_ROOT/scripts/windows-suite-part.sh" "$dir/scripts/"
  echo "# no measured times" > "$dir/scripts/windows-suite-seconds.txt"
  local i=0 code
  for code in "$@"; do
    local target
    if [ $((i % 2)) -eq 0 ]; then
      target="$dir/.claude/hooks/__tests__/fixture${i}.test.sh"
    else
      target="$dir/scripts/__tests__/fixture${i}.test.sh"
    fi
    {
      echo '#!/usr/bin/env bash'
      echo "echo ran-fixture${i}"
      echo "exit ${code}"
    } > "$target"
    chmod +x "$target"
    i=$((i + 1))
  done
  echo "$dir"
}
readonly -f mkworld

# Run the extracted block exactly as the runner would: GitHub's documented
# invocation for `shell: bash` is `bash --noprofile --norc -eo pipefail {0}`.
# Usage: run_block <world> [part index] [number of parts]
run_block() {
  local dir="$1"
  ( cd "$dir" && PART_INDEX="${2-0}" PART_TOTAL="${3-1}" GITHUB_STEP_SUMMARY="$SUMMARY" \
    bash --noprofile --norc -eo pipefail "$BLOCK" 2>&1 )
}
readonly -f run_block

# ---------------------------------------------------------------------------
# Case 1 — a suite exiting 3 (UNSUPPORTED) must be tolerated, counted, warned
# about, and must not stop the ones after it.
# ---------------------------------------------------------------------------
echo "-- case: exit 3 is tolerated and does not abort the sweep"
DIR="$(mkworld unsupported 3 0 0)"
OUT="$(run_block "$DIR")"; RC=$?

if [ "$RC" -eq 0 ]; then
  pass "step succeeds when the only non-zero suite exited 3"
else
  fail "step exited $RC; an UNSUPPORTED suite must not fail the job"
fi

# NOT `GROUPS` — that is a bash special array (the caller's group ids); an
# assignment to it is silently discarded and the read returns ${GROUPS[0]},
# so the check would compare a gid against the expected count.
GROUP_COUNT="$(printf '%s\n' "$OUT" | grep -c '::group::')"
if [ "$GROUP_COUNT" -eq 3 ]; then
  pass "all 3 suites ran (found $GROUP_COUNT ::group:: markers)"
else
  fail "only $GROUP_COUNT of 3 suites ran — the sweep aborted early"
fi

if printf '%s\n' "$OUT" | grep -q '::warning::.*UNSUPPORTED on windows (exit 3)'; then
  pass "the exit-3 suite produced an UNSUPPORTED warning"
else
  fail "no UNSUPPORTED warning emitted for the exit-3 suite"
fi

if printf '%s\n' "$OUT" | grep -q 'suites: 3, unsupported on windows: 1'; then
  pass "summary line counts 3 suites and 1 unsupported"
else
  fail "summary line missing or miscounted; got: $(printf '%s\n' "$OUT" | tail -1)"
fi

if ! printf '%s\n' "$OUT" | grep -q '::error::'; then
  pass "no error emitted for a merely-unsupported suite"
else
  fail "an ::error:: was emitted for an exit-3 suite"
fi

# ---------------------------------------------------------------------------
# Case 2 — a genuinely failing suite fails the step, but only AFTER every other
# suite has run. Reporting one broken suite when three are broken is the second
# half of the same bug.
# ---------------------------------------------------------------------------
echo "-- case: a failing suite fails the step without truncating the sweep"
DIR="$(mkworld failing 1 0 1 3)"
OUT="$(run_block "$DIR")"; RC=$?

if [ "$RC" -eq 1 ]; then
  pass "step exits 1 when a suite fails"
else
  fail "step exited $RC, expected 1"
fi

GROUP_COUNT="$(printf '%s\n' "$OUT" | grep -c '::group::')"
if [ "$GROUP_COUNT" -eq 4 ]; then
  pass "all 4 suites ran despite the FIRST one failing (found $GROUP_COUNT groups)"
else
  fail "only $GROUP_COUNT of 4 suites ran — the sweep stopped at the first failure"
fi

ERRORS="$(printf '%s\n' "$OUT" | grep -c '::error::.*failed on windows (exit 1)')"
if [ "$ERRORS" -eq 2 ]; then
  pass "both failing suites were reported, not just the first"
else
  fail "reported $ERRORS failing suites, expected 2"
fi

if printf '%s\n' "$OUT" | grep -q 'suites: 4, unsupported on windows: 1'; then
  pass "summary still printed after failures (4 suites, 1 unsupported)"
else
  fail "summary line missing — the step died before reaching it"
fi

# ---------------------------------------------------------------------------
# Case 3 — the no-suites guard. A glob that matches nothing must fail loudly:
# zero suites inspected is not zero problems found.
# ---------------------------------------------------------------------------
echo "-- case: an empty suite set fails instead of passing vacuously"
DIR="$(mkworld empty)"
OUT="$(run_block "$DIR")"; RC=$?

if [ "$RC" -ne 0 ]; then
  pass "step fails (exit $RC) when no suites are found"
else
  fail "step passed with zero suites — a vacuous green"
fi

if printf '%s\n' "$OUT" | grep -q '::error::No test suites found'; then
  pass "empty suite set is reported as an error"
else
  fail "no diagnostic emitted for an empty suite set"
fi

# ---------------------------------------------------------------------------
# Case 4 — the parts together (#10696). Two parts of a five-suite world must run
# every suite exactly once, and a failure must be named in the job summary.
# ---------------------------------------------------------------------------
echo "-- case: two parts run every suite exactly once"
DIR="$(mkworld split 0 1 0 0 3)"
: > "$SUMMARY"
OUT_A="$(run_block "$DIR" 0 2)"; RC_A=$?
OUT_B="$(run_block "$DIR" 1 2)"; RC_B=$?
RAN="$(printf '%s\n%s\n' "$OUT_A" "$OUT_B" | sed -n 's/^ran-//p' | sort | tr '\n' ' ')"
if [ "$RAN" = "fixture0 fixture1 fixture2 fixture3 fixture4 " ]; then
  pass "both parts together ran the 5 suites, each once"
else
  fail "the two parts ran: $RAN"
fi
if grep -q '^ran-' <<<"$OUT_A" && grep -q '^ran-' <<<"$OUT_B"; then
  pass "each part did some of the work"
else
  fail "one part ran nothing"
fi
if [ $((RC_A + RC_B)) -eq 1 ]; then
  pass "only the part with the failing suite fails"
else
  fail "the parts exited $RC_A and $RC_B, expected one 0 and one 1"
fi
if [ "$(grep -c '^- failed: <code>scripts/__tests__/fixture1.test.sh (exit 1)</code>$' "$SUMMARY")" -eq 1 ] \
  && [ "$(grep -c '^- failed:' "$SUMMARY")" -eq 1 ]; then
  pass "the job summary names the failed suite, and only that one"
else
  fail "the job summary does not name the failed suite: $(cat "$SUMMARY")"
fi
if [ "$(printf '%s\n%s\n' "$OUT_A" "$OUT_B" | grep -cE '^time: [0-9]+ [^ ]+\.test\.sh$')" -eq 5 ]; then
  pass "every suite prints its time, to refresh windows-suite-seconds.txt"
else
  fail "the times of the suites are missing from the log"
fi

echo "-- case: a part that cannot be computed fails the step"
for args in "2 2" "x 2" "0 0" "8 9" "0 "; do
  read -r index total <<<"$args"
  OUT="$(run_block "$DIR" "$index" "$total")"; RC=$?
  if [ "$RC" -ne 0 ] && ! grep -q '^ran-' <<<"$OUT"; then
    pass "index '$index' of '$total' parts fails and runs nothing"
  else
    fail "index '$index' of '$total' parts exited $RC: $OUT"
  fi
done
mv "$DIR/scripts/windows-suite-seconds.txt" "$DIR/scripts/moved.txt"
if ! run_block "$DIR" 0 2 >/dev/null; then
  pass "a missing table of times fails instead of guessing"
else
  fail "the step passed without scripts/windows-suite-seconds.txt"
fi
mv "$DIR/scripts/moved.txt" "$DIR/scripts/windows-suite-seconds.txt"

# ---------------------------------------------------------------------------
# Case 5 — the real tree with the real matrix. The number of parts is read from
# ci.yml, and the list of all suites from `find`, not from the script under test.
# ---------------------------------------------------------------------------
echo "-- case: the parts in ci.yml cover every suite of this repository"
PART_SCRIPT="$REPO_ROOT/scripts/windows-suite-part.sh"
TIMES="$REPO_ROOT/scripts/windows-suite-seconds.txt"
JOB="$(awk '/^  hook-tests-windows:/{f=1; print; next} f && /^  [A-Za-z]/{exit} f' "$CI_YML" | grep -v '^[[:space:]]*#')"
MATRIX="$(sed -nE 's/^        part: \[([0-9, ]+)\]$/\1/p' <<<"$JOB" | tr -d ' ')"
PARTS="$(tr ',' '\n' <<<"$MATRIX" | grep -c .)"
if [ "$PARTS" -ge 2 ] && [ "$MATRIX" = "$(seq -s, 1 "$PARTS")" ]; then
  pass "the matrix numbers its $PARTS parts 1 to $PARTS"
else
  fail "the matrix of hook-tests-windows is '$MATRIX', expected 1,2,3 and so on"
  PARTS=1
fi

(cd "$REPO_ROOT" && find .claude/hooks/__tests__ scripts/__tests__ -maxdepth 1 -name '*.test.sh' | LC_ALL=C sort) > "$TMPDIR_T/all.txt"
: > "$TMPDIR_T/union.txt"
# Twelve minutes for the slowest part, less one for checkout and start.
BUDGET=660
OVER=""
i=0
while [ "$i" -lt "$PARTS" ]; do
  bash "$PART_SCRIPT" "$i" "$PARTS" >> "$TMPDIR_T/union.txt" || fail "part $i of $PARTS could not be computed"
  load="$(bash "$PART_SCRIPT" "$i" "$PARTS" --loads)"
  echo "     part $((i + 1)): $load s expected"
  [ "$load" -le "$BUDGET" ] || OVER="$OVER $((i + 1)) (${load}s)"
  i=$((i + 1))
done
if [ "$(wc -l < "$TMPDIR_T/all.txt")" -ge 60 ] \
  && LC_ALL=C sort "$TMPDIR_T/union.txt" | cmp -s - "$TMPDIR_T/all.txt"; then
  pass "the parts together are exactly the $(wc -l < "$TMPDIR_T/all.txt" | tr -d ' ') suites, none twice"
else
  fail "the parts differ from the suites on disk: $(LC_ALL=C sort "$TMPDIR_T/union.txt" | diff - "$TMPDIR_T/all.txt" | head -5)"
fi
if [ -z "$OVER" ]; then
  pass "no part is expected to take more than $BUDGET s"
else
  fail "too much work in part$OVER: add a part to the matrix, or make its slowest suite faster"
fi
STALE="$(grep -v '^#' "$TIMES" | while read -r seconds suite; do
  if ! [[ "$seconds" =~ ^[1-9][0-9]*$ ]] || ! grep -qxF "$suite" "$TMPDIR_T/all.txt"; then echo "$seconds $suite"; fi
done)"
if [ -z "$STALE" ]; then
  pass "every line of windows-suite-seconds.txt names a suite that exists"
else
  fail "windows-suite-seconds.txt has lines without a suite: $STALE"
fi

echo "-- case: nothing in the job can drop a part or hide its result"
# Each key has to be there exactly once: YAML keeps the last of two.
while IFS= read -r line; do
  key="${line%%:*}"
  if [ "$(grep -cxF -- "$line" <<<"$JOB")" -eq 1 ] && [ "$(grep -c -- "^$key:" <<<"$JOB")" -eq 1 ]; then
    pass "exactly one '${line#"${line%%[! ]*}"}'"
  else
    fail "hook-tests-windows needs exactly one line '$line' and no other '$key:'"
  fi
done <<'LINES'
      fail-fast: false
          PART_INDEX: ${{ strategy.job-index }}
          PART_TOTAL: ${{ strategy.job-total }}
LINES
if [ "$(grep -c '^        part:' <<<"$JOB")" -eq 1 ] \
  && [ "$(grep -cE '^    strategy:' <<<"$JOB")" -eq 1 ] && [ "$(grep -cE '^      matrix:' <<<"$JOB")" -eq 1 ]; then
  pass "exactly one strategy, one matrix and one list of parts"
else
  fail "hook-tests-windows declares its strategy, matrix or parts more than once, or not at all"
fi
if grep -qE '^[[:space:]]*(- )?(continue-on-error|exclude|include):' <<<"$JOB"; then
  fail "hook-tests-windows carries continue-on-error, exclude or include"
else
  pass "no continue-on-error, exclude or include in the job"
fi

echo
if [ "$FAILURES" -eq 0 ]; then
  echo "All windows suite-runner tests passed."
  exit 0
fi
echo "$FAILURES test(s) FAILED."
exit 1
