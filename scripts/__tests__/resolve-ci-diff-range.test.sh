#!/usr/bin/env bash
# Unit tests for scripts/resolve-ci-diff-range.sh, plus wiring pins that keep
# the token-free bot-PR unblock (#9161 / #9193 / #9381) from being silently
# undone.
#
# WHY THE FAILURE CASES MATTER MORE THAN THE HAPPY PATH
# ----------------------------------------------------
# Every ci-gate output is a grep over the diff this script resolves. If the
# script ever answered "no range" by emitting nothing, `git diff` would be
# handed empty SHAs, CHANGED would come back empty, all fourteen filters would
# read false, every path-gated job would skip — and check-ci-success.sh
# deliberately tolerates legitimate skips. The result is a green "CI Success"
# over a CI run that executed no gate at all. So the bulk of this suite asserts
# that unresolvable input EXITS NON-ZERO and writes NO outputs.
#
# The wiring pins at the end assert both callers: ci.yml still carries the
# workflow_dispatch trigger for bot PRs and the push-main trigger for merged-tree
# verification, while all events still consume this script's outputs.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$HERE/../.." && pwd)"
SCRIPT="$REPO_ROOT/scripts/resolve-ci-diff-range.sh"
CI_YML="$REPO_ROOT/.github/workflows/ci.yml"
RELEASE_YML="$REPO_ROOT/.github/workflows/release.yml"
RATCHET_YML="$REPO_ROOT/.github/workflows/coverage-ratchet.yml"
QG_YML="$REPO_ROOT/.github/workflows/quality-gates.yml"
FAILURES=0

pass() { echo "  PASS: $1"; }
readonly -f pass
fail() { echo "  FAIL: $1"; FAILURES=$((FAILURES + 1)); }
readonly -f fail

[ -f "$SCRIPT" ] || { echo "script not found: $SCRIPT"; exit 1; }

TMPROOT="$(mktemp -d)"
trap 'rm -rf "$TMPROOT"' EXIT

# ---- Fixture: a real git repo with a main branch and a topic branch ---------
#
# The workflow_dispatch path shells out to `git merge-base`, so it needs actual
# objects. A fixture repo is used rather than a stubbed git: a stub would let a
# broken merge-base invocation pass.
FIXTURE="$TMPROOT/repo"
mkdir -p "$FIXTURE"
(
  cd "$FIXTURE" || exit 1
  git init --quiet --initial-branch=main .
  git config user.email test@example.com
  git config user.name test
  echo zero > file.txt
  git add file.txt
  git commit --quiet -m zero
  echo one > file.txt
  git commit --quiet -am one
  # Mirror the shape checkout leaves behind: a remote-tracking ref for the
  # default branch. No real remote is needed.
  git update-ref refs/remotes/origin/main HEAD
  git checkout --quiet -b topic
  echo two >> file.txt
  git commit --quiet -am two
) || { echo "fixture setup failed"; exit 1; }

MAIN_SHA="$(git -C "$FIXTURE" rev-parse main)"
ROOT_SHA="$(git -C "$FIXTURE" rev-parse main^)"
# A gh that says that CI last passed on STUB_PASSED.
PASSED_GH="$TMPROOT/passed-gh"
cat >"$PASSED_GH" <<'STUB'
#!/usr/bin/env bash
case "$*" in *"/actions/workflows/ci.yml/runs?branch=main&"*) echo "$STUB_PASSED" ;; *) exit 1 ;; esac
STUB
chmod +x "$PASSED_GH"
TOPIC_SHA="$(git -C "$FIXTURE" rev-parse topic)"

# run_resolve ENV=VAL ...  -> sets RESOLVE_RC and RESOLVE_OUT
# Never the real GitHub: GH_CLI is a command that fails unless a case says otherwise.
run_resolve() {
  local out="$TMPROOT/out.$$"
  : > "$out"
  RESOLVE_RC=0
  ( cd "$FIXTURE" && env GITHUB_OUTPUT="$out" GH_CLI=false PASSED_RETRY_SECONDS=0 "$@" bash "$SCRIPT" ) >/dev/null 2>&1 || RESOLVE_RC=$?
  RESOLVE_OUT="$(cat "$out")"
  rm -f "$out"
}
readonly -f run_resolve

