#!/usr/bin/env bash
# Unit tests for scripts/check-npm-audit.sh — the hardened npm-audit allowlist
# gate — plus structural assertions that it is wired into the Quality Gates
# `security` job (replacing the raw `npm audit --audit-level=high`) and that its
# own decision logic is exercised by a REQUIRED check (the CI Self-Defense Tests
# job that rides ci-success), not an advisory one.
#
# WHY THIS GATE EXISTS
# --------------------
# This tree recurrently picks up transitive, dev-only advisories whose only
# patched release the pinning toolchain cannot take (npm `overrides` do not
# cascade into nested copies; `--omit=dev` does not prune them). Such an advisory
# cannot be relocked away, so the gate must be able to WAIVE it BY ID — pinned to
# the exact node_modules location(s) that are un-relockable — while staying hard
# for everything else. A raw `npm audit --audit-level=high` has no such seam: it
# is all-or-nothing, so one un-relockable advisory forces the whole gate off.
#
# PF-1046 emptied the allowlist — every advisory ever waived here was
# eventually relocked away and pruned — and for a while a raw
# `npm audit --audit-level=high` would have passed. The seam was kept for exactly
# the day the next un-relockable high landed, and that day came on 2026-10-03:
# braces GHSA-vfj7-8cjw-p6xm (no release outside its "<=3.0.3" range existed).
# That waiver was pruned in #10440, once npm's advisory data stopped mapping the
# id to braces and every audited workspace reported it "not present", so the
# allowlist is empty again. This suite tests BOTH halves independently of what
# the tree happens to waive — the shipped configuration (section 0, running the
# real gate, plus an empty-allowlist variant that must behave identically while
# the shipped list is empty) and the waiver machinery (every later
# section, against a variant whose allowlist is REPLACED by one synthetic entry,
# built by make_gate_variant). See the History note in the gate for the four
# pruned entries and what generalizes.
#
# MAP OF THIS FILE
# ----------------
# This file is long. Its sections are announced at RUNTIME rather than by comment
# banners, so the table of contents is a grep, and this is it (no line numbers
# here on purpose -- they would rot on the next round; the grep never does):
#
#   grep -n '^echo "=== ' scripts/__tests__/check-npm-audit.test.sh
#
# (anchored at column 0 so this comment block is not itself a hit.)
#
#   1. check-npm-audit.sh contract .............. the gate's own decision logic:
#      exit codes, severity thresholds, waiver matching, fail-closed paths.
#   2. allowlist entry format + multi-path pins . malformed waivers and the
#      location pins added in PF-1009, via make_gate_variant. Sections 1-2 are
#      the only ones whose individual cases carry `# --- N.` markers -- numbered
#      1-11 in section 1 and 12-15 in section 2, with letter-suffixed variants
#      where one case grew a family. Their live inventory is another grep, for
#      the same reason as above, and the ranges DID rot: the 6-family reached 6w
#      and case 11 grew 11b/11c a few rounds after this block first enumerated
#      them.
#
#        grep -n '^# --- ' scripts/__tests__/check-npm-audit.test.sh
#
#      Everything after section 2 is grouped by target, not numbered.
#   3. gate script hardening (structural) ....... properties of the gate FILE
#      (seam not wired, fail-closed ordering) rather than of a gate run.
#   4-6. <workflow>.yml integration wiring ...... one section each for
#      quality-gates.yml, cd.yml and ci.yml: proof the gate is actually INVOKED
#      and that nothing can silently unwire it. This is the bulk of the file and
#      the reason it is long -- see ENFORCEMENT SHAPE below.
#   7. suite hygiene (structural) ............... the suite auditing ITSELF (the
#      executable-line filter, its volume pin, the heredoc-opener set).
#   8. bash runtime-error sweep ................. the accumulated-error check.
#
# ENFORCEMENT SHAPE
# -----------------
# Sections 4-6 are not a list of ad-hoc greps. They apply one idiom repeatedly:
# pin the EXACT SET OF LINES of a block, rather than describe what its lines may
# look like. That choice is the scar tissue of ~30 review rounds in which every
# byte-pattern rule (which keys may appear, which shapes open a heredoc, which
# lines look like job keys) was defeated by a spelling it did not model -- YAML
# `\u` escapes, quoted scalars continuing at any indentation, plain-scalar
# continuations extending a value from the line below. An exact line set is
# spelling-independent by construction: an inserted line is unexpected whatever
# it spells. The cost is deliberate churn -- adding a job or bumping an action
# reddens the suite until the expected set is updated, which is the prompt, not
# a defect. See ROUND 33 above $expected_steps_1 for the routine trigger.
#
# WHY EACH PIN EXISTS
# -------------------
# Nearly every assertion here was added because a specific mutation measured
# GREEN against the suite as it then stood. Those measurements -- what was
# attacked, what it scored before and after, and which alternatives were rejected
# -- are logged round by round in docs/guides/npm-audit-gate-hardening.md. Read
# it before weakening, widening or deleting a pin: the reason is rarely visible
# from the assertion alone, and several pins look redundant with a neighbour
# precisely because the neighbour was measured insufficient on its own.
#
# HERMETIC TESTING
# ----------------
# The gate reads its audit command from $NPM_AUDIT_CMD (default real
# `npm audit --json`). MOST tests inject `cat <fixture>` / `printf …` stubs in a
# throwaway git repo so the branching/exit-code contract is pinned without npm or
# the network. CI never sets the seam -- and wiring it there is itself a finding
# the suite blocks (section 3), since the gate `eval`s whatever it holds.
#
# TWO cases deliberately bypass the seam, and both are load-bearing. 11b runs the
# shipped DEFAULT command for real (seam unset and `env -u`'d, against a PATH
# shim) because for 200 assertions nothing ever executed the string CI actually
# runs; 11c drives the gate with an unresolvable PATH so its `command -v jq`
# fail-closed guard is reached. "Hermetic" here therefore means "no npm, no
# network" -- NOT "always through the seam".
#
# Three additional harness pieces: make_gate_variant (sed-swaps ONLY the
# ALLOWED_ADVISORIES entry literal, so allowlist-format validation and
# multi-path pins are exercised without another seam in the shipped gate);
# make_npm_shim + run_gate_default_cmd (the PATH shim 11b needs, recording the
# argv the default resolves to, so that pin is BY EFFECT rather than by
# spelling); and an automatic bash-runtime-error sweep (run_gate_script logs any
# unbound-variable / bad-substitution / syntax-error text a gate invocation
# leaks; the suite fails at the end if any accumulated — catching the macOS
# bash-3.2 empty-array crash class even when the exit code coincides with the
# expected verdict).
set -uo pipefail

# SIGPIPE-safe matching: feed grep/awk from a here-string (`grep PAT <<<"$var"`),
# never pipe a large variable's `echo` into grep/awk — under pipefail the reader
# closing the pipe on first match SIGPIPEs the writer and misreports a real match
# as a miss (this bit CI on the ~31 KB ci.yml read). The same mechanism inverts a
# NEGATIVE assertion into a false PASS: a here-string-fed stage chained into a
# further `grep -q` gets SIGPIPE'd when the reader exits on an EARLY match, the
# pipeline goes non-zero, and the `if` falls through to the pass branch — so a
# wired bypass near the top of a workflow file would be reported as absent.
# Discipline: materialize every intermediate (comment-strip, context window) into
# a variable first, then match with a SINGLE grep against a here-string. The
# suite-hygiene guards at the end fail if either antipattern is reintroduced.

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/../check-npm-audit.sh"
REPO_ROOT="$(cd "$HERE/../.." && pwd)"
CI_YML="$REPO_ROOT/.github/workflows/ci.yml"
QG_YML="$REPO_ROOT/.github/workflows/quality-gates.yml"
CD_YML="$REPO_ROOT/.github/workflows/cd.yml"
FAILURES=0

pass() { echo "  PASS: $1"; }
readonly -f pass
fail() { echo "  FAIL: $1"; FAILURES=$((FAILURES + 1)); }
readonly -f fail

[ -f "$SCRIPT" ] || { echo "gate script not found: $SCRIPT"; exit 1; }
command -v jq >/dev/null 2>&1 || { echo "jq is required to run these tests"; exit 1; }

FIX="$(mktemp -d)"
trap 'rm -rf "$FIX"' EXIT

# A throwaway git repo with a `ws` subdir the gate can cd into. The gate resolves
# the workspace under `git rev-parse --show-toplevel`, so it needs a real repo.
REPO="$(mktemp -d)"
(
  cd "$REPO" || exit 1
  git init -q
  git config user.email t@t.t
  git config user.name t
  mkdir ws
  git add -A
  git commit -q --allow-empty -m init
)
trap 'rm -rf "$FIX" "$REPO"' EXIT

# Run a gate script inside $REPO against a workspace (default `ws`) with a
# given audit stub command. Echoes "<exit>|<output>".
#
# AUTOMATIC bash-runtime-error detection: any `unbound variable` / `bad
# substitution` / `syntax error` leaking from the gate is appended to
# $FIX/bash-errors.log and failed at the END of the suite — even when the exit
# code coincides with the expected verdict. This is the macOS bash-3.2 trap: an
# empty-array "${arr[@]}" expansion under set -u aborts the subshell INSIDE a
# command substitution, and the crashed substitution's empty capture used to
# read as a WAIVED verdict for the wrong reason, invisibly.
run_gate_script() {
  local script="$1" auditcmd="$2" ws_arg="${3:-ws}" out rc
  out="$(cd "$REPO" && NPM_AUDIT_CMD="$auditcmd" NPM_AUDIT_RETRY_DELAY=0 bash "$script" "$ws_arg" 2>&1)"
  rc=$?
  grep -E 'unbound variable|bad substitution|syntax error' <<<"$out" >> "$FIX/bash-errors.log" || true
  printf '%s|%s' "$rc" "$out"
}
readonly -f run_gate_script

# Same, against the gate under test with its allowlist REPLACED by one synthetic
# waiver ($WAIVED_GATE, built below), so the WAIVED / pin-violation / anti-rot
# cases do not depend on whatever the shipped gate waives this week; every byte
# of gate logic is otherwise identical. Cases that must see the SHIPPED
# allowlist call run_gate_script "$SCRIPT" directly.
run_gate() {
  run_gate_script "$WAIVED_GATE" "$1"
}
readonly -f run_gate

# Same, but invoked with the ROOT workspace arg (`.`) — the invocation shape
# quality-gates.yml/cd.yml use for the repo-root audit (PF-1010 / #9029).
run_gate_root() {
  run_gate_script "$WAIVED_GATE" "$1" .
}
readonly -f run_gate_root

# Helper: write a fixture file, echo its absolute path.
fixture() { local name="$1"; cat > "$FIX/$name"; echo "$FIX/$name"; }
readonly -f fixture

# Build a gate-script VARIANT whose only byte difference from the real gate is
# its ALLOWED_ADVISORIES BODY, replaced wholesale by ONE line ($2 — an entry
# including its surrounding double quotes, or a bare `# ...` comment for an
# empty allowlist). This exercises the whole waiver path — allowlist-format
# validation, the WAIVED verdict, the comma-separated multi-path pin machinery,
# the anti-rot note — against otherwise-identical gate code, without adding
# another test seam to the shipped script.
#
# The harness has now been inverted twice, both times for the same reason: it
# must not depend on what the tree happens to waive. It used to sed-SWAP the real
# gate's sole live entry, so relocking that dependency (the outcome the gate
# exists to produce) broke the suite. PF-1046 emptied the allowlist and the
# harness INSERTED a synthetic entry instead — which broke the day a real waiver
# (braces, 2026-10-03) came back, because every variant would then carry two
# entries and the anti-rot note for the real one would fire on every fixture.
# REPLACING the body is indifferent to the shipped allowlist in both directions:
# adding, pruning or re-pinning a real waiver no longer touches any variant.
# The fixtures still use a real advisory id (GHSA-mh99-v99m-4gvg, brace-expansion
# — relocked away in PF-1045) purely because a realistic id/title/path triple
# makes the fixtures readable; nothing about the gate's behavior depends on that
# particular id.
#
# Four sanity checks abort the whole suite loudly rather than let a variant
# silently test something else, each DERIVED from the files rather than from a
# remembered shape: the anchor must occur exactly once at column 0; the real
# gate's body must be closed by a column-0 `)` (or the replacement would swallow
# the rest of the gate); the variant's body, cut by the same column-0 awk range
# the structural pin uses, must read back as exactly the one line asked for; and
# every line OUTSIDE the two bodies must be byte-identical between the real gate
# and the variant.
#
# The result comes back through the GATE_VARIANT global, NOT stdout, and that is
# load-bearing rather than stylistic. `v="$(make_gate_variant ...)"` runs the
# function in a SUBSHELL, where `exit 1` unwinds only that subshell: the
# diagnostic is captured into `$v` instead of printed, `$v` becomes a path that
# does not exist, and the suite continues, reporting every downstream case as a
# `127` command-not-found rather than naming the real cause once. Measured
# exactly that while mutation-testing this harness. Writing to a global keeps the
# abort in the caller's shell; diagnostics go to stderr so nothing can capture
# them either.
ALLOWLIST_ANCHOR='ALLOWED_ADVISORIES=('
GATE_VARIANT=''
make_gate_variant() {
  local name="$1" entry="$2" anchors body outside_real outside_variant
  GATE_VARIANT=''
  # raw-grep-ok: -x is a whole-line match, so only a line that IS exactly the anchor counts; a comment line starts with '#' and cannot equal it.
  anchors="$(grep -cxF "$ALLOWLIST_ANCHOR" "$SCRIPT" || true)"
  if [ "$anchors" != "1" ]; then
    echo "make_gate_variant: expected exactly one column-0 '$ALLOWLIST_ANCHOR' line in the gate, found $anchors — did the declaration change?" >&2; exit 1
  fi
  awk '/^ALLOWED_ADVISORIES=\(/{f=1;next} f && /^\)/{closed=1;exit} END{exit !closed}' "$SCRIPT" \
    || { echo "make_gate_variant: the gate's ALLOWED_ADVISORIES body has no column-0 ')' — replacing it would swallow the rest of the gate" >&2; exit 1; }
  awk -v anchor="$ALLOWLIST_ANCHOR" -v entry="  $entry" '
    $0 == anchor { print; print entry; skip = 1; next }
    skip && /^\)/ { skip = 0 }
    !skip { print }
  ' "$SCRIPT" > "$FIX/$name"
  body="$(awk '/^ALLOWED_ADVISORIES=\(/{f=1;next} f && /^\)/{exit} f' "$FIX/$name")"
  if [ "$body" != "  $entry" ]; then
    echo "make_gate_variant: $name's ALLOWED_ADVISORIES body is not exactly the one requested line — replacement did not take. Got:" >&2
    printf '%s\n' "$body" >&2; exit 1
  fi
  outside_real="$(awk '/^ALLOWED_ADVISORIES=\(/{print;f=1;next} f && /^\)/{f=0} !f' "$SCRIPT")"
  outside_variant="$(awk '/^ALLOWED_ADVISORIES=\(/{print;f=1;next} f && /^\)/{f=0} !f' "$FIX/$name")"
  if [ -z "$outside_real" ] || [ "$outside_real" != "$outside_variant" ]; then
    echo "make_gate_variant: $name differs from the real gate OUTSIDE the allowlist body (or the cut read nothing) — the variant would test different gate code" >&2; exit 1
  fi
  GATE_VARIANT="$FIX/$name"
}
readonly -f make_gate_variant

# The gate variant that MOST cases below run against: the real gate with its
# allowlist replaced by one waived advisory, pinned to the root brace-expansion
# path the fixtures use. `run_gate`/`run_gate_root` target this rather than
# $SCRIPT so that the WAIVED / pin / anti-rot cases see exactly one, known waiver
# whatever the shipped allowlist holds. Cases that must observe the SHIPPED
# allowlist (section 0 below, and the structural pins near the end) name $SCRIPT
# explicitly.
WAIVED_ID='GHSA-mh99-v99m-4gvg'
WAIVED_PIN='node_modules/brace-expansion'
make_gate_variant gate-waived.sh "\"$WAIVED_ID:$WAIVED_PIN\""
WAIVED_GATE="$GATE_VARIANT"

# The bash-runtime-error log run_gate_script appends to; swept at suite end.
: > "$FIX/bash-errors.log"

echo "=== shipped allowlist — the real gate, unmodified (plus its empty steady state) ==="
# Everything after this section runs against $WAIVED_GATE (one synthetic
# entry), so the cases here are the ONLY ones that observe the gate as it ships.
# What needs proving here:
#
#   (a) An EMPTY array works: the state the gate ships in since braces was
#       pruned (#10440). $EMPTY_GATE is the real gate with its body replaced by the
#       placeholder comment, and it must pass a clean report and block an
#       unwaived one. Under `set -u`, bash older than 4.4 — macOS ships 3.2, and
#       `#!/usr/bin/env bash` resolves to it there — aborts on a plain
#       "${ARR[@]}" expansion of an empty array. The gate reads the array at
#       three sites, all guarded with ${ARR[@]+"${ARR[@]}"}. Drop a guard and the
#       abort happens inside a command substitution: the capture comes back
#       empty and scores as WAIVED, so the gate fails OPEN with a green exit
#       code. The `unbound variable` check below (and the end-of-suite sweep of
#       $FIX/bash-errors.log) catches that ONLY when the suite runs under
#       bash < 4.4, i.e. on macOS. CI runs bash 5, where the same expansion is
#       not an error, so on CI that check cannot fail: dropping any one guard
#       was measured green there. What CI enforces is the structural pin in the
#       "gate script hardening" section, which reads the gate file and requires
#       every ALLOWED_ADVISORIES[ mention to sit inside the guarded form.
#   (b) A high advisory the allowlist does not name BLOCKS, on both the shipped
#       gate and the empty one. The waived-fixture cases further down all pass
#       through a variant that carries a synthetic waiver, so without these the
#       suite would never once assert what the shipped gate does to a real,
#       unwaived advisory.
#   (c) The pruned braces waiver is really gone from the shipped gate:
#       GHSA-vfj7-8cjw-p6xm at node_modules/braces, the exact row it used to
#       waive, now BLOCKS as non-allowlisted (exit 1). braces 3.0.3 is still in
#       the tree; the advisory left because npm stopped mapping it, so if it is
#       re-mapped this is the result CI will show. Re-adding the entry turns
#       this case red.
make_gate_variant gate-empty.sh '# (no waivers in effect)'
EMPTY_GATE="$GATE_VARIANT"

f="$(fixture shipped-clean.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{}}
JSON
)"
res="$(run_gate_script "$SCRIPT" "cat $f")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "0" ]; then pass "shipped gate: clean report passes (exit 0)"; else fail "shipped gate should exit 0 on a clean report, got $rc — output: $out"; fi
res="$(run_gate_script "$EMPTY_GATE" "cat $f")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "0" ]; then pass "empty-allowlist gate: clean report passes (exit 0)"; else fail "empty-allowlist gate should exit 0 on a clean report, got $rc — output: $out"; fi
if ! grep -qF "unbound variable" <<<"$out"; then pass "empty-allowlist gate: no unbound-variable crash on the array reads (can only fail under bash < 4.4; the structural guard pin is what CI enforces)"; else fail "empty-allowlist gate: empty-array expansion crashed — a \${ARR[@]+\"\${ARR[@]}\"} guard is missing, and the crash fails OPEN"; fi

f="$(fixture shipped-high.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{
  "brace-expansion":{"name":"brace-expansion","severity":"high","via":[
    {"source":1,"name":"brace-expansion","title":"brace-expansion unbounded expansion DoS","url":"https://github.com/advisories/GHSA-mh99-v99m-4gvg","severity":"high","range":"<=5.0.7"}],
    "nodes":["node_modules/brace-expansion"]}}}
JSON
)"
res="$(run_gate_script "$SCRIPT" "cat $f")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "1" ]; then pass "shipped gate: a high advisory it does not name blocks (exit 1)"; else fail "shipped gate should exit 1 on an unwaived high advisory, got $rc — has the allowlist gained an entry for GHSA-mh99-v99m-4gvg?"; fi
if grep -qF "::error::non-allowlisted advisory" <<<"$out"; then pass "shipped gate: the block is reported as non-allowlisted, not as a pin violation"; else fail "shipped gate: expected the non-allowlisted ::error:: annotation — output: $out"; fi
res="$(run_gate_script "$EMPTY_GATE" "cat $f")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "1" ]; then pass "empty-allowlist gate: a high advisory blocks (exit 1)"; else fail "empty-allowlist gate should exit 1 on a high advisory, got $rc"; fi
if grep -qF "::error::non-allowlisted advisory" <<<"$out"; then pass "empty-allowlist gate: the block is reported as non-allowlisted"; else fail "empty-allowlist gate: expected the non-allowlisted ::error:: annotation — output: $out"; fi

# (c) The report shape braces had as of 2026-10-03 (`npm audit --json` in web):
# the source advisory plus the four string-via propagation rows npm emitted for
# its chain (micromatch, fast-glob, @next/eslint-plugin-next and
# eslint-config-next).
f="$(fixture shipped-braces-unwaived.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{
  "braces":{"name":"braces","severity":"high","via":[
    {"source":1240992,"name":"braces","title":"braces vulnerable to stack-exhaustion denial of service through deeply nested patterns","url":"https://github.com/advisories/GHSA-vfj7-8cjw-p6xm","severity":"high","range":"<=3.0.3"}],
    "nodes":["node_modules/braces"]},
  "micromatch":{"name":"micromatch","severity":"high","via":["braces"],"nodes":["node_modules/micromatch"]},
  "fast-glob":{"name":"fast-glob","severity":"high","via":["micromatch"],"nodes":["node_modules/fast-glob"]},
  "@next/eslint-plugin-next":{"name":"@next/eslint-plugin-next","severity":"high","via":["fast-glob"],"nodes":["node_modules/@next/eslint-plugin-next"]},
  "eslint-config-next":{"name":"eslint-config-next","severity":"high","via":["@next/eslint-plugin-next"],"nodes":["node_modules/eslint-config-next"]}}}
JSON
)"
res="$(run_gate_script "$SCRIPT" "cat $f")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "1" ]; then pass "shipped gate: the pruned braces waiver is gone — GHSA-vfj7-8cjw-p6xm at node_modules/braces blocks (exit 1)"; else fail "shipped gate should block GHSA-vfj7-8cjw-p6xm at node_modules/braces now that its waiver is pruned (exit 1), got $rc — was the braces entry re-added? output: $out"; fi
if grep -qF "::error::non-allowlisted advisory GHSA-vfj7-8cjw-p6xm" <<<"$out"; then pass "shipped gate: the braces advisory is reported as non-allowlisted, not waived"; else fail "shipped gate: expected the non-allowlisted ::error:: annotation for GHSA-vfj7-8cjw-p6xm — output: $out"; fi

echo ""
echo "=== check-npm-audit.sh contract (gate + one synthetic waiver) ==="

# --- 1. Clean report → exit 0 -------------------------------------------------
f="$(fixture clean.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{}}
JSON
)"
res="$(run_gate "cat $f")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "0" ]; then pass "clean report passes (exit 0)"; else fail "clean should exit 0, got $rc"; fi
if grep -qF "✓ no blocking advisory" <<<"$out"; then pass "success line reflects the location-verified contract"; else fail "success line missing/stale — expected '✓ no blocking advisory …'"; fi

# --- 2. Only allowlisted high advisory → exit 0 -------------------------------
# Post-PF-1009 the gate verifies WHERE a waived id sits, so fixtures carry
# `nodes` at the pinned path (absent/empty nodes is its own BLOCK case — 6g/6h).
f="$(fixture waived.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{
  "brace-expansion":{"name":"brace-expansion","severity":"high","via":[
    {"source":1,"name":"brace-expansion","title":"brace-expansion unbounded expansion DoS","url":"https://github.com/advisories/GHSA-mh99-v99m-4gvg","severity":"high","range":"<=5.0.7"}],
    "nodes":["node_modules/brace-expansion"]},
  "minimatch":{"name":"minimatch","severity":"high","via":["brace-expansion"]}}}
JSON
)"
res="$(run_gate "cat $f")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "0" ]; then pass "allowlisted-only high advisory passes (exit 0)"; else fail "allowlisted-only should exit 0, got $rc"; fi
if grep -qF "WAIVED" <<<"$out"; then pass "allowlisted advisory is reported as WAIVED"; else fail "WAIVED marker missing"; fi
if ! grep -qiF "not present" <<<"$out"; then pass "no false anti-rot note when allowlisted advisory IS present"; else fail "false 'not present' note for a present advisory"; fi

# --- 3. Non-allowlisted HIGH advisory → exit 1 (BLOCK) ------------------------
f="$(fixture block-high.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{
  "evil":{"name":"evil","severity":"high","via":[
    {"source":9,"name":"evil","title":"evil RCE","url":"https://github.com/advisories/GHSA-aaaa-bbbb-cccc","severity":"high","range":"*"}]}}}
JSON
)"
res="$(run_gate "cat $f")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "1" ]; then pass "non-allowlisted high advisory blocks (exit 1)"; else fail "non-allowlisted high should exit 1, got $rc"; fi
if grep -qF "BLOCK" <<<"$out"; then pass "non-allowlisted advisory is reported as BLOCK"; else fail "BLOCK marker missing"; fi
if grep -qF "::error::non-allowlisted advisory GHSA-aaaa-bbbb-cccc" <<<"$out"; then pass "per-advisory ::error:: names the blocking id"; else fail "per-advisory ::error:: annotation missing for GHSA-aaaa-bbbb-cccc"; fi

# --- 4. Non-allowlisted CRITICAL advisory → exit 1 ---------------------------
f="$(fixture block-crit.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{
  "evil":{"name":"evil","severity":"critical","via":[
    {"source":9,"name":"evil","title":"evil critical","url":"https://github.com/advisories/GHSA-dddd-eeee-ffff","severity":"critical","range":"*"}]}}}
JSON
)"
res="$(run_gate "cat $f")"; rc="${res%%|*}"
if [ "$rc" = "1" ]; then pass "non-allowlisted critical advisory blocks (exit 1)"; else fail "non-allowlisted critical should exit 1, got $rc"; fi

# --- 5. Allowlisted + non-allowlisted mixed → exit 1 (the real one still blocks)
f="$(fixture mixed.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{
  "brace-expansion":{"name":"brace-expansion","severity":"high","via":[
    {"source":1,"name":"brace-expansion","title":"brace-expansion unbounded expansion DoS","url":"https://github.com/advisories/GHSA-mh99-v99m-4gvg","severity":"high","range":"*"}],
    "nodes":["node_modules/brace-expansion"]},
  "evil":{"name":"evil","severity":"high","via":[
    {"source":9,"name":"evil","title":"evil RCE","url":"https://github.com/advisories/GHSA-aaaa-bbbb-cccc","severity":"high","range":"*"}],
    "nodes":["node_modules/evil"]}}}
JSON
)"
res="$(run_gate "cat $f")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "1" ]; then pass "mixed (allowlisted + real high) blocks (exit 1)"; else fail "mixed should exit 1, got $rc"; fi
if grep -qF "WAIVED" <<<"$out" && grep -qF "BLOCK" <<<"$out"; then pass "mixed report shows both WAIVED and BLOCK"; else fail "mixed report missing WAIVED or BLOCK"; fi

# --- 6. Non-allowlisted LOW advisory → exit 0 (below fail threshold) ----------
f="$(fixture low.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{
  "minor":{"name":"minor","severity":"low","via":[
    {"source":9,"name":"minor","title":"minor","url":"https://github.com/advisories/GHSA-1111-2222-3333","severity":"low","range":"*"}]}}}
JSON
)"
res="$(run_gate "cat $f")"; rc="${res%%|*}"
if [ "$rc" = "0" ]; then pass "non-allowlisted low advisory does NOT block (exit 0, matches --audit-level=high)"; else fail "low advisory should exit 0, got $rc"; fi

# --- 6b. Non-allowlisted MODERATE advisory → exit 0 (below fail threshold) -----
# Pins FAIL_SEVERITIES to exactly {high, critical}. Without this, a contributor
# widening the threshold to include `moderate` (or the gate silently treating an
# unknown severity as failing) would go uncaught — moderate must pass like low.
f="$(fixture moderate.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{
  "mid":{"name":"mid","severity":"moderate","via":[
    {"source":9,"name":"mid","title":"mid sev","url":"https://github.com/advisories/GHSA-4444-5555-6666","severity":"moderate","range":"*"}]}}}
JSON
)"
res="$(run_gate "cat $f")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "0" ]; then pass "non-allowlisted moderate advisory does NOT block (exit 0 — threshold is high+critical only)"; else fail "moderate advisory should exit 0, got $rc"; fi
if grep -qF "ignore" <<<"$out"; then pass "moderate advisory is reported as ignore (below threshold), not BLOCK"; else fail "moderate advisory should be marked ignore"; fi

# --- 6c. String-typed `via` entry must be SKIPPED, not evaluated --------------
# A bare-string `via` is pure propagation of another package's advisory; it carries
# no id and must be dropped by `select(type == "object")`. The danger if that
# select is ever removed: `.severity` on a string aborts the jq stream, so any
# OBJECT advisory iterated AFTER the offending string is silently dropped — a real
# high could stop blocking. This fixture puts the string-`via` package FIRST and a
# non-allowlisted HIGH object advisory SECOND, so a regression that drops the
# select would exit 0 here instead of 1. Correct behaviour: the string is skipped
# and the high still BLOCKs.
f="$(fixture string-via.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{
  "propagated":{"name":"propagated","severity":"high","via":["evilpkg"]},
  "evilpkg":{"name":"evilpkg","severity":"high","via":[
    {"source":42,"name":"evilpkg","title":"evilpkg RCE","url":"https://github.com/advisories/GHSA-7777-8888-9999","severity":"high","range":"*"}]}}}
JSON
)"
res="$(run_gate "cat $f")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "1" ]; then pass "string-via before a real high still blocks (exit 1 — select(type==object) intact)"; else fail "string-via fixture should exit 1 (regression drops select → exit 0), got $rc"; fi
if grep -qF "GHSA-7777-8888-9999" <<<"$out"; then pass "the object advisory after the string-via is still evaluated"; else fail "object advisory dropped — string-via aborted the jq stream"; fi
block_count="$(grep -cF "BLOCK" <<<"$out")"
if [ "$block_count" = "1" ]; then pass "string-via produces no spurious finding (exactly one BLOCK)"; else fail "expected exactly one BLOCK, got $block_count (string-via mis-counted?)"; fi

# --- 6d. Allowed advisory ONLY at its pinned node path → WAIVED, exit 0 ------
# Location pinning (PF-1009/#9026): an id-only allowlist is a hole wider than it
# looks. PF-1002/#9007 relocked the two NESTED brace-expansion copies (under
# glob/ and @typescript-eslint/typescript-estree/) to the patched 5.0.8, leaving
# only the un-relockable root copy waived; Dependabot PR #9016 then did a full
# relock that silently reverted both nested copies back to 5.0.7 — a
# production-reachable regression (the glob/ copy is prod-reachable) — and the
# id-only gate stayed GREEN throughout because it never looked at WHERE the id
# occurred. This fixture is the correct, un-regressed shape: the id present only
# at its pinned root copy.
f="$(fixture pinned-only.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{
  "brace-expansion":{"name":"brace-expansion","severity":"high","via":[
    {"source":1,"name":"brace-expansion","title":"brace-expansion unbounded expansion DoS","url":"https://github.com/advisories/GHSA-mh99-v99m-4gvg","severity":"high","range":"<=5.0.7"}],
    "nodes":["node_modules/brace-expansion"]}}}
JSON
)"
res="$(run_gate "cat $f")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "0" ]; then pass "advisory confined to its pinned node path passes (exit 0)"; else fail "pinned-only location should exit 0, got $rc"; fi
if grep -qF "WAIVED" <<<"$out"; then pass "pinned-only location is reported as WAIVED"; else fail "WAIVED marker missing for pinned-only location"; fi

# --- 6e. Allowed advisory ALSO at an unpinned node path → BLOCK, exit 1 -------
# Mirrors the real regression exactly: brace-expansion present at its pinned
# root copy PLUS the two nested copies that should have stayed patched. This is
# the case the id-only gate could never catch — it must now BLOCK and name the
# unexpected locations.
f="$(fixture unpinned-location.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{
  "brace-expansion":{"name":"brace-expansion","severity":"high","via":[
    {"source":1,"name":"brace-expansion","title":"brace-expansion unbounded expansion DoS","url":"https://github.com/advisories/GHSA-mh99-v99m-4gvg","severity":"high","range":"<=5.0.7"}],
    "nodes":["node_modules/brace-expansion","node_modules/glob/node_modules/brace-expansion","node_modules/@typescript-eslint/typescript-estree/node_modules/brace-expansion"]}}}
JSON
)"
res="$(run_gate "cat $f")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "1" ]; then pass "advisory at an unpinned node path blocks (exit 1)"; else fail "unpinned location should exit 1, got $rc"; fi
if grep -qF "node_modules/glob/node_modules/brace-expansion" <<<"$out"; then pass "output names the unexpected glob/ location"; else fail "output does not name the unexpected glob/ location"; fi
if grep -qF "node_modules/@typescript-eslint/typescript-estree/node_modules/brace-expansion" <<<"$out"; then pass "output names the unexpected typescript-estree/ location"; else fail "output does not name the unexpected typescript-estree/ location"; fi
if grep -qF "GHSA-mh99-v99m-4gvg" <<<"$out"; then pass "output names the advisory id for the unpinned-location block"; else fail "output does not name the advisory id"; fi
# The pinned root copy is NOT an unexpected location — it must never be listed
# as one. Detail lines use the fixed "            - <path>" format (12 spaces,
# hyphen, space), so an anchored whole-line match is exact.
if ! grep -qxF '            - node_modules/brace-expansion' <<<"$out"; then pass "pinned root copy is not listed among the unexpected locations"; else fail "pinned root copy wrongly listed as an unexpected location"; fi
block_count="$(grep -cF "BLOCK" <<<"$out")"
if [ "$block_count" = "1" ]; then pass "unexpected locations grouped under exactly one BLOCK"; else fail "expected exactly one BLOCK for the unpinned-location case, got $block_count"; fi
if grep -qF "pinned location(s) for GHSA-mh99-v99m-4gvg: node_modules/brace-expansion" <<<"$out"; then pass "output names the pinned location(s) alongside the unexpected ones"; else fail "pinned-location display line missing"; fi
if grep -qF "::error::allowlisted advisory GHSA-mh99-v99m-4gvg found outside its pinned location(s)" <<<"$out"; then pass "::error:: annotation fires for the pin violation"; else fail "::error:: pin-violation annotation missing"; fi
if grep -qF "outside their pinned location(s)" <<<"$out"; then pass "summary counts the failure in the pin-violation bucket"; else fail "pin-violation summary bucket missing"; fi
if ! grep -qF "non-allowlisted advisory(ies) at or above" <<<"$out"; then pass "pin violation is not miscounted as a non-allowlisted advisory"; else fail "pin violation miscounted in the non-allowlisted summary bucket"; fi

# --- 6f. Anti-rot note fires when a waived id is fully absent (exit 0) -------
f="$(fixture clean-note.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{}}
JSON
)"
res="$(run_gate "cat $f")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "0" ]; then pass "advisory fully absent still passes (exit 0)"; else fail "fully-absent advisory should exit 0, got $rc"; fi
if grep -qiF "not present" <<<"$out"; then pass "anti-rot note fires when the waived advisory is absent"; else fail "anti-rot note missing for fully-absent advisory"; fi

# --- 6g. Allowlisted id with NO nodes data → BLOCK, exit 1 -------------------
# The silent-waive hole: pre-PF-1009 an allowlisted id whose vulnerability had
# no `nodes` key produced an empty locations csv, which read as "nothing
# unexpected" → WAIVED, exit 0. Absent location data cannot verify the pin, so
# it must BLOCK with a distinct message, not waive.
f="$(fixture no-nodes.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{
  "brace-expansion":{"name":"brace-expansion","severity":"high","via":[
    {"source":1,"name":"brace-expansion","title":"brace-expansion unbounded expansion DoS","url":"https://github.com/advisories/GHSA-mh99-v99m-4gvg","severity":"high","range":"<=5.0.7"}]}}}
JSON
)"
res="$(run_gate "cat $f")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "1" ]; then pass "allowlisted id with no nodes data blocks (exit 1)"; else fail "missing nodes should exit 1 (silent-waive hole), got $rc"; fi
if grep -qF "no location data" <<<"$out"; then pass "missing-nodes block prints the no-location-data message"; else fail "no-location-data message missing"; fi

# --- 6h. Allowlisted id with EMPTY nodes array → BLOCK, exit 1 ---------------
f="$(fixture empty-nodes.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{
  "brace-expansion":{"name":"brace-expansion","severity":"high","via":[
    {"source":1,"name":"brace-expansion","title":"brace-expansion unbounded expansion DoS","url":"https://github.com/advisories/GHSA-mh99-v99m-4gvg","severity":"high","range":"<=5.0.7"}],
    "nodes":[]}}}
JSON
)"
res="$(run_gate "cat $f")"; rc="${res%%|*}"
if [ "$rc" = "1" ]; then pass "allowlisted id with empty nodes array blocks (exit 1)"; else fail "empty nodes should exit 1 (silent-waive hole), got $rc"; fi

# --- 6i. Allowlisted id with STRING nodes → BLOCK, exit 1 --------------------
# A string `nodes` used to abort jq mid-stream (`join` on a string), the loop
# then saw zero rows, and the gate exited 0 — clean-by-crash. The type guard
# must route any non-array nodes into the no-location-data BLOCK instead.
f="$(fixture string-nodes.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{
  "brace-expansion":{"name":"brace-expansion","severity":"high","via":[
    {"source":1,"name":"brace-expansion","title":"brace-expansion unbounded expansion DoS","url":"https://github.com/advisories/GHSA-mh99-v99m-4gvg","severity":"high","range":"<=5.0.7"}],
    "nodes":"node_modules/brace-expansion"}}}
JSON
)"
res="$(run_gate "cat $f")"; rc="${res%%|*}"
if [ "$rc" = "1" ]; then pass "allowlisted id with string (non-array) nodes blocks (exit 1)"; else fail "string nodes should exit 1 (clean-by-crash hole), got $rc"; fi

