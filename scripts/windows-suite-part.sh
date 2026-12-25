#!/usr/bin/env bash
# windows-suite-part.sh — which bash suites one part of the Windows job runs.
#
# `hook-tests-windows` in .github/workflows/ci.yml is a matrix (#10696): one
# after another, the suites took up to 54 minutes under Git Bash. Every part
# runs this script with its own index and prints its own share.
#
# The share is computed from the suites that EXIST, never from a list: each
# suite goes to exactly one part, the longest first and always to the part with
# the least work so far. So a new suite runs without being named anywhere. The
# measured times in scripts/windows-suite-seconds.txt only decide the balance; a
# suite without a time counts as DEFAULT_SECONDS.
#
# Usage: windows-suite-part.sh <index, from 0> <number of parts> [--loads]
#   Prints the suite paths of that part, one on each line.
#   --loads: print the expected seconds of that part instead.
# Exit: 0 = printed; 2 = nothing to print or a broken input (fail closed).
set -uo pipefail

DEFAULT_SECONDS=60

die() {
  echo "::error::windows-suite-part: $1" >&2
  exit 2
}

if [ "$#" -lt 2 ] || [ "$#" -gt 3 ]; then die "usage: <index, from 0> <number of parts> [--loads]"; fi
INDEX="$1"
TOTAL="$2"
MODE="${3:-}"
[[ "$INDEX" =~ ^[0-9]+$ ]] || die "the index '$INDEX' is not a number"
[[ "$TOTAL" =~ ^[1-9][0-9]*$ ]] || die "the number of parts '$TOTAL' is not a positive number"
[ "$INDEX" -lt "$TOTAL" ] || die "the index $INDEX is outside the $TOTAL parts"
if [ -n "$MODE" ] && [ "$MODE" != "--loads" ]; then die "unknown option '$MODE'"; fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)" || die "the repository root cannot be read"
cd "$ROOT" || die "the repository root cannot be read"
TIMES="scripts/windows-suite-seconds.txt"
[ -r "$TIMES" ] || die "$TIMES cannot be read"

shopt -s nullglob
suites=(.claude/hooks/__tests__/*.test.sh scripts/__tests__/*.test.sh)
if [ "${#suites[@]}" -eq 0 ]; then
  echo "::error::No test suites found" >&2
  exit 2
fi

# Same input and same order in every part, whatever the locale of the runner.
export LC_ALL=C
part="$(
  printf '%s\n' "${suites[@]}" \
    | awk -v fallback="$DEFAULT_SECONDS" '
        { sub(/\r$/, "") }
        NR == FNR { if ($1 ~ /^[0-9]+$/ && NF == 2) seconds[$2] = $1; next }
        { print (($0 in seconds) ? seconds[$0] : fallback) "\t" $0 }
      ' "$TIMES" - \
    | sort -t "$(printf '\t')" -k1,1nr -k2,2 \
    | awk -F '\t' -v index_wanted="$INDEX" -v total="$TOTAL" -v mode="$MODE" '
        BEGIN { for (i = 0; i < total; i++) load[i] = 0 }
        {
          best = 0
          for (i = 1; i < total; i++) if (load[i] < load[best]) best = i
          load[best] += $1
          if (best == index_wanted && mode == "") print $2
        }
        END { if (mode == "--loads") print load[index_wanted] }
      '
)" || die "the suites could not be divided"
[ -n "$part" ] || die "part $INDEX of $TOTAL would run no suite; use fewer parts"
printf '%s\n' "$part"