# ---- pull_request: what the branch changed, not what main did meanwhile ------
# A commit of main beside the topic branch, and one that shares no history with it.
AHEAD_SHA="$(git -C "$FIXTURE" commit-tree "${ROOT_SHA}^{tree}" -p "$MAIN_SHA" -m ahead)"
ALONE_SHA="$(git -C "$FIXTURE" commit-tree "${ROOT_SHA}^{tree}" -m alone)"
for base in "$MAIN_SHA" "$AHEAD_SHA"; do
  label="an up to date branch"
  if [ "$base" = "$AHEAD_SHA" ]; then label="a branch behind main"; fi
  run_resolve EVENT_NAME=pull_request PR_BASE_SHA="$base" PR_HEAD_SHA="$TOPIC_SHA"
  if [ "$RESOLVE_RC" -eq 0 ] && [ "$RESOLVE_OUT" = "base-sha=${MAIN_SHA}"$'\n'"head-sha=${TOPIC_SHA}" ]; then
    pass "pull_request: $label starts where it left main"
  else
    fail "pull_request: $label: expected base=$MAIN_SHA head=$TOPIC_SHA, got rc=$RESOLVE_RC [$RESOLVE_OUT]"
  fi
done

# ---- push: verify the actual before..after range on main --------------------
run_resolve EVENT_NAME=push PUSH_BEFORE_SHA="$MAIN_SHA" PUSH_HEAD_SHA="$TOPIC_SHA" GH_CLI="$PASSED_GH" STUB_PASSED="$MAIN_SHA"
if [ "$RESOLVE_RC" -eq 0 ] &&
  grep -qx "base-sha=${MAIN_SHA}" <<<"$RESOLVE_OUT" &&
  grep -qx "head-sha=${TOPIC_SHA}" <<<"$RESOLVE_OUT"; then
  pass "push: emits the event's before and head SHAs verbatim"
else
  fail "push: expected base=$MAIN_SHA head=$TOPIC_SHA, got rc=$RESOLVE_RC [$RESOLVE_OUT]"
fi

# The run of the merge before this one was cancelled: its changes are in the range (#10774).
run_resolve EVENT_NAME=push PUSH_BEFORE_SHA="$MAIN_SHA" PUSH_HEAD_SHA="$TOPIC_SHA" GH_CLI="$PASSED_GH" STUB_PASSED="$ROOT_SHA"
if [ "$RESOLVE_RC" -eq 0 ] && [ "$RESOLVE_OUT" = "base-sha=${ROOT_SHA}"$'\n'"head-sha=${TOPIC_SHA}" ]; then
  pass "push: starts at the last commit on which CI passed, not at the merge before it"
else
  fail "push after a cancelled run: expected base=$ROOT_SHA, got rc=$RESOLVE_RC [$RESOLVE_OUT]"
fi
run_resolve EVENT_NAME=push PUSH_BEFORE_SHA="$MAIN_SHA" PUSH_HEAD_SHA="$TOPIC_SHA"
if [ "$RESOLVE_RC" -eq 0 ] && [ "$RESOLVE_OUT" = "base-sha=${ROOT_SHA}"$'\n'"head-sha=${TOPIC_SHA}" ]; then
  pass "push: without an answer from GitHub it tests too much, not too little"
else
  fail "push without an answer from GitHub: expected base=$ROOT_SHA, got rc=$RESOLVE_RC [$RESOLVE_OUT]"
fi

# ---- push of a tree that CI already passed: the one deliberate empty range --
#
# The real ci-tree-already-validated.sh runs here, against a stubbed gh, so the
# two scripts cannot drift apart. The proof is complete by default; each case
# takes one part away.
PROVEN="$TMPROOT/proven"
mkdir -p "$PROVEN/bin"
cat >"$PROVEN/bin/gh" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  *"/actions/workflows/ci.yml/runs"*) echo "$STUB_PASSED" ;;
  *".user.login"*) echo "$STUB_ORIGIN" ;;
  *"/pulls/7 "*) echo cccccccccccccccccccccccccccccccccccccccc ;;
  *"/check-runs"*) echo "2026-01-01T00:00:00Z $STUB_CONCLUSION" ;;
  *"/commits/cccc"*) echo "$STUB_TREE" ;;
  *) exit 1 ;;
esac
STUB
chmod +x "$PROVEN/bin/gh"
(
  cd "$PROVEN" || exit 1
  git init --quiet --initial-branch=main repo && cd repo || exit 1
  git config user.email test@example.com
  git config user.name test
  mkdir web && echo one >web/file.ts && git add . && git commit --quiet -m one
  echo two >web/file.ts && git commit --quiet -am "feat: two (#7)"
  echo three >web/file.ts && git commit --quiet -am "feat: three (#7)"
) || { echo "proven-push fixture setup failed"; exit 1; }
rev() { git -C "$PROVEN/repo" rev-parse "$1"; }
readonly -f rev