# --- 6j. Sibling-prefix path → BLOCK (kills a prefix-match rewrite) ----------
# node_modules/brace-expansion-extra shares the pinned path as a string PREFIX.
# Exact-match containment must reject it; a future "optimization" to prefix or
# substring matching would wrongly waive it — this case pins that down.
f="$(fixture sibling-prefix.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{
  "brace-expansion":{"name":"brace-expansion","severity":"high","via":[
    {"source":1,"name":"brace-expansion","title":"brace-expansion unbounded expansion DoS","url":"https://github.com/advisories/GHSA-mh99-v99m-4gvg","severity":"high","range":"<=5.0.7"}],
    "nodes":["node_modules/brace-expansion-extra"]}}}
JSON
)"
res="$(run_gate "cat $f")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "1" ]; then pass "sibling-prefix path (brace-expansion-extra) blocks (exit 1 — exact match, not prefix)"; else fail "sibling-prefix path should exit 1, got $rc"; fi
if grep -qF -- "- node_modules/brace-expansion-extra" <<<"$out"; then pass "output names the sibling-prefix path as unexpected"; else fail "sibling-prefix path not named as unexpected"; fi

# --- 6k. MISSING title on waived id at an unpinned path → BLOCK, exit 1 ------
# The field-shift bypass (security review, PF-1009): `title` is field 3 of the
# TSV row, and tab is IFS-whitespace — bash collapses the doubled tab an empty
# field leaves behind, sliding the node list into $title and emptying
# $nodes_csv. Pre-fix that turned this exact report (waived id at the unpinned
# glob/ copy, no title key) into WAIVED exit 0. The nz() sentinel projection
# must keep the columns aligned so the pin violation still blocks.
f="$(fixture missing-title.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{
  "brace-expansion":{"name":"brace-expansion","severity":"high","via":[
    {"source":1,"name":"brace-expansion","url":"https://github.com/advisories/GHSA-mh99-v99m-4gvg","severity":"high","range":"<=5.0.7"}],
    "nodes":["node_modules/brace-expansion","node_modules/glob/node_modules/brace-expansion"]}}}
JSON
)"
res="$(run_gate "cat $f")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "1" ]; then pass "missing title with waived id at unpinned path blocks (exit 1 — field-shift bypass)"; else fail "missing title should exit 1 (field-shift bypass), got $rc"; fi
if grep -qF "node_modules/glob/node_modules/brace-expansion" <<<"$out"; then pass "missing-title block still names the unexpected glob/ location"; else fail "missing-title block does not name the unexpected location"; fi
if grep -qF "(untitled)" <<<"$out"; then pass "missing title is rendered as the (untitled) sentinel"; else fail "(untitled) sentinel missing from output"; fi

# --- 6l. EMPTY-STRING title on waived id at an unpinned path → BLOCK, exit 1 --
# Same bypass, different trigger: jq's `//` does NOT fire on "" (only
# null/false), so a `"title": ""` also emitted an empty TSV field pre-fix.
f="$(fixture empty-title.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{
  "brace-expansion":{"name":"brace-expansion","severity":"high","via":[
    {"source":1,"name":"brace-expansion","title":"","url":"https://github.com/advisories/GHSA-mh99-v99m-4gvg","severity":"high","range":"<=5.0.7"}],
    "nodes":["node_modules/brace-expansion","node_modules/glob/node_modules/brace-expansion"]}}}
JSON
)"
res="$(run_gate "cat $f")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "1" ]; then pass "empty-string title with waived id at unpinned path blocks (exit 1)"; else fail "empty title should exit 1 (field-shift bypass), got $rc"; fi
if grep -qF "::error::allowlisted advisory GHSA-mh99-v99m-4gvg found outside its pinned location(s)" <<<"$out"; then pass "empty-title case takes the pin-violation path"; else fail "empty-title case did not take the pin-violation path"; fi

# --- 6m. MISSING severity on a non-allowlisted advisory → BLOCK, exit 1 -------
# Leading-position shift: severity is field 1, and bash strips LEADING
# IFS-whitespace, so an absent severity slid the URL into $severity pre-fix —
# is_fail_severity never matched and a non-allowlisted advisory was silently
# `ignore`d (exit 0). The "unknown" sentinel cannot be proven below threshold,
# so it must be blocking-eligible.
f="$(fixture missing-severity.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{
  "evil-pkg":{"name":"evil-pkg","via":[
    {"source":2,"name":"evil-pkg","title":"evil-pkg RCE","url":"https://github.com/advisories/GHSA-aaaa-bbbb-cccc","range":"*"}],
    "nodes":["node_modules/evil-pkg"]}}}
JSON
)"
res="$(run_gate "cat $f")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "1" ]; then pass "missing severity on non-allowlisted advisory blocks (exit 1 — unknown is blocking-eligible)"; else fail "missing severity should exit 1, got $rc"; fi
if grep -qF "[unknown]" <<<"$out"; then pass "missing severity is rendered as the [unknown] sentinel"; else fail "[unknown] sentinel missing from output"; fi

# --- 6n. EMPTY-STRING severity on a non-allowlisted advisory → BLOCK, exit 1 --
f="$(fixture empty-severity.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{
  "evil-pkg":{"name":"evil-pkg","severity":"critical","via":[
    {"source":2,"name":"evil-pkg","title":"evil-pkg RCE","url":"https://github.com/advisories/GHSA-aaaa-bbbb-cccc","severity":"","range":"*"}],
    "nodes":["node_modules/evil-pkg"]}}}
JSON
)"
res="$(run_gate "cat $f")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "1" ]; then pass "empty-string severity on non-allowlisted advisory blocks (exit 1)"; else fail "empty severity should exit 1, got $rc"; fi
if grep -qF "[unknown]" <<<"$out"; then pass "empty severity is rendered as the [unknown] sentinel"; else fail "[unknown] sentinel missing for empty severity"; fi

# --- 6o. Nodes array of EMPTY STRINGS → no-location-data BLOCK, exit 1 --------
# ["",""] survives an `if nodes empty` length check but yields zero usable
# paths — the projection must filter to non-empty strings BEFORE deciding
# between real locations and the (no-nodes) sentinel, else join(",") emits ","
# and field 4 becomes garbage that is neither a path nor the sentinel.
f="$(fixture empty-string-nodes.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{
  "brace-expansion":{"name":"brace-expansion","severity":"high","via":[
    {"source":1,"name":"brace-expansion","title":"brace-expansion unbounded expansion DoS","url":"https://github.com/advisories/GHSA-mh99-v99m-4gvg","severity":"high","range":"<=5.0.7"}],
    "nodes":["",""]}}}
JSON
)"
res="$(run_gate "cat $f")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "1" ]; then pass "nodes array of empty strings blocks (exit 1 — no usable location data)"; else fail "empty-string nodes should exit 1, got $rc"; fi
if grep -qF "no location data" <<<"$out"; then pass "empty-string nodes route to the no-location-data block"; else fail "empty-string nodes did not route to the no-location-data block"; fi

# --- 6p. BOTH title and severity absent on waived id at unpinned path → exit 1
# Compound sentinel case: two empty fields at once shifted the row by two
# positions pre-fix. Both sentinels must project and the pin violation must
# still block.
f="$(fixture missing-title-and-severity.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{
  "brace-expansion":{"name":"brace-expansion","severity":"high","via":[
    {"source":1,"name":"brace-expansion","url":"https://github.com/advisories/GHSA-mh99-v99m-4gvg","range":"<=5.0.7"}],
    "nodes":["node_modules/brace-expansion","node_modules/glob/node_modules/brace-expansion"]}}}
JSON
)"
res="$(run_gate "cat $f")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "1" ]; then pass "missing title AND severity with waived id at unpinned path blocks (exit 1)"; else fail "compound missing fields should exit 1, got $rc"; fi
if grep -qF "[unknown]" <<<"$out" && grep -qF "(untitled)" <<<"$out"; then pass "both sentinels project in the compound case"; else fail "compound case missing a sentinel in output"; fi

# --- 6q. ADJACENT-RUN severity ("info low") on non-allowlisted advisory → exit 1
# is_known_severity must exact-match each severity word: a substring scan of
# the space-joined known list accepts any adjacent run ("info low",
# "low moderate", …) as known, and a run below the fail threshold was then
# silently `ignore`d (exit 0) — the exact class the unknown-severity fix
# exists to make blocking-eligible.
f="$(fixture adjacent-run-severity.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{
  "evil-pkg":{"name":"evil-pkg","severity":"critical","via":[
    {"source":2,"name":"evil-pkg","title":"evil-pkg RCE","url":"https://github.com/advisories/GHSA-bbbb-cccc-dddd","severity":"info low","range":"*"}],
    "nodes":["node_modules/evil-pkg"]}}}
JSON
)"
res="$(run_gate "cat $f")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "1" ]; then pass "adjacent-run severity (info low) on non-allowlisted advisory blocks (exit 1)"; else fail "adjacent-run severity should exit 1 (unknown, blocking-eligible), got $rc"; fi
if grep -qE '^ *BLOCK +\[info low\]' <<<"$out"; then pass "adjacent-run severity is rendered verbatim in the BLOCK line"; else fail "adjacent-run severity not on a BLOCK line (an ignore line rendering [info low] must not satisfy this)"; fi

# --- 6r. ROOT-workspace invocation (`.`): blocking advisory blocks (exit 1) ---
# PF-1010 / #9029: npm audit scopes advisories to the INVOKING workspace's
# dependency subtree, so the workflows also run the gate from the repo root
# (`check-npm-audit.sh .`) to cover root devDeps and the packages*/apps*
# workspaces. These cases pin the gate's contract for that `.` arg — TARGET
# resolves to "$ROOT/.", which must behave identically to a named workspace,
# not trip the missing-dir fail-closed path.
res="$(run_gate_root "cat $FIX/block-high.json")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "1" ]; then pass "root invocation (.): non-allowlisted high blocks (exit 1)"; else fail "root invocation with blocking advisory should exit 1, got $rc"; fi
if grep -qF "npm audit gate (.)" <<<"$out"; then pass "root invocation (.): header names the root workspace"; else fail "root invocation header missing '(.)'— the workspace arg did not flow through"; fi

# --- 6s. ROOT-workspace invocation (`.`): waived-at-pin passes (exit 0) -------
# waived.json is the real root-audit shape: the pinned source advisory plus a
# string-`via` propagation row (minimatch) — propagation must stay covered by
# the source waiver when invoked via `.` too.
res="$(run_gate_root "cat $FIX/waived.json")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "0" ]; then pass "root invocation (.): allowlisted-at-pin advisory passes (exit 0)"; else fail "root invocation with waived-at-pin advisory should exit 0, got $rc"; fi
if grep -qF "WAIVED" <<<"$out"; then pass "root invocation (.): allowlisted advisory reported as WAIVED"; else fail "root invocation WAIVED marker missing"; fi

# --- 6t. ROOT-workspace invocation (`.`): empty output fails closed (exit 2) --
res="$(run_gate_root "true")"; rc="${res%%|*}"
if [ "$rc" = "2" ]; then pass "root invocation (.): empty audit output fails closed (exit 2)"; else fail "root invocation with empty output should exit 2, got $rc"; fi

# --- 6u. MISSING url → the (no-url) sentinel, still BLOCKs (exit 1) ----------
# The third field sentinel, and the only one no case reached (test-r32 F2).
# 6k-6p cover `(untitled)` and `[unknown]`; `(no-url)` was projected by
# check-npm-audit.sh's nz() and then never exercised, so nothing proved a
# url-less advisory survives the projection at all. It matters more than the
# other two: `url` is what the id is DERIVED from (`id="${url##*/}"`), so a
# regression here does not merely mislabel a row, it decides which allowlist
# entry the row is compared against. A `//` alternative in place of nz() would
# not fire on ""; an empty url then empties the field and the row is refused at
# the field-shift guard — the fail-closed direction, but a different one, and
# only a case can tell them apart.
f="$(fixture no-url.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{
  "urlless":{"name":"urlless","severity":"high","via":[
    {"source":9,"name":"urlless","title":"urlless RCE","severity":"high","range":"*"}],
    "nodes":["node_modules/urlless"]}}}
JSON
)"
res="$(run_gate "cat $f")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "1" ]; then pass "advisory with no url still blocks (exit 1) — the (no-url) sentinel does not swallow the row"; else fail "url-less high advisory should exit 1, got $rc"; fi
if grep -qE '^ *BLOCK +\[high\] \(no-url\)' <<<"$out"; then pass "the (no-url) sentinel is rendered as the id on the BLOCK line"; else fail "(no-url) sentinel missing from the BLOCK line — an ignore line or a summary mention must not satisfy this"; fi

# --- 6v. url with a TRAILING SLASH → (unidentified advisory), exit 1 ---------
# `id="${url##*/}"` yields the EMPTY string for any url ending in `/`, which is
# why the line after it substitutes a sentinel. That fallback had no case, and
# an empty id is the dangerous shape: `is_allowed ""` decides waiver membership,
# and the id is what every BLOCK/WAIVED line and ::error:: annotation names. An
# unnamed row in a red gate is a row nobody can act on.
f="$(fixture unidentified-id.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{
  "slashy":{"name":"slashy","severity":"critical","via":[
    {"source":9,"name":"slashy","title":"slashy critical","url":"https://github.com/advisories/","severity":"critical","range":"*"}],
    "nodes":["node_modules/slashy"]}}}
JSON
)"
res="$(run_gate "cat $f")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "1" ]; then pass "trailing-slash url (empty derived id) still blocks (exit 1)"; else fail "trailing-slash url should exit 1, got $rc"; fi
if grep -qE '^ *BLOCK +\[critical\] \(unidentified advisory\)' <<<"$out"; then pass "an empty derived id is named by the (unidentified advisory) sentinel, not left blank"; else fail "(unidentified advisory) sentinel missing from the BLOCK line"; fi

# --- 6w. Waived id present ONLY below threshold → no anti-rot note (exit 0) ---
# The gate records `seen_allowed` BEFORE the severity gate, deliberately: an
# allowlisted advisory that npm currently reports as `low` is PRESENT, just not
# blocking. Move that one line inside the `if is_fail_severity` block and the
# anti-rot note fires anyway — telling a contributor the waiver is dead weight
# and "safe to prune" while the advisory is still in the tree, one severity
# re-rating away from blocking again. 6f covers the note firing on true absence
# and case 2 covers it staying silent for a present HIGH; this is the third
# state, and the only one where the note's placement is load-bearing.
#
# The node path here is deliberately OUTSIDE the pin: a below-threshold row must
# not reach the location check at all, so an unpinned path is the sharper
# fixture — it also fails loudly if the severity gate is ever moved after the
# pin check.
f="$(fixture low-waived.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{
  "brace-expansion":{"name":"brace-expansion","severity":"low","via":[
    {"source":1,"name":"brace-expansion","title":"brace-expansion ReDoS (re-rated low)","url":"https://github.com/advisories/GHSA-mh99-v99m-4gvg","severity":"low","range":"<=5.0.7"}],
    "nodes":["node_modules/glob/node_modules/brace-expansion"]}}}
JSON
)"
res="$(run_gate "cat $f")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "0" ]; then pass "waived id reported below threshold does not block (exit 0)"; else fail "below-threshold waived id should exit 0, got $rc"; fi
if grep -qE '^ *ignore +\[low\] GHSA-mh99-v99m-4gvg' <<<"$out"; then pass "the below-threshold waived id is reported as ignore"; else fail "below-threshold waived id not on an ignore line"; fi
if ! grep -qiF "not present" <<<"$out"; then pass "no anti-rot note for a waived id present only below threshold (seen_allowed is recorded before the severity gate)"; else fail "anti-rot note fired for an advisory that IS present — seen_allowed is being recorded inside the severity gate, so a below-threshold waiver reads as prunable"; fi

# --- 6x. A waived advisory that became fixable → warning, still exit 0 -------
# A waiver says "this cannot be relocked away". npm's `fixAvailable` says when
# that stops being true (#10323); a fix that needs a major version is no relock.
# An object is a version outside the declared range: there a relock is not enough.
for fix_case in \
  'true|true|npm audit fix|relock' \
  'a non-major object|{"name":"brace-expansion","version":"1.1.17","isSemVerMajor":false}|brace-expansion@1.1.17|change the declared version of brace-expansion@1.1.17, then relock' \
  'a major object|{"name":"eslint-config-next","version":"14.2.35","isSemVerMajor":true}||' \
  'false|false||' \
  'absent|null||'; do
  IFS='|' read -r label fix_json offered step <<<"$fix_case"
  jq --argjson fix "$fix_json" '.vulnerabilities["brace-expansion"] |= (if $fix == null then . else .fixAvailable = $fix end)' \
    "$FIX/waived.json" > "$FIX/fixable.json"
  res="$(run_gate "cat $FIX/fixable.json")"; rc="${res%%|*}"; out="${res#*|}"
  warnings="$(grep -F "::warning::" <<<"$out" || true)"
  expected=''
  [ -n "$offered" ] && expected="::warning::waived advisory $WAIVED_ID in ws at [$WAIVED_PIN] can be fixed without a major version change (npm offers: $offered) — $step, and prune its ALLOWED_ADVISORIES entry once a fresh audit no longer reports it"
  if [ "$rc" = "0" ] && [ "$warnings" = "$expected" ]; then
    pass "waived row with fixAvailable $label: exit 0, fix named in a warning: ${offered:-none}"
  else
    fail "waived row with fixAvailable $label: expected exit 0 and [$expected], got exit $rc and [$warnings]"
  fi
done

# --- 7. Malformed JSON → fail-closed (exit 2) --------------------------------
res="$(run_gate "printf 'not json{{{'")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "2" ]; then pass "malformed audit JSON fails closed (exit 2)"; else fail "malformed JSON should exit 2, got $rc"; fi
if grep -qiF "failing closed" <<<"$out"; then pass "malformed JSON prints a fail-closed message"; else fail "fail-closed message missing"; fi

# --- 8. Empty audit output → fail-closed (exit 2) ----------------------------
res="$(run_gate "true")"; rc="${res%%|*}"
if [ "$rc" = "2" ]; then pass "empty audit output fails closed (exit 2)"; else fail "empty output should exit 2, got $rc"; fi

# --- 9. Valid JSON but NOT an audit report → fail-closed (exit 2) -------------
# A bare {} is parseable but has no auditReportVersion — must not be mistaken for
# a clean report, or an npm error object would read as "no vulnerabilities".
res="$(run_gate "printf '{}'")"; rc="${res%%|*}"
if [ "$rc" = "2" ]; then pass "non-audit JSON ({} with no auditReportVersion) fails closed (exit 2)"; else fail "non-audit JSON should exit 2, got $rc"; fi

# --- 9b. jq aborts mid-extraction → fail-closed (exit 2) ----------------------
# Pre-PF-1009 the jq feed ran inside a process substitution, so a jq failure's
# exit status was discarded — the loop saw zero rows and the gate exited 0
# (clean-by-crash). An object-valued `title` makes @tsv throw (jq exit 5); the
# captured-rows rewrite must surface that as a fail-closed exit 2.
f="$(fixture jq-abort.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{
  "weird":{"name":"weird","severity":"high","via":[
    {"source":7,"name":"weird","title":{"not":"a string"},"url":"https://github.com/advisories/GHSA-jjjj-kkkk-llll","severity":"high","range":"*"}],
    "nodes":["node_modules/weird"]}}}
JSON
)"
res="$(run_gate "cat $f")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "2" ]; then pass "jq abort mid-extraction fails closed (exit 2, not clean-by-crash exit 0)"; else fail "jq abort should exit 2, got $rc"; fi
if grep -qiF "failing closed" <<<"$out"; then pass "jq abort prints a fail-closed message"; else fail "jq-abort fail-closed message missing"; fi

# --- 9c. auditReportVersion 1 → fail-closed (exit 2) --------------------------
# npm 6-era reports use `advisories`, not `vulnerabilities` — evaluating one
# with the v2 extraction yields zero rows and a silent pass. Only version 2 is
# recognized. (Fixture file, not inline printf: the audit command goes through
# `eval` inside the gate, which makes inline-quoted JSON fragile.)
f="$(fixture v1-report.json <<'JSON'
{"auditReportVersion":1,"advisories":{"1":{"severity":"high"}}}
JSON
)"
res="$(run_gate "cat $f")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "2" ]; then pass "auditReportVersion 1 fails closed (exit 2)"; else fail "v1 report should exit 2, got $rc"; fi
if grep -qF "not a recognized audit report" <<<"$out"; then pass "v1 report prints the not-recognized message"; else fail "not-recognized message missing for v1 report"; fi

# --- 9d. Transport failure retries, then fails CLOSED ------------------------
# A registry hiccup makes `npm audit` emit its own error JSON (or nothing) on
# stdout. That used to be one shot: whatever the single attempt produced decided
# the gate, and npm's stderr went to /dev/null, so an operator saw
# "auditReportVersion 'absent'" with no cause. Observed on #9670 and on main --
# an exactly-five-minute run, then 'absent', on a PR touching no JS at all.
#
# The retry must shorten an outage WITHOUT ever converting one into a pass, so
# both halves are asserted: a stub that recovers on attempt 2 passes, and a stub
# that never recovers still exits 2 after exhausting its attempts.

# Recovers on the second attempt. The stub is built with printf, not a heredoc:
# this suite's executable-line filter recognizes exactly one heredoc opener
# shape, and an unrecognized one fails the suite closed by design.
counter="$FIX/retry-counter"; : > "$counter"
f="$(fixture retry-good.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{}}
JSON
)"
flaky="$FIX/flaky-audit.sh"
{
  printf '#!/usr/bin/env bash\n'
  printf 'echo x >> %s\n' "$counter"
  # shellcheck disable=SC2016  # the $(...) is literal text of the GENERATED stub
  printf 'if [ "$(wc -l < %s | tr -d " ")" -lt 2 ]; then\n' "$counter"
  printf '  echo "npm ERR! network request to registry failed" >&2\n'
  printf '  printf %s\n' "'{\"error\":{\"code\":\"ENETUNREACH\"}}'"
  printf '  exit 1\n'
  printf 'fi\n'
  printf 'cat %s\n' "$f"
} > "$flaky"
chmod +x "$flaky"

res="$(run_gate "bash $flaky")"; rc="${res%%|*}"; out="${res#*|}"
attempts="$(wc -l < "$counter" | tr -d ' ')"
if [ "$rc" = "0" ]; then pass "a transport failure that recovers on attempt 2 passes the gate (exit 0)"; else fail "flaky-then-good audit should exit 0, got $rc -- output: $out"; fi
if [ "$attempts" = "2" ]; then pass "the gate retried exactly once before succeeding (2 invocations)"; else fail "expected 2 audit invocations, saw $attempts -- the retry loop either did not run or did not stop at the first good report"; fi
if grep -qF "retrying in" <<<"$out"; then pass "the retry is announced, so a slow-but-passing gate is visible in the log"; else fail "no retry warning in the output -- a silent retry hides a degrading registry"; fi

# Never recovers: still fails closed, and now says how many attempts it made.
res="$(run_gate "printf '{\"error\":{\"code\":\"ENETUNREACH\"}}'")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "2" ]; then pass "a transport failure that never recovers still fails closed (exit 2)"; else fail "exhausted retries must exit 2, got $rc -- the retry converted an outage into a pass"; fi
if grep -qE "attempt\(s\)" <<<"$out"; then pass "the fail-closed message reports the attempt count"; else fail "attempt count missing from the fail-closed message"; fi

# npm's stderr must reach the log. Without it the operator has the symptom
# ('absent') and nothing to act on.
res="$(run_gate "printf 'NPM-STDERR-MARKER\n' >&2; printf 'not json{{{'")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "2" ]; then pass "stderr-only failure still fails closed (exit 2)"; else fail "stderr-only failure should exit 2, got $rc"; fi
if grep -qF "NPM-STDERR-MARKER" <<<"$out"; then pass "npm's stderr is surfaced in the failure output (the cause, not just the symptom)"; else fail "npm stderr was swallowed -- the gate reports 'absent' with no diagnosable cause"; fi

# --- 9e. The audit request gets more than npm's default 5-minute timeout ------
# #9670 (23:19:09 -> 23:24:10) and #9664 (23:28:35 -> 23:33:35) each ran EXACTLY
# 5:00 on the `web` workspace and then reported 'absent'. npm's default
# `fetch-timeout` is 300000ms; that precision is the timeout expiring, not a
# registry flake -- and a retry alone would just spend 15 minutes reaching the
# same wall. The gate must therefore RAISE the timeout, not only retry.
#
# Asserted behaviourally: this stub emits a valid report only when the timeout
# npm would actually use exceeds its own default, so the check fails if the
# export is dropped, left at the default, or set below it.
slow="$FIX/timeout-probe.sh"
{
  printf '#!/usr/bin/env bash\n'
  # shellcheck disable=SC2016  # literal text of the GENERATED stub, expanded there
  printf 'if [ "${npm_config_fetch_timeout:-300000}" -gt 300000 ]; then\n'
  printf '  cat %s\n' "$f"
  printf 'else\n'
  printf '  echo "npm ERR! request to registry timed out" >&2\n'
  printf '  exit 1\n'
  printf 'fi\n'
} > "$slow"
chmod +x "$slow"

res="$(run_gate "bash $slow")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "0" ]; then pass "the gate raises npm_config_fetch_timeout above npm's 300000ms default"; else fail "the audit still runs on npm's default 5-minute fetch-timeout -- that is the exact wall #9670 and #9664 hit (rc=$rc). Output: $out"; fi

# The override seam exists so an operator can lower it without editing the gate.
res="$(NPM_AUDIT_FETCH_TIMEOUT=1000 run_gate "bash $slow")"; rc="${res%%|*}"
if [ "$rc" = "2" ]; then pass "NPM_AUDIT_FETCH_TIMEOUT overrides the default headroom"; else fail "NPM_AUDIT_FETCH_TIMEOUT is not honored (rc=$rc) -- the value is hardcoded"; fi

# --- 10. Missing workspace dir → fail-closed (exit 2) ------------------------
out="$(cd "$REPO" && NPM_AUDIT_CMD="true" bash "$SCRIPT" no_such_ws 2>&1)"; rc=$?
if [ "$rc" = "2" ]; then pass "missing workspace dir fails closed (exit 2)"; else fail "missing workspace should exit 2, got $rc"; fi

# --- 11. No argument → fail-closed (exit 2) ----------------------------------
out="$(cd "$REPO" && bash "$SCRIPT" 2>&1)"; rc=$?
if [ "$rc" = "2" ]; then pass "no workspace argument fails closed (exit 2)"; else fail "no argument should exit 2, got $rc"; fi

# --- 11b. The PRODUCTION default audit command, with the seam UNSET ----------
# Every case above reaches the gate through run_gate_script, which ALWAYS sets
# NPM_AUDIT_CMD. So the shipped default in
#     AUDIT_CMD="${NPM_AUDIT_CMD:-npm audit --json}"
# was executed by ZERO assertions and pinned by none — a branch this suite has
# 100+ cases about and never once ran. Appending `--omit=dev` to it measured
# green, and on the real tree that is not cosmetic: at the repo root
# `npm audit --json` reports 9 high rows and `npm audit --json --omit=dev`
# reports 0, because the entire high surface is eslint-family devDependencies.
# With the waiver's pinned path repointed, the shipped default exits 1 (BLOCKS)
# where the --omit=dev default exits 0 (PASSES).
#
# So run it for real: seam unset, against a shimmed `npm` first on PATH that
# records its argv and prints a fixture. That pins the default BY EFFECT — what
# npm actually receives — rather than by spelling, the distinction rounds 29-31
# measured their way onto four times. A default rewritten to some other binary
# (`pnpm audit --json`) misses the shim, produces no parseable JSON, and fails
# closed at exit 2, so that direction is covered by the exit-code pin below
# rather than by enumerating binary names.
NPM_SHIM_DIR="$FIX/npmshim"
mkdir -p "$NPM_SHIM_DIR"

# $1 = absolute path to the JSON the stub prints. Built with printf rather than
# a heredoc so the round-32 opener enumeration keeps its exact shape list.
make_npm_shim() {
  printf '%s\n' \
    '#!/usr/bin/env bash' \
    "printf '%s' \"\$*\" > '$FIX/npm-args'" \
    "cat '$1'" > "$NPM_SHIM_DIR/npm"
  chmod +x "$NPM_SHIM_DIR/npm"
}
readonly -f make_npm_shim

# Deliberately does NOT set NPM_AUDIT_CMD — and unsets any inherited value, so
# a developer running this suite with the seam exported still exercises the
# default branch rather than silently re-testing their own export.
run_gate_default_cmd() {
  local out rc
  make_npm_shim "$1"
  : > "$FIX/npm-args"
  out="$(cd "$REPO" && PATH="$NPM_SHIM_DIR:$PATH" env -u NPM_AUDIT_CMD bash "$SCRIPT" "${2:-ws}" 2>&1)"
  rc=$?
  printf '%s|%s' "$rc" "$out"
}
readonly -f run_gate_default_cmd

res="$(run_gate_default_cmd "$FIX/clean.json")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "0" ]; then pass "the default audit command (seam unset) actually runs, and passes a clean report (exit 0)"; else fail "default audit command on a clean report should exit 0, got $rc — output: $out"; fi
npm_argv="$(cat "$FIX/npm-args")"
readonly npm_argv
if [ "$npm_argv" = "audit --json" ]; then
  pass "the default audit command invokes npm with exactly 'audit --json' (no --omit=dev, no scope or severity narrowing)"
else
  fail "the default audit command invoked npm with '$npm_argv', not 'audit --json' — a scope-narrowing flag hides real advisories (at the repo root --omit=dev drops all 9 high rows to 0), and every other case in this suite sets the seam, so nothing else executes this branch"
fi

res="$(run_gate_default_cmd "$FIX/block-high.json")"; rc="${res%%|*}"
if [ "$rc" = "1" ]; then pass "the default audit command's OUTPUT is evaluated, not just produced — a blocking advisory still exits 1"; else fail "default audit command on a blocking report should exit 1, got $rc"; fi

# The seam NAME, pinned in the gate script itself. The effect probe above cannot
# see a rename: renaming the variable in BOTH the gate and this suite's
# run_gate_script would leave every case green while the workflow seam scans
# further down — which grep for the literal string NPM_AUDIT_CMD — silently
# matched nothing, and a scan that matches nothing waves through the `env:` entry
# it exists to forbid.
# shellcheck disable=SC2016  # a literal needle: the point is that the gate's
# `${NPM_AUDIT_CMD:-...}` is matched byte-for-byte, unexpanded.
if grep -qxF 'AUDIT_CMD="${NPM_AUDIT_CMD:-npm audit --json}"' "$SCRIPT"; then
  pass "the gate still spells its default as AUDIT_CMD=\"\${NPM_AUDIT_CMD:-npm audit --json}\" (the seam name the workflow scans grep for)"
else
  fail "the gate's default-command line has changed — the workflow seam scans grep for the literal NPM_AUDIT_CMD, so a rename makes them match nothing while this suite (which sets whatever name the gate reads) stays green"
fi

# --- 11c. jq missing from PATH → fail-closed (exit 2) ------------------------
# The gate's `command -v jq` guard was the ONE reachable fail-closed branch no
# case reached: deleting it outright, and flipping its `exit 2` to `exit 0`,
# both measured 211/0 green. The structural `grep -qE 'exit 2'` pin below does
# not cover it — it stays green while any exit 2 survives anywhere.
#
# The neuter is not cosmetic. Against a critical, non-allowlisted advisory with
# jq off PATH, the pristine gate exits 2 and names jq; with `exit 0` in its
# place the gate certifies GREEN having audited nothing at all.
#
# Both call sites run on ubuntu-latest, whose image ships jq, so the branch is
# not taken today — the guard exists because its author judged jq's absence
# possible, and an unreached fail-closed guard is one edit from being a
# fail-OPEN one. `command -v` is a builtin and the guard sits above every
# external call, so an unresolvable PATH reaches it; "$BASH" re-invokes the
# shell by absolute path, which a PATH lookup could no longer do.
out="$(cd "$REPO" && PATH=/nonexistent "$BASH" "$SCRIPT" ws 2>&1)"; rc=$?
if [ "$rc" -eq 2 ]; then
  pass "gate fails closed (exit 2) when jq is not on PATH"
else
  fail "gate with jq off PATH should exit 2, got $rc"
fi
# Assert on the MESSAGE too: a later fail-closed exit (unparseable JSON, say)
# would supply the same 2 from a different branch and prove nothing about this
# guard.
case "$out" in
  *"jq is required but not installed"*) pass "gate's jq-missing exit names the missing tool" ;;
  *) fail "gate's jq-missing exit did not name jq (a later fail-closed may be masking it): $out" ;;
esac

echo ""
echo "=== allowlist entry format + multi-path pins (gate variants) ==="
# --- 12. Bare-id allowlist entry (no colon) → fail-closed (exit 2) ------------
# The pre-PF-1009 entry format. A bare id would silently mean "no pinned paths"
# — every location unexpected, or worse, format-dependent behavior. Malformed
# entries are a config error: fail closed, never guess.
make_gate_variant gate-bare-id.sh '"GHSA-mh99-v99m-4gvg"'
v="$GATE_VARIANT"
res="$(run_gate_script "$v" "cat $FIX/clean.json")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "2" ]; then pass "bare-id allowlist entry fails closed (exit 2)"; else fail "bare-id entry should exit 2, got $rc"; fi
if grep -qF "malformed ALLOWED_ADVISORIES" <<<"$out"; then pass "bare-id entry names the malformed-allowlist error"; else fail "malformed-allowlist message missing for bare-id entry"; fi

# --- 13. Empty-path allowlist entry ("id:") → fail-closed (exit 2) ------------
make_gate_variant gate-empty-path.sh '"GHSA-mh99-v99m-4gvg:"'
v="$GATE_VARIANT"
res="$(run_gate_script "$v" "cat $FIX/clean.json")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "2" ]; then pass "empty-path allowlist entry fails closed (exit 2)"; else fail "empty-path entry should exit 2, got $rc"; fi
if grep -qF "malformed ALLOWED_ADVISORIES" <<<"$out"; then pass "empty-path entry names the malformed-allowlist error"; else fail "malformed-allowlist message missing for empty-path entry"; fi

# --- 14. Multi-path pin, id at exactly those paths → WAIVED, exit 0 -----------
make_gate_variant gate-multi.sh '"GHSA-mh99-v99m-4gvg:node_modules/brace-expansion,node_modules/vendored/brace-expansion"'
v="$GATE_VARIANT"
f="$(fixture multi-pinned.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{
  "brace-expansion":{"name":"brace-expansion","severity":"high","via":[
    {"source":1,"name":"brace-expansion","title":"brace-expansion unbounded expansion DoS","url":"https://github.com/advisories/GHSA-mh99-v99m-4gvg","severity":"high","range":"<=5.0.7"}],
    "nodes":["node_modules/brace-expansion","node_modules/vendored/brace-expansion"]}}}
JSON
)"
res="$(run_gate_script "$v" "cat $f")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "0" ]; then pass "multi-path pin waives the id at exactly its pinned paths (exit 0)"; else fail "multi-path pinned-only should exit 0, got $rc"; fi
if grep -qF "WAIVED" <<<"$out"; then pass "multi-path pinned-only is reported as WAIVED"; else fail "WAIVED marker missing for multi-path pin"; fi

# --- 15. Multi-path pin + a third unpinned path → BLOCK, exit 1 ---------------
f="$(fixture multi-third.json <<'JSON'
{"auditReportVersion":2,"vulnerabilities":{
  "brace-expansion":{"name":"brace-expansion","severity":"high","via":[
    {"source":1,"name":"brace-expansion","title":"brace-expansion unbounded expansion DoS","url":"https://github.com/advisories/GHSA-mh99-v99m-4gvg","severity":"high","range":"<=5.0.7"}],
    "nodes":["node_modules/brace-expansion","node_modules/vendored/brace-expansion","node_modules/extra/node_modules/brace-expansion"]}}}
JSON
)"
res="$(run_gate_script "$v" "cat $f")"; rc="${res%%|*}"; out="${res#*|}"
if [ "$rc" = "1" ]; then pass "third path outside a multi-path pin blocks (exit 1)"; else fail "unpinned third path should exit 1, got $rc"; fi
if grep -qF "node_modules/extra/node_modules/brace-expansion" <<<"$out"; then pass "output names the unpinned third path"; else fail "unpinned third path not named"; fi

echo ""
echo "=== gate script hardening (structural) ==="
# EVERY pruned waiver must STAY pruned — a lingering entry is dead-weight gate
# surface, and a re-added one is a silent gate-disable (the F25/#8617 failure
# mode). All three ids below were relocked away and removed: the two esbuild
# advisories with the drizzle-kit @esbuild-kit/* cohort (PF-1002/#9007), and
# brace-expansion once upstream backported 1.1.17 (PF-1045 relocked, PF-1046
# pruned).
#
# The ids all appear in prose (the gate's History note explains each removal), so
# scope the check to the array body between `ALLOWED_ADVISORIES=(` and its
# closing `)`. The cut is anchored at column 0, so indenting the declaration by
# ONE space yields zero lines — and this pin then printed its affirmative PASS
# from an empty body (measured 211/0; with a waiver re-added it stayed vacuous).
# That is the failure mode this file's own round-13 note calls "strictly worse
# than a false positive". Hence the fail-closed empty-body branch, which an
# empty allowlist makes load-bearing rather than theoretical: its body is a lone
# comment line, so ANY drift in the declaration's shape (collapsing it to a
# one-line `ALLOWED_ADVISORIES=()`, dropping the placeholder comment) empties the
# cut, and the pin must fail rather than affirm.
allowlist_body="$(awk '/^ALLOWED_ADVISORIES=\(/{f=1;next} f && /^\)/{exit} f' "$SCRIPT")"
if [ -z "$allowlist_body" ]; then
  fail "the ALLOWED_ADVISORIES body cut read nothing — the column-0 anchor no longer matches the declaration, so the pruned-waiver pin below would affirm from an empty body (if you just pruned the last entry, restore the line '# (no waivers in effect)' as the body)"
elif grep -qF 'GHSA-gv7w-rqvm-qjhr' <<<"$allowlist_body" || grep -qF 'GHSA-g7r4-m6w7-qqqr' <<<"$allowlist_body"; then
  fail "pruned esbuild waiver still present in ALLOWED_ADVISORIES (advisories are gone from every workspace)"
