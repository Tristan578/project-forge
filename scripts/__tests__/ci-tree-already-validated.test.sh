#!/usr/bin/env bash
# Contract test for scripts/ci-tree-already-validated.sh — the gate that lets
# cd.yml skip re-running lint / typecheck / vitest / MCP / the Rust audit / the
# E2E shards when CI already validated the identical tree.
#
# WHY THIS SUITE IS MOSTLY NEGATIVE CASES
#
# The two failure directions are not symmetric:
#
#   a false NEGATIVE costs one slow deploy.
#   a false POSITIVE ships an unvalidated tree to production.
#
# So the interesting assertions are not "does it say true when it should" — that
# is one case — but "does it say false for every way the proof can be absent".
# Each branch below is one way the evidence can fail, and every one of them must
# print validated=false rather than guessing. If a future edit makes the script
# optimistic anywhere, exactly one of these goes red.
#
# The positive case is pinned too, because a gate that can only ever say false
# is not safe, it is broken — it would silently restore the 24.8 job-min of
# duplication this exists to remove, and nothing would look wrong.
#
# gh is driven through $GH_CLI, so no case here touches the network.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/../ci-tree-already-validated.sh"
CD_YML="$HERE/../../.github/workflows/cd.yml"

PASS=0
FAIL=0
pass() { echo "  PASS: $1"; PASS=$((PASS + 1)); }
readonly -f pass
fail() { echo "  FAIL: $1"; FAIL=$((FAIL + 1)); }
readonly -f fail

[ -f "$SCRIPT" ] || { echo "gate script not found: $SCRIPT"; exit 1; }

TREE_A="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
TREE_B="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
HEAD_SHA="cccccccccccccccccccccccccccccccccccccccc"

# check_run <app id> <day it started> <conclusion as JSON> [name]
check_run() {
  printf '{"name":"%s","app":{"id":%s},"started_at":"2026-01-%sT00:00:00Z","conclusion":%s}' "${4:-CI Success}" "$1" "$2" "$3"
}
readonly -f check_run

# main_run <commit> <event> <conclusion>: one run of CI on main
main_run() { printf '{"head_sha":"%s","event":"%s","conclusion":"%s"}' "$1" "$2" "$3"; }
readonly -f main_run

# A stub `gh` whose three answers are supplied per-case. Any of them may be the
# literal string ERROR, which makes the stub exit non-zero — the "API failed"
# branch.
make_gh() {
  local dir="$1" pr_head="$2" conclusion="$3" tree="$4" quoted
  # The check-runs answer is a real document and goes through the script's own jq
  # query, because that query is what picks the app and the check.
  if [ -n "${CHECK_RUNS:-}" ]; then
    printf '{"check_runs":[%s]}\n' "$CHECK_RUNS" > "$dir/runs.json"
  elif [ -z "$conclusion" ]; then
    echo '{"check_runs":[]}' > "$dir/runs.json"
  else
    quoted="\"$conclusion\""
    if [ "$conclusion" = "null" ]; then quoted=null; fi
    printf '{"check_runs":[%s]}\n' "$(check_run 15368 01 "$quoted")" > "$dir/runs.json"
  fi
  cat > "$dir/gh" <<STUB
#!/usr/bin/env bash
case "\$*" in
  *"/actions/workflows/ci.yml/runs"*)
    if [ '${MAIN_RUNS:-}' = "ERROR" ]; then exit 1; fi
    while [ "\$1" != "--jq" ]; do shift; done
    jq -r "\$2" '${dir}/main-runs.json' | tr -d '\r'
    exit ;;
  *".user.login"*)    out='${PR_ORIGIN_ANSWER:-}' ;;
  *"/pulls/"*)        out='${pr_head}' ;;
  *"/check-runs"*)
    if [ '${conclusion}' = "ERROR" ]; then exit 1; fi
    while [ "\$1" != "--jq" ]; do shift; done
    jq -r "\$2" '${dir}/runs.json' | tr -d '\r'
    exit ;;
  *"/commits/"*)      out='${tree}' ;;
  *)                  out='' ;;
esac
if [ "\$out" = "ERROR" ]; then exit 1; fi
printf '%s\n' "\$out"
STUB
  chmod +x "$dir/gh"
}
readonly -f make_gh