# The commit the event names; empty means the one that is checked out.
PUSHED=""
# Where a full range starts; empty means at <before>, on which CI passed.
STARTS=""
# expect_push <label> <full|empty> <before> [VAR=value ...]
expect_push() {
  local label="$1" want="$2" before="$3" out="$PROVEN/out" log rc=0 head want_base expected
  shift 3
  head="${PUSHED:-$(rev HEAD)}"
  want_base="${STARTS:-$before}"
  [ "$want" = "full" ] || want_base="$head"
  expected="base-sha=$want_base"$'\n'"head-sha=$head"
  [ "$want" = "full" ] || expected="$expected"$'\n'"proven=true"
  : >"$out"
  log="$(cd "$PROVEN/repo" && env GH_CLI="$PROVEN/bin/gh" GITHUB_REPOSITORY=o/r GITHUB_EVENT_NAME=push \
    STUB_ORIGIN="o/r someone" STUB_CONCLUSION=success STUB_TREE="$(rev 'HEAD^{tree}')" \
    STUB_PASSED="$before" PASSED_RETRY_SECONDS=0 GITHUB_OUTPUT="$out" EVENT_NAME=push PUSH_BEFORE_SHA="$before" PUSH_HEAD_SHA="$head" "$@" \
    bash "$SCRIPT" 2>&1)" || rc=$?
  if [ "$rc" -eq 0 ] && [ "$(cat "$out")" = "$expected" ] \
    && [ "$(grep -c '^::notice title=CI already passed on this tree::Pull request #7 passed CI' <<<"$log")" -eq "$([ "$want" = "empty" ] && echo 1 || echo 0)" ]; then
    pass "push: $label -> $want range"
  else
    fail "push: $label: expected the $want range, got rc=$rc [$(tr '\n' ' ' <"$out")] $log"
  fi
}
readonly -f expect_push

expect_push "one merged commit, same tree, CI Success" empty "$(rev HEAD^)"
expect_push "another tree was tested" full "$(rev HEAD^)" STUB_TREE=dddddddddddddddddddddddddddddddddddddddd
expect_push "CI failed on the pull request" full "$(rev HEAD^)" STUB_CONCLUSION=failure
expect_push "the pull request came from Dependabot" full "$(rev HEAD^)" "STUB_ORIGIN=o/r dependabot[bot]"
STARTS="$(rev HEAD~2)"
expect_push "GitHub does not answer" full "$(rev HEAD^)" GH_CLI=false
expect_push "proven, but CI did not pass on the merge before it" full "$(rev HEAD^)" STUB_PASSED="$(rev HEAD~2)"
STARTS=""
expect_push "the proof script breaks (no repository name)" full "$(rev HEAD^)" GITHUB_REPOSITORY=
expect_push "two commits in one push" full "$(rev HEAD~2)"
for lock in package-lock.json engine/Cargo.lock .node-version .github/workflows/ci.yml; do
  mkdir -p "$PROVEN/repo/$(dirname "$lock")"
  echo "$lock" >"$PROVEN/repo/$lock"
  git -C "$PROVEN/repo" add -A && git -C "$PROVEN/repo" commit --quiet -m "chore: $lock (#7)"
  expect_push "$lock changed" full "$(rev HEAD^)"
done
echo "just a name" >"$PROVEN/repo/web/my-package-lock.json"
git -C "$PROVEN/repo" add -A && git -C "$PROVEN/repo" commit --quiet -m "feat: four (#7)"
expect_push "a file that only ends like a lockfile" empty "$(rev HEAD^)"
# deploy-drift-dispatch.sh dispatches CI at main's tip after a merge that got no push run.
# The commit is a proven one, but nobody asked, so nothing may call it proven. And its
# own changes have to be in the range, or the run tests nothing (#10750).
echo "from a bot" >"$PROVEN/repo/web/file.ts"
git -C "$PROVEN/repo" commit --quiet -am "chore(deps): five (#7)"
git -C "$PROVEN/repo" update-ref refs/remotes/origin/main HEAD
: >"$PROVEN/out"
(cd "$PROVEN/repo" && env GH_CLI="$PROVEN/bin/gh" GITHUB_REPOSITORY=o/r GITHUB_EVENT_NAME=workflow_dispatch \
  STUB_ORIGIN="o/r someone" STUB_CONCLUSION=success STUB_TREE="$(rev 'HEAD^{tree}')" STUB_PASSED="$(rev HEAD^)" GITHUB_OUTPUT="$PROVEN/out" \
  EVENT_NAME=workflow_dispatch DISPATCH_SHA="$(rev HEAD)" DEFAULT_BRANCH=main bash "$SCRIPT") >/dev/null 2>&1
dispatched="$(git -C "$PROVEN/repo" diff --name-only "$(sed -n 's/^base-sha=//p' "$PROVEN/out")" "$(sed -n 's/^head-sha=//p' "$PROVEN/out")")"
if [ "$dispatched" = "web/file.ts" ] && ! grep -q 'proven' "$PROVEN/out"; then
  pass "workflow_dispatch on main's tip: the files of that merge, and no claim of a proof"