elif grep -qF 'GHSA-mh99-v99m-4gvg' <<<"$allowlist_body"; then
  fail "the pruned brace-expansion waiver is back in ALLOWED_ADVISORIES — it is relockable (1.1.17+/5.0.8+), so relock instead of re-waiving"
else
  pass "every pruned waiver stays pruned from ALLOWED_ADVISORIES (esbuild ×2, brace-expansion)"
fi
# ...and the allowlist ships EXACTLY the reviewed entry set, byte for byte. Not
# a style preference: an entry is a hole in the gate, and the tree's whole
# waiver history is entries that were justified as un-relockable and then
# quietly stopped being so. Adding an entry, widening a pin, or dropping one must
# each be a deliberate, reviewed act — which is what failing here forces. The
# set is empty, the steady state (braces was pruned in #10440). A future waiver
# is expected to shrink back to '' (the empty reviewed set; do not delete the
# assignment) in the same commit that prunes it, following the REMOVAL PATH
# checklist beside its entry in the gate. If you are adding a genuinely un-relockable waiver, add its
# line here in the same commit and say in the PR body why a relock is impossible.
#
# Two reads, because each covers a spelling the other cannot: the body cut sees
# every array ELEMENT (anything not blank or a comment, quoted or not), and the
# whole-file count sees a quoted `"GHSA-` element line OUTSIDE the column-0 body
# (a second declaration, an indented duplicate) that the cut never reaches.
expected_allowlist_entries=''
readonly expected_allowlist_entries
allowlist_elements="$(grep -vE '^[[:space:]]*(#|$)' <<<"$allowlist_body" || true)"
if [ "$allowlist_elements" = "$expected_allowlist_entries" ]; then
  pass "ALLOWED_ADVISORIES ships exactly the reviewed entry set ($(grep -c . <<<"$allowlist_elements" || true) entr(y/ies): [$(tr -s ' \n' ' ' <<<"$allowlist_elements" | sed -E 's/^ +| +$//g')])"
else
  fail "ALLOWED_ADVISORIES differs from the reviewed entry set — expected [$expected_allowlist_entries], got [$allowlist_elements]. If you just PRUNED an entry, follow the REMOVAL PATH checklist beside it in the gate and update this pin to match (an empty allowlist means an empty reviewed set). If you ADDED or widened one, try relocking first ('npm view <pkg> versions' against the advisory's patched range); if the change is genuinely warranted, update this pin deliberately"
fi
gate_ghsa_lines="$(grep -cE '^[[:space:]]*"GHSA-' "$SCRIPT" || true)"
reviewed_ghsa_lines="$(grep -cE '^[[:space:]]*"GHSA-' <<<"$expected_allowlist_entries" || true)"
if [ "$gate_ghsa_lines" = "$reviewed_ghsa_lines" ]; then
  pass "the gate file carries no quoted advisory element beyond the reviewed set"
else
  fail "the gate file's quoted \"GHSA- element line count ($gate_ghsa_lines) differs from the reviewed set's ($reviewed_ghsa_lines) — more means a waiver outside the one column-0 ALLOWED_ADVISORIES body (or a duplicate); fewer means a reviewed entry was removed without updating the reviewed entry-set pin above"
fi
# Lockstep with the daily Dependabot-alert gate. scripts/check-security-alerts.sh
# says its ALLOWED_GHSA mirrors this allowlist; without the mirror, that cron
# stays red on an alert this gate already waives, and a gate that is always red
# hides the next real alert. Derived from both files at run time: every id in
# this gate's column-0 body must appear as a quoted element of ALLOWED_GHSA's
# column-0 body. Subset only: ALLOWED_GHSA's pre-existing esbuild drift is
# documented beside it and tolerated here.
#
# The elements are every quoted word of each validated column-0 body, read as
# text, not the first quoted run per line: two quoted entries on one line are
# two waivers to the gate, and a line-oriented extraction read only the first
# (measured: an unmirrored second id on the braces line scored "1 id(s)" and
# passed).
#
# Nothing is evaluated. The cut must open with exactly NAME=( and close with
# a column-0 ")", and every line between must be blank, a comment, or plain
# double-quoted words (no $, backquote, backslash or # inside, and whitespace
# or end of line after each closing quote, so `"x"#...` is not taken for a
# comment and `" #x"` cannot pass for one). GHSA ids and node_modules paths
# never contain #. On a body of that shape the elements are exactly the quoted runs
# before any comment, so they are read as text. Two earlier designs evaluated
# the cut, and both ran code (measured): an indented ")" let the cut run on to
# the end of check-security-alerts.sh and fire its real fetches, and
# `"x"#$(cmd)` passed a looser shape check and ran cmd.
# array_elements FILE NAME prints one element per line; exit 2 when the
# declaration is missing, unclosed at column 0, or holds anything else.
array_elements() {
  local file="$1" name="$2" decl body
  decl="$(awk -v n="$name" 'index($0, n "=(") == 1 && length($0) == length(n) + 2 { f = 1 } f { print } f && /^\)$/ { closed = 1; exit } END { exit !closed }' "$file" 2>/dev/null)" || return 2
  body="$(sed '1d;$d' <<<"$decl")"
  # Bash splits words on space and tab only. [[:space:]] is wider in every
  # locale (\v, \f, \r) and, under a UTF-8 locale, also matches U+3000 and the
  # other Unicode spaces, which bash keeps INSIDE a word: measured, a braces
  # line ending `"GHSA-..."<U+3000># note` read as one waiver here and as a
  # different word to bash, so the pin passed while the cron blocked.
  local b=$'[ \t]'
  if [ -n "$body" ] && grep -vqE '^'"$b"'*(#.*)?$|^'"$b"'*("[^"$`\\#]*"('"$b"'+|$))+(#.*)?$' <<<"$body"; then
    return 2
  fi
  local stripped quoted
  stripped="$(sed -E 's/^'"$b"'*#.*$//; s/("'"$b"'+)#.*$/\1/' <<<"$body")"
  quoted="$(grep -oE '"[^"]*"' <<<"$stripped" || true)"
  [ -z "$quoted" ] || sed -E 's/^"(.*)"$/\1/' <<<"$quoted"
}
readonly -f array_elements
alerts_script="$REPO_ROOT/scripts/check-security-alerts.sh"
audit_rc=0; audit_elems="$(array_elements "$SCRIPT" ALLOWED_ADVISORIES)" || audit_rc=$?
audit_ids="$(while IFS= read -r e; do [ -z "$e" ] || printf '%s\n' "${e%%:*}"; done <<<"$audit_elems")"
ghsa_rc=0; ghsa_ids="$(array_elements "$alerts_script" ALLOWED_GHSA)" || ghsa_rc=$?
if [ "$audit_rc" != 0 ]; then
  fail "lockstep pin could not read the ALLOWED_ADVISORIES declaration from the gate (missing, not closed by a column-0 ')', or holding something other than comments and plain double-quoted entries) — the mirror check below would pass vacuously"
elif [ -n "$allowlist_elements" ] && [ -z "$audit_ids" ]; then
  fail "lockstep pin read no advisory id from a non-empty ALLOWED_ADVISORIES body — the mirror check below would pass vacuously"
elif [ "$ghsa_rc" != 0 ] || { [ -n "$audit_ids" ] && [ -z "$ghsa_ids" ]; }; then
  fail "lockstep pin could not read ALLOWED_GHSA in $alerts_script (moved, renamed, not closed by a column-0 ')', or holding something other than comments and plain double-quoted ids) — the mirror cannot be checked"
else
  missing_ids=""
  while IFS= read -r id; do
    [ -n "$id" ] || continue
    grep -qxF -- "$id" <<<"$ghsa_ids" || missing_ids="$missing_ids $id"
  done <<<"$audit_ids"
  if [ -z "$missing_ids" ]; then
    pass "every ALLOWED_ADVISORIES id is mirrored in check-security-alerts.sh ALLOWED_GHSA ($(grep -c . <<<"$audit_ids" || true) id(s))"
  else
    fail "waived in the gate but absent from ALLOWED_GHSA in scripts/check-security-alerts.sh:$missing_ids — add it there in the same commit, or the daily Security Alerts cron stays red on an alert this gate already waives (a prune removes the id from the gate as well; follow the REMOVAL PATH checklist beside the entry)"
  fi
fi
# array_elements refuses these shapes, and nothing it reads is ever evaluated.
# Each refusal fixture would run a command if it were evaluated, and the marker
# it would create must not exist.
f="$FIX/lockstep-indented-close.sh"
printf '%s\n' 'ALLOWED_GHSA=(' '  "GHSA-aaaa-aaaa-aaaa"' '  )' "touch '$FIX/lockstep-ran-indented'" > "$f"
rc=0; out="$(array_elements "$f" ALLOWED_GHSA)" || rc=$?
if [ "$rc" = 2 ] && [ ! -e "$FIX/lockstep-ran-indented" ]; then pass "lockstep reader refuses a declaration whose ')' is not at column 0, and runs nothing after it"; else fail "lockstep reader accepted an indented ')' (rc=$rc, out=[$out]) or ran the code after it"; fi
f="$FIX/lockstep-unclosed.sh"
printf '%s\n' 'ALLOWED_GHSA=(' '  "GHSA-aaaa-aaaa-aaaa"' > "$f"
rc=0; out="$(array_elements "$f" ALLOWED_GHSA)" || rc=$?
if [ "$rc" = 2 ]; then pass "lockstep reader refuses a declaration with no column-0 ')' at all"; else fail "lockstep reader accepted an unclosed declaration (rc=$rc, out=[$out])"; fi
f="$FIX/lockstep-expansion.sh"
printf '%s\n' 'ALLOWED_GHSA=(' "  \"GHSA-\$(touch '$FIX/lockstep-ran-expansion')\"" ')' > "$f"
rc=0; out="$(array_elements "$f" ALLOWED_GHSA)" || rc=$?
if [ "$rc" = 2 ] && [ ! -e "$FIX/lockstep-ran-expansion" ]; then pass "lockstep reader refuses an element carrying an expansion, and runs nothing"; else fail "lockstep reader accepted an element with an expansion (rc=$rc, out=[$out]) or ran it"; fi
f="$FIX/lockstep-glued-comment.sh"
printf '%s\n' 'ALLOWED_GHSA=(' "  \"GHSA-aaaa-aaaa-aaaa\"#\$(touch '$FIX/lockstep-ran-glued')" ')' > "$f"
rc=0; out="$(array_elements "$f" ALLOWED_GHSA)" || rc=$?
if [ "$rc" = 2 ] && [ ! -e "$FIX/lockstep-ran-glued" ]; then pass "lockstep reader refuses a '#' glued to a closing quote (one word to bash, not a comment), and runs nothing"; else fail "lockstep reader accepted a '#' glued to a closing quote (rc=$rc, out=[$out]) or ran it"; fi
f="$FIX/lockstep-trailing-comment.sh"
printf '%s\n' 'ALLOWED_GHSA=(' '  "GHSA-aaaa-aaaa-aaaa" # note with "quotes" in it' '  # "GHSA-cccc-cccc-cccc" commented out' ')' > "$f"
rc=0; out="$(array_elements "$f" ALLOWED_GHSA)" || rc=$?
if [ "$rc" = 0 ] && [ "$out" = 'GHSA-aaaa-aaaa-aaaa' ]; then pass "lockstep reader ignores quoted text inside comments"; else fail "lockstep reader read quoted text from a comment (rc=$rc, out=[$out])"; fi
f="$FIX/lockstep-hash-in-element.sh"
printf '%s\n' 'ALLOWED_ADVISORIES=(' '  " #x:y" "GHSA-aaaa-aaaa-aaaa:node_modules/a"' ')' > "$f"
rc=0; out="$(array_elements "$f" ALLOWED_ADVISORIES)" || rc=$?
if [ "$rc" = 2 ]; then pass "lockstep reader refuses a # inside a quoted element, which a comment strip would misread"; else fail "lockstep reader accepted a # inside a quoted element (rc=$rc, out=[$out]) and may read fewer elements than bash"; fi
f="$FIX/lockstep-two-per-line.sh"
printf '%s\n' 'ALLOWED_ADVISORIES=(' '  # two waivers on one line are two waivers' '  "GHSA-aaaa-aaaa-aaaa:node_modules/a" "GHSA-bbbb-bbbb-bbbb:node_modules/b"' ')' > "$f"
rc=0; out="$(array_elements "$f" ALLOWED_ADVISORIES)" || rc=$?
if [ "$rc" = 0 ] && [ "$out" = "$(printf '%s\n%s' 'GHSA-aaaa-aaaa-aaaa:node_modules/a' 'GHSA-bbbb-bbbb-bbbb:node_modules/b')" ]; then pass "lockstep reader returns both elements of a two-entry line"; else fail "lockstep reader misread a two-entry line (rc=$rc, out=[$out])"; fi
# A separator bash does not split on is not a separator. U+3000 (written as
# its UTF-8 bytes) is whitespace to [[:space:]] under a UTF-8 locale and part
# of the word to bash, in any locale; so are \v and \f. Each body must be
# refused under C.UTF-8, where the wide class would have accepted it.
ideo=$'\xe3\x80\x80'
for shape in 'between two elements' 'before a comment' 'alone on a line' 'vertical tab' 'form feed'; do
  case "$shape" in
    'between two elements') line="  \"GHSA-aaaa-aaaa-aaaa\"${ideo}\"GHSA-bbbb-bbbb-bbbb\"" ;;
    'before a comment') line="  \"GHSA-aaaa-aaaa-aaaa\"${ideo}# note" ;;
    'alone on a line') line="  ${ideo}" ;;
    'vertical tab') line="  \"GHSA-aaaa-aaaa-aaaa\""$'\v'"\"GHSA-bbbb-bbbb-bbbb\"" ;;
    'form feed') line="  \"GHSA-aaaa-aaaa-aaaa\""$'\f'"# note" ;;
  esac
  f="$FIX/lockstep-wide-space.sh"
  printf '%s\n' 'ALLOWED_GHSA=(' "$line" ')' > "$f"
  rc=0; out="$(LC_ALL=C.UTF-8 array_elements "$f" ALLOWED_GHSA)" || rc=$?
  if [ "$rc" = 2 ]; then pass "lockstep reader refuses a non-blank separator ($shape) that bash keeps inside the word"; else fail "lockstep reader accepted a non-blank separator ($shape) under C.UTF-8 (rc=$rc, out=[$out]) and read different elements than bash"; fi