# run_case <label> <subject> <pr_head> <conclusion> <pr_tree> [event]
# Echoes the script's stdout.
run_case() {
  local label="$1" subject="$2" pr_head="$3" conclusion="$4" pr_tree="$5" event="${6:-push}"
  local dir repo
  dir="$(mktemp -d)"
  make_gh "$dir" "$pr_head" "$conclusion" "$pr_tree"
  repo="$(mktemp -d)"
  (
    cd "$repo" || exit 1
    git init -q
    git config user.email t@t.t
    git config user.name t
    # NO_PARENT: a checkout that does not go back to the commit below.
    if [ -z "${NO_PARENT:-}" ]; then git commit -q --allow-empty -m below; fi
    printf 'x\n' > f.txt
    git add -A
    git commit -qm "$subject"
    if [ -n "${TWO_PARENTS:-}" ]; then
      git reset -q --soft "$(git commit-tree 'HEAD^{tree}' -p HEAD^ -p HEAD -m "$subject")"
    fi
  )
  # MAIN_RUNS: the runs of CI on main; @ stands for the commit below. CI passed on it by default.
  printf '{"workflow_runs":[%s]}\n' "${MAIN_RUNS:-$(main_run @ push success)}" \
    | sed "s/@/$(git -C "$repo" rev-parse --verify --quiet HEAD^ || echo none)/g" > "$dir/main-runs.json"
  ( cd "$repo" && GH_CLI="$dir/gh" \
      GITHUB_REPOSITORY="o/r" \
      GITHUB_EVENT_NAME="$event" \
      TREE_OVERRIDE="$TREE_A" \
      bash "$SCRIPT" 2>&1 )
  rm -rf "$dir" "$repo"
}
readonly -f run_case

assert_verdict() {
  local label="$1" want="$2" out="$3"
  if grep -qx "validated=${want}" <<<"$out"; then
    pass "$label -> validated=${want}"
  else
    fail "$label -> expected validated=${want}, got: $(tr '\n' ' ' <<<"$out")"
  fi
}
readonly -f assert_verdict

echo "=== ci-tree-already-validated.sh ==="

