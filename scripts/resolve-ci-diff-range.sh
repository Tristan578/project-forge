#!/usr/bin/env bash
# resolve-ci-diff-range.sh — resolve the BASE..HEAD range that the ci-gate
# `Detect changed paths` step diffs, for every event ci.yml runs on.
#
# WHY THIS EXISTS (#9161 / #9193 / #9381 / #9495)
# -----------------------------------------------
# ci.yml used to be `pull_request`-only and read the range straight out of
# `github.event.pull_request.{base,head}.sha`. That stranded every bot-authored
# PR, because GitHub's recursion guard says: "events triggered by the
# GITHUB_TOKEN will not create a new workflow run, with the following
# exceptions: workflow_dispatch and repository_dispatch events always create
# workflow runs" — and, for `pull_request` opened/synchronize/reopened, runs are
# created but held in an approval-required state.
#
# So the changesets release PR (changeset-release/main) got ZERO Actions checks
# and the Coverage Ratchet PR (auto/coverage-ratchet) got checks held at
# `action_required` — in both cases the required "CI Success" check never
# reported and the PR was permanently unmergeable. `workflow_dispatch` is the
# documented exception, so ci.yml now carries that trigger and the two producing
# workflows fire it against their own branch after pushing. This script is what
# lets the same ci-gate serve both events.
#
# CONTRACT
# --------
# Reads (env):
#   EVENT_NAME      github.event_name
#   PR_BASE_SHA     github.event.pull_request.base.sha  (pull_request only)
#   PR_HEAD_SHA     github.event.pull_request.head.sha  (pull_request only)
#   PUSH_BEFORE_SHA github.event.before                 (push only)
#   PUSH_HEAD_SHA   github.sha                          (push only)
#   DISPATCH_SHA    github.sha                          (workflow_dispatch)
#   DEFAULT_BRANCH  the repo default branch, e.g. `main`
#   GITHUB_OUTPUT   step-output file
#   GH_TOKEN        github.token, to ask which commit of the default branch CI last
#                   passed on, and what it already proved
# Writes: `base-sha=` and `head-sha=` to $GITHUB_OUTPUT, and `proven=true` for a push
# that CI has already proved (see THE ONE DELIBERATE EMPTY RANGE). Read `proven`, never
# base = head: until #10750 a workflow_dispatch on main's tip gave the same pair without
# any proof.
# And `numbers=versions` or `numbers=coverage` when the whole difference is nothing but
# version numbers or coverage thresholds (scripts/number-changes.mjs, #10826). Only for a
# pull request, or a manual run off the default branch: a run on main saves the caches that
# pull requests read, and their keys contain the lockfile, versions included.
#
# FAILURE POSTURE — the important part. Every ci-gate output is a grep over the
# resolved diff. An EMPTY diff is not a safe default: it sets all fourteen
# filters false, every path-gated job legitimately skips, and check-ci-success.sh
# tolerates legitimate skips — so a silent resolution failure would render a
# fully green "CI Success" that ran nothing. This script therefore exits
# non-zero on any unresolved input rather than emitting a range it is not sure
# of. Never soften that into a fallback.
#
# THE ONE DELIBERATE EMPTY RANGE — a push whose exact tree already passed CI.
# A merge used to repeat all of CI on main (144 job-minutes on 2026-12-24, run
# 51669564414) beside CD, while pull requests waited up to 27 minutes for a
# runner. That run exists for merges whose result nobody tested (#9495). When
# the pull request was up to date, its own "CI Success" is about the same bytes,
# and then base = head is emitted, so every path-gated job skips. It takes
# POSITIVE proof, from scripts/ci-tree-already-validated.sh, the script CD
# trusts for the same decision; anything unproven keeps the full range. Four
# pushes run in full even with proof:
#   - one with an untested merge before it: see THE RANGE ON THE DEFAULT BRANCH;
#   - more than one commit: the proof is about the last one's pull request, and
#     its path filters never saw the files of the others;
#   - a changed lockfile, .node-version or workflow: pull requests can read only
#     caches that main has saved, the first two are part of most keys, and a
#     workflow can bring new keys;
#   - a fork or Dependabot: see REQUIRE_RUN_WITH_SECRETS in that script.
#
# THE RANGE ON THE DEFAULT BRANCH. A green run on main has to mean "everything up to
# here is tested", because the next run starts from it. When merges come quickly, GitHub
# cancels the waiting runs (35 of the last 100 on 2026-12-25), and a merge by a bot can
# get none. Those changes were never looked at again (#10774). So a run on main starts at
# the last commit on which CI passed, whatever the event says came before it, and it may
# be left out as proven only when that commit is its parent.
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