else
  fail "workflow_dispatch on main's tip: [$(tr '\n' ' ' <"$PROVEN/out")]"
fi
# HEAD is what the proof is about. If the checkout is another commit than the
# pushed one, the proof says nothing.
git -C "$PROVEN/repo" checkout --quiet HEAD^
PUSHED="$(rev main)"
expect_push "the checkout is not the pushed commit" full "$(rev main^)"

# ---- numbers only: said for a pull request and a branch, never for main ------
#
# The real number-changes.mjs on real commits.
NUMBERS="$TMPROOT/numbers"
(
  git init --quiet --initial-branch=main "$NUMBERS" && cd "$NUMBERS" || exit 1
  git config user.email test@example.com
  git config user.name test
  mkdir web
  lock() { printf '{"packages":{"":{},"web":{"version":"%s"}}}\n' "$1" >package-lock.json; printf '{"version":"%s"}\n' "$1" >web/package.json; }
  lock 1.0.0 && git add . && git commit --quiet -m one
  lock 1.0.1 && git commit --quiet -am two
  git update-ref refs/remotes/origin/main HEAD
  git checkout --quiet -b release
  lock 1.1.0 && git commit --quiet -am "version packages"
  git checkout --quiet -b more
  echo x >web/a.ts && git add . && git commit --quiet -m more
) || { echo "numbers fixture setup failed"; exit 1; }
numbers_of() {
  local out="$TMPROOT/numbers.out"
  : >"$out"
  (cd "$NUMBERS" && env GITHUB_OUTPUT="$out" GH_CLI="$PASSED_GH" STUB_PASSED="$(git -C "$NUMBERS" rev-parse main^)" PASSED_RETRY_SECONDS=0 DEFAULT_BRANCH=main "$@" bash "$SCRIPT") >/dev/null 2>&1
  sed -n 's/^numbers=//p' "$out"
}
readonly -f numbers_of
at() { git -C "$NUMBERS" rev-parse "$1"; }
readonly -f at
expect_numbers() {
  local label="$1" want="$2" got
  shift 2
  got="$(numbers_of "$@")"
  if [ "$got" = "$want" ]; then pass "numbers: $label -> '${want:-everything runs}'"; else fail "numbers: $label: expected '$want', got '$got'"; fi
}
readonly -f expect_numbers
expect_numbers "a pull request with versions only" versions EVENT_NAME=pull_request PR_BASE_SHA="$(at main)" PR_HEAD_SHA="$(at release)"
expect_numbers "a manual run on the release branch" versions EVENT_NAME=workflow_dispatch DISPATCH_SHA="$(at release)"
expect_numbers "one more file" "" EVENT_NAME=pull_request PR_BASE_SHA="$(at main)" PR_HEAD_SHA="$(at more)"
expect_numbers "the same versions pushed to main" "" EVENT_NAME=push PUSH_BEFORE_SHA="$(at main^)" PUSH_HEAD_SHA="$(at main)"
expect_numbers "a manual run on main" "" EVENT_NAME=workflow_dispatch DISPATCH_SHA="$(at main)"

# ---- workflow_dispatch: merge-base against the default branch --------------
run_resolve EVENT_NAME=workflow_dispatch DISPATCH_SHA="$TOPIC_SHA" DEFAULT_BRANCH=main
if [ "$RESOLVE_RC" -eq 0 ] &&
  grep -qx "base-sha=${MAIN_SHA}" <<<"$RESOLVE_OUT" &&
  grep -qx "head-sha=${TOPIC_SHA}" <<<"$RESOLVE_OUT"; then
  pass "workflow_dispatch: bases the diff on merge-base(origin/main, github.sha)"
else
  fail "workflow_dispatch: expected base=$MAIN_SHA head=$TOPIC_SHA, got rc=$RESOLVE_RC [$RESOLVE_OUT]"
fi

# On the default branch the merge-base is the dispatched commit itself. That empty
# range made CI for merges by a bot test almost nothing and turn green (#10750). Here
# CI passed on the parent: at the tip, and also when main has moved on since.
MAIN_PARENT="$(git -C "$FIXTURE" rev-parse main^)"
git -C "$FIXTURE" update-ref refs/remotes/origin/newer "$TOPIC_SHA"
for branch in main newer; do
  run_resolve EVENT_NAME=workflow_dispatch DISPATCH_SHA="$MAIN_SHA" DEFAULT_BRANCH="$branch" GH_CLI=false
  # Two commits only, so the oldest one is the parent.
  if [ "$RESOLVE_RC" -eq 0 ] && [ "$RESOLVE_OUT" = "base-sha=${MAIN_PARENT}"$'\n'"head-sha=${MAIN_SHA}" ]; then
    pass "workflow_dispatch: a commit of the default branch is compared with its parent (branch at '$branch')"
  else
    fail "workflow_dispatch on the default branch ('$branch'): expected base=$MAIN_PARENT, got rc=$RESOLVE_RC [$RESOLVE_OUT]"
  fi