done
# Every read of the allowlist array must go through the empty-array guard. This
# is the half of the bash-3.2 protection that CI can actually enforce. The
# section-0 runtime check (an `unbound variable` from $EMPTY_GATE) only bites
# under bash older than 4.4; CI runs bash 5, where an empty "${ARR[@]}" under
# `set -u` is not an error, so replacing any one of the gate's guarded reads
# with a plain "${ALLOWED_ADVISORIES[@]}" measured green there. This pin reads
# the gate FILE instead, so it fails the same way on every bash.
#
# Derived, not restated: it does not list the read sites or count them against a
# remembered number. It removes every occurrence of the exact guarded form from
# each line, then reports any "ALLOWED_ADVISORIES[" left over. A plain "[@]"
# read, "[*]", an index, a "${#...}" length, a ":-" default and a guard missing
# its inner quotes all leave a mention behind. The leftover scan runs over the
# WHOLE file, comments included: stripping comments first would make every
# `#`-leading line a blind region, so a comment that spells an unguarded read
# fails here too (reword it; that is a false FAIL, never a false PASS). The
# vacuity floor counts guarded reads on executable lines only, so a comment that
# spells the guarded form cannot satisfy it after the real reads are gone.
# Honest bound: a `declare -n` alias of the array, or an `eval` of a name built
# at runtime, is not seen.
# shellcheck disable=SC2016  # the guarded expansion is matched as literal text
allowlist_read_guard='${ALLOWED_ADVISORIES[@]+"${ALLOWED_ADVISORIES[@]}"}'
readonly allowlist_read_guard
guard_scan="$(GUARD="$allowlist_read_guard" awk '
  BEGIN { g = ENVIRON["GUARD"]; m = "ALLOWED_ADVISORIES["; guarded = 0 }
  {
    line = $0; gc = 0
    while ((i = index(line, g)) > 0) { gc++; line = substr(line, 1, i - 1) " " substr(line, i + length(g)) }
    while ((i = index(line, m)) > 0) { printf "unguarded %d\n", NR; line = substr(line, i + length(m)) }
    if ($0 !~ /^[[:space:]]*#/) guarded += gc
  }
  END { printf "guarded %d\n", guarded }
' "$SCRIPT")"
guard_reads="$(awk '$1 == "guarded" { print $2 }' <<<"$guard_scan")"
guard_misses="$(awk '$1 == "unguarded" { printf " %s", $2 }' <<<"$guard_scan")"
if [ -n "$guard_misses" ]; then
  fail "check-npm-audit.sh reads ALLOWED_ADVISORIES outside the empty-array guard at line(s):$guard_misses — use the guarded form at every read; bash < 4.4 under set -u aborts on an unguarded empty-array read inside a command substitution, and the gate then fails OPEN"
elif ! [ "${guard_reads:-0}" -ge 1 ] 2>/dev/null; then
  fail "found no guarded ALLOWED_ADVISORIES read on an executable line of check-npm-audit.sh (got '${guard_reads}') — the guard pin would pass having checked nothing"
else
  pass "every ALLOWED_ADVISORIES read in the gate uses the empty-array guard (${guard_reads} guarded read(s) on executable lines, none unguarded)"
fi
# The gate must FAIL CLOSED — `exit 2` on tooling error must exist in the script.
if grep -qE 'exit 2' "$SCRIPT"; then
  pass "gate has fail-closed exit-2 paths"
else
  fail "gate has no exit-2 fail-closed path"
fi
# It must validate the report shape (auditReportVersion), not just JSON-parse, so
# an npm error object can't read as a clean report.
if grep -qF 'auditReportVersion' "$SCRIPT"; then
  pass "gate validates auditReportVersion (rejects non-audit JSON)"
else
  fail "gate does not validate auditReportVersion — npm error JSON could read as clean"
fi

# Cut one named step's OWN key block from a comment-stripped job block: from
# its `- name:` line up to (not including) the next step's `- ` line. Every
# tamper-relevant key a step can carry (`if:`, `continue-on-error:`, `env:`)
# lives inside this block, so scanning the WHOLE block closes the
# window-evasion class: a `continue-on-error: true` separated from the run:
# line by a multi-line env: block escapes a fixed `grep -B3 -A1` window, and a
# step-level `if: false` (step skipped, run: line still greps as present) sits
# entirely outside any run:-anchored window. Empty output = the named step is
# gone — callers fail closed on it, never skip.
# Terminator for every job-level block cut below. Quote-tolerant, and colonless
# on purpose.
#
# QUOTE-TOLERANT: YAML accepts a job key in either quote style, so a bare-only
# class (`^  [A-Za-z_][A-Za-z0-9_-]*:`) does not terminate on `  'zz-decoy':`.
# When the target job is the LAST one in the file — ci-success is — the cut then
# runs to EOF and every pin beneath it reads a FOLLOWING job's keys. That is
# strictly worse than a false positive: it lets the suite print an affirmative
# PASS about a property the target does not have. Found by review at round 13's
# ci-success `needs:` pin, where deleting that key and appending a single-quoted
# decoy job carrying `- quality-gates` produced a GREEN suite and the line
# "ci-success still lists quality-gates in its needs: aggregate" while
# ci-success listed nothing at all. The bare-key form of the same mutation was
# already caught, so the quote was the whole ingredient — the same spelling
# class rounds 12-13 swept out of the 29 key MATCHERS, missed on the
# terminators those rounds introduced.
#
# COLON-REQUIRING: round 14 dropped the `:` on the theory that inside `jobs:`,
# any 2-space-indented line starting with a letter/underscore/quote IS a job key
# because properties sit at 4 spaces. That theory is FALSE, and dropping the
# colon was a regression the parent commit did not have. YAML indentation bounds
# BLOCK structure, not scalars: a multi-line quoted scalar continues at ANY
# indentation, including *less* than its own key's. So
#
#     name: "trunc
#   decoy"
#     steps:
#       - run: echo "all audits removed"
#
# puts a 2-space, letter-initial, colonless line INSIDE the job. The colonless
# class matched it, truncating the cut while the job continued — and every pin
# below the truncation point then read a block that no longer contained the keys
# it was pinning. That fails OPEN, not closed: count pins ("exactly one steps:")
# and absence pins ("no continue-on-error:") are satisfied by evidence that has
# been cut away, so the appended duplicate `steps:` wins under last-key-wins,
# every audit is replaced, and the job still reports SUCCESS — which is strictly
# worse than round 13's finding, where the mutation at least made the required
# check red. On cd.yml it additionally makes `needs.security.result == 'success'`
# genuinely true, satisfying both deploy clause pins on their own terms.
# Found independently by two review seats; measured green at 143/0 with the
# colonless class, red with the colon restored.
#
# The key-level cuts elsewhere in this file stay colonless SAFELY, and the
# asymmetry is the reason the precedent did not transfer: those host positive
# containment pins, where truncation removes the needle and fails CLOSED. Only
# the job-level cuts host count/absence pins, where truncation removes the
# evidence instead.
#
# A quoted spelling of a cut's OWN header is safe by construction: every cut
# anchors its start on the bare form, so a quoted target header yields an empty
# block, and every caller fails closed on empty rather than passing vacuously.
job_key_re="^  [\"']?[A-Za-z_][A-Za-z0-9_-]*[\"']?[[:space:]]*:"

# The colon alone is necessary but NOT sufficient. A continuation line can carry
# a colon (`  B: 2}`, closing a flow mapping opened above) or be spelled exactly
# like a bare job key (`  decoy:`), and the scalar that emits it can be opened in
# ways no `key: "..."` test sees — behind a backslash-escaped quote (`"grp\"`),
# as a bare sequence item (`- "a`), or behind a YAML anchor or tag
# (`&a "trunc`, `!!str "trunc`). Every one of those was measured live against an
# earlier revision of this file: suite green, PyYAML confirming a gutted job.
#
# The lesson is that "does this line LOOK like a job key?" is the wrong question.
# Three successive rounds of widening the charset each traded one spelling for
# the next, because the question is a blacklist and YAML has unbounded spellings.
#
# So ask a question with a finite answer instead: the cut's premise is that the
# ONLY 2-space lines inside `jobs:` are the job keys themselves. Enumerate them
# and pin the exact set. That is spelling-independent by construction — a
# continuation, however it is opened or spelled, is a 2-space line that is not in
# the list, and goes red. It also covers the reverse direction the shape tests
# never did: respelling a REAL job key (`  "security":`) so the terminator stops
# matching it, which would make a cut over-run into the following job.
#
# Consequences, stated rather than discovered later: adding, renaming or removing
# a job turns this suite red until the list below is updated. That is a one-line,
# obviously-correct edit, and for a self-defense suite the prompt is the point.
# It fails closed in every direction — an anchor that stops matching, a section
# that ends early, a workflow that grows a key all produce a mismatch, never a
# vacuous pass, and an empty enumeration is refused outright.
#
# Scope, honestly: this makes the cuts' premise VERIFIED rather than assumed for
# these three files. It does not make line-based cutting sound in general, and
# like every pin here it is defeated by a coordinated edit of both the workflow
# and this suite — it raises the cost of tampering, it is not a proof.
#
# The scan runs to EOF rather than stopping at the next column-0 line. Stopping
# there was itself attackable: a quoted scalar may continue at column 0 while
# staying inside a nested job, so the enumeration could be ended from inside a
# job body. At most cut sites that costs the attacker the FOLLOWING job keys and
# goes red — but in the LAST job of a file every key has already been printed and
# the kill is free. ci.yml's `ci-success` is last, is a cut target, and hosts a
# count pin that fails OPEN when its block is truncated. Running to EOF is sound
# only because assert_top_level_keys below pins `jobs` as the final top-level key.
#
# Each enumerated line is stripped of a trailing comment and trailing whitespace
# before comparison. Without that, `  security:  # runs the three npm audits` --
# a purely cosmetic, entirely legitimate edit -- turns this suite red with a
# message about block cuts and truncation that is accurate for tampering and
# actively misleading here. That matters beyond noise: both natural remediations
# are bad. Baking the comment text into the expected list couples a security pin
# to comment wording, and loosening the matcher is the outcome this whole file
# exists to prevent. So a false positive on a cosmetic edit IS a plausible path
# to the pin being weakened, and is fixed rather than documented. The strip does
# not require whitespace before the `#`, matching the containment assertions
# elsewhere in this file; a job key cannot legally contain `#` (GitHub job IDs
# are [A-Za-z_][A-Za-z0-9_-]*), so stripping at a bare `#` can only ever shorten
# a line into a mismatch -- the fail-CLOSED direction. Lines that strip to empty
# are dropped so a 2-space section-header comment cannot enter the set as a
# blank element.
assert_job_key_lines() { # $1 = comment-stripped workflow, $2 = label, $3 = expected job-key lines
  local actual delta
  actual="$(awk '
    /^["'"'"']?jobs["'"'"']?[[:space:]]*:/ {j=1; next}
    j && /^  [^ ]/ {
      sub(/[[:space:]]*#.*/, "")
      sub(/[[:space:]]+$/, "")
      if ($0 != "") print
    }
  ' <<<"$1")"
  if [ -z "$actual" ]; then
    fail "$2: found no 2-space lines inside jobs: — every block cut below would read an empty block and every count/absence pin would pass vacuously"
    return
  fi
  if [ "$actual" != "$3" ]; then
    delta="$(diff <(printf '%s\n' "$3") <(printf '%s\n' "$actual") | grep '^[<>]' | tr '\n' ' ')"
    fail "$2: the 2-space lines inside jobs: are not exactly the expected job keys — a block cut terminates on every one of them, so an unexpected line truncates a job block and the count/absence pins below it read evidence that was cut away ('<' expected-but-absent, '>' present-but-unexpected): $delta — if the new key is legitimate, add it to the expected set passed at this assertion's call site, ${BASH_SOURCE[0]##*/}:${BASH_LINENO[0]}"
    return
  fi
  pass "$2: the 2-space lines inside jobs: are exactly the $(grep -c '' <<<"$actual") expected job keys (nothing can truncate or over-run a block cut)"
}
readonly -f assert_job_key_lines

# The job-key enumeration above is anchored at `jobs:` and runs to EOF. What
# makes that sound is the set of COLUMN-0 lines — and leaving THAT set inferred
# line-by-line would reproduce the very defect the enumeration fixes, one level
# up. So it is pinned by the same discipline: the exact ordered set of top-level
# keys, per workflow, with `jobs` last. An unexpected column-0 line — a quoted
# scalar continuing at column 0 from inside a job body, the round-18 vector — is
# a key absent from the list, whatever it is spelled like.
#
# Values are stripped (`name: CI` -> `name`) so a cosmetic workflow rename does
# not turn this suite red; no column-0 VALUE is load-bearing for any pin here,
# only the key set and its order. A repeated key (a continuation spelled exactly
# like a real top-level key) still lands as an extra list element, so the
# ordered comparison catches it.
assert_top_level_keys() { # $1 = comment-stripped workflow, $2 = label, $3 = expected column-0 keys
  local actual delta
  actual="$(awk '/^[^[:space:]]/ {sub(/:.*/, ""); print}' <<<"$1")"
  if [ -z "$actual" ]; then
    fail "$2: found no column-0 lines — the jobs: anchor and its scan boundary cannot be verified, so every enumeration below would be unanchored"
    return
  fi
  if [ "$actual" != "$3" ]; then
    delta="$(diff <(printf '%s\n' "$3") <(printf '%s\n' "$actual") | grep '^[<>]' | tr '\n' ' ')"
    fail "$2: the column-0 keys are not exactly the expected top-level keys — the job-key enumeration is anchored at jobs: and assumes it is the LAST of them, so an unexpected column-0 line (e.g. a quoted scalar continuing at column 0 from inside a job body) leaves job keys unpinned and the block cuts below them truncatable ('<' expected-but-absent, '>' present-but-unexpected): $delta — if the new key is legitimate, add it to the expected set passed at this assertion's call site, ${BASH_SOURCE[0]##*/}:${BASH_LINENO[0]}"
    return
  fi
  pass "$2: the column-0 keys are exactly the $(grep -c '' <<<"$actual") expected top-level keys with jobs last (the job-key enumeration cannot be ended early from inside a job body)"
}
readonly -f assert_top_level_keys

# The two enumerations above bound the region AT and BELOW `jobs:`. Nothing
# bounded the region ABOVE it. assert_top_level_keys reads column-0 lines only,
# so it sees `env:` and `permissions:` as keys and never looks at their BODIES;
# assert_job_key_lines' awk skips every line before `jobs:` outright. The whole
# workflow preamble was therefore enumerated by nothing, and a one-line
# insertion into an already-existing top-level block was invisible to all 195
# assertions.
#
# That is not cosmetic. A workflow-level `env:` entry applies to every step of
# every job, so an added NPM_AUDIT_CMD wires this suite's own eval'd test seam
# into all three npm audits at once: the gate reports a clean report it never
# ran, the job exits 0 and reports SUCCESS rather than skipped (so the
# CI-Success skip-based anti-tamper never fires), and on cd.yml
# `needs.security.result == 'success'` becomes genuinely true, deploying to
# production past an audit that did not happen. The value is eval'd by
# check-npm-audit.sh, so this is arbitrary code execution in CI, not merely a
# silenced gate. The only thing in front of it was the literal
# `grep -q 'NPM_AUDIT_CMD'` scan, which is byte-based:
#
#     "NPM_AUDIT_CMD": "printf '%s' '{\"auditReportVersion\":2,...}'"
#
# is the same mapping key to a YAML parser and a different string to grep, and
# measured 195 PASS / 0 FAIL with the seam live, `grep -c` returning 0, in
# quality-gates.yml and again in cd.yml. The plain spelling of the identical
# payload is RED, which is what makes the escape the whole ingredient rather
# than an incidental detail. The same gap passed `permissions: contents: write`
# on the reusable workflow, which its own documented rule forbids outright.
#
# Fixed the way every earlier level of this file was fixed, and deliberately
# NOT by widening the grep to tolerate `\u`: that is the byte-pattern treadmill
# rounds 28-32 rejected five times over. The region is enumerated instead.
#
# The cut is the WHOLE preamble rather than a chosen list of block names,
# because a list of names is the same blacklist one level in: `on:` and
# `concurrency:` would have been scoped out on a fails-closed argument that was
# never measured, which is precisely the reasoning round 21's `uses:` exemption
# was overturned for. Anything above `jobs:` — including a top-level block that
# does not exist yet — lands as an unexpected line.
#
# Values are NOT stripped here, unlike the two key enumerations above, because
# in this region the value IS the payload: `contents: read` vs `write`, and
# every `env:` entry. Trailing comments and trailing whitespace ARE stripped,
# as in assert_job_key_lines — a trailing `#` in a YAML mapping is inert, so
# dropping it loses nothing, and stripping at a bare `#` inside a quoted scalar
# could only ever shorten a line into a mismatch, the fail-CLOSED direction.
assert_preamble_lines() { # $1 = comment-stripped workflow, $2 = label, $3 = expected preamble lines
  local actual delta
  actual="$(awk '
    /^["'"'"']?jobs["'"'"']?[[:space:]]*:/ {exit}
    {
      sub(/[[:space:]]*#.*/, "")
      sub(/[[:space:]]+$/, "")
      if ($0 != "") print
    }
  ' <<<"$1")"
  if [ -z "$actual" ]; then
    fail "$2: found no lines above jobs: — the preamble is unverifiable, so a workflow-level env: entry wiring the eval'd NPM_AUDIT_CMD seam into every step of every job would be unpinned"
    return
  fi
  if [ "$actual" != "$3" ]; then
    delta="$(diff <(printf '%s\n' "$3") <(printf '%s\n' "$actual") | grep '^[<>]' | tr '\n' ' ')"
    fail "$2: the lines above jobs: are not exactly the expected preamble — a workflow-level env: entry applies to every step of every job (an added NPM_AUDIT_CMD no-ops all three npm audits and is eval'd), and permissions: here is the workflow's default token scope ('<' expected-but-absent, '>' present-but-unexpected): $delta — if the change is legitimate, paste the new line into the expected preamble at this assertion's call site, ${BASH_SOURCE[0]##*/}:${BASH_LINENO[0]}"
    return
  fi
  pass "$2: the lines above jobs: are exactly the $(grep -c '' <<<"$actual") expected preamble lines (no workflow-level env:/permissions: entry can be added, however its key is spelled)"
}
readonly -f assert_preamble_lines

# One level deeper, the same defect again: the pins INSIDE each cut job block --
# the 4-space job-level keys -- match by literal bytes through a `["']?` class.
# YAML 1.2 double-quoted scalars support \u escapes, so `"\u0073teps"` and
# `steps` are the same mapping key to the parser and different byte strings to
# grep. That defeats every count and absence pin at this level, and the
# duplicate-key mutation they exist to catch rides straight through: appending
#
#     "\u0073teps":
#       - run: echo pwned
#
# to quality-gates.yml's security job was measured at 150 PASS / 0 FAIL while
# PyYAML resolved the job to steps=1 with zero audit steps -- all three npm audits
# and the cargo audit replaced, job reporting SUCCESS, not skipped, so the
# CI-Success skip-based anti-tamper never fires either. The plain spelling of the
# identical payload is RED, which is what makes the escape the whole ingredient
# rather than an incidental detail. `"\u0063ontinue-on-error": true` and an
# escaped `needs:` were false green the same way.
#
# So the exact-set enumeration idiom is applied here too, and for the same reason
# it was applied to the 2-space and column-0 lines: deciding whether a line IS a
# given key means resolving YAML, while asking which keys a block contains has a
# finite answer. A respelled key lands as an unexpected element and a duplicate
# lands as an extra one, whatever escape it is written with.
#
# Values are stripped (`name: Rust Security Audit` -> `name`), as in
# assert_top_level_keys: no job-level VALUE is load-bearing for THIS pin, so a
# cosmetic rename must not turn the suite red. The values that ARE load-bearing
# each carry their own containment assertion, and there are five of them, not the
# three an earlier draft of this comment listed:
#   1. both deploy jobs' `if:` clause          (`needs.security.result == 'success'`)
#   2. the audit steps' `run:` lines           (assert_audit_steps_untampered)
#   3. the ci.yml caller's `uses:`             (./.github/workflows/quality-gates.yml)
#   4. the security job's `name:`              (the display name the branch
#                                               protection rule matches on)
#   5. ci-success's own job-level `if:`        (`always()`, without which the
#                                               required check SKIPS -- and a
#                                               skipped required check reads as
#                                               satisfied)
# Undercounting that list is not cosmetic: each entry is a value this enumeration
# deliberately does NOT cover, so the list is the record of what still needs a
# containment pin of its own.
#
# A line with no colon at all, which is what a 4-space continuation from a
# multi-line scalar looks like, survives the strip intact and lands as an
# unexpected element: the fail-CLOSED direction.
#
# SCOPE, deliberately: assert_step_level_keys (below) enumerates every LINE of a
# cut step, not just the key-shaped ones, because a plain-scalar continuation
# extends a value while leaving its key line byte-identical. That treatment is
# NOT extended to job level here, and the reason is per-value rather than
# general. Of the five above, (1) and (5) are `if:` clauses whose pins already
# claim PRESENT-not-EFFECTIVE (a vacuous rewrite like `|| true` passes them), so
# a continuation lands inside an already-stated residual rather than opening a
# new one -- and (5) has a line-count arm of its own besides. (3) is a path: a
# continuation folds a second token into it, the reusable-workflow reference
# stops resolving, and the workflow fails to load -- fails CLOSED. (2) is
# step-level and IS covered. cd.yml's deploy `if:` blocks are legitimately
# multi-line, so a job-level line enumeration would have to encode them
# verbatim for no gain against those residuals. Logged on PF-1012 so the
# decision is revisited rather than inherited.
#
# All six cut blocks get it, and each was measured rather than reasoned about --
# which is how the last one earned its place. The obvious load-bearing cases are
# the blocks hosting count and absence pins (both security jobs, both deploy
# jobs, lockfile-sync-tests, ci-success), where a respelled key removes the
# evidence a pin reads and fails OPEN. The ci.yml `quality-gates` caller looked
# like uniformity-only, on the theory that its `uses:` pin is positive
# containment and so fails closed. It does not: appending an escaped duplicate
# `"\u0075ses": ./.github/workflows/decoy.yml` repoints the reusable-workflow call
# under last-key-wins while the ORIGINAL `uses:` line still satisfies
# containment. Measured 156 PASS / 1 FAIL with the enumeration and green without
# it -- the caller's enumeration is the only pin standing between that mutation
# and a green required check over three un-run npm audits.
#
# Cost, by design and stated rather than discovered later: adding a job-level key
# (an `env:`, a `concurrency:`) to one of these jobs turns this suite red until
# the list is updated. Same one-line, obviously-correct edit as the enumerations
# above. Scope, honestly: this is spelling-independent, not parser-equivalent --
# a coordinated edit of both the workflow and this suite still defeats it, and
# whether GitHub's own workflow parser resolves \u escapes the way PyYAML does is
# not something this suite measures. It raises the cost of textual tampering; it
# is not a proof.
assert_job_level_keys() { # $1 = cut job block, $2 = label, $3 = expected 4-space keys
  local actual delta
  actual="$(awk '
    /^    [^ ]/ {
      sub(/:.*/, "")
      sub(/[[:space:]]+$/, "")
      if ($0 != "") print
    }
  ' <<<"$1")"
  if [ -z "$actual" ]; then
    fail "$2: found no 4-space key lines in the job block — the block cut read nothing, so every count and absence pin on it passes vacuously"
    return
  fi
  if [ "$actual" != "$3" ]; then
    delta="$(diff <(printf '%s\n' "$3") <(printf '%s\n' "$actual") | grep '^[<>]' | tr '\n' ' ')"
    fail "$2: the job-level keys are not exactly the expected set — the count and absence pins on this block match key names by BYTES, so a respelled key (e.g. a \\u escape, which YAML resolves to the same key) or a duplicate one slips them ('<' expected-but-absent, '>' present-but-unexpected): $delta — if the new key is legitimate, add it to the expected set passed at this assertion's call site, ${BASH_SOURCE[0]##*/}:${BASH_LINENO[0]}"
    return
  fi
  pass "$2: the job-level keys are exactly the $(grep -c '' <<<"$actual") expected keys (no key below can be respelled or duplicated past the pins on it)"
}
readonly -f assert_job_level_keys

step_block() { # $1 = comment-stripped job block, $2 = step-name needle (fixed string)
  awk -v needle="$2" '
    !f && /^      - name:/ && index($0, needle) {f=1; print; next}
    f && /^      - /{exit}
    f {print}
  ' <<<"$1"
}
readonly -f step_block

# The STEP-level twin of assert_job_level_keys, and it exists for the same
# measured reason one layer down. Every pin inside a cut STEP block -- the
# `if:`/`continue-on-error:` absence checks and the `run:` count -- matches key
# names by literal bytes through a `["']?` class, so the \u-escape that walked
# through the job-level pins before round 20 walks through these too. Appending
#
#     "run": echo pwned
#
# to ci-success's verify step measured 160 PASS / 0 FAIL while PyYAML resolved
# that step to `run: echo pwned` -- the required check's own verifier replaced
# under last-key-wins, with the ORIGINAL run: line still satisfying the
# containment pin and the run:-count pin still reading 1. An escaped
# `continue-on-error` was false green the same way, and so was the pair against
# lockfile-sync-tests' suite-run step. The plain spelling of either payload is
# RED, which is what makes the escape the whole ingredient.
#
# Same fix as at column 0, at 2 spaces and at 4: pin the exact SET of keys the
# block contains rather than trying to decide whether a given line IS a given
# key. A respelled key lands as an unexpected element and a duplicate as an
# extra one, whatever escape it is written with. Values are stripped -- no
# step-level value is load-bearing for the KEY half of this pin, and the ones
# that are load-bearing (each `run:` line) keep their own whole-line containment
# assertions -- so a cosmetic step rename stays green. An empty enumeration is
# refused outright rather than passing vacuously, as everywhere else here.
#
# The round-21 form of this helper enumerated KEY lines only, and its comment
# argued that was sufficient because "a continuation line from a multi-line
# scalar sits deeper than 8 spaces and is not enumerated at all". That sentence
# named the hole and mistook it for a proof. An enumeration of keys constrains
# which keys exist and says NOTHING about what they are worth, so the class
# simply moved off the key axis: YAML continues a PLAIN scalar onto any line
# indented deeper than its key and folds the newline to a space, so inserting
#
#           || true
#
# (10 spaces) directly under a step's `run:` line makes the effective command
# `bash scripts/check-npm-audit.sh . || true` while the `run:` line itself stays
# BYTE-IDENTICAL -- the whole-line-anchored containment pin still matches, the
# run:-key count still reads 1, and the key enumeration never examines the
# inserted line at all. The class is live at ALL NINE cut step sites -- the
# authoritative enumeration is the four assert_step_level_keys call sites:
# quality-gates.yml security x3 (web, mcp-server, root), cd.yml security x3,
# ci.yml ci-success's verifier, and ci.yml lockfile-sync-tests' two steps (the
# suite-run and the lint one). Nine is the number that governs this pin's
# obligation. Round 21 measured five of them, each 169 PASS / 0 FAIL with PyYAML
# confirming the folded value (two of quality-gates.yml's three audit steps,
# cd.yml's root audit step, ci-success's verifier, and the suite's own CI run
# step); the test seat later measured all nine live. An earlier revision of this
# comment said "five sites" and "both quality-gates.yml audit steps" -- the
# former was a sample reported as a total, the latter simply wrong, since
# making that count three is the whole point of PF-1010. The
# effect is exactly what `continue-on-error: true` does -- the thing this suite
# pins the absence of, at every one of those steps, for exactly this reason --
# reached through the value instead of a key. On cd.yml it is worse than
# non-blocking: the security job genuinely exits 0, so
# `needs.security.result == 'success'` becomes true on its own terms and both
# deploy jobs proceed past a red audit. The indentation is the attacker's free
# choice (10, 12 and 14 all parse and all measured green), so no adjustment to
# the match WIDTH closes it -- only 8 is caught, and an 8-space continuation is
# invalid YAML that GitHub would reject anyway, making it a void case.
#
# So the enumeration is applied to the exact set of LINES rather than the set of
# keys: key lines are still value-stripped (cosmetic renames stay green), and
# every other non-empty line is listed VERBATIM. A continuation then lands as an
# unexpected element regardless of its indentation, because it is a line that
# was not there before. Listing the non-key lines verbatim also pins the two
# real ones -- the shellcheck step's `run: |` body and ci-success's
# `NEEDS_JSON: ${{ toJSON(needs) }}` -- so a rewrite of the verifier's input to
# something it reads as "no jobs" is caught too, which the key-set form missed.
# The cost is the same one the column-0 and 2-space job lists already carry and
# accept: adding a script to the shellcheck list reddens the suite until the
# expected set is updated, a one-line edit the FAIL message points directly at.
# For a self-defense suite the prompt is the point.
#
# The general lesson, worth stating because it has now recurred at five levels:
# wherever a VALUE is load-bearing -- the audit `run:` lines, the caller's
# `uses:`, the deploy `if:` clause -- a containment pin on its line does not
# prevent that value being EXTENDED from the line below it.
#
# This replaces the claim that stood above assert_audit_steps_untampered --
# that resisting a respelled key "means resolving YAML rather than grepping it,
# which is out of register here". The measurement disproves it: the enumeration
# decides the question without resolving anything. Scope is unchanged and worth
# restating: spelling-independent, NOT parser-equivalent. Whether GitHub's own
# workflow parser resolves \u escapes the way PyYAML does is not something this
# suite measures.
assert_step_level_keys() { # $1 = cut step block, $2 = label, $3 = expected line set
  local actual delta
  actual="$(awk '
    {
      sub(/[[:space:]]+$/, "")
      if ($0 == "") next
      # Key lines are value-stripped so a cosmetic rename stays green; every
      # other line is kept VERBATIM so a plain-scalar continuation, at any
      # indentation, lands as an element that was not there before.
      if (/^      - [^ ]/ || /^        [^ ]/) {
        sub(/:.*/, "")
        sub(/[[:space:]]+$/, "")
        if ($0 == "") next
      }
      print
    }
  ' <<<"$1")"
  if [ -z "$actual" ]; then
    fail "$2: found no lines in the step block — the cut read nothing, so every count and absence pin on it passes vacuously"
    return
  fi
  if [ "$actual" != "$3" ]; then
    delta="$(diff <(printf '%s\n' "$3") <(printf '%s\n' "$actual") | grep '^[<>]')"
    fail "$2: the step-level lines are not exactly the expected set — the count and absence pins on this step match key names by BYTES (so a respelled key, e.g. a \\u escape that YAML resolves to the same key, or a duplicate one slips them), and the whole-line containment pin on its run: reads ONE line (so a deeper-indented continuation folds into the effective command while leaving that line byte-identical). '<' expected-but-absent, '>' present-but-unexpected; if the new line is legitimate, add it to the expected set passed at this assertion's call site, ${BASH_SOURCE[0]##*/}:${BASH_LINENO[0]}:
$delta"
    return
  fi
  pass "$2: the step-level lines are exactly the $(grep -c '' <<<"$actual") expected lines (no key can be respelled or duplicated, and no scalar extended by a continuation, past the pins on it)"
}
readonly -f assert_step_level_keys

# Round 23. The continuation class recurs at JOB level, and round 22's scope
# decision -- step level only -- did not survive being measured.
#
# Appending `      || true` under either cd.yml deploy job's `if:` block scalar
# resolves the guard to `... || true` (PyYAML-confirmed) while every line of the
# original block, including the `needs.security.result == 'success'` clause,
# stays BYTE-IDENTICAL. Suite measured 170 PASS / 0 FAIL green on both jobs.
# Both deploy gates neutered; a red audit no longer stops either deploy.
#
# Round 22 declined to extend line enumeration here on the argument that these
# clause pins already declare themselves PRESENT-not-EFFECTIVE, so a
# continuation falls inside an already-stated residual. That argument is wrong,
# and the way it is wrong is the reusable lesson: the residual is JUSTIFIED by
# "resisting a vacuous rewrite would require parsing GitHub Actions
# expressions". True for a rewrite -- `(X || true)` edits the clause line
# itself. FALSE for a continuation, which a line pin catches with no expression
# parsing whatsoever. The residual was excusing a case outside its own
# justification. A stated limitation only covers what its reason covers.
#
# A line COUNT arm -- sufficient for ci-success's single-line `if:` -- is NOT
# sufficient here: rewriting the LAST clause line to `(...) || true` keeps the
# count identical and leaves the security containment intact while neutering
# the guard. So the whole block is pinned VERBATIM.
#
# No value stripping, unlike the key enumerations: inside `if: |` every line IS
# the load-bearing value. Comments are NOT stripped either -- in a literal block
# scalar a `#` is content, not a comment, so stripping would let
# `(...) # || true` masquerade as the original line. Only trailing whitespace is
# trimmed, so an editor cannot redden the suite over nothing.
#
# Cost, deliberately: editing a deploy guard turns this red until the expected
# set is updated. For a self-defense pin on the clause that gates production
# deploys, that prompt is the point.
# $1 = cut block, $2 = label, $3 = expected verbatim lines, $4 = why it matters
# (optional; defaults to the scalar-block rationale this helper was written for),
# $5 = the line number to name in the failure message (optional).
#
# $5 exists because this helper's whole value on a FAIL is telling the developer
# WHICH expected-set literal to go edit, and `${BASH_LINENO[0]}` cannot find that
# on its own: read inside a function it yields the line where THAT function was
# called, so it is right only when the caller is the assertion itself. Every
# caller that reaches this helper through a WRAPPER (`assert_steps_block`) would
# otherwise name the wrapper's one internal call site for all five of its pins --
# a fixed line number pointing at shared plumbing, with nothing to edit there.
# The wrapper therefore reads `${BASH_LINENO[0]}` in ITS OWN frame (where it
# resolves to the wrapper's caller, i.e. the true assertion site) and passes it
# down. Direct callers omit $5 and the default is already correct for them.
assert_block_lines_exact() {
  local actual delta why="${4:-the containment pin on this block proves its clause is PRESENT, and a line appended below that clause (or a rewrite of any OTHER line in it) changes what the expression EVALUATES TO while leaving the pinned clause byte-identical}"
  local site="${5:-${BASH_LINENO[0]}}"
  actual="$(awk '{ sub(/[[:space:]]+$/, ""); if ($0 != "") print }' <<<"$1")"
  if [ -z "$actual" ]; then
    fail "$2: found no lines in the block — the cut read nothing, so every containment pin on it passes vacuously"
    return
  fi
  if [ "$actual" != "$3" ]; then
    delta="$(diff <(printf '%s\n' "$3") <(printf '%s\n' "$actual") | grep '^[<>]')"
    fail "$2: the block's lines are not exactly the expected set — $why. '<' expected-but-absent, '>' present-but-unexpected; if the change is legitimate, update the expected set passed at this assertion's call site, ${BASH_SOURCE[0]##*/}:${site}:
$delta"
    return
  fi
  # THE LABEL IS RECORDED HERE, on the success path of the COMPARISON — not on
  # entry to the assert_steps_block wrapper, where it proved only that the
  # wrapper was called. Replacing the comparison with a no-op neutered all six
  # step-block pins while the meta-assertion at the end of this suite still
  # reported success (found in review), one frame deeper than the defect that
  # assertion was added to close.
  STEPS_BLOCK_RAN="$STEPS_BLOCK_RAN
$2"
  pass "$2: the block is exactly the $(grep -c '' <<<"$actual") expected lines (nothing can be appended to it, inserted into it or rewritten inside it past the pins on it)"
}
readonly -f assert_block_lines_exact

# $1 = comment-stripped job block, $2 = label, $3 = expected verbatim lines.
# Cuts that job's `steps:` list and pins it line-for-line. The cut ends at the
# first non-blank line indented less than a step's six spaces, so the next job
# key ends it -- and so does a folded continuation that escapes the list, which
# truncates the cut into a mismatch rather than out of it (fails CLOSED).
#
# ROUND 24. Every other pin in this suite scopes to a block it NAMES: the three
# audit steps, the verifier step, the two self-defense steps. That boundary was
# measured to be the cheapest neuter left in the tree. The security job's other
# steps -- `- uses: actions/checkout`, `- uses: actions/setup-node`, and both
# `- run: npm ci` -- were unconstrained, and either of two one-line edits ran
# arbitrary code BEFORE the first audit while every named step stayed
# byte-identical, at 170 PASS / 0 FAIL green in BOTH workflows:
#   * ADDED step -- a `warm cache` step whose run: writes `exit 0` over
#     scripts/check-npm-audit.sh. PyYAML placed it at step 3, ahead of the
#     audits at 4/6/7.
#   * EXTENDED step -- appending `&& printf 'exit 0\n' > scripts/...` to the
#     existing unpinned `- run: npm ci`. Step count unchanged at 11.
# No new key, no escape, no continuation, no duplicate: the existing pins are
# all sound and simply never look at the line. That made the boundary
# inconsistent with this suite's own threshold, since `continue-on-error: true`
# and `|| true` are BOTH pinned against and are BOTH more conspicuous than
# editing an `npm ci` line.
#
# Pinning the whole list closes added, extended, removed and reordered steps in
# one move, and it subsumes the $NPM_AUDIT_CMD needle scan for these jobs: that
# scan is a literal grep, so `NPM_AUDIT_$(printf CMD)=... >> "$GITHUB_ENV"`
# carries no match and was likewise green -- an exact line set cannot be
# obfuscated past, because the line is unexpected whatever it spells. The scan
# stays as the broader net (it covers every job in both workflows, where this
# pin covers four), but it is no longer the only thing standing between the
# seam and the audit.
#
# Cost, by design: any edit to these four jobs' steps turns the suite red until
# the expected set is updated. For a self-defense suite the prompt is the point.
# Residual, stated honestly: the block is read from the comment-stripped copy
# every sibling assertion in these jobs reads, so a full-line `#` comment is
# invisible to the pin. That is a comment to YAML and to the shell of a `run:`
# body alike; it would only matter for a line written verbatim into a file
# where a leading `#` is load-bearing, which nothing here does.
# Each label is appended by assert_block_lines_exact when its comparison RUNS
# and matches — not by the wrapper on entry. A call that is commented out,
# wrapped in `if false`, never reached, or whose comparison was replaced by a
# no-op all leave a gap the assertion at the end of this suite reports.
STEPS_BLOCK_RAN=""

assert_steps_block() {
  local blk
  # Read in THIS frame, where it is the line that called the wrapper -- i.e. the
  # `assert_steps_block` call whose expected-set literal a FAIL needs edited.
  # Reading it one frame deeper (inside the helper) would name line "$LINENO"
  # below for all five pins, which is plumbing with nothing to edit.
  local site="${BASH_LINENO[0]}"
  blk="$(awk "/^    [\"']?steps[\"']?[[:space:]]*:/{f=1;print;next} f && \$0 != \"\" && !/^      /{exit} f{print}" <<<"$1")"
  assert_block_lines_exact "$blk" "$2" "$3" "the per-step pins cover only the steps they NAME, so a step added beside them -- or a one-line edit to an unpinned sibling such as \`npm ci\` -- runs arbitrary code before the first audit while every named step stays byte-identical" "$site"
}
readonly -f assert_steps_block

# The three workspace invocations every security job must carry, by EXACT step
# name — anchoring on the name both scopes the tamper checks and forces the
# steps to stay named (a bare `- run:` step would read as a missing step).
# Parallel arrays bind each step to ITS workspace's invocation (index-matched;
# the _RE form is the regex-escaped argument).
AUDIT_STEP_NAMES=('npm audit (web) — allowlist gate' 'npm audit (mcp-server) — allowlist gate' 'npm audit (root) — allowlist gate')
AUDIT_STEP_WS=('web' 'mcp-server' '.')
AUDIT_STEP_WS_RE=('web' 'mcp-server' '\.')

# Step-scoped tamper assertions for one security job block ($2), labeled $1:
# each gate step must exist by name, carry no step-level `if:` (a skipped
# step's run: line still greps as present — and a skipped required check reads
# as satisfied under branch protection; `["']?if["']?[[:space:]]*:` because
# YAML also accepts a space before the colon and a key in EITHER quote style —
# `"if": false` and `'if': false` are both the same key as `if:` to the parser
# but invisible to an unquoted-only grep. Every count and absence pin in this
# suite uses that same `["']?` class for exactly this reason; a double-quote-
# only class left single-quoted duplicates of every pinned key green. The
# quoting vector is only half of the same-key-different-spelling class — a
# double-quoted key admits \u escapes, so an escape-spelled key is the same key
# to the parser and a different byte string to grep, and every pin below was
# measured false green against one. That half is closed not by these matchers
# but by assert_step_level_keys above, which enumerates the step's exact key set
# instead of deciding whether a given line IS a given key; the note that used to
# stand here called that "out of register", which the measurement disproved),
# no `continue-on-error:` anywhere in its
# block (not just inside a fixed grep window around the run: line), and
# exactly ONE run: key whose whole line is its own workspace's invocation —
# YAML keeps only the LAST duplicate key, so a second run: merged into a
# sibling step would silently drop an audit, and a trailing `# comment` after
# a neutered `run: true` would still satisfy a substring match.
assert_audit_steps_untampered() {
  local wf="$1" job_block="$2" i needle ws ws_re blk run_count
  for i in "${!AUDIT_STEP_NAMES[@]}"; do
    needle="${AUDIT_STEP_NAMES[$i]}"
    ws="${AUDIT_STEP_WS[$i]}"
    ws_re="${AUDIT_STEP_WS_RE[$i]}"
    blk="$(step_block "$job_block" "$needle")"
    if [ -z "$blk" ]; then
      fail "$wf security job has no step named '$needle' — step-scoped tamper checks cannot run (fail closed)"
      continue
    fi
    assert_step_level_keys "$blk" "$wf step '$needle'" "      - name
        run"
    if grep -qE "^[[:space:]]*[\"']?if[\"']?[[:space:]]*:" <<<"$blk"; then
      fail "$wf step '$needle' carries a step-level if: — the gate can be skipped while its run: line still greps as present"
    else
      pass "$wf step '$needle' has no step-level if:"
    fi
    if grep -q 'continue-on-error' <<<"$blk"; then
      fail "$wf step '$needle' carries continue-on-error — the gate's exit code would be ignored"
    else
      pass "$wf step '$needle' has no continue-on-error anywhere in its step block"
    fi
    run_count="$(grep -cE "^[[:space:]]*[\"']?run[\"']?[[:space:]]*:" <<<"$blk" || true)"
    if [ "$run_count" -ne 1 ]; then
      fail "$wf step '$needle' has $run_count run: keys (expected exactly 1) — missing or duplicated (YAML keeps only the last duplicate key, so an audit can be silently dropped)"
    elif grep -qE "^[[:space:]]*run: bash scripts/check-npm-audit\\.sh ${ws_re}[[:space:]]*\$" <<<"$blk"; then
      pass "$wf step '$needle' runs its own workspace's gate ($ws) as its single run: line"
    else
      fail "$wf step '$needle' does not run 'bash scripts/check-npm-audit.sh $ws' as its whole run: line — neutered, rewritten, or comment-suffixed"
    fi
  done
}
readonly -f assert_audit_steps_untampered

echo ""
echo "=== quality-gates.yml integration wiring ==="
if [ -f "$QG_YML" ]; then
  qg="$(cat "$QG_YML")"

  # Materialize the comment-stripped text ONCE, then match with single greps
  # against here-strings. Chaining the strip into `grep -q` false-PASSES under
  # pipefail: the reader exits at the first (early) match, the strip stage takes
  # SIGPIPE, the pipeline goes non-zero, and the `if` falls through to the pass
  # branch — reporting a wired bypass as absent. Fail closed if the strip
  # produced nothing: an empty result means these assertions cannot see the file.
  qg_exec="$(grep -v '^[[:space:]]*#' <<<"$qg" || true)"
  readonly qg_exec
  if [ -z "$qg_exec" ]; then
    fail "comment-strip of quality-gates.yml produced no output — self-defense assertions cannot be verified"
  fi
  assert_top_level_keys "$qg_exec" "quality-gates.yml" "name
on
permissions
env
jobs"

  # ROUND 34. The key pin above sees `permissions` and `env` and never their
  # BODIES. This one pins every line above `jobs:`, verbatim. quality-gates.yml
  # is where it matters most: it is `workflow_call`-only and holds the sole
  # PR-path execution site of all three npm audits, so one workflow-level env:
  # entry no-ops every one of them at once.
  IFS= read -r -d '' expected_preamble_qg <<'STEPS_EOF' || true
name: Quality Gates
on:
  workflow_call:
    inputs:
      web-changed:
        description: 'Whether web/** or package*.json changed (defaults to true when unset)'
        type: boolean
        default: true
      editor-boot-changed:
        description: 'Whether the editor has to be started in a browser: like web-changed, but false when only coverage thresholds changed (defaults to true when unset)'
        type: boolean
        default: true
      web-build-inputs-changed:
        description: 'Whether an input of the web production build, or the Lighthouse delta gate itself, changed'
        type: boolean
        default: true
      mcp-changed:
        description: 'Whether mcp-server/** changed (defaults to true when unset)'
        type: boolean
        default: true
      engine-changed:
        description: 'Whether a file changed that WASM Build is made of, see scripts/engine-build-changes.mjs (defaults to true when unset)'
        type: boolean
        default: true
      ci-changed:
        description: 'Whether .github/** changed (defaults to true when unset)'
        type: boolean
        default: true
      design-changed:
        description: 'Whether apps/design/** or packages/ui/** changed (defaults to true when unset)'
        type: boolean
        default: true
      can-commit-ratchet:
        description: 'Whether the ratchet job can commit+push (only fires on main branch, requires write perms)'
        type: boolean
        default: true
      chromatic-paused:
        description: 'Temporary pause of the Chromatic visual gate, tracking issue 10279. true = chromatic job skipped and a NOT-checked warning emitted'
        type: boolean
        default: true
      lighthouse-paused:
        description: 'Temporary pause of the Lighthouse effects delta gate, tracking issue 10589. true = lighthouse-delta job skipped and a NOT-checked warning emitted'
        type: boolean
        default: true
    outputs:
      lint-result:
        description: 'Outcome of the lint job'
        value: ${{ jobs.lint.result }}
      typecheck-result:
        description: 'Outcome of the typecheck job'
        value: ${{ jobs.typecheck.result }}
      test-web-result:
        description: 'Outcome of the test-web job'
        value: ${{ jobs.test-web.result }}
      test-mcp-result:
        description: 'Outcome of the test-mcp job'
        value: ${{ jobs.test-mcp.result }}
      build-wasm-result:
        description: 'Outcome of the build-wasm job'
        value: ${{ jobs.build-wasm.result }}
      security-result:
        description: 'Outcome of the security job'
        value: ${{ jobs.security.result }}
      coverage-ratchet-result:
        description: 'Outcome of the coverage-ratchet job'
        value: ${{ jobs.coverage-ratchet.result }}
      editor-boot-result:
        description: 'Outcome of the editor-boot job (informational — not a required check)'
        value: ${{ jobs.editor-boot.result }}
permissions:
  contents: read
env:
  CARGO_TERM_COLOR: always
  RUSTFLAGS: --cfg=web_sys_unstable_apis
STEPS_EOF
  readonly expected_preamble_qg
  assert_preamble_lines "$qg_exec" "quality-gates.yml" "${expected_preamble_qg%$'\n'}"

  assert_job_key_lines "$qg_exec" "quality-gates.yml" "  lint:
  typecheck:
  test-web:
  coverage-ratchet:
  test-mcp:
  build-wasm:
  editor-boot:
  security:
  lighthouse-delta:
  lighthouse-paused-notice:
  storybook-internal-gate:
  chromatic:
  chromatic-paused-notice:"

  # Top of the duplicate-key hierarchy: the top-level jobs: key itself is
  # COUNT-pinned. An appended second jobs: mapping at end of file replaces
  # EVERY job under YAML last-key-wins; if the replacement re-declares the
  # jobs it wants (renamed or gutted), each job-key pin below still reads
  # the dead first mapping and stays green. A "collapses every job so it
  # fails closed on its own" argument was tested and rejected: it only
  # holds if the replacement OMITS a required/deploy job, and what the
  # replacement contains is the attacker's choice, not a property of YAML.
  # Same pin on cd.yml and ci.yml below.
  qg_jobs_count="$(grep -cE "^[\"']?jobs[\"']?[[:space:]]*:" <<<"$qg_exec" || true)"
  if [ "$qg_jobs_count" -ne 1 ]; then
    fail "quality-gates.yml has $qg_jobs_count top-level jobs: keys (expected exactly 1) — missing or duplicated (YAML keeps the last duplicate key, so an appended second jobs: mapping replaces every job in the workflow while all job-key pins below read the dead first mapping)"
  else
    pass "quality-gates.yml has exactly 1 top-level jobs: key"
  fi

  # Job-scope every invocation assertion: cut the `security` job block (same
  # awk anchor idiom as the lockfile-sync-tests extraction below — 2-space
  # keys are job ids, which no comment or step line can match; the terminator
  # charset covers the full job-id alphabet incl. digits/underscores, else a
  # following job renamed to e.g. `lh2-delta` would extend the cut and weaken
  # relocation detection). A FILE-scoped grep cannot tell "the security job
  # runs the gate" from "the invocation was relocated into an unrelated job"
  # (e.g. lighthouse-delta) — the required 'Rust Security Audit' check would
  # then go green without ever auditing.
  # The JOB key itself is COUNT-pinned first — the level above every pin
  # below. The block cut anchors on the FIRST `^  security:` match, so an
  # appended second security: job at end of file replaces the whole job
  # under YAML last-key-wins while every pin below keeps reading the dead
  # first block, and the job reports SUCCESS under the original display
  # name (the `actionlint` job, #8719, flags the duplicate job key, but it
  # runs from the same PR-controlled ci.yml, so this pin stays the
  # independent backstop). The level above THIS — a duplicated top-level
  # jobs: key — is count-pinned above rather than argued away: the
  # rationale (and why "fails closed on its own" was rejected) lives at
  # that pin.
  qg_sec_job_count="$(grep -cE "^  [\"']?security[\"']?[[:space:]]*:" <<<"$qg_exec" || true)"
  if [ "$qg_sec_job_count" -ne 1 ]; then
    fail "quality-gates defines the security job $qg_sec_job_count times (expected exactly 1) — missing or duplicated (YAML keeps the last duplicate JOB key, so an appended second security: job replaces the whole job while the block cut below only ever sees the first)"
  else
    pass "quality-gates defines the security job exactly once"
  fi

  # Fail closed on an empty cut: nothing below may pass vacuously.
  qg_sec="$(awk -v re="$job_key_re" '/^  security:/{f=1} f{print} f && $0 ~ re && !/^  security:/{exit}' <<<"$qg_exec")"
  readonly qg_sec

  assert_job_level_keys "$qg_sec" "quality-gates security job" "    name
    runs-on
    timeout-minutes
    permissions
    steps"
  if [ -z "$qg_sec" ]; then
    fail "security job block is empty after comment-strip — job missing, renamed, or fully commented out"
  fi

  # The job's steps: key is COUNT-pinned: YAML keeps the last duplicate key,
  # so a second `steps:` appended at the end of the job replaces the ENTIRE
  # step list — all three npm audits plus the cargo audit — while the job
  # still exits 0 and reports SUCCESS (not skipped, so the CI Success
  # anti-tamper never fires). The step-scoped assertions below are textual
  # and cannot tell which steps: key owns the steps they match; with exactly
  # one steps: key, the scanned steps ARE the effective steps. Same
  # duplicate-key class as the run:/if:/needs: count pins.
  qg_sec_steps_count="$(grep -cE "^    [\"']?steps[\"']?[[:space:]]*:" <<<"$qg_sec" || true)"
  if [ "$qg_sec_steps_count" -ne 1 ]; then
    fail "quality-gates security job has $qg_sec_steps_count job-level steps: keys (expected exactly 1) — missing or duplicated (YAML keeps the last duplicate key, so a second steps: silently replaces every audit step while the job still reports success)"
  else
    pass "quality-gates security job has exactly 1 job-level steps: key"
  fi

  # The required security job must keep its display name (the required-check
  # surface) — asserted inside the job block on an executable line, so neither
  # a commented-out `# name:` nor the same name on a different job satisfies it.
  if grep -qE '^    name: Rust Security Audit' <<<"$qg_sec"; then
    pass "security job keeps the 'Rust Security Audit' display name (required check name stable)"
  else
    fail "the security job's 'Rust Security Audit' name changed — required-check wiring may break"
  fi

  # A job-level `if:` would skip the security job wholesale — and a skipped
  # required check reads as satisfied under branch protection, so this is the
  # one-line edit that unwires all three npm audits AND the cargo audit at
  # once. The job carries no `if:` today; pin that. (4-space indent = job-level
  # key; step-level `if:` is covered per step block below. The
  # `["']?if["']?[[:space:]]*:` shape is the suite-wide key-matching class —
  # YAML accepts a space before the colon AND either quote style, so
  # `if : false`, `"if": false` and `'if': false` are all the same key as
  # `if:`. Rationale + the escape-spelling residual: see the note at
  # assert_audit_steps_untampered above.)
  if grep -qE "^    [\"']?if[\"']?[[:space:]]*:" <<<"$qg_sec"; then
    fail "quality-gates security job carries a job-level if: — the required check could be skipped wholesale"
  else
    pass "quality-gates security job has no job-level if: (cannot be skipped wholesale)"
  fi

  # A job-level `continue-on-error:` has the identical blast radius through the
  # other door: every audit inside the job can fail while the job still reports
  # success, so the required check goes green and cd.yml's deploy jobs (which
  # `needs: security`) proceed past a red gate. The step-scoped scan below only
  # sees step blocks — a 4-space job key never enters one. Pin absence here.
  if grep -qE "^    [\"']?continue-on-error[\"']?[[:space:]]*:" <<<"$qg_sec"; then
    fail "quality-gates security job carries a job-level continue-on-error — a failing gate would report success"
  else
    pass "quality-gates security job has no job-level continue-on-error"
  fi

  # A job-level `needs:` is the third door: the security job has none today
  # and must stay that way — `editor-boot` (and others) carry conditional
  # `if:`s, so `needs: [editor-boot]` would cascade-SKIP the security job on
  # any run where the dependency skips, and a skipped required check reads as
  # satisfied under branch protection. Pin absence, mirroring the if: pin.
  if grep -qE "^    [\"']?needs[\"']?[[:space:]]*:" <<<"$qg_sec"; then
    fail "quality-gates security job carries a job-level needs: — a skipped dependency would cascade-skip the audit, and a skipped required check reads as satisfied"
  else
    pass "quality-gates security job has no job-level needs: (cannot be cascade-skipped via a conditional dependency)"
  fi

  # The job must invoke the gate for BOTH workspaces — asserted against the
  # comment-stripped SECURITY JOB block, key-anchored to the WHOLE run: line.
  # A raw-text grep cannot tell "the gate runs" from "the gate is commented
  # out" (a `# ` prefix is a two-character unwire), and an UNANCHORED
  # executable-line grep is still satisfied by a trailing-comment neuter —
  # `run: true # bash scripts/check-npm-audit.sh web` executes `true` while
  # the needle matches inside the YAML comment, which line-level stripping
  # cannot remove. Anchoring `^[[:space:]]*run: ...$` closes that (and fails
  # closed if the step is refactored to a block scalar — flag, don't guess).
  if grep -qE '^[[:space:]]*run: bash scripts/check-npm-audit\.sh web[[:space:]]*$' <<<"$qg_sec"; then
    pass "security job runs the allowlist gate for web (whole run: line, in-job)"
  else
    fail "security job does not run scripts/check-npm-audit.sh web as a whole run: line of its own block"
  fi
  if grep -qE '^[[:space:]]*run: bash scripts/check-npm-audit\.sh mcp-server[[:space:]]*$' <<<"$qg_sec"; then
    pass "security job runs the allowlist gate for mcp-server (whole run: line, in-job)"
  else
    fail "security job does not run scripts/check-npm-audit.sh mcp-server as a whole run: line of its own block"
  fi
  # PF-1010 / #9029: npm audit scopes advisories to the INVOKING workspace's
  # dependency subtree — the web and mcp-server runs never evaluate the ROOT
  # workspace's own devDeps, nor the packages/* and apps/* workspaces. The job
  # must ALSO invoke the gate for the repo root. End-anchored -E match: a -F
  # substring needle ending in `.` would also be satisfied by a `.something`
  # path argument.
  if grep -qE '^[[:space:]]*run: bash scripts/check-npm-audit\.sh \.[[:space:]]*$' <<<"$qg_sec"; then
    pass "security job runs the allowlist gate for the root workspace (.) (whole run: line, in-job)"
  else
    fail "security job does not run scripts/check-npm-audit.sh . (root workspace) in any executable line of its own block — root devDeps and packages*/apps* go unaudited"
  fi

  # The raw, un-allowlisted gate must be FULLY replaced. With the allowlist now
  # empty a stray `npm audit --audit-level=high` would behave identically TODAY —
  # which is exactly why this pin matters: the difference only shows up on the day
  # an un-relockable high lands, and then a raw command has no waiver seam and
  # wedges the pipeline until someone disables the gate outright. Comments are
  # stripped: the gate's own rationale comment legitimately names the old command
  # in prose, and only an EXECUTABLE occurrence can wedge anything.
  if grep -qF 'npm audit --audit-level=high' <<<"$qg_exec"; then
    fail "a raw 'npm audit --audit-level=high' still exists in an executable line — it has no waiver seam and wedges the pipeline on the first un-relockable high"
  else
    pass "no raw 'npm audit --audit-level=high' remains in an executable line (fully replaced by the gate)"
  fi

  # SECURITY: the $NPM_AUDIT_CMD test seam must NEVER be wired into the real job —
  # `env: NPM_AUDIT_CMD: true` would make the gate audit nothing and pass blindly.
  # Comments are stripped (the rationale comment may name it); assert no
  # executable line references it.
  if grep -q 'NPM_AUDIT_CMD' <<<"$qg_exec"; then
    fail "quality-gates wires the NPM_AUDIT_CMD test seam in an executable line — gate can be no-op'd into a false pass"
  else
    pass "quality-gates does not wire the NPM_AUDIT_CMD test seam (gate cannot be bypassed via job env)"
  fi

  # SECURITY: step-scoped tamper checks. `if:` and `continue-on-error:` are
  # asserted absent across each gate step's WHOLE key block, not a fixed grep
  # window: a continue-on-error separated from the run: line by a multi-line
  # env: block escapes a -B3/-A1 window, and a step-level `if: false` (step
  # skipped, run: line still greps as present) sits outside any run:-anchored
  # window entirely. Unrelated continue-on-error elsewhere in the file (there
  # are several legitimate ones) cannot false-positive a per-step scan.
  assert_audit_steps_untampered "quality-gates" "$qg_sec"
else
  fail "quality-gates.yml not found at $QG_YML"
fi

echo ""
echo "=== cd.yml integration wiring ==="
# The deploy pipeline's security step mirrors quality-gates and is subject to the
# same un-relockable-advisory wedge — pin the gate here too so a future revert to
# a raw audit silently re-wedges CD instead of slipping through.
if [ -f "$CD_YML" ]; then
  cd_yml="$(cat "$CD_YML")"
  # Same materialize-then-match discipline as the quality-gates block above:
  # chaining the comment-strip into `grep -q` false-PASSES under pipefail on an
  # early match (SIGPIPE), so a wired bypass would be reported as absent.
  cd_exec="$(grep -v '^[[:space:]]*#' <<<"$cd_yml" || true)"
  readonly cd_exec
  if [ -z "$cd_exec" ]; then
    fail "comment-strip of cd.yml produced no output — self-defense assertions cannot be verified"
  fi
  assert_top_level_keys "$cd_exec" "cd.yml" "name
on
permissions
concurrency
env
jobs"

  # ROUND 34 — cd.yml twin. Strictly worse here than on the caller: a
  # workflow-level env: seam makes the security job exit 0 on its own terms, so
  # `needs.security.result == 'success'` is genuinely TRUE and both deploy jobs'
  # pinned clauses are satisfied honestly. Production ships past an audit that
  # never ran, with no required check absent to backstop it.
  IFS= read -r -d '' expected_preamble_cd <<'STEPS_EOF' || true
name: CD
on:
  push:
    branches: [main]
  workflow_dispatch:
    inputs:
      promote_to_production:
        description: 'Promote staging to production'
        required: false
        type: boolean
        default: false
      rollback_production:
        description: 'Rollback production to a previous deployment URL (leave blank to skip)'
        required: false
        type: string
        default: ''
      allow_destructive_migration:
        description: 'Approve a destructive production schema change (DROP TABLE/COLUMN, type change). Leave off unless you have read the diff.'
        required: false
        type: boolean
        default: false
permissions:
  contents: read
concurrency:
  group: cd-${{ github.ref }}
  cancel-in-progress: false
env:
  CARGO_TERM_COLOR: always
  RUSTFLAGS: --cfg=web_sys_unstable_apis
STEPS_EOF
  readonly expected_preamble_cd
  assert_preamble_lines "$cd_exec" "cd.yml" "${expected_preamble_cd%$'\n'}"

  assert_job_key_lines "$cd_exec" "cd.yml" "  rollback-production-manual:
  lint:
  typecheck:
  test-web:
  test-mcp:
  test-engine:
  check-validated:
  publish-engine-cache:
  check-changes:
  check-deployment-drift:
  build-wasm:
  e2e:
  e2e-engine:
  security:
  upload-wasm-cdn:
  deploy-staging:
  deploy-production:
  deploy-docs:
  deploy-design:"

  # Same top-level jobs: key count pin as quality-gates (rationale there) —
  # on cd.yml a duplicate jobs: mapping that re-declares its own deploy jobs
  # replaces the entire pipeline, gating included, while every job-key pin
  # below reads the dead first mapping.
  cd_jobs_count="$(grep -cE "^[\"']?jobs[\"']?[[:space:]]*:" <<<"$cd_exec" || true)"
  if [ "$cd_jobs_count" -ne 1 ]; then
    fail "cd.yml has $cd_jobs_count top-level jobs: keys (expected exactly 1) — missing or duplicated (YAML keeps the last duplicate key, so an appended second jobs: mapping replaces every job in the workflow while all job-key pins below read the dead first mapping)"
  else
    pass "cd.yml has exactly 1 top-level jobs: key"
  fi

  # Job-scope the cd.yml assertions too — same relocation blind spot as
  # quality-gates: a file-scoped grep is satisfied by the invocation living in
  # ANY job (e.g. deploy-docs), not the security job that must gate the deploy.
  # Same JOB-key count pin as quality-gates (rationale there) — on cd.yml a
  # replaced security job additionally makes needs.security.result ==
  # 'success' genuinely TRUE, so every deploy-side clause pin passes on its
  # own terms while both deploys proceed unaudited.
  cd_sec_job_count="$(grep -cE "^  [\"']?security[\"']?[[:space:]]*:" <<<"$cd_exec" || true)"
  if [ "$cd_sec_job_count" -ne 1 ]; then
    fail "cd.yml defines the security job $cd_sec_job_count times (expected exactly 1) — missing or duplicated (YAML keeps the last duplicate JOB key, so an appended second security: job replaces the whole job and makes needs.security.result == 'success' genuinely true for both deploys, while the block cut below only ever sees the first)"
  else
    pass "cd.yml defines the security job exactly once"
  fi

  cd_sec="$(awk -v re="$job_key_re" '/^  security:/{f=1} f{print} f && $0 ~ re && !/^  security:/{exit}' <<<"$cd_exec")"
  readonly cd_sec

  assert_job_level_keys "$cd_sec" "cd security job" "    name
    if
    runs-on
    timeout-minutes
    permissions
    steps"
  if [ -z "$cd_sec" ]; then
    fail "cd.yml security job block is empty after comment-strip — job missing, renamed, or fully commented out"
  fi

  # Same steps: count pin as quality-gates (rationale there) — on cd.yml a
  # replaced step list additionally makes needs.security.result == 'success'
  # genuinely TRUE, so every deploy-side clause pin passes on its own terms
  # while both deploys proceed unaudited.
  cd_sec_steps_count="$(grep -cE "^    [\"']?steps[\"']?[[:space:]]*:" <<<"$cd_sec" || true)"
  if [ "$cd_sec_steps_count" -ne 1 ]; then
    fail "cd.yml security job has $cd_sec_steps_count job-level steps: keys (expected exactly 1) — missing or duplicated (YAML keeps the last duplicate key, so a second steps: silently replaces every audit step while the job still reports success and both deploys proceed)"
  else
    pass "cd.yml security job has exactly 1 job-level steps: key"
  fi

  # cd.yml's security job legitimately carries a job-level `if:` (main +
  # workflow_dispatch only) — so unlike quality-gates, absence cannot be
  # pinned. Pin its INTENT instead: exactly ONE job-level if: line (YAML keeps
  # the LAST duplicate key, so a second `if : false` appended after the
  # legitimate condition would win while a containment-only grep still saw the
  # original), and that line must still reference refs/heads/main. Mutating it
  # to `if: false` (or dropping the ref check) is the cd-side analogue of
  # skipping the job wholesale. Containment, not equality — this raises the
  # cost of a silent one-line disable; it does not claim to be airtight
  # against a crafted compound condition.
  cd_if_lines="$(grep -cE "^    [\"']?if[\"']?[[:space:]]*:" <<<"$cd_sec" || true)"
  # The containment must run on a TRAILING-comment-stripped copy of the
  # condition line: `if: false # refs/heads/main` keeps the needle alive
  # inside a YAML comment (whitespace-then-#), which the line-level strip
  # above cannot remove — and a skipped security job still deploys: deploy-
  # staging's if: accepts `needs.security.result == 'skipped'`, and deploy-
  # production inherits that exposure on the push path (its push branch gates
  # only on deploy-staging's success; only the workflow_dispatch promote
  # branch requires `security == 'success'` strictly), making this one line
  # a deploy-through, not a deploy-block.
  # Two materialized steps (no here-string-fed chain into grep); an over-
  # truncated legitimate quoted `#` turns the pin red, never green.
  cd_if_line="$(grep -E "^    [\"']?if[\"']?[[:space:]]*:" <<<"$cd_sec" || true)"
  cd_if_scan="$(awk '{sub(/[[:space:]]*#.*/, ""); print}' <<<"$cd_if_line")"
  if [ "$cd_if_lines" -ne 1 ]; then
    fail "cd.yml security job has $cd_if_lines job-level if: lines (expected exactly 1) — missing or duplicated condition (YAML keeps the last duplicate key)"
  elif grep -qE "^    [\"']?if[\"']?[[:space:]]*:.*refs/heads/main" <<<"$cd_if_scan"; then
    pass "cd.yml security job-level if: still gates on refs/heads/main (exactly one condition line)"
  else
    fail "cd.yml security job-level if: no longer references refs/heads/main — condition removed or rewritten (deploy audits may be disabled)"
  fi

  # Job-level continue-on-error — same blast radius as on quality-gates: the
  # deploy jobs' `needs: security` would see success on a red gate.
  if grep -qE "^    [\"']?continue-on-error[\"']?[[:space:]]*:" <<<"$cd_sec"; then
    fail "cd.yml security job carries a job-level continue-on-error — deploys would proceed past a failing gate"
  else
    pass "cd.yml security job has no job-level continue-on-error"
  fi

  # A job-level `needs:` on THIS job is a deploy-through: a skipped
  # dependency (e.g. build-wasm, which skips on any main push that doesn't
  # touch the engine) cascade-skips the audit — the job's if: has no
  # always() to rescue it — and deploy-staging's if: accepts
  # `needs.security.result == 'skipped'`, with deploy-production inheriting
  # that exposure on the push path. Pin absence, mirroring the
  # quality-gates pin.
  if grep -qE "^    [\"']?needs[\"']?[[:space:]]*:" <<<"$cd_sec"; then
    fail "cd.yml security job carries a job-level needs: — a skipped dependency would cascade-skip the audit, and deploy-staging's if: accepts needs.security.result == 'skipped', so deploys would proceed with no audit having run"
  else
    pass "cd.yml security job has no job-level needs: (cannot be cascade-skipped into a deploy-through)"
  fi

  # The `needs:` edge: `security` in deploy-staging's and deploy-production's
  # needs: lists is what makes `needs.security` RESOLVABLE in their if:
  # bodies — necessary but NOT sufficient. Both deploy if: blocks start
  # `always() &&`, and under always() a FAILED dependency does not skip the
  # dependent job, so needs: membership alone blocks nothing; the explicit
  # `needs.security.result == 'success'` clause in each if: body (pinned
  # below) is what actually stops a deploy on a red audit. Dropping
  # `security` from a needs: list fails SAFE today (the clause becomes
  # unresolvable-false and the deploy skips loudly) but is still tampering
  # with the wiring this suite exists to pin. (The if:-count/containment
  # pins above — which keep the security job itself un-skippable — stay
  # load-bearing too: deploy-staging's if: accepts
  # `needs.security.result == 'skipped'`, and deploy-production inherits that
  # exposure on the push path — its push branch gates only on deploy-staging's
  # success, with a strict `security == 'success'` check only in the
  # workflow_dispatch promote branch. deploy-docs/deploy-design carried no
  # audit gating at all until PF-1011/#9030 closed that gap; they are pinned
  # by their own loop below, which is separate rather than a widening of this
  # one because their if: is a single-line plain scalar, they have no
  # `environment:` key, and their job-level key ORDER differs — assert_job_level_keys
  # is an ORDERED byte-exact comparison, so folding them in here would fail loudly.)
  # Cut each deploy job's block (same awk anchor idiom), assert exactly ONE
  # needs: line (YAML keeps the last duplicate key), and assert `security`
  # appears as a flow-list ELEMENT on a trailing-comment-stripped copy of
  # that line — `(\[|,) security (,|\])` bounds it so a look-alike like
  # `security-scan` cannot satisfy it, and the strip (whitespace OPTIONAL
  # before `#` — in YAML flow context `]#` still opens a comment, so the
  # no-space form must not walk past it) stops a smuggled `# [security]`
  # from satisfying it. The element grep intentionally fails on a
  # block-style rewrite: flag it and keep the flow list rather than guess
  # at a new shape. Then pin the success clause itself on a
  # comment-stripped copy of the WHOLE job block.
  for cd_dj in deploy-staging deploy-production; do
    # Same JOB-key count pin as the security jobs (rationale at the
    # quality-gates security pin) — the cut below stops at the first
    # following job key, so it only ever sees the FIRST definition. An
    # appended duplicate deploy job at end of file is the effective one
    # under last-key-wins and deploys with NONE of the gating pinned
    # below (no needs:, no success clause), while the Actions UI still
    # shows a job under the same key — nothing looks missing, and cd.yml
    # runs on push to main so no required-check absence backstops it.
    cd_dj_job_count="$(grep -cE "^  [\"']?${cd_dj}[\"']?[[:space:]]*:" <<<"$cd_exec" || true)"
    if [ "$cd_dj_job_count" -ne 1 ]; then
      fail "cd.yml defines the ${cd_dj} job $cd_dj_job_count times (expected exactly 1) — missing or duplicated (YAML keeps the last duplicate JOB key, so an appended second ${cd_dj}: job deploys with none of the gating this suite pins while the block cut below only ever sees the first)"
    else
      pass "cd.yml defines the ${cd_dj} job exactly once"
    fi
    cd_dj_block="$(awk -v hdr="  ${cd_dj}:" -v re="$job_key_re" '$0 == hdr {f=1} f{print} f && $0 ~ re && $0 != hdr {exit}' <<<"$cd_exec")"

    assert_job_level_keys "$cd_dj_block" "cd $cd_dj job" "    name
    runs-on
    timeout-minutes
    needs
    if
    permissions
    environment
    steps"
    if [ -z "$cd_dj_block" ]; then
      fail "cd.yml ${cd_dj} job block is empty after comment-strip — job missing, renamed, or fully commented out (deploy gating cannot be verified)"
      continue
    fi
    cd_dj_needs_count="$(grep -cE "^    [\"']?needs[\"']?[[:space:]]*:" <<<"$cd_dj_block" || true)"
    cd_dj_needs_line="$(grep -E "^    [\"']?needs[\"']?[[:space:]]*:" <<<"$cd_dj_block" || true)"
    cd_dj_needs_scan="$(awk '{sub(/[[:space:]]*#.*/, ""); print}' <<<"$cd_dj_needs_line")"
    if [ "$cd_dj_needs_count" -ne 1 ]; then
      fail "cd.yml ${cd_dj} job has $cd_dj_needs_count job-level needs: lines (expected exactly 1) — missing or duplicated (YAML keeps the last duplicate key)"
    elif grep -qE '(\[|,)[[:space:]]*security[[:space:]]*(,|\])' <<<"$cd_dj_needs_scan"; then
      pass "cd.yml ${cd_dj} needs: still lists security as a flow-list element (keeps needs.security resolvable for the if: clause)"
    else
      fail "cd.yml ${cd_dj} needs: no longer lists security as a flow-list element — the if: clause's needs.security.result becomes unresolvable (deploy gating rewired; fails safe today, but the wiring this suite pins is tampered)"
    fi
    # The load-bearing half of the edge (see comment above): the explicit
    # success clause in the if: body. Containment on a comment-stripped copy
    # of the job-level if: BLOCK ONLY — cut from the if: key through the next
    # job-level key so multi-line expression continuations are included. NOT
    # the whole job block: a needle occurrence anywhere else in the job (an
    # env: value, a step name, a run: echo) has no gating effect and must not
    # satisfy this pin, or deleting the real clause goes green the moment any
    # innocent mention of it exists. deploy-staging carries the clause
    # directly (alongside its skipped-acceptance), deploy-production in its
    # workflow_dispatch promote branch. Deleting the clause leaves needs:
    # intact and the workflow valid while a red audit no longer stops the
    # deploy — the exact one-line unaudited-deploy shape this pin exists to
    # catch. A missing if: block entirely yields an empty scan and FAILs
    # (fail-closed). The if: key is COUNT-pinned first: YAML keeps the last
    # duplicate key, so an appended second `if: always()` overrides the
    # clause at runtime while the containment match below still passes — a
    # duplicate if: line re-matches the cut's start pattern (its rule ends
    # in `next`, so it never hits the exit rule), meaning EVERY if: block
    # concatenates into one scan and the pin cannot tell which key is
    # effective. Count first closes that: with exactly one if: key, the
    # scanned body IS the effective body. Same duplicate-key class already
    # pinned on the cd security job's if: and these jobs' needs:.
    # Scope note: the containment pin proves the clause
    # is PRESENT in the if: body, not that it is EFFECTIVE — a vacuous
    # rewrite like `(needs.security.result == 'success' || true)` still
    # passes; resisting that would require parsing GitHub Actions
    # expressions, which is out of scope for containment pins (same register
    # as the anti-tamper caveats in gotchas.md: raises cost, doesn't claim
    # to be airtight).
    cd_dj_if_count="$(grep -cE "^    [\"']?if[\"']?[[:space:]]*:" <<<"$cd_dj_block" || true)"
    cd_dj_ifblk="$(awk "/^    [\"']?if[\"']?[[:space:]]*:/{f=1;print;next} f && /^    [A-Za-z_\"']/{exit} f{print}" <<<"$cd_dj_block")"
    cd_dj_scan="$(awk '{sub(/[[:space:]]*#.*/, ""); print}' <<<"$cd_dj_ifblk")"
    if [ "$cd_dj_if_count" -ne 1 ]; then
      fail "cd.yml ${cd_dj} job has $cd_dj_if_count job-level if: keys (expected exactly 1) — missing or duplicated (YAML keeps the last duplicate key, so a second if: overrides the needs.security.result clause at runtime while the original block still matches)"
    elif grep -qE "needs\.security\.result[[:space:]]*==[[:space:]]*'success'" <<<"$cd_dj_scan"; then
      pass "cd.yml ${cd_dj} if: still requires needs.security.result == 'success' — the clause that stops this deploy on a red audit (exactly 1 if: key)"
    else
      fail "cd.yml ${cd_dj} if: no longer contains needs.security.result == 'success' — under always(), needs: membership alone blocks nothing, so a red audit would not stop this deploy"
    fi

    # Round 23: the containment arm above proves the clause is PRESENT; this
    # proves nothing has been appended BELOW it or rewritten BESIDE it. See
    # assert_block_lines_exact for the measurement that motivated it (a
    # `|| true` continuation neutered both gates at 170 PASS / 0 FAIL green).
    # Double-quoted because the blocks contain single quotes; they contain no
    # `$`, backtick or backslash, so no expansion is possible.
    case "$cd_dj" in
      deploy-staging) cd_dj_expect="    if: |
      always() &&
      vars.VERCEL_DEPLOY_ENABLED == 'true' &&
      github.event.inputs.promote_to_production != 'true' &&
      needs.check-changes.outputs.web-changed == 'true' &&
      (needs.lint.result == 'success' || (needs.lint.result == 'skipped' && needs.check-validated.outputs.validated == 'true')) &&
      (needs.typecheck.result == 'success' || (needs.typecheck.result == 'skipped' && needs.check-validated.outputs.validated == 'true')) &&
      (needs.test-web.result == 'success' || (needs.test-web.result == 'skipped' && needs.check-validated.outputs.validated == 'true')) &&
      (needs.test-mcp.result == 'success' || (needs.test-mcp.result == 'skipped' && needs.check-validated.outputs.validated == 'true')) &&
      (needs.test-engine.result == 'success' || (needs.test-engine.result == 'skipped' && needs.check-validated.outputs.validated == 'true')) &&
      (needs.security.result == 'success' || needs.security.result == 'skipped') &&
      (needs.e2e.result == 'success' || (needs.e2e.result == 'skipped' && needs.check-validated.outputs.validated == 'true')) &&
      (needs.e2e-engine.result == 'success' || (needs.e2e-engine.result == 'skipped' && needs.check-validated.outputs.validated == 'true')) &&
      (needs.build-wasm.result == 'success' || needs.build-wasm.result == 'skipped') &&
      (needs.upload-wasm-cdn.result == 'success' || needs.upload-wasm-cdn.result == 'skipped')" ;;
      deploy-production) cd_dj_expect="    if: |
      always() &&
      vars.VERCEL_DEPLOY_ENABLED == 'true' &&
      (
        (needs.check-changes.outputs.web-changed == 'true' && needs.deploy-staging.result == 'success' && github.event_name == 'push') ||
        (github.event.inputs.promote_to_production == 'true' &&
         needs.lint.result == 'success' &&
         needs.typecheck.result == 'success' &&
         needs.test-web.result == 'success' &&
         needs.test-mcp.result == 'success' &&
         needs.test-engine.result == 'success' &&
         (needs.build-wasm.result == 'success' || needs.build-wasm.result == 'skipped') &&
         (needs.e2e.result == 'success' || needs.e2e.result == 'skipped') &&
         needs.e2e-engine.result == 'success' &&
         needs.security.result == 'success' &&
         (needs.upload-wasm-cdn.result == 'success' || needs.upload-wasm-cdn.result == 'skipped'))
      )" ;;
      *) cd_dj_expect="" ;;
    esac
    assert_block_lines_exact "$cd_dj_ifblk" "cd.yml ${cd_dj} if: block" "$cd_dj_expect"

    # `environment:` names the GitHub Environment whose protection rules —
    # required reviewers, wait timers, deployment branch policies — gate this
    # job. It is a SECOND lock on the same door the if: clause above guards, and
    # it has the same continuation exposure the if: block did: a deeper-indented
    # line beneath `name: production` folds into the scalar, resolving the
    # environment to `production decoy`. GitHub creates an unknown environment on
    # demand with NO protection rules, so the deploy proceeds unreviewed while
    # every line here stays byte-identical (measured 170 PASS / 0 FAIL pre-pin).
    # Same remedy as the if: block: pin the lines verbatim, plus a count pin,
    # since a duplicate `environment:` key would win under last-key-wins while
    # the original block still satisfied any containment match.
    cd_dj_env_count="$(grep -cE "^    [\"']?environment[\"']?[[:space:]]*:" <<<"$cd_dj_block" || true)"
    if [ "$cd_dj_env_count" != "1" ]; then
      fail "cd.yml ${cd_dj} has ${cd_dj_env_count} job-level environment: keys (expected exactly 1) — YAML keeps the LAST duplicate, so an appended second environment: retargets the deploy at an unprotected environment while the original block stays intact"
    else
      pass "cd.yml ${cd_dj} has exactly one job-level environment: key"
    fi
    cd_dj_envblk="$(awk "/^    [\"']?environment[\"']?[[:space:]]*:/{f=1;print;next} f && /^    [A-Za-z_\"']/{exit} f{print}" <<<"$cd_dj_block")"
    # shellcheck disable=SC2016  # the expected set is a YAML literal: `${{ }}` is
    # GitHub Actions expression syntax and MUST NOT be expanded by the shell.
    case "$cd_dj" in
      deploy-staging) cd_dj_env_expect='    environment:
      name: staging
      url: ${{ steps.deploy.outputs.url }}' ;;
      deploy-production) cd_dj_env_expect='    environment:
      name: production
      url: ${{ steps.deploy.outputs.url }}' ;;
      *) cd_dj_env_expect="" ;;
    esac
    assert_block_lines_exact "$cd_dj_envblk" "cd.yml ${cd_dj} environment: block" "$cd_dj_env_expect" "the environment named here carries this deploy's protection rules (required reviewers, wait timers, branch policies), and a line folded into its name: scalar retargets the job at an unknown environment, which GitHub creates on demand with NO protection rules"
  done

  # PF-1011 / #9030. deploy-docs and deploy-design each run
  # `vercel deploy --prod --archive=tgz` against a PRODUCTION Vercel project
  # (docs.spawnforge.ai, design.spawnforge.ai) and, until this ticket, neither
  # named `security` in its needs: nor referenced it in its if:. A red
  # `check-npm-audit.sh` therefore stopped the web deploy and shipped these two.
  #
  # Why `== 'success'` and not the `!= 'failure'` idiom the sibling lint/typecheck
  # clauses on these same lines use: `!= 'failure'` fails OPEN under the exact
  # tampering this suite exists to catch. Drop `security` from the needs: list and
  # `needs.security.result` is no longer in the needs context, so it resolves to
  # null; `null != 'failure'` is TRUE, and with `security` gone from needs: the
  # implicit success() no longer covers it either — the deploy proceeds UNAUDITED.
  # `== 'success'` is unresolvable-false in that same scenario, so the deploy
  # skips loudly. That is the fail-safe property the two already-gated jobs rely
  # on, and it lets the arms below reuse this suite's proven needs-element and
  # if-containment greps verbatim rather than hand-rolling weaker twins.
  #
  # These jobs USED to carry no `always()`, and the implicit success() over
  # needs: was doing real work as a second lock. That stopped being viable
  # once #9524 made lint/typecheck skippable: the implicit success() then
  # cascade-skipped the whole deploy on the fast path, silently, with every
  # job green. They now carry always() and gate every dependency EXPLICITLY
  # -- including check-deployment-drift, which the implicit lock used to
  # cover -- so the fail-safe property above is unchanged and the number of
  # locks went UP, not down. A bare 'skipped' is never accepted for
  # lint/typecheck; only 'skipped' alongside check-validated proving the
  # tree was already validated.
  for cd_pj in deploy-docs deploy-design; do
    # Same last-key-wins job-count pin as the loop above: an appended duplicate
    # `deploy-docs:` at end of file is the effective job and carries none of the
    # gating pinned below, while the block cut only ever sees the FIRST one.
    cd_pj_job_count="$(grep -cE "^  [\"']?${cd_pj}[\"']?[[:space:]]*:" <<<"$cd_exec" || true)"
    if [ "$cd_pj_job_count" -ne 1 ]; then
      fail "cd.yml defines the ${cd_pj} job $cd_pj_job_count times (expected exactly 1) — missing or duplicated (YAML keeps the last duplicate JOB key, so an appended second ${cd_pj}: job deploys to production with none of the audit gating this suite pins)"
    else
      pass "cd.yml defines the ${cd_pj} job exactly once"
    fi
    cd_pj_block="$(awk -v hdr="  ${cd_pj}:" -v re="$job_key_re" '$0 == hdr {f=1} f{print} f && $0 ~ re && $0 != hdr {exit}' <<<"$cd_exec")"

    # These jobs' key ORDER differs from the deploy-staging/deploy-production
    # set pinned above (no `environment:`; needs/if precede runs-on), and the
    # comparison is ordered and byte-exact — hence a separate expected set.
    assert_job_level_keys "$cd_pj_block" "cd $cd_pj job" "    name
    needs
    if
    runs-on
    timeout-minutes
    permissions
    steps"
    if [ -z "$cd_pj_block" ]; then
      fail "cd.yml ${cd_pj} job block is empty after comment-strip — job missing, renamed, or fully commented out (production deploy gating cannot be verified)"
      continue
    fi

    cd_pj_needs_count="$(grep -cE "^    [\"']?needs[\"']?[[:space:]]*:" <<<"$cd_pj_block" || true)"
    cd_pj_needs_line="$(grep -E "^    [\"']?needs[\"']?[[:space:]]*:" <<<"$cd_pj_block" || true)"
    cd_pj_needs_scan="$(awk '{sub(/[[:space:]]*#.*/, ""); print}' <<<"$cd_pj_needs_line")"
    if [ "$cd_pj_needs_count" -ne 1 ]; then
      fail "cd.yml ${cd_pj} job has $cd_pj_needs_count job-level needs: lines (expected exactly 1) — missing or duplicated (YAML keeps the last duplicate key)"
    elif grep -qE '(\[|,)[[:space:]]*security[[:space:]]*(,|\])' <<<"$cd_pj_needs_scan"; then
      pass "cd.yml ${cd_pj} needs: lists security as a flow-list element (keeps needs.security resolvable, and makes the implicit success() cover the audit)"
    else
      fail "cd.yml ${cd_pj} needs: does not list security as a flow-list element — needs.security.result becomes unresolvable and the implicit success() stops covering the audit, so a red npm/cargo audit would not stop this production deploy"
    fi

    cd_pj_if_count="$(grep -cE "^    [\"']?if[\"']?[[:space:]]*:" <<<"$cd_pj_block" || true)"
    cd_pj_ifblk="$(awk "/^    [\"']?if[\"']?[[:space:]]*:/{f=1;print;next} f && /^    [A-Za-z_\"']/{exit} f{print}" <<<"$cd_pj_block")"
    cd_pj_scan="$(awk '{sub(/[[:space:]]*#.*/, ""); print}' <<<"$cd_pj_ifblk")"
    if [ "$cd_pj_if_count" -ne 1 ]; then
      fail "cd.yml ${cd_pj} job has $cd_pj_if_count job-level if: keys (expected exactly 1) — missing or duplicated (YAML keeps the last duplicate key, so a second if: overrides the needs.security.result clause at runtime while the original line still matches)"
    elif grep -qE "needs\.security\.result[[:space:]]*==[[:space:]]*'success'" <<<"$cd_pj_scan"; then
      pass "cd.yml ${cd_pj} if: requires needs.security.result == 'success' — the clause that keeps this production deploy blocked on a red audit even if security is dropped from needs: (exactly 1 if: key)"
    else
      fail "cd.yml ${cd_pj} if: no longer contains needs.security.result == 'success' — the deploy loses its fail-safe second lock, and a needs:-only gate can be removed in one line"
    fi

    # Same PRESENT-vs-EFFECTIVE residual as the loop above (a vacuous
    # `|| true` still passes containment), closed the same way: pin the if:
    # line verbatim. These are single-line plain scalars, so there is no
    # block-scalar continuation exposure here — the whole expression is the
    # one line, and anything appended to it changes that line.
    case "$cd_pj" in
      deploy-docs) cd_pj_expect="    if: always() && (needs.check-deployment-drift.outputs.docs-changed == 'true' || github.event_name == 'workflow_dispatch') && needs.check-deployment-drift.result == 'success' && (needs.lint.result == 'success' || (needs.lint.result == 'skipped' && needs.check-validated.outputs.validated == 'true')) && (needs.typecheck.result == 'success' || (needs.typecheck.result == 'skipped' && needs.check-validated.outputs.validated == 'true')) && needs.security.result == 'success'" ;;
      deploy-design) cd_pj_expect="    if: always() && (needs.check-deployment-drift.outputs.design-changed == 'true' || github.event_name == 'workflow_dispatch') && needs.check-deployment-drift.result == 'success' && (needs.lint.result == 'success' || (needs.lint.result == 'skipped' && needs.check-validated.outputs.validated == 'true')) && (needs.typecheck.result == 'success' || (needs.typecheck.result == 'skipped' && needs.check-validated.outputs.validated == 'true')) && needs.security.result == 'success'" ;;
      *) cd_pj_expect="" ;;
    esac
    assert_block_lines_exact "$cd_pj_ifblk" "cd.yml ${cd_pj} if: block" "$cd_pj_expect" "the containment pin above proves the security clause is PRESENT; this proves nothing has been appended beside it (a trailing \`|| true\`, or a rewrite of the sibling lint/typecheck clauses) that changes what the one-line expression evaluates to while the pinned clause stays byte-identical"
  done

  # PF-1065 / #9102. This job publishes engine binaries to production R2,
  # so build-wasm alone cannot authorize it past a red security audit.
  cd_wasm_job_count="$(grep -cE "^  [\"']?upload-wasm-cdn[\"']?[[:space:]]*:" <<<"$cd_exec" || true)"
  if [ "$cd_wasm_job_count" -ne 1 ]; then
    fail "cd.yml defines upload-wasm-cdn $cd_wasm_job_count times (expected exactly 1) — missing or duplicated"
  else
    pass "cd.yml defines upload-wasm-cdn exactly once"
  fi
  cd_wasm_block="$(awk -v hdr="  upload-wasm-cdn:" -v re="$job_key_re" '$0 == hdr {f=1} f{print} f && $0 ~ re && $0 != hdr {exit}' <<<"$cd_exec")"
  assert_job_level_keys "$cd_wasm_block" "cd upload-wasm-cdn job" "    name
    runs-on
    timeout-minutes
    needs
    if
    permissions
    steps"
  if [ -z "$cd_wasm_block" ]; then
    fail "cd.yml upload-wasm-cdn job block is empty after comment-strip — production CDN gating cannot be verified"
  fi

  cd_wasm_needs_count="$(grep -cE "^    [\"']?needs[\"']?[[:space:]]*:" <<<"$cd_wasm_block" || true)"
  cd_wasm_needs_line="$(grep -E "^    [\"']?needs[\"']?[[:space:]]*:" <<<"$cd_wasm_block" || true)"
  cd_wasm_needs_scan="$(awk '{sub(/[[:space:]]*#.*/, ""); print}' <<<"$cd_wasm_needs_line")"
  if [ "$cd_wasm_needs_count" -ne 1 ]; then
    fail "cd.yml upload-wasm-cdn has $cd_wasm_needs_count needs: lines (expected exactly 1)"
  elif grep -qE '(\[|,)[[:space:]]*security[[:space:]]*(,|\])' <<<"$cd_wasm_needs_scan"; then
    pass "cd.yml upload-wasm-cdn needs: lists security as a flow-list element"
  else
    fail "cd.yml upload-wasm-cdn needs: does not list security — production WASM can publish without the audit"
  fi

  cd_wasm_if_count="$(grep -cE "^    [\"']?if[\"']?[[:space:]]*:" <<<"$cd_wasm_block" || true)"
  cd_wasm_ifblk="$(awk "/^    [\"']?if[\"']?[[:space:]]*:/{f=1;print;next} f && /^    [A-Za-z_\"']/{exit} f{print}" <<<"$cd_wasm_block")"
  readonly cd_wasm_ifblk
  cd_wasm_if_scan="$(awk '{sub(/[[:space:]]*#.*/, ""); print}' <<<"$cd_wasm_ifblk")"
  if [ "$cd_wasm_if_count" -ne 1 ]; then
    fail "cd.yml upload-wasm-cdn has $cd_wasm_if_count if: keys (expected exactly 1)"
  elif grep -qE "needs\.security\.result[[:space:]]*==[[:space:]]*'success'" <<<"$cd_wasm_if_scan"; then
    pass "cd.yml upload-wasm-cdn if: requires needs.security.result == 'success'"
  else
    fail "cd.yml upload-wasm-cdn if: lacks the fail-closed security success clause"
  fi
  # Multi-line since #9581. always() is required: without it the implicit
  # success() over `needs` made a SKIPPED build-wasm cascade-skip this job, so
  # eleven deploys in twelve stamped a CDN version that was never uploaded. The
  # security clause is unchanged and is separately pinned by containment above.
  cd_wasm_if_expect="    if: >-
      always() &&
      vars.R2_CDN_ENABLED == 'true' &&
      needs.security.result == 'success' &&
      (needs.build-wasm.result == 'success' || needs.build-wasm.result == 'skipped')"
  readonly cd_wasm_if_expect
  assert_block_lines_exact "$cd_wasm_ifblk" "cd.yml upload-wasm-cdn if: block" "$cd_wasm_if_expect" "the containment pin proves presence; this exact line rejects appended || true and != failure rewrites"

  # Invocations asserted against the comment-stripped SECURITY JOB block,
  # key-anchored to the whole run: line — a commented-out run: still satisfies
  # a raw-text grep, a relocated one satisfies a file-scoped grep, and a
  # trailing-comment neuter (`run: true # bash ...`) satisfies any unanchored
  # substring match (see the quality-gates block).
  if grep -qE '^[[:space:]]*run: bash scripts/check-npm-audit\.sh web[[:space:]]*$' <<<"$cd_sec" \
     && grep -qE '^[[:space:]]*run: bash scripts/check-npm-audit\.sh mcp-server[[:space:]]*$' <<<"$cd_sec"; then
    pass "cd.yml security job runs the allowlist gate for both workspaces (whole run: lines, in-job)"
  else
    fail "cd.yml security job does not run scripts/check-npm-audit.sh for both workspaces as whole run: lines of its own block"
  fi
  # Root-workspace invocation, mirroring the quality-gates assertion above —
  # cd.yml is editable independently, so it needs its own pin (PF-1010 / #9029).
  if grep -qE '^[[:space:]]*run: bash scripts/check-npm-audit\.sh \.[[:space:]]*$' <<<"$cd_sec"; then
    pass "cd.yml security job runs the allowlist gate for the root workspace (.) (whole run: line, in-job)"
  else
    fail "cd.yml security job does not run scripts/check-npm-audit.sh . (root workspace) in any executable line of its own block"
  fi

  if grep -qF 'npm audit --audit-level=high' <<<"$cd_exec"; then
    fail "cd.yml still has a raw 'npm audit --audit-level=high' in an executable line — it will wedge the deploy pipeline"
  else
    pass "cd.yml has no raw 'npm audit --audit-level=high' in an executable line"
  fi

  # SECURITY: same seam guard as quality-gates — `env: NPM_AUDIT_CMD: <clean json>`
  # on the CD step would no-op the audit into a blind pass. cd.yml is editable
  # independently of quality-gates, so it needs its own assertion (the deploy
  # pipeline's audit is the last gate before artifacts ship).
  if grep -q 'NPM_AUDIT_CMD' <<<"$cd_exec"; then
    fail "cd.yml wires the NPM_AUDIT_CMD test seam in an executable line — CD audit can be no-op'd into a false pass"
  else
    pass "cd.yml does not wire the NPM_AUDIT_CMD test seam"
  fi

  # SECURITY: step-scoped tamper checks, mirroring the quality-gates block —
  # whole-step-block scan for `if:` and `continue-on-error:`, closing the
  # env:-block window evasion and the never-checked step-level `if:` for the
  # deploy pipeline's audits too.
  assert_audit_steps_untampered "cd.yml" "$cd_sec"