EVENT_NAME="${EVENT_NAME:-}"
PR_BASE_SHA="${PR_BASE_SHA:-}"
PR_HEAD_SHA="${PR_HEAD_SHA:-}"
PUSH_BEFORE_SHA="${PUSH_BEFORE_SHA:-}"
PUSH_HEAD_SHA="${PUSH_HEAD_SHA:-}"
DISPATCH_SHA="${DISPATCH_SHA:-}"
DEFAULT_BRANCH="${DEFAULT_BRANCH:-main}"
GITHUB_OUTPUT="${GITHUB_OUTPUT:-}"

die() {
  echo "::error::resolve-ci-diff-range: $1"
  exit 1
}

[ -n "$GITHUB_OUTPUT" ] || die "GITHUB_OUTPUT is unset — nowhere to write the resolved range"

# Succeeds only when CI has provably passed on exactly this pushed tree.
push_is_proven() {
  local before="$1" head="$2" changed verdict
  PROVEN_BY=""
  if [ "$(git rev-parse --verify --quiet HEAD)" != "$head" ] \
    || [ "$(git rev-parse --verify --quiet "${head}^")" != "$before" ]; then
    echo "Full run: the push is not exactly one commit on top of $before"
    return 1
  fi
  changed="$(git -c core.quotePath=false diff --no-renames --name-only "$before" "$head")" || return 1
  if grep -qE '(^|/)(package-lock\.json|Cargo\.lock)$|^\.node-version$|^\.github/workflows/' <<<"$changed"; then
    echo "Full run: a lockfile, .node-version or a workflow changed, so main has to save new caches"
    return 1
  fi
  # Without GITHUB_OUTPUT: its verdict is read here, not published as an output.
  verdict="$(GITHUB_OUTPUT='' REQUIRE_RUN_WITH_SECRETS=1 bash "$SCRIPT_DIR/ci-tree-already-validated.sh")" || return 1
  printf '%s\n' "$verdict"
  [ "$(tail -n 1 <<<"$verdict")" = "validated=true" ] || return 1
  PROVEN_BY="$(sed -nE 's/^Merged from pull request (#[0-9]+)$/\1/p' <<<"$verdict")"
  [ -n "$PROVEN_BY" ]
}

proven=false
may_be_numbers=false
# Set LAST_PASSED to the newest commit below $1 on the default branch on which CI passed.
# Without one among the last PASSED_LOOKBACK, or without an answer from GitHub, it is the
# oldest of those: too much is tested then, never too little. Only a success counts; a
# cancelled run has tested nothing. Fails only when $1 has no parent.
PASSED_LOOKBACK=50
LAST_PASSED=""
LAST_PASSED_IS=""
find_last_passed() {
  local head="$1" passed="" commit oldest="" attempt
  for attempt in 1 2 3; do
    if passed="$("${GH_CLI:-gh}" api "repos/${GITHUB_REPOSITORY:-}/actions/workflows/ci.yml/runs?branch=${DEFAULT_BRANCH}&status=success&per_page=100" \
      --jq '.workflow_runs[] | select(.event == "push" or .event == "workflow_dispatch") | select(.conclusion == "success") | .head_sha' 2>/dev/null)"; then break; fi
    passed=""
    if [ "$attempt" -eq 3 ]; then
      echo "::warning title=What this run tests::GitHub did not say on which commit CI last passed, so this run tests the last ${PASSED_LOOKBACK} commits."
    else
      sleep "${PASSED_RETRY_SECONDS:-5}"
    fi
  done
  LAST_PASSED_IS="as far back as it looks, because CI is not known to have passed on any commit in between"
  while IFS= read -r commit; do
    oldest="$commit"
    if grep -qxF "$commit" <<<"$passed"; then
      LAST_PASSED_IS="the last commit on which CI passed"
      break
    fi
  done < <(git rev-list --first-parent --skip=1 --max-count="$PASSED_LOOKBACK" "$head" 2>/dev/null)
  LAST_PASSED="$oldest"
  [ -n "$LAST_PASSED" ]
}

announce_last_passed() {
  echo "::notice title=What this run tests::Everything that changed on ${DEFAULT_BRANCH} since ${LAST_PASSED}, ${LAST_PASSED_IS}."
}