done

# ---- workflow_dispatch on main: since the last commit on which CI passed ----
PASSED="$TMPROOT/passed"
mkdir -p "$PASSED/bin"
cat >"$PASSED/bin/gh" <<'STUB'
#!/usr/bin/env bash
case "$2" in
  "repos/o/r/actions/workflows/ci.yml/runs?branch=main&"*) ;;
  *) exit 1 ;;
esac
while [ "$1" != "--jq" ]; do shift; done
# The real query on a real shape: it is what leaves the other runs out.
jq -r "$2" "$STUB_RUNS" | tr -d '\r'
STUB
chmod +x "$PASSED/bin/gh"
(
  cd "$PASSED" || exit 1
  git init --quiet --initial-branch=main repo && cd repo || exit 1
  git config user.email test@example.com
  git config user.name test
  for n in 0 1 2 3 4; do echo "$n" >"file$n" && git add . && git commit --quiet -m "m$n"; done
  git update-ref refs/remotes/origin/main HEAD
) || { echo "last-passed fixture setup failed"; exit 1; }
commit() { git -C "$PASSED/repo" rev-parse "main~$1"; }
readonly -f commit
run_of() { printf '{"head_sha":"%s","event":"%s","conclusion":%s},' "$(commit "$1")" "$2" "$3"; }
readonly -f run_of

# expect_base <label> <commits below the tip> <runs, each with a comma behind it>
expect_base() {
  local label="$1" want out="$PASSED/out" log rc=0
  want="$(commit "$2")"
  printf '{"workflow_runs":[%s]}\n' "${3%,}" >"$PASSED/runs.json"
  : >"$out"
  log="$(cd "$PASSED/repo" && env GH_CLI="$PASSED/bin/gh" GITHUB_REPOSITORY=o/r STUB_RUNS="$PASSED/runs.json" GITHUB_OUTPUT="$out" \
    EVENT_NAME=workflow_dispatch DISPATCH_SHA="$(commit 0)" DEFAULT_BRANCH=main bash "$SCRIPT" 2>&1)" || rc=$?
  if [ "$rc" -eq 0 ] && [ "$(cat "$out")" = "base-sha=$want"$'\n'"head-sha=$(commit 0)" ] \
    && grep -q "^::notice title=What this run tests::.*since $want," <<<"$log"; then
    EXPECT_LOG="$log"
    pass "workflow_dispatch on main: $label"
  else
    fail "workflow_dispatch on main: $label: expected base=$want, got rc=$rc [$(tr '\n' ' ' <"$out")] $log"
  fi
}
readonly -f expect_base
ok='"success"'
expect_base "two merges without a run are both in the range" 2 "$(run_of 2 push "$ok")$(run_of 3 push "$ok")"
expect_base "a manual run that passed counts too" 1 "$(run_of 1 workflow_dispatch "$ok")$(run_of 3 push "$ok")"
expect_base "a run of the tip itself is not its own base" 1 "$(run_of 0 push "$ok")$(run_of 1 push "$ok")"
expect_base "a cancelled, a failed and an open run tested nothing for sure" 4 \
  "$(run_of 1 push '"cancelled"')$(run_of 2 push '"failure"')$(run_of 3 push null)$(run_of 4 push "$ok")"
expect_base "a pull request from a branch called main does not count" 3 "$(run_of 1 pull_request "$ok")$(run_of 3 push "$ok")"
expect_base "no run at all: as far back as the script looks" 4 ""
if grep -q "the last commit on which CI passed" <<<"$EXPECT_LOG"; then fail "the notice claims a passed run that does not exist"; else pass "the notice claims no passed run when there is none"; fi

# GitHub does not answer: as far back as the script looks, and a warning that says so.
: >"$PASSED/out"
log="$(cd "$PASSED/repo" && env GH_CLI=false PASSED_RETRY_SECONDS=0 GITHUB_REPOSITORY=o/r GITHUB_OUTPUT="$PASSED/out" \
  EVENT_NAME=workflow_dispatch DISPATCH_SHA="$(commit 0)" DEFAULT_BRANCH=main bash "$SCRIPT" 2>&1)"
if grep -q "^::warning title=What this run tests::GitHub did not say" <<<"$log" && grep -qx "base-sha=$(commit 4)" "$PASSED/out"; then
  pass "workflow_dispatch on main without an answer from GitHub: everything the script looks at, with a warning"
else
  fail "workflow_dispatch on main without an answer from GitHub: [$(tr '\n' ' ' <"$PASSED/out")] $log"