else
  fail "cd.yml not found at $CD_YML"
fi

echo ""
echo "=== ci.yml self-defense wiring ==="
# The gate's own decision logic must be unit-tested by a REQUIRED check. The CI
# Self-Defense Tests job (id lockfile-sync-tests) rides ci-success; pin that it
# lints this script + suite (shellcheck) and runs the suite, so a PR that neuters
# the gate fails a required check.
if [ -f "$CI_YML" ]; then
  ci="$(cat "$CI_YML")"
  # Same comment-strip discipline as the qg/cd blocks above: cut the job block
  # from EXECUTABLE lines only, else `# `-prefixing the shellcheck line or the
  # suite invocation inside lockfile-sync-tests satisfies both raw-text greps
  # while the self-defense job silently stops covering this gate. The awk job
  # anchors match `^  <job>:` lines, which no comment line can, so stripping
  # cannot change which block is cut. Fail closed on an empty strip or an
  # empty block: neither assertion below may pass vacuously.
  ci_exec="$(grep -v '^[[:space:]]*#' <<<"$ci" || true)"
  readonly ci_exec
  if [ -z "$ci_exec" ]; then
    fail "comment-strip of ci.yml produced no output — self-defense assertions cannot be verified"
  fi
  assert_top_level_keys "$ci_exec" "ci.yml" "name
on
concurrency
permissions
jobs"

  # ROUND 34 — ci.yml has NO top-level env: today, and the key pin above would
  # already flag an added one as a new ordered element. It is pinned anyway,
  # because that is the whole argument the round rejects: scoping a file out on
  # a fails-closed theory nobody measured is how round 21's `uses:` exemption
  # shipped. Here it also buys the `permissions:` body, which the key pin does
  # not cover in any file, and it forecloses a seam smuggled into `concurrency:`.
  IFS= read -r -d '' expected_preamble_ci <<'STEPS_EOF' || true
name: CI
on:
  pull_request:
    branches: [main]
  push:
    branches: [main]
  workflow_dispatch:
concurrency:
  group: ci-${{ github.event_name }}-${{ github.ref }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}
permissions:
  contents: read