case "$EVENT_NAME" in
  pull_request)
    [ -n "$PR_BASE_SHA" ] || die "pull_request event with an empty base SHA"
    [ -n "$PR_HEAD_SHA" ] || die "pull_request event with an empty head SHA"
    head_sha="$PR_HEAD_SHA"
    # From where the branch left the default branch, not from its tip: a comparison with
    # the tip counts everything that landed there since as a change of this pull request
    # (#10834). What landed is tested by its own run. The files tested are the merge of
    # both, and they differ from the tip only where the branch changed something.
    base_sha="$(git merge-base "$PR_BASE_SHA" "$head_sha" 2>/dev/null)"
    [ -n "$base_sha" ] \
      || die "no merge-base between ${PR_BASE_SHA} and ${head_sha} — refusing to emit an unresolved diff range"
    [ "$base_sha" != "$(git rev-parse --verify --quiet "${head_sha}^{commit}")" ] \
      || die "${head_sha} is already on the base branch — refusing to emit an empty diff range"
    may_be_numbers=true
    ;;
  push)
    [ -n "$PUSH_BEFORE_SHA" ] || die "push event with an empty before SHA"
    [ -n "$PUSH_HEAD_SHA" ] || die "push event with an empty head SHA"
    [ "$PUSH_BEFORE_SHA" != "0000000000000000000000000000000000000000" ] \
      || die "push event has an all-zero before SHA — refusing to turn a first/forced push into an empty green run"
    head_sha="$PUSH_HEAD_SHA"
    find_last_passed "$head_sha" \
      || die "${head_sha} has no parent — refusing to emit an empty diff range"
    base_sha="$LAST_PASSED"
    if [ "$base_sha" != "$PUSH_BEFORE_SHA" ]; then
      announce_last_passed
    elif push_is_proven "$base_sha" "$head_sha"; then
      echo "::notice title=CI already passed on this tree::Pull request $PROVEN_BY passed CI on exactly these files, so the path-gated jobs are not repeated on main."
      base_sha="$head_sha"
      proven=true
    fi
    ;;
  workflow_dispatch)
    [ -n "$DISPATCH_SHA" ] || die "workflow_dispatch event with an empty github.sha"
    head_sha="$DISPATCH_SHA"

    # `actions/checkout` fetches the dispatched ref only, so the default branch
    # may have no local ref to merge-base against. Fetch it on demand; the
    # checkout step leaves credentials configured for this.
    if ! git rev-parse --verify --quiet "refs/remotes/origin/${DEFAULT_BRANCH}" >/dev/null; then
      git fetch --no-tags --quiet origin \
        "+refs/heads/${DEFAULT_BRANCH}:refs/remotes/origin/${DEFAULT_BRANCH}" 2>/dev/null \
        || die "cannot fetch origin/${DEFAULT_BRANCH} to resolve the diff base"
    fi

    base_sha="$(git merge-base "refs/remotes/origin/${DEFAULT_BRANCH}" "$head_sha" 2>/dev/null)"
    [ -n "$base_sha" ] \
      || die "no merge-base between origin/${DEFAULT_BRANCH} and ${head_sha} — refusing to emit an empty diff range"

    # A commit of the default branch is its own merge-base. deploy-drift-dispatch.sh
    # starts CI on exactly such a commit, for a merge by a bot that got no push run
    # (#9640), and with an empty range that run tested almost nothing and was green
    # (#10750). The base is the last commit on which CI passed, not the parent: two such
    # merges can land before the next check, and the first one would never be tested.
    if [ "$base_sha" = "$(git rev-parse --verify --quiet "${head_sha}^{commit}")" ]; then
      find_last_passed "$head_sha" \
        || die "${head_sha} is on ${DEFAULT_BRANCH} and has no parent — refusing to emit an empty diff range"
      base_sha="$LAST_PASSED"
      announce_last_passed
    else
      may_be_numbers=true
    fi
    ;;
  "")
    die "EVENT_NAME is unset"
    ;;
  *)
    die "unsupported event '${EVENT_NAME}' — ci.yml runs on pull_request, push, and workflow_dispatch only"
    ;;
esac

numbers=""
if [ "$may_be_numbers" = "true" ]; then
  case "$(node "$SCRIPT_DIR/number-changes.mjs" "$base_sha" "$head_sha" 2>/dev/null)" in
    versions)
      numbers=versions
      echo "::notice title=Only version numbers changed::Versions of our own packages, their changelogs and used changesets, and nothing else. Only the checks that read those files run (scripts/number-changes.mjs)."
      ;;
    coverage)
      numbers=coverage
      echo "::notice title=Only coverage thresholds changed::Higher thresholds and the lines that repeat them, and nothing else. The web tests run, but no browser and no engine (scripts/number-changes.mjs)."
      ;;
  esac
fi

{
  echo "base-sha=${base_sha}"
  echo "head-sha=${head_sha}"
  if [ "$proven" = "true" ]; then echo "proven=true"; fi
  if [ -n "$numbers" ]; then echo "numbers=$numbers"; fi
} >> "$GITHUB_OUTPUT"

echo "Diff range for ${EVENT_NAME}: ${base_sha}..${head_sha}"