fi
# A short failure is asked again.
cat >"$PASSED/bin/gh-second" <<'STUB'
#!/usr/bin/env bash
if [ ! -e "$STUB_ASKED" ]; then : >"$STUB_ASKED"; exit 1; fi
echo "$STUB_PASSED"
STUB
chmod +x "$PASSED/bin/gh-second"
: >"$PASSED/out"
(cd "$PASSED/repo" && env GH_CLI="$PASSED/bin/gh-second" STUB_ASKED="$PASSED/asked" STUB_PASSED="$(commit 2)" PASSED_RETRY_SECONDS=0 GITHUB_REPOSITORY=o/r \
  GITHUB_OUTPUT="$PASSED/out" EVENT_NAME=push PUSH_BEFORE_SHA="$(commit 1)" PUSH_HEAD_SHA="$(commit 0)" DEFAULT_BRANCH=main bash "$SCRIPT") >/dev/null 2>&1
if grep -qx "base-sha=$(commit 2)" "$PASSED/out"; then pass "GitHub is asked again after a short failure"; else fail "one failed answer decided the range: [$(tr '\n' ' ' <"$PASSED/out")]"; fi

# ---- Failure posture: never emit a range the script is unsure of -----------
assert_hard_failure() {
  local label="$1"
  shift
  run_resolve "$@"
  if [ "$RESOLVE_RC" -eq 0 ]; then
    fail "$label: exited 0 — an unresolved range must fail the gate, not skip it"
  elif [ -n "$RESOLVE_OUT" ]; then
    fail "$label: exited non-zero but still wrote outputs [$RESOLVE_OUT]"
  else
    pass "$label: exits non-zero and writes no outputs"
  fi
}
readonly -f assert_hard_failure

assert_hard_failure "pull_request with empty base SHA" \
  EVENT_NAME=pull_request PR_BASE_SHA= PR_HEAD_SHA=bbb222
assert_hard_failure "pull_request with empty head SHA" \
  EVENT_NAME=pull_request PR_BASE_SHA="$MAIN_SHA" PR_HEAD_SHA=
assert_hard_failure "pull_request with commits that do not exist" \
  EVENT_NAME=pull_request PR_BASE_SHA=aaa111 PR_HEAD_SHA=bbb222
assert_hard_failure "pull_request without a common commit" \
  EVENT_NAME=pull_request PR_BASE_SHA="$ALONE_SHA" PR_HEAD_SHA="$TOPIC_SHA"
assert_hard_failure "pull_request whose head is already on the base branch" \
  EVENT_NAME=pull_request PR_BASE_SHA="$TOPIC_SHA" PR_HEAD_SHA="$MAIN_SHA"
assert_hard_failure "push with empty before SHA" \
  EVENT_NAME=push PUSH_BEFORE_SHA= PUSH_HEAD_SHA="$TOPIC_SHA"
assert_hard_failure "push with empty head SHA" \
  EVENT_NAME=push PUSH_BEFORE_SHA="$MAIN_SHA" PUSH_HEAD_SHA=
assert_hard_failure "push of a commit without a parent" \
  EVENT_NAME=push PUSH_BEFORE_SHA="$MAIN_SHA" PUSH_HEAD_SHA="$ROOT_SHA"
assert_hard_failure "push with all-zero before SHA" \
  EVENT_NAME=push PUSH_BEFORE_SHA=0000000000000000000000000000000000000000 PUSH_HEAD_SHA="$TOPIC_SHA"
assert_hard_failure "workflow_dispatch with empty github.sha" \
  EVENT_NAME=workflow_dispatch DISPATCH_SHA= DEFAULT_BRANCH=main
assert_hard_failure "workflow_dispatch against an unknown default branch" \
  EVENT_NAME=workflow_dispatch DISPATCH_SHA="$TOPIC_SHA" DEFAULT_BRANCH=nonexistent-branch
assert_hard_failure "workflow_dispatch on a commit without a parent" \
  EVENT_NAME=workflow_dispatch DISPATCH_SHA="$MAIN_PARENT" DEFAULT_BRANCH=main
assert_hard_failure "unset event name" \
  EVENT_NAME=
assert_hard_failure "unsupported event name" \
  EVENT_NAME=schedule DISPATCH_SHA="$TOPIC_SHA" DEFAULT_BRANCH=main

# GITHUB_OUTPUT missing entirely — the one case run_resolve cannot express,
# since it always sets it.
rc=0
(cd "$FIXTURE" && env -u GITHUB_OUTPUT EVENT_NAME=pull_request PR_BASE_SHA="$MAIN_SHA" PR_HEAD_SHA="$TOPIC_SHA" \
  bash "$SCRIPT") >/dev/null 2>&1 || rc=$?