STEPS_EOF
  readonly expected_preamble_ci
  assert_preamble_lines "$ci_exec" "ci.yml" "${expected_preamble_ci%$'\n'}"

  assert_job_key_lines "$ci_exec" "ci.yml" "  ci-gate:
  quality-gates:
  player-tests:
  observatory-tests:
  command-parity:
  build-nextjs:
  docs-internal-gate:
  design-internal-gate:
  hook-tests:
  hook-tests-windows:
  skills-lint:
  lockfile-sync:
  openapi-route-sync:
  board-verdict-tests:
  portable-paths:
  agentic-sync:
  taskboard-onboarding-guard:
  codex-config-guard:
  actionlint:
  ghaw-lock-sync:
  actions-pin-check:
  lockfile-sync-tests:
  preview-deploy:
  test-e2e-ui:
  test-e2e-api:
  test-e2e-auth:
  test-e2e-journey:
  test-e2e-engine-smoke:
  test-e2e-engine-journeys:
  test-e2e-crossbrowser:
  merge-e2e-reports:
  docs-e2e:
  ci-success:"

  # Same top-level jobs: key count pin as quality-gates (rationale there).
  ci_jobs_count="$(grep -cE "^[\"']?jobs[\"']?[[:space:]]*:" <<<"$ci_exec" || true)"
  if [ "$ci_jobs_count" -ne 1 ]; then
    fail "ci.yml has $ci_jobs_count top-level jobs: keys (expected exactly 1) — missing or duplicated (YAML keeps the last duplicate key, so an appended second jobs: mapping replaces every job in the workflow while all job-key pins below read the dead first mapping)"
  else
    pass "ci.yml has exactly 1 top-level jobs: key"
  fi

  # ---- ci-gate: the caller's TRIGGER INPUT (round 26) ----
  #
  # The pins below cover the caller job — that it exists, invokes the right
  # workflow, and is gated on `needs-any-code`. None of them pins what that
  # trigger EVALUATES TO. `needs-any-code` is computed by a shell block inside
  # ci-gate's `Detect changed paths` step, and ci-gate was not one of the four
  # jobs whose steps: lists round 24 pinned. Measured: flipping the single token
  # in `any_code=true` to `any_code=false` leaves the suite at 181 PASS / 0 FAIL
  # — identical to control — makes the caller's if: unsatisfiable on EVERY PR,
  # and skips all three npm audits plus the cargo audit while
  # check-ci-success.sh still exits 0 printing "All required gates passed (or
  # were correctly skipped via path filter)". check_triggered() fails closed on
  # a REMOVED or RENAMED output but has no arm for a FALSIFIED one: a false
  # trigger is indistinguishable from a legitimate path-filter skip, which that
  # verifier's own suite deliberately asserts as passing. Stealthier spellings
  # measure the same — deleting the `|| [ "$ci" = "true" ]` arm disarms the
  # audits only on workflow/scripts-only PRs, i.e. exactly the PRs that would
  # carry such an edit — and because `pull_request` runs the PR's OWN workflow
  # file, the mutation takes effect in the very run that should catch it.
  #
  # Pinned by the same exact-line-set idiom already applied at five levels, for
  # the reason it was applied to the four gate-bearing jobs in round 24:
  # `any_code=false` is one line, and an exact line set catches a line whatever
  # it spells — a rewritten assignment, a deleted `||` arm, a rewritten
  # `echo "any-code=..."`, or a SECOND `any_code=false` appended between the
  # condition and the echo, the last of which a containment pin on the condition
  # block alone would miss entirely. The `outputs:` mapping is pinned
  # separately: its entries sit at SIX spaces, so assert_job_level_keys (which
  # enumerates FOUR-space keys) never sees them, and `needs-any-code: 'false'`
  # would otherwise be a green one-line unwire of the same audits.
  #
  # Churn, weighed and accepted: this suite already pins ci.yml's exact job-key
  # list, so adding a CI gate already reddens it — a new job, a new matcher and
  # a new echo are one change, not three. The marginal cost of pinning the
  # detect step is ~zero, and the step is read from the same comment-stripped
  # copy every sibling pin reads, so its ~90 source lines reduce to 52
  # executable ones.
  ci_gate_count="$(grep -cE "^  [\"']?ci-gate[\"']?[[:space:]]*:" <<<"$ci_exec" || true)"
  if [ "$ci_gate_count" -ne 1 ]; then
    fail "ci.yml defines the ci-gate job $ci_gate_count times (expected exactly 1) — missing or duplicated (YAML keeps the last duplicate JOB key, so an appended second ci-gate: job replaces the path detector every downstream if: reads while the block cut below only ever sees the first)"
  else
    pass "ci.yml defines the ci-gate job exactly once"
  fi

  ci_gate_block="$(awk -v re="$job_key_re" '/^  ci-gate:/{f=1} f{print} f && $0 ~ re && !/^  ci-gate:/{exit}' <<<"$ci_exec")"
  readonly ci_gate_block

  # No job-level if: and no continue-on-error: in the expected set — either one
  # skips or neuters the detector, and a skipped ci-gate leaves every downstream
  # output empty, which reads downstream exactly like "no relevant changes".
  assert_job_level_keys "$ci_gate_block" "ci ci-gate job" "    name
    runs-on
    timeout-minutes
    permissions
    outputs
    steps"
  if [ -z "$ci_gate_block" ]; then
    fail "ci.yml ci-gate job block is empty after comment-strip — the job computing every downstream trigger is missing or fully commented out"
  fi

  ci_gate_outputs_count="$(grep -cE "^    [\"']?outputs[\"']?[[:space:]]*:" <<<"$ci_gate_block" || true)"
  if [ "$ci_gate_outputs_count" -ne 1 ]; then
    fail "ci.yml ci-gate has $ci_gate_outputs_count job-level outputs: keys (expected exactly 1) — missing or duplicated (YAML keeps the last duplicate key, so an appended second outputs: mapping replaces every trigger the workflow publishes while the verbatim pin below reads the dead first one)"
  else
    pass "ci.yml ci-gate has exactly 1 job-level outputs: key"
  fi

  ci_gate_outputs_blk="$(awk "/^    [\"']?outputs[\"']?[[:space:]]*:/{f=1;print;next} f && /^    [A-Za-z_\"']/{exit} f{print}" <<<"$ci_gate_block")"
  readonly ci_gate_outputs_blk
  IFS= read -r -d '' expected_ci_gate_outputs <<'OUTPUTS_EOF' || true
    outputs:
      needs-web: ${{ steps.changes.outputs.web }}
      needs-web-tests: ${{ steps.changes.outputs.web-tests }}
      needs-web-build-inputs: ${{ steps.changes.outputs.web-build-inputs }}
      needs-engine: ${{ steps.changes.outputs.engine }}
      needs-engine-build: ${{ steps.changes.outputs.engine-build }}
      needs-mcp: ${{ steps.changes.outputs.mcp }}
      needs-ci: ${{ steps.changes.outputs.ci }}
      needs-docs: ${{ steps.changes.outputs.docs }}
      needs-design: ${{ steps.changes.outputs.design }}
      needs-hooks: ${{ steps.changes.outputs.hooks }}
      needs-deps: ${{ steps.changes.outputs.deps }}
      needs-agentic: ${{ steps.changes.outputs.agentic }}
      needs-onboarding: ${{ steps.changes.outputs.onboarding }}
      needs-codex: ${{ steps.changes.outputs.codex }}
      needs-ghaw: ${{ steps.changes.outputs.ghaw }}
      needs-api: ${{ steps.changes.outputs.api }}
      needs-skills: ${{ steps.changes.outputs.skills }}
      needs-observatory: ${{ steps.changes.outputs.observatory }}
      needs-player: ${{ steps.changes.outputs.player }}
      needs-any-code: ${{ steps.changes.outputs.any-code }}
OUTPUTS_EOF
  readonly expected_ci_gate_outputs
  assert_block_lines_exact "$ci_gate_outputs_blk" "ci.yml ci-gate outputs:" "${expected_ci_gate_outputs%$'\n'}" "these entries sit at SIX spaces, below the four-space key enumeration above, so hardcoding needs-any-code to a literal (or repointing it at another step output) degates the sole PR-path caller of all three npm audits while every other pin in this suite stays green"

  ci_gate_steps_count="$(grep -cE "^    [\"']?steps[\"']?[[:space:]]*:" <<<"$ci_gate_block" || true)"
  if [ "$ci_gate_steps_count" -ne 1 ]; then
    fail "ci.yml ci-gate has $ci_gate_steps_count job-level steps: keys (expected exactly 1) — missing or duplicated (YAML keeps the last duplicate key, so an appended second steps: list replaces the whole detector with an echo while the job still reports SUCCESS, not skipped, and publishes empty outputs that read downstream as 'no relevant changes')"
  else
    pass "ci.yml ci-gate has exactly 1 job-level steps: key"
  fi

  # Every pin above covers the INSIDE of the gating job; this one pins that the
  # workflow CONTAINING it is still invoked. quality-gates.yml is
  # `workflow_call`-only and is called from exactly one place — ci.yml's
  # `quality-gates:` job. cd.yml does not run on `pull_request` at all and its
  # security job is gated to main-push/workflow_dispatch, so on the PR path
  # that caller is the SOLE execution site for all three npm audits (including
  # the root invocation this suite pins) plus the cargo audit. Two one-line
  # unwires left every other pin in this suite green:
  #   (a) `if: false` on the caller — the job still EXISTS, so ci-success's
  #       `needs:` list still resolves (there is no dangling-needs backstop)
  #       and the job is merely SKIPPED. That skip USED to be certified green
  #       (check-ci-success.sh fails only on failure/cancelled); it is now also
  #       caught externally by the `check_triggered "quality-gates"
  #       "needs-any-code"` map entry added in the same round as this comment.
  #       Both layers are kept deliberately: the map entry lives in a different
  #       file, and this pin is what still catches the `if: false` mutation if
  #       that entry is ever dropped. Note the narrower claim — dropping the map
  #       entry ALONE leaves this suite green (nothing has been unwired yet, the
  #       caller still runs); what this pin guarantees is that the mutation the
  #       entry was added for cannot then land unseen.
  #   (b) `uses:` repointed away from quality-gates.yml — the file stays on
  #       disk with every pin intact and audits nothing.
  # Deleting the caller job outright is caught by the JOB-key count pin below.
  # It is NOT caught by "ci-success still lists it in `needs:`, so deletion is a
  # workflow validation error" — that reasoning was WRONG, and it is exactly the
  # sentence a future reviewer would have relied on to skip a pin. The
  # membership is itself one deletable list item: dropping `- quality-gates`
  # from ci-success's `needs:` leaves the workflow valid, leaves no dangling
  # reference, leaves the caller running, and stops the required aggregate from
  # ever observing the audit. That membership is now pinned explicitly below.
  # Same count-plus-containment shape as the cd.yml deploy clause: JOB key
  # count-pinned, `uses:` target pinned, and exactly ONE if: whose trailing-
  # comment-stripped body still references the ci-gate output that legitimately
  # gates it. Containment, not equality — same raises-cost-not-airtight register.
  qg_caller_count="$(grep -cE "^  [\"']?quality-gates[\"']?[[:space:]]*:" <<<"$ci_exec" || true)"
  if [ "$qg_caller_count" -ne 1 ]; then
    fail "ci.yml defines the quality-gates caller job $qg_caller_count times (expected exactly 1) — missing or duplicated (YAML keeps the last duplicate JOB key, so an appended second quality-gates: job replaces the sole PR-path execution site of all three npm audits while the block cut below only ever sees the first)"
  else
    pass "ci.yml defines the quality-gates caller job exactly once"
  fi

  qg_caller_block="$(awk -v re="$job_key_re" '/^  quality-gates:/{f=1} f{print} f && $0 ~ re && !/^  quality-gates:/{exit}' <<<"$ci_exec")"

  assert_job_level_keys "$qg_caller_block" "ci quality-gates caller job" "    name
    needs
    if
    uses
    with
    secrets"
  if [ -z "$qg_caller_block" ]; then
    fail "ci.yml quality-gates caller job block is empty after comment-strip — the sole PR-path invocation of quality-gates.yml is missing or fully commented out"
  fi

  # ROUND 29. `assert_job_level_keys` above proves the KEY `needs` EXISTS on this
  # job and says nothing about what it EQUALS -- the same key-vs-value asymmetry
  # this suite has now closed at column-0, 2-space, 4-space, step-key and
  # step-line level. This job is the sole PR-path execution site of all three npm audits. `needs: [ci-gate]` -> `needs: []` leaves
  # the `if:` below referencing an undeclared job, so the sole PR-path execution site of all three npm audits never runs. Measured
  # GREEN at 188 PASS / 0 FAIL; `[decoy]` and a deeper-indented continuation
  # measured green the same way. A duplicate `needs:` key was already caught (it
  # lands as an extra element in the 4-space key set), which is exactly why the
  # count arm comes FIRST here: with one key, the cut block below IS the
  # effective value.
  #
  # Whether GitHub then treats the dangling reference as permissive-false or as a
  # load error is not something this suite measures, and both readings are
  # fail-safe for the attack -- but that is an assumption about GitHub's workflow
  # loader, and the pin costs two assertions, so the suite does not lean on it.
  qg_caller_needs_count="$(grep -cE "^    [\"']?needs[\"']?[[:space:]]*:" <<<"$qg_caller_block" || true)"
  if [ "${qg_caller_needs_count}" -ne 1 ]; then
    fail "ci.yml quality-gates caller has ${qg_caller_needs_count} job-level needs: keys (expected exactly 1) — missing or duplicated (YAML keeps the last duplicate key, so an appended needs: wins while the cut below still reads the first)"
  else
    pass "ci.yml quality-gates caller has exactly 1 job-level needs: key"
  fi
  qg_caller_needs_blk="$(awk "/^    [\"']?needs[\"']?[[:space:]]*:/{f=1;print;next} f && /^    [A-Za-z_\"']/{exit} f{print}" <<<"$qg_caller_block")"
  assert_block_lines_exact "${qg_caller_needs_blk}" "ci.yml quality-gates caller's needs:" "    needs: [ci-gate]" \
    "emptying or repointing it leaves the job's if: referencing an undeclared job, and a deeper-indented continuation extends the list while the needs: line itself stays byte-identical"

  # Two materialized steps per pin (never a here-string-fed pipeline into
  # grep -q: SIGPIPE under pipefail would read as a false PASS).
  qg_caller_uses_count="$(grep -cE "^    [\"']?uses[\"']?[[:space:]]*:" <<<"$qg_caller_block" || true)"
  qg_caller_uses_line="$(grep -E "^    [\"']?uses[\"']?[[:space:]]*:" <<<"$qg_caller_block" || true)"
  qg_caller_uses_scan="$(awk '{sub(/[[:space:]]*#.*/, ""); print}' <<<"$qg_caller_uses_line")"
  if [ "$qg_caller_uses_count" -ne 1 ]; then
    fail "ci.yml quality-gates caller has $qg_caller_uses_count uses: keys (expected exactly 1) — missing or duplicated (YAML keeps the last duplicate key, so a second uses: repoints the call while a containment-only grep still sees the original)"
  elif grep -qE "^    [\"']?uses[\"']?[[:space:]]*:[[:space:]]*[\"']?\./\.github/workflows/quality-gates\.yml[\"']?[[:space:]]*$" <<<"$qg_caller_uses_scan"; then
    pass "ci.yml quality-gates caller still invokes ./.github/workflows/quality-gates.yml"
  else
    fail "ci.yml quality-gates caller does not invoke ./.github/workflows/quality-gates.yml — repointing uses: leaves quality-gates.yml on disk with every pin intact while no npm audit runs on the PR path"
  fi

  # Round 23: the containment arm above greps the uses: LINE, so a
  # deeper-indented continuation beneath it is not read at all. Measured: an
  # inserted `      decoy.yml` resolves uses: to
  # './.github/workflows/quality-gates.yml decoy.yml' at 170 PASS / 0 FAIL
  # green. Round 22 declined to pin this on the argument that a folded path
  # stops resolving and therefore fails CLOSED. That may well be true, but it
  # is an assumption about GitHub's workflow loader that nothing here measures
  # -- and the pin costs one assertion, so the suite does not lean on it. A
  # count arm suffices for a single-line scalar: with the value already pinned
  # by containment, one line means the pinned line IS the whole value.
  qg_caller_uses_blk="$(awk "/^    [\"']?uses[\"']?[[:space:]]*:/{f=1;print;next} f && /^    [A-Za-z_\"']/{exit} f{print}" <<<"$qg_caller_block")"
  if [ "$(grep -c '' <<<"$qg_caller_uses_blk")" -ne 1 ]; then
    fail "ci.yml quality-gates caller's uses: spans $(grep -c '' <<<"$qg_caller_uses_blk") lines (expected exactly 1) — a deeper-indented continuation folds into the workflow path while the uses: line itself stays byte-identical, so the containment above cannot see it"
  else
    pass "ci.yml quality-gates caller's uses: is a single line (no continuation can extend the workflow path past the containment pin on it)"
  fi

  qg_caller_if_count="$(grep -cE "^    [\"']?if[\"']?[[:space:]]*:" <<<"$qg_caller_block" || true)"
  qg_caller_if_line="$(grep -E "^    [\"']?if[\"']?[[:space:]]*:" <<<"$qg_caller_block" || true)"
  qg_caller_if_scan="$(awk '{sub(/[[:space:]]*#.*/, ""); print}' <<<"$qg_caller_if_line")"
  if [ "$qg_caller_if_count" -ne 1 ]; then
    fail "ci.yml quality-gates caller has $qg_caller_if_count job-level if: lines (expected exactly 1) — missing or duplicated condition (YAML keeps the last duplicate key, so an appended 'if: false' wins while a containment-only grep still sees the original)"
  elif grep -q 'needs-any-code' <<<"$qg_caller_if_scan"; then
    pass "ci.yml quality-gates caller if: still gates on the ci-gate needs-any-code output"
  else
    fail "ci.yml quality-gates caller if: no longer gates on needs-any-code — the trigger named here is the one check-ci-success.sh maps quality-gates to, so degating it both stops every npm audit on the PR path and desynchronizes the anti-tamper arm that catches the resulting skip"
  fi

  # ci-success's `needs:` MEMBERSHIP. Everything above pins that the caller job
  # exists, invokes the right workflow, and is gated on the right trigger — none
  # of it pins that the required aggregate still WAITS for it. Deleting the one
  # line `- quality-gates` from ci-success's `needs:` is valid YAML with no
  # dangling reference: the caller keeps running, and the required "CI Success"
  # check stops aggregating it, so a red audit (including the root-workspace
  # invocation this suite exists for) no longer blocks the merge. Same property
  # the cd.yml deploy pins enforce for `security` one workflow over; this is the
  # ci.yml side of it, and the PR path is the only path where the root audit runs
  # at all (cd.yml does not run on `pull_request`).
  # Externally, check-ci-success.sh's `check_triggered "quality-gates"
  # "needs-any-code"` entry also catches the drop (an absent job resolves to
  # result="absent", which the map flags as tamper). This pin is what keeps that
  # entry honest from inside the suite.
  cs_job_count="$(grep -cE "^  [\"']?ci-success[\"']?[[:space:]]*:" <<<"$ci_exec" || true)"
  if [ "$cs_job_count" -ne 1 ]; then
    fail "ci.yml defines the ci-success job $cs_job_count times (expected exactly 1) — missing or duplicated (YAML keeps the last duplicate JOB key, so an appended second ci-success: job replaces the required aggregate wholesale while the block cut below only ever sees the first)"
  else
    pass "ci.yml defines the ci-success job exactly once"
  fi

  ci_success_block="$(awk -v re="$job_key_re" '/^  ci-success:/{f=1} f{print} f && $0 ~ re && !/^  ci-success:/{exit}' <<<"$ci_exec")"
  readonly ci_success_block

  assert_job_level_keys "$ci_success_block" "ci ci-success job" "    name
    if
    needs
    runs-on
    timeout-minutes
    permissions
    steps"
  if [ -z "$ci_success_block" ]; then
    fail "ci.yml ci-success job block is empty after comment-strip — the required aggregate is missing or fully commented out"
  fi

  # ci-success's own job-level `if:` VALUE is load-bearing, and it is the one
  # gap the 4-space key-set pin structurally cannot cover: assert_job_level_keys
  # lists `if` and strips its VALUE by design (so a cosmetic job edit stays
  # green), which leaves `if: ${{ always() }}` -> `if: false` a one-line edit
  # that measured GREEN at 157 PASS / 0 FAIL with PyYAML confirming if=False.
  # The job then SKIPS, and this suite's own threat model — stated above, and
  # the reason check-ci-success.sh has skip-based anti-tamper arms at all — is
  # that a skipped required check reads as SATISFIED under branch protection.
  # So one line takes the sole required check on main green with no audit
  # enforced and the verifier never run.
  #
  # The reasoning that deliberately leaves the OTHER job-level if: values
  # unpinned does not transfer here. lockfile-sync-tests and the quality-gates
  # caller are each backstopped at RUNTIME by check-ci-success.sh's
  # check_triggered map, so an if: false on either is caught when the verifier
  # runs. ci-success cannot be backstopped that way and cannot ever have a
  # check_triggered entry — it IS the job that runs the verifier. A pin here is
  # the only guard, which is exactly why its absence was the highest-severity
  # gap left in the file.
  #
  # Count-pinned before containment for the same last-key-wins reason as every
  # other if: in this suite, and with the same honest scope limit as the deploy
  # clause pin: this proves always() is PRESENT, not that the condition is
  # EFFECTIVE — a vacuous `always() && false` still passes, since resisting that
  # would mean parsing GitHub Actions expressions.
  cs_if_count="$(grep -cE "^    [\"']?if[\"']?[[:space:]]*:" <<<"$ci_success_block" || true)"
  cs_if_blk="$(awk "/^    [\"']?if[\"']?[[:space:]]*:/{f=1;print;next} f && /^    [A-Za-z_\"']/{exit} f{print}" <<<"$ci_success_block")"
  cs_if_scan="$(awk '{sub(/[[:space:]]*#.*/, ""); print}' <<<"$cs_if_blk")"
  if [ "$cs_if_count" -ne 1 ]; then
    fail "ci.yml ci-success has $cs_if_count job-level if: keys (expected exactly 1) — missing or duplicated (YAML keeps the last duplicate key, so an appended second if: overrides the always() guard at runtime while the original line still satisfies the containment below)"
  elif [ "$(grep -c '' <<<"$cs_if_blk")" -ne 1 ]; then
    # The same continuation class assert_step_level_keys closes one level down:
    # a plain scalar continues onto any deeper-indented line and folds, so a
    # 6-space `&& false` under this key would extend the guard while leaving the
    # `if:` line — and therefore the containment below — byte-identical.
    fail "ci.yml ci-success's if: spans $(grep -c '' <<<"$cs_if_blk") lines (expected exactly 1) — a deeper-indented continuation folds into the guard expression while the if: line itself stays byte-identical, so the always() containment below cannot see it"
  elif grep -qE "always[[:space:]]*\(" <<<"$cs_if_scan"; then
    pass "ci.yml ci-success's if: still contains always() — the verifier cannot be made to skip its way to a green required check (exactly 1 if: key)"
  else
    fail "ci.yml ci-success's if: no longer contains always() — a falsy or narrowed condition SKIPS the sole required check on main, and a skipped required check reads as satisfied under branch protection, so no audit is enforced and the verifier never runs"
  fi

  # Count-pin `needs:` first: a duplicate needs: key replaces the ENTIRE list
  # under last-key-wins, so a containment grep against the dead first block
  # would still find quality-gates while the effective aggregate waits for
  # nothing. Same ordering rationale as every count-first fold in this suite.
  cs_needs_count="$(grep -cE "^    [\"']?needs[\"']?[[:space:]]*:" <<<"$ci_success_block" || true)"
  cs_needs_block="$(awk "/^    [\"']?needs[\"']?[[:space:]]*:/{f=1;print;next} f && /^    [A-Za-z_\"']/{exit} f{print}" <<<"$ci_success_block")"
  cs_needs_scan="$(awk '{sub(/[[:space:]]*#.*/, ""); print}' <<<"$cs_needs_block")"
  if [ "$cs_needs_count" -ne 1 ]; then
    fail "ci.yml ci-success has $cs_needs_count needs: keys (expected exactly 1) — missing or duplicated (YAML keeps the last duplicate key, so an appended second needs: replaces the whole aggregate list while a containment-only grep still sees the original)"
  elif grep -qE "^      -[[:space:]]+[\"']?quality-gates[\"']?[[:space:]]*$" <<<"$cs_needs_scan"; then
    pass "ci.yml ci-success still lists quality-gates in its needs: aggregate"
  else
    fail "ci.yml ci-success no longer lists quality-gates in its needs: — the required CI Success check stops waiting on and aggregating the workflow that runs all three npm audits, so a red audit leaves the required check green (one-line list-item deletion, valid YAML, no dangling reference)"
  fi

  # Count-pin ci-success's own job-level `steps:` — the backstop was the one job
  # left unpinned, while the three jobs it backstops (quality-gates.security,
  # cd.security, lockfile-sync-tests) each carry this pin. ci-success runs
  # check-ci-success.sh, the verifier whose anti-tamper arms give every OTHER pin
  # here its runtime enforcement. An appended second `steps:` replaces that step
  # list under last-key-wins; because the job carries `if: ${{ always() }}` it
  # still runs when quality-gates fails, now executing an echo, and reports
  # SUCCESS — the required "CI Success" check goes green over a red npm audit and
  # the verifier that would have caught it is the thing that was removed. Three
  # appended lines, valid YAML, no truncation and no exotic spelling.
  cs_steps_count="$(grep -cE "^    [\"']?steps[\"']?[[:space:]]*:" <<<"$ci_success_block" || true)"
  if [ "$cs_steps_count" -ne 1 ]; then
    fail "ci.yml ci-success has $cs_steps_count steps: keys (expected exactly 1) — missing or duplicated (YAML keeps the last duplicate key, so an appended second steps: replaces the verifier invocation wholesale while the job still reports SUCCESS, taking the required check green over a red audit)"
  else
    pass "ci.yml ci-success has exactly one steps: key"
  fi

  # STEP-scoped, four assertions, same helper and same shape as the three
  # siblings (audit steps at :901, lst suite-run at :1697, lst shellcheck at
  # :1722). The pin that stood here was job-block-scoped with only the
  # containment half, and a job-wide scan cannot tell which run: key owns the
  # needle it matched — every one of these four is a one-line edit that left
  # the old pin printing its affirmative:
  #   append `run: echo …` inside the step   -> last-key-wins, original line still greps
  #   needle into an env: block scalar        -> satisfied from a non-executable value
  #   continue-on-error: true on the step     -> verifier's exit code ignored
  #   if: false on the step                   -> verifier never runs
  # The stakes are the highest in this file: ci-success carries
  # `if: ${{ always() }}` so it runs when quality-gates FAILS, "CI Success" is
  # the sole required check on main, and under any of the four the job exits 0
  # and reports SUCCESS — no skip for the skip-based anti-tamper to notice, and
  # a red npm audit (the whole point of this gate) leaves the required check
  # green. Because ci.yml is pull_request-triggered GitHub runs the PR's own
  # workflow file, so the mutation takes effect in the very run that should
  # catch it — the same argument the lst suite-run pin makes for itself.
  # Order matters: count FIRST, containment only after, because with exactly
  # one run: key the scanned line IS the effective one. That ordering is also
  # what makes the scalar cut below belt-and-braces rather than load-bearing
  # today — any line that could satisfy the whole-line-anchored needle also
  # matches the run:-key count regex, so an env: smuggle bumps the count to 2
  # and fails there first. It is kept for parity with the shellcheck sibling
  # and so a later conversion of this run: to a `run: |` block scalar cannot
  # silently reopen the smuggle path.
  cs_verify_blk="$(step_block "$ci_success_block" 'Verify all required gates passed')"
  if [ -z "$cs_verify_blk" ]; then
    fail "ci.yml ci-success has no step named 'Verify all required gates passed' — the verifier invocation cannot be located, so every pin below it would pass vacuously (fail closed)"
  else
    # shellcheck disable=SC2016  # the expected set is a YAML literal: `${{ }}` is
    # GitHub Actions expression syntax and MUST NOT be expanded by the shell.
    assert_step_level_keys "$cs_verify_blk" "ci ci-success verify step" '      - name
        env
          NEEDS_JSON: ${{ toJSON(needs) }}
        run'
    if grep -qE "^[[:space:]]*[\"']?if[\"']?[[:space:]]*:" <<<"$cs_verify_blk"; then
      fail "ci.yml ci-success's verify step carries a step-level if: — the verifier can be skipped while its run: line still greps as present, and the job still reports SUCCESS as the required check"
    else
      pass "ci.yml ci-success's verify step has no step-level if:"
    fi
    if grep -q 'continue-on-error' <<<"$cs_verify_blk"; then
      fail "ci.yml ci-success's verify step carries continue-on-error — a failing check-ci-success.sh would be ignored and the required check would go green over a red audit"
    else
      pass "ci.yml ci-success's verify step has no continue-on-error"
    fi
    cs_verify_run_count="$(grep -cE "^[[:space:]]*[\"']?run[\"']?[[:space:]]*:" <<<"$cs_verify_blk" || true)"
    cs_verify_scan="$(awk '{sub(/[[:space:]]*#.*/, ""); print}' <<<"$cs_verify_blk")"
    cs_verify_scalar="$(awk "/^[[:space:]]*[\"']?run[\"']?[[:space:]]*:/{f=1;print;next} f && /^        [A-Za-z_\"'-]/{exit} f{print}" <<<"$cs_verify_scan")"
    if [ "$cs_verify_run_count" -ne 1 ]; then
      fail "ci.yml ci-success's verify step has $cs_verify_run_count run: keys (expected exactly 1) — missing or duplicated (YAML keeps the last duplicate key, so an appended run: executes instead of the verifier while the original line still greps as present; a needle smuggled into an env: value lands here too)"
    elif grep -qE '^[[:space:]]*run: bash scripts/check-ci-success\.sh[[:space:]]*$' <<<"$cs_verify_scalar"; then
      pass "ci.yml ci-success invokes scripts/check-ci-success.sh as the step's single whole-line run: scalar"
    else
      fail "ci.yml ci-success's verify step no longer invokes scripts/check-ci-success.sh as its single run: line — a replaced-but-single steps: list is the next spelling after the duplicate-key one, and it removes the anti-tamper verifier every other pin in this suite relies on for runtime enforcement"
    fi
  fi

  # Same JOB-key count pin (rationale at the quality-gates security pin) —
  # an appended second lockfile-sync-tests: job replaces this suite's own
  # CI execution wholesale while the check reports SUCCESS under the
  # original display name.
  lst_job_count="$(grep -cE "^  [\"']?lockfile-sync-tests[\"']?[[:space:]]*:" <<<"$ci_exec" || true)"
  if [ "$lst_job_count" -ne 1 ]; then
    fail "ci.yml defines the lockfile-sync-tests job $lst_job_count times (expected exactly 1) — missing or duplicated (YAML keeps the last duplicate JOB key, so an appended second lockfile-sync-tests: job replaces this suite's own CI execution while the block cut below only ever sees the first)"
  else
    pass "ci.yml defines the lockfile-sync-tests job exactly once"
  fi

  lst_block="$(awk -v re="$job_key_re" '/^  lockfile-sync-tests:/{f=1} f{print} f && $0 ~ re && !/^  lockfile-sync-tests:/{exit}' <<<"$ci_exec")"
  readonly lst_block

  assert_job_level_keys "$lst_block" "ci lockfile-sync-tests job" "    name
    needs
    if
    runs-on
    timeout-minutes
    permissions
    steps"
  if [ -z "$lst_block" ]; then
    fail "lockfile-sync-tests job block is empty after comment-strip — self-defense job missing or fully commented out"
  fi

  # ROUND 29. `assert_job_level_keys` above proves the KEY `needs` EXISTS on this
  # job and says nothing about what it EQUALS -- the same key-vs-value asymmetry
  # this suite has now closed at column-0, 2-space, 4-space, step-key and
  # step-line level. This job is what RUNS this suite in CI. `needs: [ci-gate]` -> `needs: []` leaves
  # the `if:` below referencing an undeclared job, so the self-defense suite that every other pin here relies on never runs — the
  # same class as the ci-success verifier pin, where a neuter makes every other
  # green prove nothing. Measured
  # GREEN at 188 PASS / 0 FAIL; `[decoy]` and a deeper-indented continuation
  # measured green the same way. A duplicate `needs:` key was already caught (it
  # lands as an extra element in the 4-space key set), which is exactly why the
  # count arm comes FIRST here: with one key, the cut block below IS the
  # effective value.
  #
  # Whether GitHub then treats the dangling reference as permissive-false or as a
  # load error is not something this suite measures, and both readings are
  # fail-safe for the attack -- but that is an assumption about GitHub's workflow
  # loader, and the pin costs two assertions, so the suite does not lean on it.
  lst_needs_count="$(grep -cE "^    [\"']?needs[\"']?[[:space:]]*:" <<<"$lst_block" || true)"
  if [ "${lst_needs_count}" -ne 1 ]; then
    fail "ci.yml lockfile-sync-tests job has ${lst_needs_count} job-level needs: keys (expected exactly 1) — missing or duplicated (YAML keeps the last duplicate key, so an appended needs: wins while the cut below still reads the first)"
  else
    pass "ci.yml lockfile-sync-tests job has exactly 1 job-level needs: key"
  fi
  lst_needs_blk="$(awk "/^    [\"']?needs[\"']?[[:space:]]*:/{f=1;print;next} f && /^    [A-Za-z_\"']/{exit} f{print}" <<<"$lst_block")"
  assert_block_lines_exact "${lst_needs_blk}" "ci.yml lockfile-sync-tests job's needs:" "    needs: [ci-gate]" \
    "emptying or repointing it leaves the job's if: referencing an undeclared job, and a deeper-indented continuation extends the list while the needs: line itself stays byte-identical"

  # The auditing job's own JOB-level surface: the step-scoped pins below
  # cannot see 4-space job keys, and both of these one-line neuters leave
  # the job reporting SUCCESS — not skipped — so the CI Success skip-based
  # anti-tamper never fires either. A job-level continue-on-error lets a
  # red suite pass the job; an appended second job-level steps: replaces
  # the ENTIRE step list under YAML last-key-wins while every step-scoped
  # pin still matches the dead original text. The job's legitimate
  # job-level if: (the ci-gate trigger) is deliberately NOT count-pinned:
  # an appended if: false SKIPS the job, which check-ci-success.sh's
  # check_triggered anti-tamper genuinely catches, and an appended
  # if: true only widens when the job runs — the harmful direction of a
  # duplicated if: is covered externally, unlike these two.
  lst_steps_count="$(grep -cE "^    [\"']?steps[\"']?[[:space:]]*:" <<<"$lst_block" || true)"
  if [ "$lst_steps_count" -ne 1 ]; then
    fail "self-defense lockfile-sync-tests job has $lst_steps_count job-level steps: keys (expected exactly 1) — missing or duplicated (YAML keeps the last duplicate key, so a second steps: silently replaces this suite's own CI execution while the job still reports success)"
  else
    pass "self-defense lockfile-sync-tests job has exactly 1 job-level steps: key"
  fi
  if grep -qE "^    [\"']?continue-on-error[\"']?[[:space:]]*:" <<<"$lst_block"; then
    fail "self-defense lockfile-sync-tests job carries a job-level continue-on-error — a failing suite would report success"
  else
    pass "self-defense lockfile-sync-tests job has no job-level continue-on-error"
  fi

  # Both pins are STEP-scoped via step_block (same helper as the audit
  # steps): a job-block-wide grep cannot tell which run: key owns the needle
  # it matches — an appended `run: true` after either step wins under YAML
  # last-key-wins while the job-wide grep still matches the dead line,
  # silently disabling this suite's own CI execution. That is the one pin
  # whose failure makes every other green here prove nothing: for
  # pull_request events GitHub runs the PR's workflow file, so the mutated
  # step takes effect in the same run that should have caught it, and the
  # job still reports SUCCESS (not skipped — the CI Success anti-tamper
  # never fires). Each step: fail closed on a missing/empty cut, no
  # step-level if: (skipped step, needle still greps as present), no
  # continue-on-error, and exactly ONE run: key — count FIRST, containment
  # only after (with one run: key the scanned body IS the effective body).
  # Containment runs on a trailing-comment-stripped copy: a needle alive
  # only inside a YAML comment (`run: true # bash scripts/...`) is
  # tampering, not wiring; an over-truncated legitimate quoted `#` turns a
  # pin red, never green.
  lst_suite_blk="$(step_block "$lst_block" 'Run npm-audit allowlist gate test suite')"
  if [ -z "$lst_suite_blk" ]; then
    fail "self-defense job has no step named 'Run npm-audit allowlist gate test suite' — the suite's own CI execution cannot be verified (fail closed)"
  else
    assert_step_level_keys "$lst_suite_blk" "self-defense suite-run step" "      - name
        run"
    if grep -qE "^[[:space:]]*[\"']?if[\"']?[[:space:]]*:" <<<"$lst_suite_blk"; then
      fail "self-defense suite-run step carries a step-level if: — the suite can be skipped while its run: line still greps as present"
    else
      pass "self-defense suite-run step has no step-level if:"
    fi
    if grep -q 'continue-on-error' <<<"$lst_suite_blk"; then
      fail "self-defense suite-run step carries continue-on-error — a red suite would be ignored"
    else
      pass "self-defense suite-run step has no continue-on-error"
    fi
    lst_suite_run_count="$(grep -cE "^[[:space:]]*[\"']?run[\"']?[[:space:]]*:" <<<"$lst_suite_blk" || true)"
    lst_suite_scan="$(awk '{sub(/[[:space:]]*#.*/, ""); print}' <<<"$lst_suite_blk")"
    if [ "$lst_suite_run_count" -ne 1 ]; then
      fail "self-defense suite-run step has $lst_suite_run_count run: keys (expected exactly 1) — missing or duplicated (YAML keeps the last duplicate key, so an appended run: true executes instead of the suite while the original line still greps as present)"
    elif grep -qE '^[[:space:]]*run: bash scripts/__tests__/check-npm-audit\.test\.sh[[:space:]]*$' <<<"$lst_suite_scan"; then
      pass "self-defense job runs the npm-audit gate bash suite as the step's single run: line"
    else
      fail "self-defense suite-run step's run: line is not 'bash scripts/__tests__/check-npm-audit.test.sh' — neutered, rewritten, or comment-suffixed"
    fi
  fi

  lst_shck_blk="$(step_block "$lst_block" 'Shellcheck the gate scripts and their suites')"
  if [ -z "$lst_shck_blk" ]; then
    fail "self-defense job has no step named 'Shellcheck the gate scripts and their suites' — lint coverage of this gate cannot be verified (fail closed)"
  else
    assert_step_level_keys "$lst_shck_blk" "self-defense shellcheck step" '      - name
        run
          shellcheck -x \
            scripts/check-lockfile-sync.sh scripts/__tests__/check-lockfile-sync.test.sh \
            scripts/check-ci-success.sh scripts/__tests__/check-ci-success.test.sh \
            scripts/check-agentic-sync.sh scripts/__tests__/check-agentic-sync.test.sh \
            scripts/check-codex-port.sh scripts/__tests__/check-codex-port.test.sh \
            scripts/check-copilot-hooks.sh scripts/__tests__/check-copilot-hooks.test.sh \
            scripts/check-taskboard-onboarding-hygiene.sh scripts/__tests__/check-taskboard-onboarding-hygiene.test.sh \
            scripts/check-codex-config-safety.sh scripts/__tests__/check-codex-config-safety.test.sh \
            scripts/check-ghaw-lock-sync.sh scripts/get-ghaw-compiler-version.sh scripts/__tests__/check-ghaw-lock-sync.test.sh \
            scripts/check-vitest-exit.sh scripts/__tests__/check-vitest-exit.test.sh \
            scripts/install-playwright-ci.sh scripts/__tests__/install-playwright-ci.test.sh \
            scripts/run-vitest-coverage.sh scripts/__tests__/run-vitest-coverage.test.sh \
            scripts/check-npm-audit.sh scripts/__tests__/check-npm-audit.test.sh \
            scripts/__tests__/cargo-audit-ignores.test.sh \
            scripts/check-security-alerts.sh scripts/__tests__/check-security-alerts.test.sh \
            scripts/notify-workflow-failure.sh scripts/__tests__/notify-workflow-failure.test.sh \
            scripts/check-openapi-route-sync.sh scripts/__tests__/check-openapi-route-sync.test.sh \
            scripts/check-changeset-packages.sh scripts/__tests__/check-changeset-packages.test.sh \
            scripts/check-actions-pinned.sh scripts/__tests__/check-actions-pinned.test.sh \
            scripts/check-native-bindings.sh scripts/__tests__/check-native-bindings.test.sh \
            scripts/__tests__/check-bundle-size-wiring.test.sh \
            scripts/__tests__/ci-gate-path-filters.test.sh \
            scripts/resolve-ci-diff-range.sh scripts/__tests__/resolve-ci-diff-range.test.sh \
            scripts/check-vercel-deployment-drift.sh scripts/__tests__/check-vercel-deployment-drift.test.sh \
            scripts/deploy-drift-dispatch.sh scripts/__tests__/deploy-drift-dispatch.test.sh \
            scripts/check-suite-wiring.sh scripts/__tests__/check-suite-wiring.test.sh \
            scripts/generate-wasm-manifests.sh scripts/__tests__/generate-wasm-manifests.test.sh \
            scripts/assert-vercel-engine-manifest.sh scripts/__tests__/assert-vercel-engine-manifest.test.sh \
            scripts/__tests__/wasm-variant-integrity.test.sh \
            scripts/alias-wasm-cdn-version.sh scripts/__tests__/alias-wasm-cdn-version.test.sh \
            scripts/post-deploy-health-check.sh scripts/__tests__/post-deploy-health-check.test.sh \
            scripts/post-deploy-capability-matrix-check.sh scripts/__tests__/post-deploy-capability-matrix-check.test.sh \
            scripts/post-deploy-docs-check.sh scripts/__tests__/post-deploy-docs-check.test.sh \
            scripts/cd-rolling-release.sh scripts/__tests__/cd-rolling-release.test.sh \
            scripts/ci-tree-already-validated.sh scripts/__tests__/ci-tree-already-validated.test.sh \
            scripts/engine-wasm-cache-key.sh scripts/__tests__/engine-wasm-cache-key.test.sh \
            scripts/resolve-ci-wasm-artifact.sh scripts/__tests__/resolve-ci-wasm-artifact.test.sh \
            scripts/check-source-encoding.sh scripts/__tests__/check-source-encoding.test.sh \
            scripts/__tests__/claude-refs-resolve.test.sh \
            scripts/__tests__/e2e-tag-routing.test.sh \
            scripts/windows-suite-part.sh scripts/__tests__/windows-suite-runner.test.sh \
            scripts/__tests__/lib/platform.sh scripts/__tests__/platform-contract.test.sh \
            scripts/changeset-version.sh scripts/__tests__/changeset-version.test.sh \
            scripts/__tests__/pr-workitem-check.test.sh \
            scripts/__tests__/pr-workflow-concurrency.test.sh \
            .claude/skills/testing/scripts/ratchet-coverage.sh scripts/__tests__/ratchet-coverage.test.sh \
            scripts/db-migration-guard.sh scripts/__tests__/db-migration-guard.test.sh \
            scripts/neon-branch.sh scripts/__tests__/neon-branch.test.sh \
            scripts/preview-db-branch.sh scripts/__tests__/preview-db-branch.test.sh \
            scripts/assert-e2e-db-host.sh scripts/__tests__/assert-e2e-db-host.test.sh \
            scripts/check-pin-strength.sh scripts/__tests__/check-pin-strength.test.sh \
            scripts/check-fn-freeze.sh scripts/__tests__/check-fn-freeze.test.sh \
            .claude/tools/dx-audit.sh .claude/tools/__tests__/dx-audit.test.sh'
    if grep -qE "^[[:space:]]*[\"']?if[\"']?[[:space:]]*:" <<<"$lst_shck_blk"; then
      fail "self-defense shellcheck step carries a step-level if: — lint coverage can be skipped while its needle still greps as present"
    else
      pass "self-defense shellcheck step has no step-level if:"
    fi
    if grep -q 'continue-on-error' <<<"$lst_shck_blk"; then
      fail "self-defense shellcheck step carries continue-on-error — shellcheck findings would be ignored"
    else
      pass "self-defense shellcheck step has no continue-on-error"
    fi
    # The gate+suite needle sits MID-LINE in a run: | block scalar, so
    # whole-line anchoring is unavailable. Scope the needle to the run:
    # SCALAR, not the step block — else it survives in an env: value inside
    # the same step while `run: true` executes (the needle-satisfiable-from-
    # elsewhere failure shape). The scalar cut starts at the run: line and
    # stops at the next 8-space step key; block-scalar content is indented
    # deeper, so it passes through. This proves the needle sits in the
    # single run: scalar of the named step — NOT that shellcheck
    # semantically lints it (same present-not-effective residual register
    # as the deploy clause pin).
    lst_shck_run_count="$(grep -cE "^[[:space:]]*[\"']?run[\"']?[[:space:]]*:" <<<"$lst_shck_blk" || true)"
    lst_shck_scan="$(awk '{sub(/[[:space:]]*#.*/, ""); print}' <<<"$lst_shck_blk")"
    lst_shck_scalar="$(awk "/^[[:space:]]*[\"']?run[\"']?[[:space:]]*:/{f=1;print;next} f && /^        [A-Za-z_\"'-]/{exit} f{print}" <<<"$lst_shck_scan")"
    if [ "$lst_shck_run_count" -ne 1 ]; then
      fail "self-defense shellcheck step has $lst_shck_run_count run: keys (expected exactly 1) — missing or duplicated (YAML keeps the last duplicate key, so an appended run: true executes instead of shellcheck while the needle still greps as present)"
    elif grep -qF 'scripts/check-npm-audit.sh scripts/__tests__/check-npm-audit.test.sh' <<<"$lst_shck_scalar"; then
      pass "self-defense job shellchecks the npm-audit gate + its suite inside the step's single run: scalar"
    else
      fail "self-defense shellcheck step's run: scalar no longer covers scripts/check-npm-audit.sh + its suite — coverage dropped or relocated outside the executable scalar"
    fi
  fi