# --- The one positive case ----------------------------------------------------
OUT="$(run_case ok "feat: a change (#123)" "$HEAD_SHA" success "$TREE_A")"
assert_verdict "green check on the identical tree" true "$OUT"
if grep -q "identical tree" <<<"$OUT"; then
  pass "the positive verdict states what it proved"
else
  fail "positive verdict did not explain itself: $OUT"
fi

echo ""
echo "--- every way the proof can be absent must fail closed ---"

# The safety property. A PR that was behind main when CI ran has a different
# tree from the squashed result, so a green check is NOT proof for this content.
OUT="$(run_case mismatch "feat: a change (#123)" "$HEAD_SHA" success "$TREE_B")"
assert_verdict "green check but a DIFFERENT tree" false "$OUT"
if grep -q "tree mismatch" <<<"$OUT"; then
  pass "the tree-mismatch refusal names both trees"
else
  fail "expected a 'tree mismatch' explanation, got: $OUT"
fi

# A direct push to main has no pull-request reference to follow.
OUT="$(run_case direct "hotfix: pushed straight to main" "$HEAD_SHA" success "$TREE_A")"
assert_verdict "no '(#N)' in the subject (direct push)" false "$OUT"

# Non-success conclusions, one per state. None of these is proof.
for state in failure cancelled skipped neutral timed_out action_required; do
  OUT="$(run_case "$state" "feat: a change (#123)" "$HEAD_SHA" "$state" "$TREE_A")"
  assert_verdict "check concluded '$state'" false "$OUT"
done

# The check is absent entirely — an empty list must not read as success.
OUT="$(run_case missing "feat: a change (#123)" "$HEAD_SHA" "" "$TREE_A")"
assert_verdict "the required check is absent" false "$OUT"

# Still running. 'queued'/'in_progress' have a null conclusion, which must not
# be mistaken for a pass.
OUT="$(run_case pending "feat: a change (#123)" "$HEAD_SHA" "null" "$TREE_A")"
assert_verdict "the required check is still pending (null conclusion)" false "$OUT"

# Each API call failing in turn.
OUT="$(run_case pr_err "feat: a change (#123)" ERROR success "$TREE_A")"
assert_verdict "the pull-request lookup fails" false "$OUT"
OUT="$(run_case check_err "feat: a change (#123)" "$HEAD_SHA" ERROR "$TREE_A")"
assert_verdict "the check-runs lookup fails" false "$OUT"
OUT="$(run_case tree_err "feat: a change (#123)" "$HEAD_SHA" success ERROR)"
assert_verdict "the tree lookup fails" false "$OUT"

# A malformed head sha must not be handed to the next call.
OUT="$(run_case bad_sha "feat: a change (#123)" "not-a-sha" success "$TREE_A")"
assert_verdict "the PR head sha is malformed" false "$OUT"

# An explicit dispatch is a request to run the pipeline, whatever the tree says.
OUT="$(run_case dispatch "feat: a change (#123)" "$HEAD_SHA" success "$TREE_A" workflow_dispatch)"
assert_verdict "workflow_dispatch" false "$OUT"

echo ""
echo "--- only the newest CI Success of GitHub Actions counts ---"
runs_case() { CHECK_RUNS="$1" run_case runs "feat: a change (#123)" "$HEAD_SHA" success "$TREE_A"; }
readonly -f runs_case
ok='"success"'; bad='"failure"'
assert_verdict "a failure, then a success" true "$(runs_case "$(check_run 15368 01 "$bad"),$(check_run 15368 02 "$ok")")"
assert_verdict "a success, then a failure" false "$(runs_case "$(check_run 15368 01 "$ok"),$(check_run 15368 02 "$bad")")"
assert_verdict "the same two, listed newest first" false "$(runs_case "$(check_run 15368 02 "$bad"),$(check_run 15368 01 "$ok")")"
assert_verdict "a success, then one still running" false "$(runs_case "$(check_run 15368 01 "$ok"),$(check_run 15368 02 null)")"
assert_verdict "a success of another app" false "$(runs_case "$(check_run 99 01 "$ok")")"
assert_verdict "a newer failure of another app does not matter" true "$(runs_case "$(check_run 15368 01 "$ok"),$(check_run 99 02 "$bad")")"
assert_verdict "a success of another check" false "$(runs_case "$(check_run 15368 01 "$ok" "CI Successor")")"

echo ""
echo "--- CI has to have passed on the commit below as well (#10837) ---"
below_case() { MAIN_RUNS="$1" run_case below "feat: a change (#123)" "$HEAD_SHA" success "$TREE_A"; }
readonly -f below_case
assert_verdict "it passed, in a run that somebody started" true "$(below_case "$(main_run @ workflow_dispatch success)")"
OUT="$(below_case "$(main_run "$HEAD_SHA" push success)")"
assert_verdict "it passed only on another commit" false "$OUT"
if grep -q "CI has not passed on [0-9a-f]\{40\}, the commit below" <<<"$OUT"; then pass "the refusal names the commit below"; else fail "the refusal does not name the commit below: $OUT"; fi
assert_verdict "its run failed" false "$(below_case "$(main_run @ push failure)")"
assert_verdict "its run was cancelled" false "$(below_case "$(main_run @ push cancelled)")"
assert_verdict "it passed only as a pull request from a branch called main" false "$(below_case "$(main_run @ pull_request success)")"
assert_verdict "GitHub does not say" false "$(below_case ERROR)"
assert_verdict "the checkout has no commit below" false "$(NO_PARENT=1 run_case shallow "feat: a change (#123)" "$HEAD_SHA" success "$TREE_A")"
assert_verdict "there are two commits below" false "$(TWO_PARENTS=1 run_case merge "feat: a change (#123)" "$HEAD_SHA" success "$TREE_A")"

echo ""
echo "--- REQUIRE_RUN_WITH_SECRETS: what ci.yml asks for in addition ---"
secrets_case() {
  REQUIRE_RUN_WITH_SECRETS=1 PR_ORIGIN_ANSWER="$1" \
    run_case secrets "feat: a change (#123)" "$HEAD_SHA" success "$TREE_A"
}
readonly -f secrets_case
export REQUIRE_RUN_WITH_SECRETS=0
assert_verdict "a person's branch of this repository" true "$(secrets_case "o/r someone")"
assert_verdict "Dependabot, whose CI gets no secrets" false "$(secrets_case "o/r dependabot[bot]")"
assert_verdict "a fork, whose CI gets no secrets" false "$(secrets_case "other/r someone")"
assert_verdict "a deleted fork" false "$(secrets_case "null someone")"
assert_verdict "an empty answer" false "$(secrets_case "")"
assert_verdict "the lookup of the origin fails" false "$(secrets_case ERROR)"
OUT="$(PR_ORIGIN_ANSWER="o/r dependabot[bot]" run_case cd "feat: a change (#123)" "$HEAD_SHA" success "$TREE_A")"
assert_verdict "without the flag (cd.yml) the origin does not matter" true "$OUT"
unset REQUIRE_RUN_WITH_SECRETS

echo ""
echo "--- usage errors are not verdicts ---"
# A missing GITHUB_REPOSITORY is a misconfiguration. It must NOT print
# validated=false and exit 0, because that is indistinguishable from a real
# answer and would hide a broken job behind a merely-slow one.
TMPR="$(mktemp -d)"
OUT="$( ( cd "$TMPR" && GITHUB_REPOSITORY='' bash "$SCRIPT" 2>&1 ) )" && RC=0 || RC=$?
rm -rf "$TMPR"
if [ "$RC" -ne 0 ]; then
  pass "a missing GITHUB_REPOSITORY exits non-zero rather than answering (exit $RC)"
else
  fail "a misconfiguration produced a verdict instead of an error: $OUT"
fi

echo ""
echo "=== the check-runs query must be paginated ==="
# GitHub's check-runs endpoint returns 30 per page by default. Measured on
# c4ee8fdf, a PR head in this repo carried 40 check-runs -- so an unpaginated
# call sees 30 of them and whether "CI Success" is among those 30 is ordering
# luck. Missing it answers validated=false, which is SAFE (the full block runs)
# but entirely silent: the optimisation stops paying off and nothing looks
# wrong. That is not observable from behaviour, so it is pinned structurally.
CHECK_RUNS_LINE="$(grep -n 'check-runs' "$SCRIPT" | grep -v '^[0-9]*:#' | head -1)"
if [ -z "$CHECK_RUNS_LINE" ]; then
  fail "could not find the check-runs query in $SCRIPT"
else
  if grep -q 'per_page=100' <<<"$CHECK_RUNS_LINE"; then
    pass "the check-runs query asks for per_page=100"
  else
    fail "the check-runs query does not set per_page: $CHECK_RUNS_LINE"
  fi
  if grep -q -- '--paginate' <<<"$CHECK_RUNS_LINE"; then
    pass "the check-runs query is --paginate'd (a commit here can exceed one page)"
  else
    fail "the check-runs query is not paginated: $CHECK_RUNS_LINE"
  fi
fi

echo ""
echo "=== cd.yml wiring ==="
if [ ! -f "$CD_YML" ]; then
  fail "cd.yml not found at $CD_YML"
else
  if grep -q 'scripts/ci-tree-already-validated\.sh' "$CD_YML"; then
    pass "cd.yml derives the skip decision from the shared gate script"
  else
    fail "cd.yml does not call scripts/ci-tree-already-validated.sh"
  fi
  # Every job the skip is allowed to touch must consult THIS output. A job left
  # ungated is only wasted spend; a job gated on something else is the dangerous
  # direction, so each one is asserted by name rather than checking that the
  # string appears somewhere in the file.
  # security is deliberately NOT in this list. The suite argues at
  # check-npm-audit.test.sh:1849 that a job-level needs: on the Rust audit lets a
  # skipped dependency cascade-skip it, and the audit is 0.8 of the 24.8 job-min
  # on offer -- not worth trading that guardrail for. It still runs on every
  # push to main, and deploy-staging keeps its original clause for it.
  for job in lint typecheck test-web test-mcp test-engine e2e e2e-engine; do
    block="$(awk -v j="  ${job}:" '$0 == j {f=1; next} f && /^  [a-z][a-z0-9-]*:$/ {exit} f' "$CD_YML")"
    if [ -z "$block" ]; then
      fail "cd.yml has no '${job}:' job to gate"
    elif grep -q 'needs\.check-validated\.outputs\.validated' <<<"$block"; then
      pass "cd.yml '${job}' is gated on check-validated"
    else
      fail "cd.yml '${job}' does not consult needs.check-validated.outputs.validated"
    fi
  done

  # Without the commit below in the checkout every answer is "not validated": safe, but slow
  # and silent. And the engine's tests here have to be the ones that CI runs.
  if awk '/^  check-validated:$/ {f=1; next} f && /^  [a-z][a-z0-9-]*:$/ {exit} f' "$CD_YML" | grep -qE '^          fetch-depth: (2|0)$'; then
    pass "check-validated checks out the commit below"
  else
    fail "check-validated does not check out the commit below (fetch-depth: 2)"
  fi
  cargo_tests() { grep -E '^        run: cargo test ' | sort; }
  readonly -f cargo_tests
  want_tests="$(cargo_tests <"$HERE/../../.github/workflows/quality-gates.yml")"
  got_tests="$(awk '/^  test-engine:$/ {f=1; next} f && /^  [a-z][a-z0-9-]*:$/ {exit} f' "$CD_YML" | cargo_tests)"
  if [ -n "$want_tests" ] && [ "$got_tests" = "$want_tests" ]; then
    pass "cd.yml runs the same engine tests as CI"
  else
    fail "cd.yml runs [$got_tests], but CI runs [$want_tests]"
  fi

  smoke_run() { grep -oE 'npx playwright test --config playwright\.engine\.config\.ts( --shard=.*)?$'; }
  readonly -f smoke_run
  smoke_job() { awk -v j="  $1:" '$0 == j {f=1; next} f && /^  [a-z][a-z0-9-]*:$/ {exit} f' "$2"; }
  readonly -f smoke_job
  ci_smoke="$(smoke_job test-e2e-engine-smoke "$HERE/../../.github/workflows/ci.yml" | smoke_run)"
  cd_smoke="$(smoke_job e2e-engine "$CD_YML" | smoke_run)"
  # shellcheck disable=SC2016  # the expression is text in the workflow
  if [ -n "$ci_smoke" ] && [ "$cd_smoke" = "$ci_smoke"' --shard=${{ matrix.shard }}' ]; then
    pass "cd.yml runs the same engine specs as CI, in parts"
  else
    fail "cd.yml runs [$cd_smoke], but CI runs [$ci_smoke]"
  fi
  if smoke_job e2e-engine "$CD_YML" | grep -qxF '        shard: [1/3, 2/3, 3/3]'; then
    pass "the parts of the engine specs are all there"
  else
    fail "the parts of e2e-engine do not add up to all of the specs"
  fi

  # --- the cascade-skip rule -------------------------------------------------
  #
  # Making a job skippable is not a local change. GitHub prepends an implicit
  # success() to any `if:` that lacks always(), and a SKIPPED dependency fails
  # that success() exactly like a failed one -- so every dependent of a
  # newly-skippable job silently stops running too.
  #
  # This is not hypothetical and it is not one-off. It shipped twice:
  #   #9581  upload-wasm-cdn stopped uploading when build-wasm skipped, while
  #          the deploy kept stamping the SHA -- production served 404s.
  #   here   deploy-docs / deploy-design stopped deploying when lint skipped on
  #          the fast path this file's feature introduces.
  # Both times every job stayed green, which is what makes the class worth
  # pinning structurally rather than fixing one site at a time.
  echo ""
  echo "=== a skippable job's dependents must survive the skip ==="
  for skippable in lint typecheck test-web test-mcp test-engine e2e e2e-engine; do
    # Same flow-list element idiom check-npm-audit.test.sh uses for `security`:
    # anchored to a list delimiter so `lint` cannot match inside `lint-extra`.
    dependents="$(awk '
      /^  [A-Za-z0-9_-]+:$/ { job=substr($0, 3, length($0)-3) }
      /^    needs:/ { if (job != "") { print job "\t" $0 } }
    ' "$CD_YML" | grep -E "(\[|,)[[:space:]]*${skippable}[[:space:]]*(,|\])" | cut -f1)"

    # A structural rule that matches nothing passes vacuously and is worse than
    # no rule at all -- it reads as coverage. Every job in this list is gated on
    # check-validated (asserted above), so each MUST have at least one dependent.
    if [ -z "$dependents" ]; then
      fail "cd.yml: no job lists the skippable '${skippable}' in needs: — either the extractor broke or the job was renamed; this rule would pass vacuously"
      continue
    fi

    for dependent in $dependents; do
      dblock="$(awk -v j="  ${dependent}:" '$0 == j {f=1; next} f && /^  [A-Za-z0-9_-]+:$/ {exit} f' "$CD_YML")"
      difblk="$(awk '/^    if:/{f=1;print;next} f && /^    [A-Za-z_]/{exit} f{print}' <<<"$dblock")"
      if [ -z "$difblk" ]; then
        fail "cd.yml '${dependent}' depends on the skippable '${skippable}' and has no if: at all — it cascade-skips whenever ${skippable} is skipped"
      elif ! grep -q 'always()' <<<"$difblk"; then
        fail "cd.yml '${dependent}' depends on the skippable '${skippable}' but its if: has no always() — the implicit success() over needs: cascade-skips it on the fast path, silently, with every job green (#9581's defect class)"
      elif ! grep -q "needs\.${skippable}\.result" <<<"$difblk"; then
        # always() is only half of the fix: it also REMOVES the implicit
        # success(), so an unreplaced lock is a REGRESSION, not a no-op.
        fail "cd.yml '${dependent}' uses always() but never checks needs.${skippable}.result — always() dropped the implicit success() and nothing replaced it, so ${dependent} now runs even when ${skippable} FAILS"
      else
        pass "cd.yml '${dependent}' survives a skipped '${skippable}' and still gates on its result"
      fi
    done
  done
fi

echo ""
echo "  PASS=$PASS FAIL=$FAIL"
if [ "$FAIL" -eq 0 ]; then
  echo "SUITE PASSED"
  exit 0
fi
echo "SUITE FAILED"
exit 1