if [ "$rc" -ne 0 ]; then
  pass "unset GITHUB_OUTPUT: exits non-zero"
else
  fail "unset GITHUB_OUTPUT: exited 0 — the resolved range went nowhere and the gate stayed green"
fi

# ---- Wiring pins ------------------------------------------------------------
#
# Reference, not execution — what a static check can honestly claim. Each pin
# names the ticket it protects so a future editor knows what breaks.
pin() {
  local label="$1" file="$2" pattern="$3"
  if [ ! -f "$file" ]; then
    fail "$label: $file not found"
    return
  fi
  if grep -Eq "$pattern" "$file"; then
    pass "$label"
  else
    fail "$label: no line matching /$pattern/ in ${file##*/}"
  fi
}
readonly -f pin

pin "ci.yml still declares the workflow_dispatch trigger (#9161/#9381)" \
  "$CI_YML" '^  workflow_dispatch:'
pin "ci.yml runs merged-tree verification on pushes to main (#9495)" \
  "$CI_YML" '^  push:'
pin "ci.yml isolates concurrency groups by event type (#9495)" \
  "$CI_YML" '^  group: ci-\$\{\{ github\.event_name \}\}-\$\{\{ github\.ref \}\}$'
pin "ci.yml only cancels superseded pull-request runs (#9495)" \
  "$CI_YML" '^  cancel-in-progress: \$\{\{ github\.event_name == .pull_request. \}\}$'
pin "ci.yml passes the push before SHA into the resolver (#9495)" \
  "$CI_YML" 'PUSH_BEFORE_SHA: \$\{\{ github\.event\.before \}\}'
pin "ci-gate takes the proof from the resolver, not from the pair of commits" \
  "$CI_YML" '^          PROVEN: \$\{\{ steps\.refs\.outputs\.proven \}\}$'
# shellcheck disable=SC2016  # the pattern is about the text of the workflow
pin "codeql.yml compares with where the branch left main too (#10834)" \
  "$REPO_ROOT/.github/workflows/codeql.yml" '^ +CHANGED=\$\(git diff --name-only "\$BASE_SHA\.\.\.\$HEAD_SHA"\)$'
pin "ci-gate may read the runs that the resolver asks for" \
  "$CI_YML" '^      actions: read$'
pin "ci.yml gives the resolver a token to ask what CI already proved" \
  "$CI_YML" '^          GH_TOKEN: \$\{\{ github\.token \}\}$'
pin "ci.yml resolves the diff range through this script" \
  "$CI_YML" 'scripts/resolve-ci-diff-range\.sh'
pin "ci-gate consumes the resolved base SHA" \
  "$CI_YML" 'BASE_SHA: \$\{\{ steps\.[a-z-]+\.outputs\.base-sha \}\}'
pin "ci-gate consumes the resolved head SHA" \
  "$CI_YML" 'HEAD_SHA: \$\{\{ steps\.[a-z-]+\.outputs\.head-sha \}\}'
pin "preview-deploy stays pull_request-only (it comments with pull_request.number)" \
  "$CI_YML" "github\.event_name == 'pull_request'"
pin "release.yml dispatches CI onto the release branch (#9161/#9381)" \
  "$RELEASE_YML" 'gh workflow run ci\.yml'
pin "release.yml grants the actions: write the dispatch needs" \
  "$RELEASE_YML" '^  actions: write'
pin "coverage-ratchet.yml dispatches CI onto the ratchet branch (#9193)" \
  "$RATCHET_YML" 'gh workflow run ci\.yml'
pin "coverage-ratchet.yml grants the actions: write the dispatch needs" \
  "$RATCHET_YML" '^  actions: write'

# ---- No quality gate may hide behind the event name ------------------------
#
# The point of dispatching CI at a bot branch is that "CI Success" means the
# SAME thing there as on a human PR. A job inside quality-gates.yml that gates
# on `github.event_name == 'pull_request'` silently skips on the dispatch path
# while the reusable workflow — and therefore CI Success — still reports green.
# Two jobs did exactly that (lighthouse-delta, storybook-internal-gate) and both
# now gate on a path input instead. Reintroducing an event gate anywhere in that
# file re-opens the hole, so it is refused wholesale rather than named job by
# job: a future job would not be covered by a per-job pin.
if [ ! -f "$QG_YML" ]; then
  fail "quality-gates.yml not found at $QG_YML"