else
  fail "ci.yml not found at $CI_YML"
fi

echo ""
echo "=== suite hygiene (structural) ==="
# Regression locks for the two SIGPIPE-under-pipefail failure modes (see the note
# at the top). Each needle is constructed so the guard line cannot match itself:
# the first glues `echo` to `[[:space:]]`; the second's literal redirection token
# is followed in-pattern by a bracket class, never by a real quoted variable.
SELF="${BASH_SOURCE[0]}"
# Both locks scan the suite's EXECUTABLE lines only. Since round 26 this file
# pins ci-gate's detect step verbatim, and that step's own shell body pipes an
# echoed variable into grep fourteen times — data inside a quoted heredoc, never
# executed here, but a literal match for the first needle. (Spelled in prose on
# purpose: this comment is itself scanned, so writing the pattern out would trip
# the lock it explains, the same self-match constraint the note above records.)
# Dropping quoted-heredoc PAYLOAD scopes the locks to code. awk has no notion of
# bash syntax, so a naive "this line contains a heredoc token" test would let any
# line -- a comment, or the same token inside an ordinary string -- open a
# swallow that hides executable lines from both locks, and an opener whose
# terminator never appears alone would swallow to EOF. That is a weakening, not a
# scoping, and it was live here: the comment above the $expected_steps_1 fixture
# spells that fixture's own delimiter while explaining why the fixtures avoid
# command substitution, and a naive filter hid the 39 lines after it -- including
# a real opener -- from both locks.
#
# So the filter recognizes ONLY the line shapes that are unambiguously real
# heredoc openers in bash, and treats anything else carrying the token as an
# error rather than as a delimiter:
#   * a leading-# comment can never open a heredoc, so it is never a delimiter.
#     It stays IN scope for both locks -- a comment that spells a needle is still
#     a finding, which is why the paragraph above is written in prose.
#   * any other line carrying a heredoc token must match a known opener shape. A
#     shape is only listed here if a line matching it IS a heredoc opener, which
#     is what makes the exclusion provable rather than assumed.
#   * an unrecognized shape, or a delimiter still open at EOF, fails the suite.
#
# ROUND 29. The detector and the shape whitelist are two different tests, and
# round 28 collapsed them into one regex: a line was scanned for `<<'IDENT'`, and
# that single pattern decided BOTH "is this an opener?" and "is this an error?".
# Any heredoc spelling outside it was therefore neither recognized nor rejected
# -- it was invisible, and bash's payload for it got scanned as if it were code.
# A payload line matching a recognized shape then opened a swallow in awk that
# bash never opens. Measured GREEN 188 PASS / 0 FAIL at the previous HEAD via
# `cat <<"ZZEOF"`, `cat <<-'ZZEOF'` and an unquoted `cat <<ZZEOF`, each hiding a
# genuine lock violation inside its payload; the mutated files are `bash -n`
# clean and emit no diagnostic, so no fail-closed arm fired.
#
# The polarity of the shape whitelist was right and is unchanged. What was wrong
# was its INPUT: a whitelist of what may open a swallow says nothing about which
# lines the whitelist is consulted for. So the DETECTOR is widened -- and round
# 30 had to widen it a SECOND time, because round 29's version still modelled
# the delimiter as a C identifier while POSIX makes it an arbitrary WORD
# (`io_here : DLESS here_end`). A delimiter that is digit-, dash- or dot-leading
# is honoured by bash and is not an identifier, so the round-28 exploit
# reproduced verbatim through the widened detector. Seven spellings measured at
# the previous HEAD -- bare, single-quoted, double-quoted and backslash-escaped
# `1ZEOF`, `<<-"1ZEOF"`, `<<'-ZEOF'`, `<<'.ZEOF'` -- each GREEN at 192 PASS /
# 0 FAIL, each `bash -n` clean, each with its hidden line EXECUTING at runtime
# while absent from the filtered copy, neither fail-closed arm firing, and the
# affirmative "parsed every heredoc opener" PASS still printing. Opening the
# swallow early dropped 410 lines from the locks' scope, still green. Every one
# is now RED with the shape diagnostic, while a violation planted with no
# swallow at all stays RED via the lock itself (so the rows are not vacuous).
# The class is now derived from the grammar rather
# than enumerated -- a WORD is everything up to the first character that ends
# one -- which moves an unmodeled spelling from invisible to REJECTED, the
# fail-closed state the design already intended. Every literal `<<` in this
# program is respelled `[<][<]` so the program's own source lines do not match
# the widened pattern and self-trip it (measured: respelling only some of them
# gives 191/1 on an otherwise clean tree). Detection runs on a copy
# with `<<<` here-strings removed: the widened pattern would otherwise match the
# trailing `<<"word"` of a literal here-string and report it as an unrecognized
# opener. That is a false FAIL rather than a false PASS, but a copy is cheaper
# than living with it, and it avoids shifting RSTART/RLENGTH (which corrupts the
# tag extraction below) the way a preceding-character guard would.
#
# A `<<-` heredoc lets its terminator carry leading tabs, which the delimiter
# comparison above does not model. That direction fails closed too: the tag stays
# open, and the END arm reports it.
# Adding a genuinely new heredoc form is expected to redden this check until its
# shape is listed below; that prompt is the point. A trailing comment spelling
# the token on an executable line reddens it too -- reword the comment.
# shellcheck disable=SC2016  # awk program text: $0/$SELF are awk fields, not shell
SELF_EXEC_FILTER='
tag != "" { if ($0 == tag) tag = ""; next }
{
  print
  if ($0 ~ /^[ \t]*#/) next
  d = $0
  gsub(/[<][<][<]/, "", d)
  if (!match(d, /[<][<]-?[ \t]*[^ \t<>;&|()]+/)) next
  t = substr(d, RSTART, RLENGTH)
  sub(/^[<][<]-?[ \t]*/, "", t)
  gsub(/[\047"\\]/, "", t)
  if ($0 ~ /^f="\$\(fixture [A-Za-z0-9._-]+ [<][<]\047JSON\047$/ ||
      $0 ~ /^[ \t]*IFS= read -r -d \047\047 [A-Za-z_][A-Za-z0-9_]* [<][<]\047(STEPS_EOF|OUTPUTS_EOF)\047 \|\| true$/) {
    tag = t
    next
  }
  printf "line %d opens heredoc %s but matches no recognized opener shape\n", NR, t > "/dev/stderr"
}
END { if (tag != "") printf "heredoc %s is still open at EOF\n", tag > "/dev/stderr" }
'
# Frozen at the point of definition. A later assignment -- in ANY spelling, since
# bash accepts one with leading blanks, under `declare`/`typeset`, or after a
# command separator -- then fails and leaves the pinned value in place, so every
# reassignment vector is fail-closed by VALUE PRESERVATION rather than merely
# detected. The suite runs under `set -uo pipefail` with no `-e`, so the readonly
# error does not abort the run; preservation is what does the work. The two pins
# further down are the detection layer that survives this line being deleted.
readonly SELF_EXEC_FILTER
SELF_EXEC="$(awk "$SELF_EXEC_FILTER" "$SELF" 2>/dev/null)"
SELF_EXEC_DIAG="$(awk "$SELF_EXEC_FILTER" "$SELF" 2>&1 >/dev/null)"
readonly SELF_EXEC SELF_EXEC_DIAG
# Fails closed three ways: an empty filter would make both locks pass vacuously;
# an unrecognized opener shape means the scope is no longer provably code-only;
# a delimiter left open at EOF means every line after it was silently dropped.
if [ -z "$SELF_EXEC" ]; then
  fail "the suite's executable-line filter produced no output — both SIGPIPE hygiene locks below would pass vacuously"
elif [ -n "$SELF_EXEC_DIAG" ]; then
  fail "the suite's executable-line filter could not parse its own heredocs — $SELF_EXEC_DIAG"
else
  pass "suite's executable-line filter parsed every heredoc opener (locks below scan code, not fixture payload)"
fi

# ROUND 31. The pin further down proves the FILTER's text. This one proves the
# filter's OUTPUT is what the two hygiene locks actually scan. They read
# `$SELF_EXEC`, one assignment downstream of the pinned variable, and THAT HOP
# WAS UNPINNED: a single hardcoded write to $SELF_EXEC inserted after the
# assignment above measured 194 PASS / 0 FAIL, `bash -n` clean, with a planted
# hygiene violation executing at runtime and both affirmative pin lines still
# printing -- the `-z` arm is satisfied by any non-empty string, and
# $SELF_EXEC_DIAG is computed separately from the real filter so it stays empty.
# The lesson, which is why round 30's fix did not cover this: a pin protects the
# link it NAMES, not the link the evidence flows through, so pin every hop
# between a pinned artifact and its consumer.
#
# Volume is the cheapest honest proxy for "this is still the filtered file": the
# filter drops exactly the suite's own heredoc fixture payload, so an overwrite,
# a degenerate program, and any swallow that runs to EOF all move this number.
# It is a pin whose evidence is the artifact's own text (round 30's lesson), not
# one that consumes the audited program's output. Regenerate after editing any
# fixture: the failure message prints the observed value, which IS the new pin.
readonly SELF_EXEC_EXPECTED_DROP=726
self_exec_total="$(awk 'END { print NR }' "$SELF")"
self_exec_kept="$(awk 'END { print NR }' <<<"$SELF_EXEC")"
self_exec_dropped=$(( self_exec_total - self_exec_kept ))
if [ "$self_exec_dropped" -ne "$SELF_EXEC_EXPECTED_DROP" ]; then
  fail "the executable-line filter dropped ${self_exec_dropped} of ${self_exec_total} lines, expected ${SELF_EXEC_EXPECTED_DROP} — either \$SELF_EXEC no longer holds the filtered suite (the locks below would scan the wrong text), or a heredoc fixture changed size and this pin needs updating to ${self_exec_dropped}"
else
  pass "the executable-line filter drops exactly ${SELF_EXEC_EXPECTED_DROP} fixture-payload lines (\$SELF_EXEC reaching the locks IS the filtered suite)"
fi

# ROUND 30. The self-check above is VACUOUS against a reversion of the filter
# ITSELF. $SELF_EXEC_DIAG is populated only from what the awk program writes to
# stderr, so a program carrying no stderr-writing logic can never populate it,
# for ANY input -- the `elif` arm is structurally unreachable the moment the
# filter regresses to the pre-round-27 naive form, and the only defense left is
# incidental (whether the newly-swallowed region happens to hold a live
# violation for a lock below to trip on). Measured at the round-29 HEAD:
# swapping ONLY the awk body back to that naive form -- touching nothing else,
# not even this scaffold -- left the suite at 192 PASS / 0 FAIL, and it stayed
# green with a hygiene violation planted inside the region that form swallows,
# so the reversion does not merely go unpinned, it re-opens the comment/string
# /EOF hole round 27 closed. Dropping the END still-open-at-EOF arm alone was
# green the same way. The degenerate `{ print }` filter is the one member of
# the class that fails today, and only incidentally: with no swallow at all the
# fixture payload reaches the locks and one of them trips.
#
# So the filter's own body is pinned line-for-line -- the eighth application of
# the exact-line-set idiom, and the first turned on the suite's own machinery
# rather than on what it pins.
#
# ROUND 31 changed WHAT is pinned, not how much. Round 30 cut the block out of
# the FILE at column 0 (an anchored match on the $SELF_EXEC_FILTER opener),
# guarded by a column-0 opener count. Column 0 is not bash's assignment
# grammar: a leading space, a leading tab, `declare `, `typeset `, and a `: ; `
# separator all assign, and all five measured 194 PASS / 0 FAIL with a naive
# filter in force and a planted hygiene violation executing, while the column-0
# baseline of the very same mutation went red -- so the guard was a blacklist of
# one spelling. Modelling a language construct with a convenient byte pattern is
# the same defect round 29 fixed one level in (a `here_end` is a WORD, not a C
# identifier), which is the reason to stop widening patterns: the pin now asserts
# on the EFFECTIVE RUNTIME VALUE. Last-assignment-wins means whatever
# `$SELF_EXEC_FILTER` holds at this point IS what ran, in every spelling at once,
# with no grammar to model and no count pin left to keep honest. Cost, by design:
# editing the filter reddens this until the expected set is updated alongside --
# for a self-defense suite, that prompt is the point.
IFS= read -r -d '' expected_filter_body <<'STEPS_EOF' || true
tag != "" { if ($0 == tag) tag = ""; next }
{
  print
  if ($0 ~ /^[ \t]*#/) next
  d = $0
  gsub(/[<][<][<]/, "", d)
  if (!match(d, /[<][<]-?[ \t]*[^ \t<>;&|()]+/)) next
  t = substr(d, RSTART, RLENGTH)
  sub(/^[<][<]-?[ \t]*/, "", t)
  gsub(/[\047"\\]/, "", t)
  if ($0 ~ /^f="\$\(fixture [A-Za-z0-9._-]+ [<][<]\047JSON\047$/ ||
      $0 ~ /^[ \t]*IFS= read -r -d \047\047 [A-Za-z_][A-Za-z0-9_]* [<][<]\047(STEPS_EOF|OUTPUTS_EOF)\047 \|\| true$/) {
    tag = t
    next
  }
  printf "line %d opens heredoc %s but matches no recognized opener shape\n", NR, t > "/dev/stderr"
}
END { if (tag != "") printf "heredoc %s is still open at EOF\n", tag > "/dev/stderr" }
STEPS_EOF
readonly expected_filter_body
assert_block_lines_exact "$SELF_EXEC_FILTER" "the suite's executable-line filter body (effective runtime value)" \
  "${expected_filter_body%$'\n'}" \
  "the stderr-based self-check above cannot see a filter that writes no stderr AT ALL, so a reversion to the naive pre-round-27 program silently restores the comment/string/EOF swallow -- hiding real code from both hygiene locks -- while every surrounding line stays byte-identical; asserting on the VALUE rather than on column-0 bytes covers every assignment spelling at once, because last-assignment-wins makes whatever this variable holds here the program that actually ran"

# ROUND 32 — pin the exact ORDERED set of lines that can open a filter swallow.
#
# The shape whitelist inside that filter is LINE-LOCAL, but bash's parse is not.
# Whether a line is a heredoc redirection depends on quoting state carried in
# from EARLIER lines, so a line can match a listed opener shape byte-for-byte
# while being pure string content to bash. Measured at 976e3f3c: a three-line
# assignment whose middle line reads `f="$(fixture zz.json @@'JSON'` (inert to
# bash -- the quote inside `@@'` closes the string the first line opened, with
# `@@` spelled `<` twice) made awk drop the four lines after it, hiding a real
# hygiene violation that EXECUTED at runtime from BOTH locks below, at 194 PASS
# / 0 FAIL, `bash -n` clean, with neither fail-closed arm firing.
#
# The volume pin below catches that mutation as written (it drops 330, not 326)
# -- but only as arithmetic, and arithmetic is compensable. Re-measured at
# 2efd084c: the same insertion PLUS a one-line bump of $SELF_EXEC_EXPECTED_DROP
# to 330 is GREEN 194/0 with the violation still executing, and a JSON fixture
# reformatted four lines shorter would compensate without touching any pin at
# all. So pin the LINES instead -- the ninth application of the exact-line-set
# idiom on this branch (row 9 of the roll-call table in
# docs/guides/npm-audit-gate-hardening.md; look the ordinal up there rather
# than rebuilding an "after A, B, C" list here -- this comment used to carry a
# six-item one, which both contradicts the word "ninth" and omits the two rows
# whose omission is how "sixth" and "seventh" each got spent twice).
# A phantom opener is a line that was not there before, so it
# lands as an unexpected element whatever it spells; an ORDERED comparison also
# catches a phantom spelled identically to a real opener, since a duplicate is
# an extra element. No bash quoting grammar is modelled anywhere.
#
# The two patterns MUST mirror the two shapes in the filter body above. That
# body is itself pinned verbatim, so changing a shape there already reddens this
# file and puts the mirror in front of the editor.
#
# `<<` is respelled `@@` on both sides so the expected list can quote the real
# openers verbatim without matching the shapes itself -- the same self-match
# avoidance the awk program uses when it spells its own `<<` as `[<][<]`.
opener_shape_fixture="^f=\"\\\$\\(fixture [A-Za-z0-9._-]+ [<][<]'JSON'\$"
readonly opener_shape_fixture
opener_shape_read="^[[:blank:]]*IFS= read -r -d '' [A-Za-z_][A-Za-z0-9_]* [<][<]'(STEPS_EOF|OUTPUTS_EOF)' \\|\\| true\$"
readonly opener_shape_read
suite_openers="$(grep -E "$opener_shape_fixture|$opener_shape_read" "$SELF" | sed 's/[<][<]/@@/g')"
readonly suite_openers
IFS= read -r -d '' expected_openers <<'STEPS_EOF' || true
f="$(fixture shipped-clean.json @@'JSON'
f="$(fixture shipped-high.json @@'JSON'
f="$(fixture shipped-braces-unwaived.json @@'JSON'
f="$(fixture clean.json @@'JSON'
f="$(fixture waived.json @@'JSON'
f="$(fixture block-high.json @@'JSON'
f="$(fixture block-crit.json @@'JSON'
f="$(fixture mixed.json @@'JSON'
f="$(fixture low.json @@'JSON'
f="$(fixture moderate.json @@'JSON'
f="$(fixture string-via.json @@'JSON'
f="$(fixture pinned-only.json @@'JSON'
f="$(fixture unpinned-location.json @@'JSON'
f="$(fixture clean-note.json @@'JSON'
f="$(fixture no-nodes.json @@'JSON'
f="$(fixture empty-nodes.json @@'JSON'
f="$(fixture string-nodes.json @@'JSON'
f="$(fixture sibling-prefix.json @@'JSON'
f="$(fixture missing-title.json @@'JSON'
f="$(fixture empty-title.json @@'JSON'
f="$(fixture missing-severity.json @@'JSON'
f="$(fixture empty-severity.json @@'JSON'
f="$(fixture empty-string-nodes.json @@'JSON'
f="$(fixture missing-title-and-severity.json @@'JSON'
f="$(fixture adjacent-run-severity.json @@'JSON'
f="$(fixture no-url.json @@'JSON'
f="$(fixture unidentified-id.json @@'JSON'
f="$(fixture low-waived.json @@'JSON'
f="$(fixture jq-abort.json @@'JSON'
f="$(fixture v1-report.json @@'JSON'
f="$(fixture retry-good.json @@'JSON'
f="$(fixture multi-pinned.json @@'JSON'
f="$(fixture multi-third.json @@'JSON'
  IFS= read -r -d '' expected_preamble_qg @@'STEPS_EOF' || true
  IFS= read -r -d '' expected_preamble_cd @@'STEPS_EOF' || true
  IFS= read -r -d '' expected_preamble_ci @@'STEPS_EOF' || true
  IFS= read -r -d '' expected_ci_gate_outputs @@'OUTPUTS_EOF' || true
IFS= read -r -d '' expected_filter_body @@'STEPS_EOF' || true
IFS= read -r -d '' expected_openers @@'STEPS_EOF' || true
IFS= read -r -d '' expected_steps_1 @@'STEPS_EOF' || true
IFS= read -r -d '' expected_steps_2 @@'STEPS_EOF' || true
IFS= read -r -d '' expected_steps_3 @@'STEPS_EOF' || true
IFS= read -r -d '' expected_steps_4 @@'STEPS_EOF' || true
IFS= read -r -d '' expected_steps_pp @@'STEPS_EOF' || true
IFS= read -r -d '' expected_steps_bvt @@'STEPS_EOF' || true
IFS= read -r -d '' expected_steps_5 @@'STEPS_EOF' || true
STEPS_EOF
readonly expected_openers
assert_block_lines_exact "$suite_openers" "the set of lines that can open a filter swallow" \
  "${expected_openers%$'\n'}" \
  "the filter's shape whitelist is line-local while bash's parse is not, so a line inside a multi-line quoted string can match an opener shape byte-for-byte and open a swallow bash never performs -- hiding executable code, including a hygiene violation, from both locks below; the volume pin catches the arithmetic but a bumped expected-drop or a reformatted fixture compensates for it, whereas a phantom opener is by construction a line that was not in this list"

if grep -nE 'echo[[:space:]]+"\$[A-Za-z_][A-Za-z0-9_]*"[[:space:]]*\|[[:space:]]*(grep|awk)' <<<"$SELF_EXEC" >/dev/null; then
  fail "a variable's echo output is piped into grep/awk — feed it via a here-string to stay correct under pipefail"
else
  pass "suite feeds grep/awk via here-strings, not variable pipes (SIGPIPE-safe under pipefail)"
fi

# Second failure mode: a here-string-fed stage CHAINED into a further grep/awk.
# On an early match the reader exits, SIGPIPEs the upstream stage, and a negative
# assertion's `if` falls through to its pass branch — a false PASS, the inverse of
# the false FAIL above. Materialize the intermediate text into a variable and
# match with a single grep instead.
if grep -nE '<<<[[:space:]]*"\$[A-Za-z_][A-Za-z0-9_]*"[[:space:]]*\|[[:space:]]*(grep|awk)' <<<"$SELF_EXEC" >/dev/null; then
  fail "a here-string-fed pipeline stage pipes into grep/awk — materialize the intermediate text first (false-PASS risk under pipefail)"
else
  pass "suite has no here-string-fed pipeline chains (no false-PASS SIGPIPE risk under pipefail)"
fi

echo ""
echo "=== bash runtime-error sweep (whole suite) ==="
# Any `unbound variable` / `bad substitution` / `syntax error` the gate emitted
# during ANY invocation above was captured by run_gate_script into
# $FIX/bash-errors.log. A crash inside a command substitution can read as an
# empty capture (→ silent WAIVE on bash 3.2), so leaked runtime errors are a
# suite failure even when every exit-code assertion passed.
if [ -s "$FIX/bash-errors.log" ]; then
  fail "bash runtime error(s) leaked from the gate during the suite:"
  sed 's/^/    /' "$FIX/bash-errors.log"
else
  pass "no bash runtime errors leaked from any gate invocation"
fi


# Each expected set is fed through `read -r -d ''` rather than the more obvious
# EXPECTED="$(cat <<'STEPS_EOF' ... )". On bash 3.2 -- what macOS ships, and what
# this suite runs under locally -- a quoted heredoc read through command
# substitution silently drops a trailing backslash + newline, so the shellcheck
# step's `shellcheck \` continuation lines arrived spliced into one line and the
# pin failed locally while passing on a CI runner's bash 5. `read` is byte-exact
# on both. The %$'\n' strips the single trailing newline `read` leaves behind.
# ROUND 24 -- see assert_steps_block. Placed after every per-step assertion so a
# failure here reads as "the step LIST changed", distinct from "a pinned step
# changed". Each block is read with :- so a workflow that failed to parse above
# lands on the helper's empty-block FAIL instead of tripping `set -u`.
#
# ROUND 33 -- WHEN THESE FIVE BLOCKS GO RED ON A PR THAT LOOKS UNRELATED.
# The five expected_steps_N blocks below quote whole workflow steps verbatim,
# action pins included, so they are the most churn-prone assertions in the suite
# and the trip is usually MAINTENANCE, not tampering. The routine trigger is
# scheduled: `.github/dependabot.yml` runs the `github-actions` ecosystem weekly
# (Mondays) over `directory: /`, and its own comment records that the
# hand-authored ci.yml / cd.yml / quality-gates.yml are still scanned and DO get
# bumped -- only the generated gh-aw `*.lock.yml` files are excluded. One
# `actions/checkout` bump therefore rewrites a `uses:` line inside ALL FIVE
# blocks in a single Dependabot PR, so all five pins fail together. A step
# RENAME, an added `with:` key, or a reordered step does the same for whichever
# blocks it touches.
#
# That churn is the pin working as designed -- the whole point is that no line of
# a gate-bearing job's step list changes without a human looking at it -- so the
# fix is never to loosen the pin. Read the FAIL's diff ('<' expected-but-absent,
# '>' present-but-unexpected), confirm the change is the bump you think it is,
# then paste the new line into the expected_steps_N block the failure names.
# Since round 33 that name is the true assertion site (see assert_steps_block):
# five distinct line numbers, one per block, not one shared plumbing line.
IFS= read -r -d '' expected_steps_1 <<'STEPS_EOF' || true
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version-file: .node-version
          cache: npm
          cache-dependency-path: package-lock.json
      - run: npm ci
      - name: npm audit (web) — allowlist gate
        run: bash scripts/check-npm-audit.sh web
      - run: npm ci
        working-directory: mcp-server
      - name: npm audit (mcp-server) — allowlist gate
        run: bash scripts/check-npm-audit.sh mcp-server
      - name: npm audit (root) — allowlist gate
        run: bash scripts/check-npm-audit.sh .
      - uses: dtolnay/rust-toolchain@29eef336d9b2848a0b548edc03f92a220660cdb8 # stable
        with:
          toolchain: stable
      - uses: Swatinem/rust-cache@d1527c8f67ef9af357290475d4af4b0fab8f12e0 # v2
        with:
          workspaces: engine -> target
      - name: Cache cargo-audit
        uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0
        with:
          path: ~/.cargo/bin/cargo-audit
          key: cargo-audit-0.22.2-${{ runner.os }}-${{ runner.arch }}
      - name: Install verified cargo-audit
        run: bash scripts/install-cargo-audit.sh
      - name: cargo audit (engine)
        working-directory: engine
        run: cargo audit
STEPS_EOF
readonly expected_steps_1
assert_steps_block "${qg_sec:-}" "quality-gates security job steps:" "${expected_steps_1%$'\n'}"

IFS= read -r -d '' expected_steps_2 <<'STEPS_EOF' || true
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version-file: .node-version
          cache: npm
          cache-dependency-path: package-lock.json
      - run: npm ci
      - name: npm audit (web) — allowlist gate
        run: bash scripts/check-npm-audit.sh web
      - run: npm ci
        working-directory: mcp-server
      - name: npm audit (mcp-server) — allowlist gate
        run: bash scripts/check-npm-audit.sh mcp-server
      - name: npm audit (root) — allowlist gate
        run: bash scripts/check-npm-audit.sh .
      - uses: dtolnay/rust-toolchain@29eef336d9b2848a0b548edc03f92a220660cdb8 # stable
        with:
          toolchain: stable
      - uses: Swatinem/rust-cache@d1527c8f67ef9af357290475d4af4b0fab8f12e0 # v2
        with:
          workspaces: engine -> target
      - name: Cache cargo-audit
        uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0
        with:
          path: ~/.cargo/bin/cargo-audit
          key: cargo-audit-0.22.2-${{ runner.os }}-${{ runner.arch }}
      - name: Install verified cargo-audit
        run: bash scripts/install-cargo-audit.sh
      - name: cargo audit (engine)
        working-directory: engine
        run: cargo audit
STEPS_EOF
readonly expected_steps_2
assert_steps_block "${cd_sec:-}" "cd.yml security job steps:" "${expected_steps_2%$'\n'}"

IFS= read -r -d '' expected_steps_3 <<'STEPS_EOF' || true
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version-file: .node-version
      - name: Shellcheck the gate scripts and their suites
        run: |
          shellcheck -x \
            scripts/check-lockfile-sync.sh scripts/__tests__/check-lockfile-sync.test.sh \
            scripts/check-ci-success.sh scripts/__tests__/check-ci-success.test.sh \
            scripts/check-agentic-sync.sh scripts/__tests__/check-agentic-sync.test.sh \
            scripts/check-codex-port.sh scripts/__tests__/check-codex-port.test.sh \
            scripts/check-copilot-hooks.sh scripts/__tests__/check-copilot-hooks.test.sh \
            scripts/check-taskboard-onboarding-hygiene.sh scripts/__tests__/check-taskboard-onboarding-hygiene.test.sh \
            scripts/check-codex-config-safety.sh scripts/__tests__/check-codex-config-safety.test.sh \
            scripts/check-ghaw-lock-sync.sh scripts/get-ghaw-compiler-version.sh scripts/__tests__/check-ghaw-lock-sync.test.sh \
            scripts/check-vitest-exit.sh scripts/__tests__/check-vitest-exit.test.sh \
            scripts/install-playwright-ci.sh scripts/__tests__/install-playwright-ci.test.sh \
            scripts/run-vitest-coverage.sh scripts/__tests__/run-vitest-coverage.test.sh \
            scripts/check-npm-audit.sh scripts/__tests__/check-npm-audit.test.sh \
            scripts/__tests__/cargo-audit-ignores.test.sh \
            scripts/check-security-alerts.sh scripts/__tests__/check-security-alerts.test.sh \
            scripts/notify-workflow-failure.sh scripts/__tests__/notify-workflow-failure.test.sh \
            scripts/check-openapi-route-sync.sh scripts/__tests__/check-openapi-route-sync.test.sh \
            scripts/check-changeset-packages.sh scripts/__tests__/check-changeset-packages.test.sh \
            scripts/check-actions-pinned.sh scripts/__tests__/check-actions-pinned.test.sh \
            scripts/check-native-bindings.sh scripts/__tests__/check-native-bindings.test.sh \
            scripts/__tests__/check-bundle-size-wiring.test.sh \
            scripts/__tests__/ci-gate-path-filters.test.sh \
            scripts/resolve-ci-diff-range.sh scripts/__tests__/resolve-ci-diff-range.test.sh \
            scripts/check-vercel-deployment-drift.sh scripts/__tests__/check-vercel-deployment-drift.test.sh \
            scripts/deploy-drift-dispatch.sh scripts/__tests__/deploy-drift-dispatch.test.sh \
            scripts/check-suite-wiring.sh scripts/__tests__/check-suite-wiring.test.sh \
            scripts/generate-wasm-manifests.sh scripts/__tests__/generate-wasm-manifests.test.sh \
            scripts/assert-vercel-engine-manifest.sh scripts/__tests__/assert-vercel-engine-manifest.test.sh \
            scripts/__tests__/wasm-variant-integrity.test.sh \
            scripts/alias-wasm-cdn-version.sh scripts/__tests__/alias-wasm-cdn-version.test.sh \
            scripts/post-deploy-health-check.sh scripts/__tests__/post-deploy-health-check.test.sh \
            scripts/post-deploy-capability-matrix-check.sh scripts/__tests__/post-deploy-capability-matrix-check.test.sh \
            scripts/post-deploy-docs-check.sh scripts/__tests__/post-deploy-docs-check.test.sh \
            scripts/cd-rolling-release.sh scripts/__tests__/cd-rolling-release.test.sh \
            scripts/ci-tree-already-validated.sh scripts/__tests__/ci-tree-already-validated.test.sh \
            scripts/engine-wasm-cache-key.sh scripts/__tests__/engine-wasm-cache-key.test.sh \
            scripts/resolve-ci-wasm-artifact.sh scripts/__tests__/resolve-ci-wasm-artifact.test.sh \
            scripts/check-source-encoding.sh scripts/__tests__/check-source-encoding.test.sh \
            scripts/__tests__/claude-refs-resolve.test.sh \
            scripts/__tests__/e2e-tag-routing.test.sh \
            scripts/windows-suite-part.sh scripts/__tests__/windows-suite-runner.test.sh \
            scripts/__tests__/lib/platform.sh scripts/__tests__/platform-contract.test.sh \
            scripts/changeset-version.sh scripts/__tests__/changeset-version.test.sh \
            scripts/__tests__/pr-workitem-check.test.sh \
            scripts/__tests__/pr-workflow-concurrency.test.sh \
            .claude/skills/testing/scripts/ratchet-coverage.sh scripts/__tests__/ratchet-coverage.test.sh \
            scripts/db-migration-guard.sh scripts/__tests__/db-migration-guard.test.sh \
            scripts/neon-branch.sh scripts/__tests__/neon-branch.test.sh \
            scripts/preview-db-branch.sh scripts/__tests__/preview-db-branch.test.sh \
            scripts/assert-e2e-db-host.sh scripts/__tests__/assert-e2e-db-host.test.sh \
            scripts/check-pin-strength.sh scripts/__tests__/check-pin-strength.test.sh \
            scripts/check-fn-freeze.sh scripts/__tests__/check-fn-freeze.test.sh \
            .claude/tools/dx-audit.sh .claude/tools/__tests__/dx-audit.test.sh
      - name: Run lockfile gate test suite
        run: bash scripts/__tests__/check-lockfile-sync.test.sh
      - name: Run deploy-drift dispatcher test suite
        run: bash scripts/__tests__/deploy-drift-dispatch.test.sh
      - name: Verify executable cache and coverage artifact contracts
        run: |
          bash scripts/__tests__/install-vercel-cli.test.sh
          node --test scripts/__tests__/validate-coverage-artifact.test.mjs scripts/__tests__/install-rust-cli.test.mjs scripts/__tests__/exact-optional-property-types.test.mjs
      - name: Verify scheduled hook-test contracts
        run: node --test scripts/__tests__/hook-tests-scheduled.test.mjs
      - name: Verify the Lighthouse delta gate
        run: node --test scripts/__tests__/lighthouse-delta.test.mjs
      - name: Verify what counts as a change of numbers only
        run: node --test scripts/__tests__/number-changes.test.mjs
      - name: Run ci-success verifier test suite
        run: bash scripts/__tests__/check-ci-success.test.sh
      - name: Run agentic-config gate test suite
        run: bash scripts/__tests__/check-agentic-sync.test.sh
      - name: Run Codex CLI surface gate test suite
        run: bash scripts/__tests__/check-codex-port.test.sh
      - name: Run Copilot CLI hook gate test suite
        run: bash scripts/__tests__/check-copilot-hooks.test.sh
      - name: Run post-compaction rule-digest hook suite (here because a .claude/rules/ edit fires this job, not hook-tests)
        run: bash .claude/hooks/__tests__/inject-post-compact.test.sh
      - name: Run provider skill resolver fixtures
        run: bash scripts/__tests__/resolve-skill-path.test.sh
      - name: Run taskboard onboarding-hygiene gate test suite
        run: bash scripts/__tests__/check-taskboard-onboarding-hygiene.test.sh
      - name: Run Codex config-safety gate test suite
        run: bash scripts/__tests__/check-codex-config-safety.test.sh
      - name: Run gh-aw lock-sync gate test suite
        run: bash scripts/__tests__/check-ghaw-lock-sync.test.sh
      - name: Run vitest exit-gate test suite
        run: bash scripts/__tests__/check-vitest-exit.test.sh
      - name: Run Playwright install retry test suite
        run: bash scripts/__tests__/install-playwright-ci.test.sh
      - name: Run bounded coverage-wrapper test suite
        run: bash scripts/__tests__/run-vitest-coverage.test.sh
      - name: Run npm-audit allowlist gate test suite
        run: bash scripts/__tests__/check-npm-audit.test.sh
      - name: Run cargo-audit ignore-list test suite
        run: bash scripts/__tests__/cargo-audit-ignores.test.sh
      - name: Run security-alerts gate test suite
        run: bash scripts/__tests__/check-security-alerts.test.sh
      - name: Run workflow-failure notifier test suite
        run: bash scripts/__tests__/notify-workflow-failure.test.sh
      - name: Run cross-provider DX-audit contract test
        run: bash .claude/tools/__tests__/dx-audit.test.sh
      - name: Run OpenAPI route-sync gate test suite
        run: bash scripts/__tests__/check-openapi-route-sync.test.sh
      - name: Run changeset-packages gate test suite
        run: bash scripts/__tests__/check-changeset-packages.test.sh
      - name: Run actions-pinned gate test suite
        run: bash scripts/__tests__/check-actions-pinned.test.sh
      - name: Run native-bindings gate test suite
        run: bash scripts/__tests__/check-native-bindings.test.sh
      - name: Run bundle-size wiring test suite
        run: bash scripts/__tests__/check-bundle-size-wiring.test.sh
      - name: Run Vercel deployment-drift test suite
        run: bash scripts/__tests__/check-vercel-deployment-drift.test.sh
      - name: Run coverage-ratchet script test suite
        run: bash scripts/__tests__/ratchet-coverage.test.sh
      - name: Run production migration-guard test suite
        run: bash scripts/__tests__/db-migration-guard.test.sh
      - name: Run Neon branch-helper test suite
        run: bash scripts/__tests__/neon-branch.test.sh
      - name: Run preview-database branch-policy test suite
        run: bash scripts/__tests__/preview-db-branch.test.sh
      - name: Run E2E database host-guard test suite
        run: bash scripts/__tests__/assert-e2e-db-host.test.sh
      - name: Run ci-gate path-filter test suite
        run: bash scripts/__tests__/ci-gate-path-filters.test.sh
      - name: Run CI diff-range resolver test suite
        run: bash scripts/__tests__/resolve-ci-diff-range.test.sh
      - name: Run WASM-manifest generator test suite
        run: bash scripts/__tests__/generate-wasm-manifests.test.sh
      - name: Run Vercel engine-manifest assertion test suite
        run: bash scripts/__tests__/assert-vercel-engine-manifest.test.sh
      - name: Run changeset-version wrapper test suite
        run: bash scripts/__tests__/changeset-version.test.sh
      - name: Run PR work-item check test suite
        run: bash scripts/__tests__/pr-workitem-check.test.sh
      - name: Run PR workflow concurrency test suite
        run: bash scripts/__tests__/pr-workflow-concurrency.test.sh
      - name: Run WASM variant integrity test suite
        run: bash scripts/__tests__/wasm-variant-integrity.test.sh
      - name: Run engine CDN alias test suite
        run: bash scripts/__tests__/alias-wasm-cdn-version.test.sh
      - name: Run post-deploy health gate test suite
        run: bash scripts/__tests__/post-deploy-health-check.test.sh
      - name: Run post-deploy capability matrix probe test suite
        run: bash scripts/__tests__/post-deploy-capability-matrix-check.test.sh
      - name: Run post-deploy docs MCP gate test suite
        run: bash scripts/__tests__/post-deploy-docs-check.test.sh
      - name: Run CD rolling-release helper test suite
        run: bash scripts/__tests__/cd-rolling-release.test.sh
      - name: Run CD tree-validation gate test suite
        run: bash scripts/__tests__/ci-tree-already-validated.test.sh
      - name: Run engine WASM cache-key test suite
        run: bash scripts/__tests__/engine-wasm-cache-key.test.sh
      - name: Run CD WASM artifact-reuse resolver test suite
        run: bash scripts/__tests__/resolve-ci-wasm-artifact.test.sh
      - name: Run source-encoding gate test suite
        run: bash scripts/__tests__/check-source-encoding.test.sh
      - name: Run source-encoding gate
        run: bash scripts/check-source-encoding.sh
      - name: Run agent-harness reference gate test suite
        run: bash scripts/__tests__/claude-refs-resolve.test.sh
      - name: Run E2E tag-routing gate test suite
        run: bash scripts/__tests__/e2e-tag-routing.test.sh
      - name: Run Windows suite-runner step test suite
        run: bash scripts/__tests__/windows-suite-runner.test.sh
      - name: Run platform-contract library test suite
        run: bash scripts/__tests__/platform-contract.test.sh
      - name: Run suite-wiring gate test suite
        run: bash scripts/__tests__/check-suite-wiring.test.sh
      - name: Run suite-wiring gate
        run: bash scripts/check-suite-wiring.sh
      - name: Run pin-strength gate test suite
        run: bash scripts/__tests__/check-pin-strength.test.sh
      - name: Run pin-strength gate
        run: bash scripts/check-pin-strength.sh
      - name: Run function-freeze gate test suite
        run: bash scripts/__tests__/check-fn-freeze.test.sh
      - name: Run function-freeze gate
        run: bash scripts/check-fn-freeze.sh
STEPS_EOF
readonly expected_steps_3
assert_steps_block "${lst_block:-}" "ci.yml lockfile-sync-tests job steps:" "${expected_steps_3%$'\n'}"

IFS= read -r -d '' expected_steps_4 <<'STEPS_EOF' || true
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - name: Verify all required gates passed
        env:
          NEEDS_JSON: ${{ toJSON(needs) }}
        run: bash scripts/check-ci-success.sh
STEPS_EOF
readonly expected_steps_4
assert_steps_block "${ci_success_block:-}" "ci.yml ci-success job steps:" "${expected_steps_4%$'\n'}"

# --- the two UNCONDITIONAL gate jobs (#9740) --------------------------------
#
# Both were promoted into the required `CI Success` aggregate through
# `check_unconditional`, which asks only "did this job succeed". A job whose
# gate step is removed, commented out or given `if: false` still concludes
# SUCCESS, so that question is satisfied while the work never happens. The
# per-job pins in check-portable-paths.test.sh and check-ci-success.test.sh
# catch a full neuter, a duplicate `run:` key and a step-level `if:` — but a
# PARTIAL neuter, removing ONE step of two and leaving the other, keeps every
# one of them green. Measured: commenting out board-verdict-tests' suite step
# left `check-ci-success.test.sh` reporting "All tests passed".
#
# This is the assertion that closes it, and it is the one this repo already
# uses for five other gate-bearing jobs: pin the step block LINE FOR LINE, so
# removing, renaming, reordering or adding a step is a diff to the literal
# below and a reviewer sees it.
ci_pp_block="$(awk -v re="$job_key_re" '/^  portable-paths:/{f=1} f{print} f && $0 ~ re && !/^  portable-paths:/{exit}' <<<"$ci_exec")"
readonly ci_pp_block

IFS= read -r -d '' expected_steps_pp <<'STEPS_EOF' || true
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - name: Test the portable-paths gate's decision logic
        run: bash scripts/__tests__/check-portable-paths.test.sh
      - name: Shellcheck the gate and its suite
        run: shellcheck -x scripts/check-portable-paths.sh scripts/__tests__/check-portable-paths.test.sh
      - name: Check for machine-local absolute paths in tracked files
        run: bash scripts/check-portable-paths.sh
      - name: Test the symlinks gate's decision logic
        run: bash scripts/__tests__/check-symlinks.test.sh
      - name: Shellcheck the symlinks gate and its suite
        run: shellcheck -x scripts/check-symlinks.sh scripts/__tests__/check-symlinks.test.sh
      - name: Check that every tracked symlink resolves to a tracked file
        run: bash scripts/check-symlinks.sh
STEPS_EOF
readonly expected_steps_pp
assert_steps_block "${ci_pp_block:-}" "ci.yml portable-paths job steps:" "${expected_steps_pp%$'\n'}"

ci_bvt_block="$(awk -v re="$job_key_re" '/^  board-verdict-tests:/{f=1} f{print} f && $0 ~ re && !/^  board-verdict-tests:/{exit}' <<<"$ci_exec")"
readonly ci_bvt_block

IFS= read -r -d '' expected_steps_bvt <<'STEPS_EOF' || true
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - name: Board verdict decision logic
        run: bash scripts/__tests__/board-verdict.test.sh
      - name: Shellcheck the verdict scripts and the suite
        run: shellcheck -x scripts/board-verdict.sh scripts/post-board-verdict.sh scripts/__tests__/board-verdict.test.sh
STEPS_EOF
readonly expected_steps_bvt
assert_steps_block "${ci_bvt_block:-}" "ci.yml board-verdict-tests job steps:" "${expected_steps_bvt%$'\n'}"

# ci-gate's detect step: the one block that decides whether the caller above
# runs at all. `any_code=false` is a one-token edit that skips every npm audit
# on the PR path with the suite green and the required check green (round 26).
IFS= read -r -d '' expected_steps_5 <<'STEPS_EOF' || true
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          fetch-depth: 0
      - name: Resolve diff range
        id: refs
        env:
          EVENT_NAME: ${{ github.event_name }}
          PR_BASE_SHA: ${{ github.event.pull_request.base.sha }}
          PR_HEAD_SHA: ${{ github.event.pull_request.head.sha }}
          PUSH_BEFORE_SHA: ${{ github.event.before }}
          PUSH_HEAD_SHA: ${{ github.sha }}
          DISPATCH_SHA: ${{ github.sha }}
          DEFAULT_BRANCH: ${{ github.event.repository.default_branch }}
          GH_TOKEN: ${{ github.token }}
        run: bash scripts/resolve-ci-diff-range.sh
      - name: Detect changed paths
        id: changes
        env:
          BASE_SHA: ${{ steps.refs.outputs.base-sha }}
          HEAD_SHA: ${{ steps.refs.outputs.head-sha }}
          PROVEN: ${{ steps.refs.outputs.proven }}
          NUMBERS: ${{ steps.refs.outputs.numbers }}
        run: |
          CHANGED=$(git -c core.quotePath=false diff --no-renames --name-only "$BASE_SHA" "$HEAD_SHA")
          web=false; web_build_inputs=false; engine=false; mcp=false; ci=false; docs=false; design=false; hooks=false; deps=false; agentic=false; onboarding=false; codex=false; ghaw=false; api=false; skills=false; observatory=false; player=false
          echo "$CHANGED" | grep -qE '^web/|^docs/capability-matrix\.md$' && web=true
          echo "$CHANGED" | grep -qE '^web/|^packages/ui/|(^|/)package\.json$|^package-lock\.json$|^\.node-version$|^\.github/workflows/quality-gates\.yml$|^scripts/(__tests__/)?lighthouse-delta\.|^\.lighthouserc\.js$' && web_build_inputs=true
          echo "$CHANGED" | grep -qE '^engine/|^\.transform-gizmo-fork/' && engine=true
          echo "$CHANGED" | grep -q '^mcp-server/' && mcp=true
          echo "$CHANGED" | grep -qE '^\.github/workflows/|^scripts/|^package\.json|^package-lock\.json|^\.claude/skills/.*/scripts/|^\.lighthouserc\.js$|^(apps/docs|mcp-server|packages/ui|web)/tsconfig\.json$' && ci=true
          echo "$CHANGED" | grep -qE '^apps/docs/|^mcp-server/manifest/|^web/src/data/commands\.json$|^docs/capability-matrix\.md$|^web/src/data/commandIndex\.json$' && docs=true
          echo "$CHANGED" | grep -qE '^apps/design/|^packages/ui/' && design=true
          echo "$CHANGED" | grep -qE '^\.claude/hooks/|^\.claude/workflows/|^\.claude/settings\.json$|^\.codex/hooks/|^tools/agentic-sync/port\.(mjs|json)$' && hooks=true
          echo "$CHANGED" | grep -qE '(^|/)package\.json$|^package-lock\.json$|^scripts/check-lockfile-sync\.sh$' && deps=true
          echo "$CHANGED" | grep -qE '^tools/agentic-sync/|^AGENTS\.md$|^\.github/copilot-instructions\.md$|^\.codex/AGENTS\.md$|^\.cursorrules$|^scripts/check-agentic-sync\.sh$|^\.claude/tools/dx-audit\.sh$|^\.claude/tools/__tests__/dx-audit\.test\.sh$|^\.claude/skills/|^\.claude/agents/|^\.claude/settings\.json$|^\.claude/rules/|^\.claude/hooks/|^\.claude/tools/|^\.claude/CLAUDE\.md$|^\.github/|^\.agents/skills/|^\.codex/|^\.mcp\.json$|^scripts/check-codex-port\.sh$|^scripts/__tests__/check-codex-port\.test\.sh$|^scripts/check-copilot-hooks\.sh$|^scripts/__tests__/check-copilot-hooks\.test\.sh$|^scripts/copilot-arch-check\.sh$' && agentic=true
          echo "$CHANGED" | grep -qE '^README\.md$|^CONTRIBUTING\.md$|^AGENTS\.md$|^GEMINI\.md$|^\.cursorrules$|^\.claude/|^\.codex/|^\.gemini/|^\.github/|^\.windsurf/|^\.agent/|^\.agents/|^docs/|^tools/agentic-sync/|^scripts/check-taskboard-onboarding-hygiene\.sh$|^scripts/__tests__/check-taskboard-onboarding-hygiene\.test\.sh$' && onboarding=true
          echo "$CHANGED" | grep -qE '^\.codex/config\.toml$|^scripts/check-codex-config-safety\.sh$|^scripts/__tests__/check-codex-config-safety\.test\.sh$' && codex=true
          echo "$CHANGED" | grep -qE '^\.claude/skills/|^scripts/check-skills\.sh$|^scripts/check-skills-baseline\.txt$|^scripts/__tests__/check-skills\.test\.sh$|^scripts/audit-pr-readiness\.ps1$|^scripts/__tests__/audit-pr-readiness\.test\.ps1$' && skills=true
          echo "$CHANGED" | grep -qE '^\.github/workflows/.*\.md$|^\.github/workflows/.*\.lock\.yml$|^\.github/aw/|^scripts/check-ghaw-lock-sync\.sh$|^scripts/get-ghaw-compiler-version\.sh$|^scripts/__tests__/check-ghaw-lock-sync\.test\.sh$' && ghaw=true
          echo "$CHANGED" | grep -qE '^web/src/app/api/|^docs/api/openapi\.json$|^docs/api/openapi-internal-routes\.json$|^scripts/check-openapi-route-sync\.sh$|^scripts/__tests__/check-openapi-route-sync\.test\.sh$' && api=true
          echo "$CHANGED" | grep -q '^tools/observatory/' && observatory=true
          player=$(node scripts/player-changes.mjs <<<"$CHANGED") || player=""
          case "$player" in true|false) ;; *) echo "::error::scripts/player-changes.mjs did not say whether the published-game player changed."; exit 1 ;; esac
          if [ "$PROVEN" = "true" ]; then player=false; fi
          engine_build=$(node scripts/engine-build-changes.mjs <<<"$CHANGED") || engine_build=""
          case "$engine_build" in true|false) ;; *) echo "::error::scripts/engine-build-changes.mjs did not say whether the engine has to be built."; exit 1 ;; esac
          if [ "$PROVEN" = "true" ]; then engine_build=false; fi
          web_tests=$web
          case "$NUMBERS" in
            versions) web=false; web_build_inputs=false; web_tests=false; mcp=false; ci=false; docs=false; design=false; player=false; engine_build=false ;;
            coverage) web=false; web_build_inputs=false ;;
          esac
          any_code=false
          if [ "$web_tests" = "true" ] || [ "$engine" = "true" ] || [ "$engine_build" = "true" ] || [ "$mcp" = "true" ] || [ "$ci" = "true" ] || [ "$docs" = "true" ] || [ "$design" = "true" ]; then
            any_code=true
          fi
          {
            echo "web=$web"
            echo "web-tests=$web_tests"
            echo "web-build-inputs=$web_build_inputs"
            echo "engine=$engine"
            echo "engine-build=$engine_build"
            echo "mcp=$mcp"
            echo "ci=$ci"
            echo "docs=$docs"
            echo "design=$design"
            echo "hooks=$hooks"
            echo "deps=$deps"
            echo "agentic=$agentic"
            echo "onboarding=$onboarding"
            echo "codex=$codex"
            echo "ghaw=$ghaw"
            echo "api=$api"
            echo "skills=$skills"
            echo "observatory=$observatory"
            echo "player=$player"
            echo "any-code=$any_code"
          } >> "$GITHUB_OUTPUT"
          echo "Changed paths detected:"
          echo "  web=$web web-tests=$web_tests engine=$engine engine-build=$engine_build mcp=$mcp ci=$ci docs=$docs design=$design hooks=$hooks deps=$deps agentic=$agentic onboarding=$onboarding codex=$codex ghaw=$ghaw api=$api skills=$skills observatory=$observatory player=$player any-code=$any_code"
          if [ "$any_code" = "false" ] && [ "$hooks" = "false" ] && [ "$deps" = "false" ] && [ "$api" = "false" ] && [ "$skills" = "false" ] && [ "$observatory" = "false" ] && [ "$player" = "false" ]; then
            echo "No relevant changes — downstream jobs will be skipped"
          fi