else
  qg_exec="$(grep -v '^[[:space:]]*#' "$QG_YML")"
  if [ -z "$qg_exec" ]; then
    fail "comment-strip of quality-gates.yml produced no output — the assertions below would pass vacuously"
  elif grep -qE "github\.event_name" <<<"$qg_exec"; then
    fail "quality-gates.yml gates on github.event_name — that job skips on the workflow_dispatch path that unblocks bot PRs (#9161) while CI Success still reports green. Gate on a path input (see design-changed / web-changed) instead."
  else
    pass "no job in quality-gates.yml gates on github.event_name"
  fi

  # Same failure in a different shape: a step that READS the pull_request
  # payload gets empty strings on a dispatch. storybook-internal-gate diffed
  # two empty SHAs, swallowed the error with `|| echo ""`, and would have
  # reported success having built nothing.
  if grep -qE "github\.event\.pull_request" <<<"$qg_exec"; then
    fail "quality-gates.yml reads github.event.pull_request — empty on a workflow_dispatch run, so the step degrades to a silent no-op rather than failing (#9161)."
  else
    pass "no step in quality-gates.yml reads the pull_request payload"
  fi

  pin "storybook-internal-gate is gated on the design path input" \
    "$QG_YML" 'if: \$\{\{ inputs\.design-changed \}\}'
  pin "ci.yml forwards needs-design into quality-gates" \
    "$CI_YML" 'design-changed: \$\{\{ fromJSON\(needs\.ci-gate\.outputs\.needs-design\) \}\}'

  # Lighthouse must run for every production-build input on every event.
  # `web-changed` is too narrow: packages/ui, nested workspace manifests, the
  # root lockfile, and .node-version can alter the build without touching web/.
  lh_block="$(awk '/^  lighthouse-delta:$/{inblk=1; next} inblk && /^  [a-z]/{exit} inblk' "$QG_YML" | grep -v '^[[:space:]]*#')"
  # An expression of GitHub's, not of the shell.
  # shellcheck disable=SC2016
  lh_if='    if: ${{ !inputs.lighthouse-paused && inputs.web-build-inputs-changed }}'
  if [ -z "$lh_block" ]; then
    fail "could not cut the lighthouse-delta job out of quality-gates.yml — this assertion cannot be verified (fail closed)"
  elif ! grep -qxF "$lh_if" <<<"$lh_block"; then
    fail "lighthouse-delta must be gated by exactly the pause switch (#10589) and inputs.web-build-inputs-changed — event gates skip workflow_dispatch and web-changed misses production build inputs"
  else
    pass "lighthouse-delta is gated by the pause switch and the shared web-build-inputs signal"
  fi

  pin "ci.yml forwards web-build-inputs into quality-gates" \
    "$CI_YML" 'web-build-inputs-changed: \$\{\{ fromJSON\(needs\.ci-gate\.outputs\.needs-web-build-inputs\) \}\}'

  matcher_line="$(grep -v '^[[:space:]]*#' "$CI_YML" | grep -E 'grep -qE .*web_build_inputs=true' || true)"
  matcher="$(sed -nE "s/.*grep -qE '([^']+)'.*/\\1/p" <<<"$matcher_line")"
  if [ -z "$matcher" ]; then
    fail "could not extract the ci.yml web-build-inputs matcher (fail closed)"
  else
    assert_web_input() {
      local path="$1" expected="$2" actual
      if printf '%s\n' "$path" | grep -qE "$matcher"; then actual=true; else actual=false; fi
      if [ "$actual" = "$expected" ]; then
        pass "web-build-inputs matcher: $path => $expected"
      else
        fail "web-build-inputs matcher: $path => $actual, expected $expected (/$matcher/)"
      fi
    }
    # The matcher is extracted from ci.yml, so these fixtures exercise the
    # workflow implementation. ci-gate resolves both PR and dispatch ranges
    # above, and the reusable workflow consumes this shared output for both.
    assert_web_input 'web/src/app/page.tsx' true
    assert_web_input 'packages/ui/src/Button.tsx' true
    assert_web_input 'apps/docs/package.json' true
    assert_web_input 'package.json' true
    assert_web_input 'package-lock.json' true
    assert_web_input '.node-version' true
    # The gate's own files: a change to the gate has to run the gate (#10446).
    assert_web_input '.github/workflows/quality-gates.yml' true
    assert_web_input 'scripts/lighthouse-delta.mjs' true
    assert_web_input 'scripts/__tests__/lighthouse-delta.test.mjs' true
    assert_web_input '.lighthouserc.js' true
    assert_web_input '.github/workflows/ci.yml' false
    assert_web_input 'scripts/check-npm-audit.sh' false
    assert_web_input 'apps/docs/package-lock.json' false
    assert_web_input 'packages/other/src/index.ts' false
    assert_web_input 'docs/guide.md' false
  fi
fi

echo ""
if [ "$FAILURES" -eq 0 ]; then
  echo "All resolve-ci-diff-range.sh tests passed."
  exit 0
else
  echo "$FAILURES test(s) failed."
  exit 1
fi