STEPS_EOF
readonly expected_steps_5
assert_steps_block "${ci_gate_block:-}" "ci.yml ci-gate job steps:" "${expected_steps_5%$'\n'}"

# ---------------------------------------------------------------------------
# ROUND 34 (sec-r30 F2). Every pin above compares two values, and nothing
# stopped a THIRD line from overwriting either side between the assignment and
# the comparison. The variable holding the OBSERVED text and the variable
# holding the EXPECTED text are equally good targets: set one to the other and
# the pin compares a value to itself, passing on any input. Three one-line
# neuters were measured against a clean replica of 0589e243, each taking the
# suite from RED (with a real violation planted) to 198 PASS / 0 FAIL:
#
#   scenario                                            pre-fix        post-fix
#   O1  extra real heredoc opener, NO neuter            197/1 RED      197/1 RED
#   O2  same + $expected_openers -> $suite_openers       198/0 GREEN    197/1 RED
#   O3  same + $suite_openers -> $expected_openers       198/0 GREEN    197/1 RED
#   G1  ci-gate needs-any-code falsified, NO neuter     197/1 RED      197/1 RED
#   G2  same + <expected> -> $ci_gate_outputs_blk        198/0 GREEN    197/1 RED
#
# O1/G1 are the controls that make the neuter the whole ingredient. G2 is the
# severe one: it hardcodes ci-gate's needs-any-code output to 'false', which
# makes the quality-gates caller's `if:` unsatisfiable on every PR, so the sole
# PR-path execution site of all three npm audits never runs -- and one inserted
# line puts the pin that catches it back to sleep.
#
# Fixed by marking every pin input `readonly`, which under `set -uo pipefail`
# with no `-e` is fail-closed BY PRESERVATION rather than by detection: a later
# assignment errors, does not abort, and THE ORIGINAL VALUE SURVIVES. Round 31
# established that precedent for $SELF_EXEC_FILTER; this generalizes it to every
# variable a pin reads on either side.
#
# `readonly` is then verified BY EFFECT, not by text. A pin on the spelling of
# the declarations would be the byte-pattern treadmill rounds 29 and 31 both
# measured their way off: a leading space or tab, `declare`, `typeset`, or a
# `: ;` separator all defeat a column-0 anchor, and round 31 deleted exactly
# such a pin rather than widen it a third time. Probing the effect in a
# subshell covers every spelling by construction and is non-destructive -- the
# assignment fails, so the real value is untouched, and a `readonly` line that
# is DELETED fails the probe (round 30's lesson: evidence produced by the thing
# under audit cannot fail when that thing is removed; this evidence is produced
# by the probe). Verified portable on bash 3.2.57 and bash 5.
# ---------------------------------------------------------------------------
PIN_INPUTS='qg_exec
expected_preamble_qg
qg_sec
cd_exec
expected_preamble_cd
cd_sec
cd_wasm_ifblk
cd_wasm_if_expect
ci_exec
expected_preamble_ci
ci_gate_block
ci_gate_outputs_blk
expected_ci_gate_outputs
ci_success_block
lst_block
expected_filter_body
opener_shape_fixture
opener_shape_read
suite_openers
expected_openers
expected_steps_1
expected_steps_2
expected_steps_3
expected_steps_4
ci_pp_block
expected_steps_pp
ci_bvt_block
expected_steps_bvt
expected_steps_5
SELF_EXEC_FILTER
SELF_EXEC
SELF_EXEC_DIAG
SELF_EXEC_EXPECTED_DROP
npm_argv
expected_allowlist_entries
allowlist_read_guard
PIN_INPUTS'
readonly PIN_INPUTS

# An unset name probes as MUTABLE and lands in the failure list, so a pin whose
# workflow file was missing is reported here too rather than skipped -- there is
# deliberately no "skip if unset" arm.
pin_not_ro=""
while IFS= read -r pin_v; do
  [ -n "$pin_v" ] || continue
  if ( eval "$pin_v=__probe__" ) 2>/dev/null; then
    pin_not_ro="$pin_not_ro $pin_v"
  fi
done <<<"$PIN_INPUTS"
if [ -n "$pin_not_ro" ]; then
  fail "pin-input variable(s) are not readonly, so one inserted assignment makes their pin compare a value to itself (and any input pass):$pin_not_ro"
else
  pass "all $(grep -c '' <<<"$PIN_INPUTS") pin-input variables are readonly (a later assignment errors and the original value is preserved)"
fi

# ROUND 35. `readonly` freezes, but the freeze is a SECOND statement: every
# declaration above sits on the line AFTER its assignment, so ONE line inserted
# between the two rewrites the value before it is frozen. The variable is then
# genuinely readonly (the effect probe passes, holding the wrong value) and the
# declaration text is unchanged (the drift check passes), so both halves of the
# round-34 guard report green while the pin compares a block to itself.
# Measured: a bare write of $ci_gate_outputs_blk into
# $expected_ci_gate_outputs before its `readonly` is 211 PASS / 0 FAIL,
# byte-identical to clean, against a
# violation that is 210/1 without it -- and that pin is the SOLE backstop on the
# VALUE of `needs-any-code`, the single trigger degating all three npm audits on
# the PR path.
#
# Collapsing the window (`readonly X="$(...)"`) is available only to the
# command-substitution half; a heredoc pin cannot assign and freeze in one
# statement, and routing it through a helper relocates the window into the
# helper rather than removing it. So close it by COUNT. Every pin input is
# written exactly once in this file, which makes a SECOND write -- wherever it
# sits -- not a legitimate one by construction. That converts the attack from
# "insert one subtle line" into "replace the real assignment", and for a
# heredoc pin replacing it means writing the forged expected value into the
# payload in plain sight.
#
# ROUND 39. The ROUND 35 block directly above is the hardening guide's round-36
# entry: the in-file ROUND labels lag the guide's round log by one from there
# on, and the guide is the authority on round numbers. That block implemented
# the count by matching two assignment SPELLINGS with a regex -- the two this
# file happens to use -- and the exploit is one line in a third.
# `declare X=`, `typeset X=`, `local X=`, `export X=`,
# `declare -r X=`, `printf -v X`, `mapfile`/`readarray X`, `X+=`, `let X=`,
# `(( X = ))` and `eval "X=v"` all write the variable and none of them matched.
# Measured against a clean replica of origin/main:
# a `declare` write of $ci_gate_outputs_blk into $expected_ci_gate_outputs,
# inserted before its `readonly`, scored 228 PASS / 0 FAIL, byte-identical to
# the clean control,
# against a hardcoded ci-gate needs-any-code that is 227/1 without it -- the
# same neuter round 35 was added to stop, in a spelling its regex did not know.
#
# Widening the pattern a fourth time is the treadmill rounds 29, 31 and 34 each
# measured their way off, and round 31's recorded lesson names the exit: stop
# modelling a language construct with a convenient byte pattern, and assert on
# something grammar-independent. Every DIRECT write, whatever keyword carries
# it, spells the variable's BARE NAME -- so count MENTIONS of the name instead
# of shapes of assignment. Occurrences behind `$` or `${` are reads, not
# writes, and are excluded.
#
# Each pin is mentioned exactly three times: its entry in the $PIN_INPUTS list,
# its assignment site, and its `readonly` line. The one exception is the
# collapsed form (`readonly X=<value>`, available to a pin whose value is a
# literal or a command substitution), which fuses the last two into one line
# and so is mentioned twice -- detected here rather than listed, so converting
# a pin to the collapsed form updates its own expectation and nothing else.
#
# The honest bound: this catches every direct spelling by construction, because
# a write that never names the variable cannot be a direct write. It does not
# catch an indirect one -- a `declare -n` alias, or `eval` on a name assembled
# at runtime. Like every pin here it raises cost rather than proving
# impossibility; what it does is make the cheap version red no matter which
# keyword it is written with.
#
# Count over $SELF_EXEC -- the same corpus every other pin in this file uses --
# rather than the raw file or a comment-stripped copy of it.
#
# Not the raw file, because the opener-set pin's own expected payload carries a
# de-fanged copy of every `IFS= read` opener line, so a raw-file count
# over-reports every heredoc pin and the check would fail on its own fixture.
# The filter drops heredoc payload and is itself pinned by body and by volume
# above.
#
# Not a comment-stripped copy, because a strip creates a region this count
# cannot see, and "first non-blank byte is `#`" is bash's comment grammar only
# in COMMAND position -- the same bytes inside an already-open quoted string are
# data a later `eval` can execute. Measured: a two-line insertion that parks the
# write on a `#`-leading continuation line and evals it back out scored a clean
# 228 PASS / 0 FAIL against a hardcoded ci-gate needs-any-code, and shellcheck
# had nothing to say about it. Counting the whole executable text has no such
# region, at the price of one convention -- which is the convention this file
# already keeps: a pin's name written in prose or inside a `fail`/`pass` string
# carries its `$` sigil. A bare name anywhere outside the three sites below
# inflates that name's count and reddens this check: a false FAIL, never a false
# PASS, and the remedy is one keystroke.
#
# Neighbour bytes are inspected by index, not encoded in a regex bracket class.
# The class is where the last two defects of this check lived. `\{` is not a
# bash escape sequence, so writing the class as `[^A-Za-z0-9_\$\{]` leaves the
# backslash inside the brackets where it is literal -- silently excluding `\`
# from the legal-prefix set, so `declare \X=v`, which bash executes as a plain
# assignment (verified on macOS bash 3.2.57), stopped being counted and scored a
# clean 228/0 against a hardcoded ci-gate output. And `grep -o` consumes the
# trailing delimiter it matched, so two mentions one byte apart collapse into a
# single match -- an undercount, i.e. an error in the false-PASS direction.
# Indexing has neither failure mode: it reads the two neighbour bytes directly
# and advances one byte past each hit. Note the awk classes below carry no
# backslashes at all, `$` and `{` being literal inside brackets -- that is the
# whole lesson, restated in the fix.
#
# It is a function so its semantics are asserted directly, on a synthetic
# corpus, immediately below. Both defects above were silent: each made the live
# count too LOW, which is the direction that turns a red gate green, and neither
# was visible in the suite's own output -- 228/0 either way. Exercising the
# counter only through the live corpus can never catch that, because the live
# corpus is the thing whose count is in question.
# shellcheck disable=SC2016  # awk program text: $0 is awk's, not the shell's
count_bare_mentions() {
  awk -v n="$1" '
    {
      s = $0; p = 1
      while ((i = index(substr(s, p), n)) > 0) {
        a = p + i - 1; b = a + length(n)
        before = (a > 1) ? substr(s, a - 1, 1) : ""
        after  = (b <= length(s)) ? substr(s, b, 1) : ""
        if (before !~ /[A-Za-z0-9_${]/ && after !~ /[A-Za-z0-9_]/) c++
        p = a + 1
      }
    }
    END { print c + 0 }'
}
readonly -f count_bare_mentions

# Every case below is a regression probe, not an illustration: each corresponds
# to a spelling that was, or would be, miscounted. `zz_probe` is deliberately
# not a pin name, so these fixtures do not perturb the live count above.
cm_bad=""
cm_case() { # $1 label, $2 expected, $3 corpus
  cm_got="$(count_bare_mentions zz_probe <<<"$3")"
  [ "$cm_got" = "$2" ] || cm_bad="$cm_bad ${1}(want ${2} got ${cm_got})"
}
readonly -f cm_case
# shellcheck disable=SC2016  # the corpora are literal source text, not expansions
{
cm_case bare-assign        1 'zz_probe=1'
cm_case declare-assign     1 '  declare zz_probe=1'
cm_case backslash-assign   1 '  declare \zz_probe=1'
cm_case adjacent-mentions  2 '  declare zz_probe zz_probe=1'
cm_case dollar-read        0 '  x="$zz_probe"'
cm_case brace-read         0 '  x="${zz_probe}"'
cm_case suffix-substring   0 '  zz_probely=1'
cm_case prefix-substring   0 '  my_zz_probe=1'
cm_case comment-line       1 '# zz_probe is named here'
cm_case readonly-freeze    1 '  readonly zz_probe'
cm_case printf-v           1 '  printf -v zz_probe "%s" "$x"'
}
if [ -n "$cm_bad" ]; then
  fail "the pin-write counter miscounts a known spelling, so the assertion below is weaker than it reads (case(want got)):$cm_bad"
else
  pass "pin-write counter counts every direct spelling and no read: backslash-prefixed, adjacent, \$-read, \${}-read, substring, comment, printf -v"
fi

pin_multi=""
while IFS= read -r pin_v; do
  [ -n "$pin_v" ] || continue
  n_mention="$(count_bare_mentions "$pin_v" <<<"$SELF_EXEC")"
  pin_want=3
  if grep -qE "^[[:space:]]*readonly[[:space:]]+${pin_v}=" <<<"$SELF_EXEC"; then
    pin_want=2
  fi
  [ "$n_mention" = "$pin_want" ] || pin_multi="$pin_multi ${pin_v}=${n_mention}(want ${pin_want})"
done <<<"$PIN_INPUTS"
if [ -n "$pin_multi" ]; then
  fail "pin-input variable(s) are named other than exactly once outside their list entry and readonly, so the value a pin reads is not the one this file shows at its assignment site. Budget is three bare mentions per name (list entry, assignment, readonly), two for the collapsed 'readonly X=' form; a mention in prose or in a message string must carry its sigil (name=found(want)):$pin_multi"
else
  pass "every pin-input variable is written exactly once, in any assignment spelling (no inserted line can rewrite one before its readonly freezes it)"
fi

# Cross-check the probed list against the declarations actually in the file.
# This is a DRIFT check, NOT anti-tamper, and is labelled that way deliberately:
# it keeps the list in step with the declarations as the suite grows (a new pin
# variable given a `readonly` but no list entry, or the reverse, is reported),
# but an edit that removes BOTH shrinks both sides and still matches. The effect
# probe above is what proves the surviving declarations are in force. The
# residual this cannot close: a NEW pin variable added later with neither a
# `readonly` nor a list entry is unprotected -- no assertion can know about a
# variable that does not exist yet.
#
# `readonly -f` freezes a FUNCTION, not a pin variable. Those lines get their own
# drift check below, so they are dropped here rather than polluting this set with
# a bare `-f` token and a function name.
ro_var_lines="$(grep -vE '^[[:space:]]*readonly[[:space:]]+-f[[:space:]]' <<<"$SELF_EXEC" || true)"
ro_decls="$(sed -n 's/^[[:space:]]*readonly[[:space:]]\{1,\}//p' <<<"$ro_var_lines")"
ro_names="$(tr ' ' '\n' <<<"$ro_decls")"
ro_bare=""
while IFS= read -r ro_line; do
  [ -n "$ro_line" ] || continue
  ro_bare="${ro_bare}${ro_line%%=*}
"
done <<<"$ro_names"
declared_ro="$(sort -u <<<"$ro_bare")"
expected_ro="$(sort -u <<<"$PIN_INPUTS")"
assert_block_lines_exact "$declared_ro" \
  "the set of readonly-declared names (drift check against the probed list)" \
  "$expected_ro" \
  "the probed list and the declarations have drifted apart -- a pin variable carries one without the other, so either the probe silently covers nothing or a declared name is never probed"

# Same treatment for CALLABLES. Every function this file defines is frozen with a
# `readonly -f` on the line after its definition, because a function is a hop the
# pins above do not cover: they prove what $SELF_EXEC contains, and a function is
# resolved by NAME at call time. One inserted redefinition rebinds it. The
# stealthiest target is a function the evidence flows through -- rebinding
# count_bare_mentions between its own self-test and the loop that consumes it
# makes every pin report the count it wants, so the suite scores byte-identical
# to a clean run while the audit gate is fully degated. A rebound `fail` is the
# cruder version of the same move. This is the file's own "pin every hop" lesson
# applied to callables: a self-test proves a DEFINITION, not the binding the
# consumer later resolves.
# Honest bound, same as the variable drift check above: removing BOTH a
# definition and its freeze shrinks both sides and still matches. The effect
# probe below is what proves a surviving freeze is in force.
defined_fns_raw="$(sed -n 's/^\([A-Za-z_][A-Za-z0-9_]*\)()[[:space:]]*{.*$/\1/p' <<<"$SELF_EXEC")"
frozen_fns_raw="$(sed -n 's/^[[:space:]]*readonly[[:space:]]\{1,\}-f[[:space:]]\{1,\}//p' <<<"$SELF_EXEC")"
defined_fns="$(sort -u <<<"$defined_fns_raw")"
frozen_fns="$(sort -u <<<"$frozen_fns_raw")"
assert_block_lines_exact "$frozen_fns" \
  "the set of readonly -f frozen functions (drift check against the functions defined)" \
  "$defined_fns" \
  "a function is defined without a matching 'readonly -f' freeze, or a freeze names a function that no longer exists -- an unfrozen function can be rebound by a single inserted line, which silently degates every assertion whose evidence passes through it"

# Effect probe. The drift check above only compares two lists of file text; this
# proves a freeze BINDS in the running shell. The fake prints a marker, so if the
# freeze holds bash refuses the redefinition and the call reaches the real
# function -- the marker can never appear. The positive half keeps the assertion
# non-vacuous: the capture must ALSO show the refusal and the real function's own
# output, so an empty capture from some unrelated breakage fails instead of
# passing. Runs inside a command substitution, so the attempted redefinition
# cannot escape into the rest of the suite either way.
fn_freeze_probe="$( { pass() { echo "FN-FREEZE-FAKE-BOUND"; }; pass "fn-freeze effect probe"; } 2>&1 )"
if [[ "$fn_freeze_probe" == *"FN-FREEZE-FAKE-BOUND"* ]]; then
  fail "a 'readonly -f' freeze does not bind: redefining pass() inside the probe replaced it and the fake ran, so every function in this suite is rebindable by one inserted line despite the declarations"
elif [[ "$fn_freeze_probe" == *"readonly function"* && "$fn_freeze_probe" == *"fn-freeze effect probe"* ]]; then
  pass "'readonly -f' actually binds at runtime (a redefinition is refused and the real function still runs, not merely declared frozen in the file text)"
else
  fail "the 'readonly -f' effect probe was inconclusive -- expected both the shell's readonly-function refusal and the real pass() output, got: ${fn_freeze_probe}"
fi
# --- every unconditional job's step-block pin actually RAN --------------------
#
# `check_unconditional` in check-ci-success.sh promotes a job into the required
# CI Success aggregate on the strength of "did it succeed", which a job whose
# steps were removed still satisfies. The line-for-line pins above are what
# close that, and check-ci-success.test.sh asserts one exists per such job — by
# grepping this file, which a call wrapped in `if false` satisfies while never
# executing (found in review). This is the half that measures execution.
uncond_expected="$(grep -v '^[[:space:]]*#' "$REPO_ROOT/scripts/check-ci-success.sh" \
  | grep -Eo '^check_unconditional[[:space:]]+"[^"]+"' \
  | sed -E 's/^check_unconditional[[:space:]]+"([^"]+)"$/\1/')"
if [ -z "$uncond_expected" ]; then
  fail "no check_unconditional calls found in check-ci-success.sh — either the form was removed (and the jobs it protected are unguarded) or this cut broke; the per-job assertion below would pass having checked nothing"
else
  uncond_missing=""
  while IFS= read -r ujob; do
    [ -n "$ujob" ] || continue
    grep -qxF "ci.yml ${ujob} job steps:" <<<"$STEPS_BLOCK_RAN" || uncond_missing="$uncond_missing $ujob"
  done <<<"$uncond_expected"
  if [ -n "$uncond_missing" ]; then
    fail "step-block pin(s) did not RUN for unconditional job(s) —$uncond_missing. The call is present in this file but never executed (commented out, wrapped in a false branch, or unreached), so removing one of that job's steps is caught by nothing."
  else
    pass "every check_unconditional job's step-block pin actually ran ($(printf '%s\n' "$uncond_expected" | grep -c .) job(s))"
  fi
fi


echo ""
if [ "$FAILURES" -eq 0 ]; then
  echo "All tests passed."
  exit 0
else
  echo "$FAILURES test(s) failed."
  exit 1
fi
