# npm-audit gate — self-defense hardening log

`scripts/check-npm-audit.sh` is the allowlist-based `npm audit` gate; its
decision logic is unit-tested by `scripts/__tests__/check-npm-audit.test.sh` in
the `lockfile-sync-tests` ("CI Self-Defense Tests") job. Beyond testing the
gate's own branches, that suite pins the CI wiring that makes a red audit
actually BLOCK — because a gate that can be unwired by one line is not a gate.

This file is the log of how those pins were arrived at: each round attacked the
previous round's pins, measured what stayed green, and closed what it found. It
is kept out of `.claude/rules/gotchas.md` (which is loaded into every session)
because it is reference material for whoever next edits the gate, the suite, or
the workflows they pin — not a gotcha to carry around.

Read this before weakening, widening or removing any assertion in that suite:
most of them exist because a plausible-looking alternative was measured and
found to pass on a live neuter. The recurring shape, stated once here and
re-derived the hard way a dozen times below, is that **a pin constrains exactly
what it names** — a key set says nothing about values, a value pin says nothing
about continuations, a pin on one variable says nothing about the variable one
assignment downstream, and a check whose evidence is produced by the thing it
audits cannot fail when that thing is removed.

Every claim below was measured against a clean replica with a green control.
None of it is airtight: a coordinated edit of both a workflow and this suite
defeats any of these pins, so human review of any `ci.yml` / `cd.yml` /
`quality-gates.yml` / `scripts/` change remains the backstop. What the
automation closes is the silent single-line slip.

## What the suite pins inside the gating jobs

The suite also pins the wiring that makes a red audit actually BLOCK: no step-level `if:`/`continue-on-error:` on any audit step, no job-level `if:`/`continue-on-error:` on the quality-gates security job, and no job-level `continue-on-error:` on cd.yml's security job — cd.yml's security job legitimately carries exactly ONE job-level `if:` (main-push/workflow_dispatch only), which the suite pins to that count and to containing `refs/heads/main` rather than pinning it absent (for why every YAML-key assertion matches its key through a quote class, and the exact-line-set idiom that grew out of it, see [Aside: key spellings, and the exact-line-set idiom they forced](#aside-key-spellings-and-the-exact-line-set-idiom-they-forced)), no job-level `needs:` on EITHER security job (on quality-gates a conditional dependency like `editor-boot` would cascade-skip it and a skipped required check reads as satisfied; on cd.yml a skippable dependency like `build-wasm` — which skips on any non-engine push — would cascade-skip the audit into a deploy-through, since that job's `if:` has no `always()` to rescue it), `security` stays a flow-list element of the `needs:` lists of cd.yml's `deploy-staging` and `deploy-production`, AND each of those deploy jobs' `if:` bodies still contains the explicit `needs.security.result == 'success'` clause (deploy-staging directly, deploy-production in its `workflow_dispatch` promote branch).

The clause pin is the load-bearing half of that edge: both deploy `if:` blocks start `always() &&`, under which a FAILED dependency does not skip the dependent job — so `needs:` membership alone blocks nothing (it only makes `needs.security` resolvable), and deleting the one clause line leaves the workflow valid while a red audit no longer stops either deploy. The clause pin matches inside the cut job-level `if:` block ONLY — a needle occurrence elsewhere in the job (an `env:` value, a step name) has no gating effect and does not satisfy it — each deploy job's `if:` key is also count-pinned to exactly one (YAML keeps the last duplicate key, so an appended second `if: always()` would override the clause at runtime while the intact original block still satisfied containment) — and it proves the clause is PRESENT, not that it is EFFECTIVE: a vacuous rewrite like `(needs.security.result == 'success' || true)` still passes, since resisting that would mean parsing GitHub Actions expressions (same raises-cost-not-airtight register as the other anti-tamper checks here).

The skipped direction is covered too: `deploy-staging`'s `if:` accepts `needs.security.result == 'skipped'`, and `deploy-production` inherits that exposure on the push path (its push branch gates only on `needs.deploy-staging.result == 'success'`, never on `security` directly) — so a SKIPPED security job would satisfy both deploy gates, and the if:-count/containment and needs:-absence pins above, which keep the security job itself un-skippable, are load-bearing for the same guarantee. (`deploy-docs`/`deploy-design` are NOT audit-gated at all — pre-existing gap, tracked in PF-1011/#9030.) Both security jobs' job-level `steps:` key is count-pinned to exactly one — the severe member of the duplicate-key class: an appended second `steps:` at the end of the job replaces the ENTIRE step list under YAML last-key-wins (all three npm audits + cargo audit gone) while the job exits 0 and reports SUCCESS, not skipped, so the `CI Success` skip-based anti-tamper never fires; on cd.yml a replaced step list additionally makes `needs.security.result == 'success'` genuinely TRUE, satisfying every deploy clause pin on its own terms.

The step-scoped textual assertions can't tell which `steps:` key owns the steps they match — with exactly one, the scanned steps ARE the effective steps.

## Aside: key spellings, and the exact-line-set idiom they forced

(every YAML-key assertion in the suite — count, absence, and containment alike — matches its key through a `["']?` class, because YAML accepts a key in EITHER quote style — `"if":` and `'if':` are the same key as `if:`, and a double-quote-only class left single-quoted duplicates of every pinned key green. The same spelling class bites a SECOND construct that is easy to miss when sweeping the matchers: the awk **terminators** of the job-block cuts. A bare-only terminator (`^  [A-Za-z_][A-Za-z0-9_-]*:`) does not stop at `  'zz-decoy':`, so for a job that is LAST in the file — `ci-success` is — the cut runs to EOF and every pin beneath it reads a FOLLOWING job's keys. That is worse than a false positive: deleting ci-success's `needs:` and appending a single-quoted decoy job carrying `- quality-gates` produced a GREEN suite plus the affirmative line "ci-success still lists quality-gates in its needs: aggregate" while ci-success listed nothing (the bare-key form of the same mutation was already caught, so the quote was the entire ingredient).

Every job-level cut now shares one quote-tolerant, colon-REQUIRING terminator (`^  ["']?[A-Za-z_][A-Za-z0-9_-]*["']?[[:space:]]*:`). An intermediate round dropped the colon on the theory that inside `jobs:`, any 2-space letter-initial line IS a job key since properties sit at 4 spaces — that theory is FALSE and dropping it was a regression two review seats caught independently. YAML indentation bounds BLOCK structure, not scalars: a multi-line quoted scalar continues at ANY indentation, including less than its own key's, so `name: "trunc` / `  decoy"` puts a 2-space colonless line INSIDE the job. The colonless class matched it and TRUNCATED the cut, and every pin below then read a block missing the keys it pinned — which fails OPEN, because count pins ("exactly one `steps:`") and absence pins ("no `continue-on-error:`") are satisfied by evidence that was cut away. Strictly worse than the quoted-decoy finding above, which at least turned the required check red: here the appended duplicate `steps:` wins under last-key-wins, every audit is replaced by an echo, and the job still reports SUCCESS.

The key-level cuts elsewhere stay colonless SAFELY, and that asymmetry is why the precedent didn't transfer: they host positive containment pins, where truncation removes the NEEDLE and fails closed; only job-level cuts host count/absence pins. Because a continuation can also carry a colon (`  B: 2}`) or be spelled exactly like a bare job key (`  decoy:`), the charset alone is insufficient at any width. An intermediate round tried to close that with two SHAPE-based preconditions — every 2-space line inside `jobs:` looks like a job key, and no line opens an unclosed quoted scalar or flow collection — and both review seats breached the second one within the same round, independently and with different payloads: a backslash-escaped quote (`concurrency: "grp\"`) survives an even-parity quote count while leaving the scalar open, and an opener that isn't shaped `key: value` — a bare sequence item (`- "a`), an anchor (`&a "trunc`), a tag (`!!str "trunc`) — is never examined at all.

Each was measured live: suite green, PyYAML confirming a job with `continue-on-error: true` and its whole step list replaced. The lesson is that "does this line LOOK like a job key?" is a blacklist against unbounded YAML spellings, and three successive widenings each traded one spelling for the next. So the suite instead pins the EXACT SET of 2-space lines inside `jobs:` per workflow (11 / 14 / 22 job keys), which is spelling-independent by construction: a continuation, however opened or spelled, is a 2-space line absent from the list. It also covers the reverse direction no shape test did — respelling a REAL job key (`  "security":`) so the terminator stops matching it and the PRECEDING job's cut over-runs into it. It fails closed in every direction (a missed section anchor, an early-ended section, or a grown workflow all yield a mismatch, and an empty enumeration is refused outright rather than passing vacuously — the same discipline `check-openapi-route-sync.sh` applies to an empty route enumeration), and the section anchor is quote-tolerant to match the sibling top-level `jobs:` count pin.

That enumeration then turned out to carry the SAME defect one level up, found independently by two review seats with different payloads: the exact set was pinned, but the scan's own BOUNDARY was still inferred line by line (`awk` started at `jobs:` and stopped at the next column-0 line). A quoted scalar continues at ANY indentation INCLUDING column 0 while staying inside a nested job, so the section could be ended from inside a job body and every job key after that point simply never enumerated. At most cut sites that costs the attacker the FOLLOWING job keys and turns the suite red; in the LAST job of a file every key has already printed and the kill is FREE. `ci-success` is last in ci.yml, is a cut target, and hosts a count pin (exactly one `needs:`) that fails OPEN when its block is truncated — measured live at 146/0 green while PyYAML resolved `ci-success.needs == ['ci-gate']` with the `- quality-gates` aggregate gone.

Fixed by applying the same discipline to the boundary instead of widening the rule again: the scan now runs to EOF (no boundary rule is load-bearing at all), and the exact ORDERED set of column-0 keys is pinned per workflow (5 / 6 / 5), which inherently pins `jobs` as the LAST top-level key — the premise scanning to EOF rests on. Values are stripped (`name: CI` → `name`) so a cosmetic workflow rename stays green. The clause that used to close this sentence — "no column-0 value is load-bearing" — was FALSE, and round 34 (below) measured two column-0 payloads green against it; the key enumeration is the right shape for what it pins, but it is not a claim about the preamble's values, and `assert_preamble_lines` is what covers those. A continuation spelled exactly like a real top-level key still lands as an extra ordered element, so the comparison catches it. Cost, by design: adding, renaming or removing a job turns the suite red until the list is updated — a one-line, obviously-correct edit, and for a self-defense suite the prompt is the point. Scope, honestly: this makes the cuts' premise VERIFIED rather than assumed for these three files; it does not make line-based cutting sound in general, and like every pin here a coordinated edit of both the workflow and the suite defeats it, so it raises the cost of textual tampering without claiming to be airtight.

Two later rounds extended the same discipline in both directions. First the enumeration's own false-POSITIVE direction: an exact-set comparison mismatches on ANY cosmetic difference, so a trailing comment or trailing whitespace on a genuine job-key line (`  security:  # gate`) reddened the suite over nothing. Both are stripped before comparing — the opposite polarity from the containment assertions below, where a needle alive only inside a comment is tampering; here a comment is noise. Then the RESIDUAL this note used to record — that the pin governed the 2-space JOB-key lines only, while keys INSIDE a job were still matched by bytes through the `["']?` class — turned out to be a LIVE hole, not a theoretical one, and was closed by applying the enumeration one level deeper. YAML 1.2 resolves `\u` escapes inside double-quoted scalars, so `"\u0073teps"` and `steps` are the SAME mapping key to the parser and different byte strings to grep.

Appending `"\u0073teps":` plus one `- run: echo pwned` to quality-gates.yml's security job measured 150 PASS / 0 FAIL while PyYAML resolved that job to `steps=1` with ZERO audit steps — all three npm audits and the cargo audit replaced, the job reporting SUCCESS rather than skipped, so the skip-based anti-tamper never fires either. The plain spelling of the identical payload is RED, which is what makes the escape the whole ingredient; an escaped `continue-on-error` and an escaped `needs:` were false green the same way. Fixed by pinning the exact set of 4-space keys in every cut job block, values stripped as at column 0 — no job-level VALUE is load-bearing for THIS pin, and the ones that are load-bearing elsewhere — five of them, not the three an earlier draft of this note listed: the deploy `if:` clause, the audit `run:` lines, the caller's `uses:`, the security job's `name:` (what the branch-protection rule matches on), and ci-success's own job-level `if:` (`always()`, without which the required check SKIPS, and a skipped required check reads as satisfied) — keep their own containment assertions, so a cosmetic job rename stays green.

A 4-space continuation from a multi-line scalar carries no colon, survives the strip intact, and lands as an unexpected element; an emptied block is refused outright rather than passing vacuously. Every cut block carries it (`grep -c 'assert_job_level_keys "\$' scripts/__tests__/check-npm-audit.test.sh` — seven call sites, one of them inside the two-iteration deploy-job loop, so eight blocks; regenerable rather than a bare number, which is the discipline the `needs: [ci-gate]` figure downthread also follows), and the last one earned its place by measurement rather than reasoning: the ci.yml `quality-gates` caller looked like uniformity-only, on the theory that its `uses:` pin is positive containment and so fails closed. It does NOT — an appended escaped `"\u0075ses": ./.github/workflows/decoy.yml` repoints the reusable-workflow call under last-key-wins while the ORIGINAL `uses:` line still satisfies containment, measured green pre-fix with the sole execution site of all three npm audits pointed at a decoy. Scope, as everywhere here: spelling-independent, NOT parser-equivalent — whether GitHub's own workflow parser resolves `\u` escapes the way PyYAML does is not something this suite measures)

## Roll-call: the exact-line-set idiom, application by application

Later sections cite these by ordinal. Count from this list, never from memory or from a
locally-rebuilt "after A, B, C" clause — doing the latter is what silently spent "sixth"
and "seventh" twice each across rounds 26/30 and 29/32, in the guide prose AND in the
matching suite comments, until a docs seat grepped for duplicates. A new application
appends a row here first; the ordinal in the prose is then a lookup, not a recount.

| # | Round | Scope pinned |
|---|-------|--------------|
| 1 | — | column-0 keys of each workflow (`assert_top_level_keys`) |
| 2 | — | 2-space job-key lines (`assert_job_key_lines`) |
| 3 | — | 4-space job-level keys (`assert_job_level_keys`) |
| 4 | — | step-level keys per cut step (`assert_step_level_keys`) |
| 5 | 24 | every LINE of the four gate-bearing jobs' `steps:` lists (`assert_steps_block`) |
| 6 | 26 | `ci-gate`'s job key count + its 4-space key set |
| 7 | 29 | `needs:` VALUES on the audit's causal chain (`assert_job_level_keys` extended) |
| 8 | 30 | the executable-line filter's own body (`$SELF_EXEC_FILTER`) |
| 9 | 32 | the set of lines that can open a filter swallow (`$suite_openers`) |
| 10 | 34 | each workflow's preamble — everything above `jobs:` (`assert_preamble_lines`) |
| 11 | 34 | the set of `readonly`-declared pin-input names, against the probed list |

Rows 1-4 predate the round numbering kept in this log; their relative order is fixed by
the "after column-0, 2-space and 4-space" back-references in the sections below.

## The gate must still be INVOKED

Orthogonal to every pin above — which all cover the INSIDE of the gating job — the suite also pins that the workflow CONTAINING it is still INVOKED: `quality-gates.yml` is `workflow_call`-only and is called from exactly one place, ci.yml's `quality-gates:` job, and since cd.yml does not run on `pull_request` at all, that caller is the SOLE execution site for all three npm audits on the PR path. So the caller's JOB key is count-pinned to one, its `uses:` is pinned to `./.github/workflows/quality-gates.yml` (repointing it leaves quality-gates.yml on disk with every pin intact and auditing nothing), and its `if:` is count-pinned to one whose comment-stripped body still contains `needs-any-code` — an `if: false` there leaves the job EXISTING, so ci-success's `needs:` list still resolves and the job merely SKIPS, which `check-ci-success.sh` USED to certify green (it fails only on failure/cancelled).

PF-1010 closes that skip direction externally by adding `check_triggered "quality-gates" "needs-any-code"` to that verifier's anti-tamper map — one-armed by construction, since `needs-any-code` is the caller's sole `if:` trigger, so a docs-only PR leaves it unfired rather than false-positive. That entry is load-bearing only while the TRIGGER ITSELF is honest, which is the residual round 27 closed — and the residual is exactly the shape this whole entry keeps re-learning, one level further out: `needs-any-code` is not a fact, it is a VALUE computed by an unpinned shell block inside `ci-gate`'s "Detect changed paths" step, and `ci-gate` was not one of the four jobs whose `steps:` lists round 24 pinned. Flipping the single token `any_code=true` → `any_code=false` there measures **181 PASS / 0 FAIL**, identical to control: the caller's `if:` becomes unsatisfiable on EVERY PR, so the sole PR-path execution site of all three npm audits never runs, and `check-ci-success.sh` still exits **0** printing "All required gates passed (or were correctly skipped via path filter)".

`check_triggered()` fails closed on a REMOVED or RENAMED output but has no arm for a FALSIFIED one — a false trigger is indistinguishable from a legitimate path-filter skip, which case 56 of `check-ci-success.test.sh` deliberately asserts must pass. The stealthier spelling — deleting the `|| [ "$ci" = "true" ]` arm from the condition — measures the same and disarms only on workflow/scripts-only PRs, i.e. precisely the PRs that would carry the tamper; and since `pull_request` runs the PR's own workflow file, either mutation takes effect in the very run that should catch it. Fixed by the sixth application of the exact-line-set idiom: `ci-gate`'s job key is count-pinned, its 4-space key set enumerated (which is what closes a job-level `if:` and a `continue-on-error:` on the detect step), and its `steps:` list pinned verbatim at 52 comment-stripped lines. Its `outputs:` mapping is pinned verbatim SEPARATELY, because those entries sit at SIX spaces — below the four-space enumeration — so `needs-any-code: 'false'` would otherwise be a green one-line unwire, the same depth-of-nesting gap that recurred at column-0, 2-space, 4-space, step-key and step-line level before it.

Eight vectors red-verified against a clean replica with a green control: the value flip, the deleted `||` arm, a rewritten `echo "any-code=false"`, a later `any_code=false` appended BETWEEN the condition and the emit block (which defeats a containment pin on the condition alone — hence a line SET over the whole step), both `outputs:` spellings (repoint and duplicate key), the step `continue-on-error:`, and a job-level `if: false`. Churn cost is ~zero by construction: the suite already pins ci.yml's exact job-key list, so adding a new CI gate already reddens it and the detect step is edited in the same commit. The same entry closes a SECOND one-line unwire, the cheaper one, which no pin covered and which the note previously here got WRONG: deleting `- quality-gates` from ci-success's own `needs:` block list is valid YAML with no dangling reference — the caller still runs, the required aggregate just stops observing it, so a red audit leaves "CI Success" green. (The old claim — "deleting the caller job outright needs no pin: ci-success still lists it in `needs:`, a workflow validation error" — was false reasoning that reached a true conclusion by luck; caller deletion is caught by the caller job-key count pin, and an absent job is flagged by the verifier ONLY for jobs its map lists. The suite now also pins ci-success's job-key count, its single `needs:` key, and `- quality-gates`'s membership in that list.) `ci-success` additionally carries the job-level `steps:` count pin the three audit-bearing jobs already had, plus a containment pin that its single `run:` scalar still invokes `check-ci-success.sh` (a replaced-but-single `steps:` list is the next spelling after the duplicate-key one).

It was the ONLY block-cut job without that pin, and it is the job that RUNS the verifier every other pin here leans on for runtime enforcement: three appended lines replace its step list under last-key-wins, and because its `if: ${{ always() }}` keeps it running when quality-gates fails, it would execute an echo and report SUCCESS — the required check green over a red audit, with no skip for the skip-based anti-tamper to notice. The suite's OWN CI execution is pinned the same way: the `lockfile-sync-tests` job's suite-run step (`Run npm-audit allowlist gate test suite`) and shellcheck step are each cut via `step_block` and carry the full triple — no step-level `if:`, no `continue-on-error`, exactly ONE `run:` key (an appended `run: true` executes INSTEAD of the suite under last-key-wins, and for `pull_request` events GitHub runs the PR's workflow file, so the mutation takes effect in the very run that should catch it — the one pin whose failure makes every other green prove nothing) — plus containment: the suite-run step's single `run:` line is whole-line-anchored to `bash scripts/__tests__/check-npm-audit.test.sh`, and the shellcheck needle (gate + suite paths) is scoped to the `run:` SCALAR cut, not the step block, so an `env:`-value smuggle inside the same step can't satisfy it (this proves the needle sits in the executable scalar, NOT that shellcheck semantically lints it — same present-not-effective residual as the deploy clause pin).

The auditing job itself (`lockfile-sync-tests`) carries the same job-level pins it enforces on its targets — exactly one job-level `steps:` key and no job-level `continue-on-error:` (either neuter leaves the job reporting SUCCESS, not skipped, so the skip-based anti-tamper never fires); its legitimate job-level `if:` (the ci-gate trigger) is deliberately NOT count-pinned, since an appended `if: false` SKIPS the job — which the `CI Success` verifier genuinely catches — and an appended `if: true` only widens when the job runs.

## Duplicate-key hierarchy: job keys, and the `jobs:` key itself

Topping out the duplicate-key hierarchy, EVERY job the suite block-cuts is count-pinned to exactly one definition — as first shipped that was five (`security` in quality-gates.yml and cd.yml, `deploy-staging`/`deploy-production` in cd.yml, `lockfile-sync-tests` in ci.yml), and later rounds added `ci-gate` (round 27), ci.yml's `quality-gates` caller and `ci-success` (both described in their own sections above), so the count and the cut count move in lockstep by design: `grep -cE '_count="\$\(grep -cE "\^  \[' scripts/__tests__/check-npm-audit.test.sh` gives the call sites (seven, one looping twice → eight pins), against `grep -c 'v re="\$job_key_re"'` for the cuts (also seven, same loop). A block-cut job with no count pin is the gap this section exists to prevent, so keep them equal. The pin: every job-block cut anchors on the FIRST `^  <job>:` match, so an appended duplicate job at end of file would replace the whole job under last-key-wins (display name preserved, job reports SUCCESS) while every pin read the dead first block — on cd.yml additionally making `needs.security.result == 'success'` genuinely TRUE for a replaced security job, and a replaced DEPLOY job simply deploys with no `needs:` and no gating clause at all (cd.yml runs on push to main, so no required-check absence backstops it). The level above the job keys — the top-level `jobs:` key itself — is count-pinned in all three workflows too: an appended second `jobs:` mapping replaces EVERY job under last-key-wins while all job-key pins read the dead first mapping, and an earlier "fails closed on its own (it collapses every job)" self-defeat argument was tested and rejected — the collapse is real, but what survives it is the attacker's choice (a replacement re-declaring only ungated deploy jobs left the suite green pre-pin), not a fail-closed property of YAML. (Duplicate-key mutations of every flavor above are flagged by actionlint, which IS now wired into CI as the required `actionlint` job (#8719) over ci.yml, cd.yml and quality-gates.yml — but it runs from the same PR-controlled ci.yml and can be neutered by the same last-key-wins mutation on its own lint step, so these pins stay as the independent backstop (see "Sibling suites: the duplicate-key count pin"); last-key-wins is verified against a real YAML parser plus the documented duplicate-`env:` precedent above, not against GitHub's own workflow parser.)

## Comment stripping has two opposite polarities

Every containment-style positive assertion runs on a trailing-comment-stripped copy of its line — the strip does NOT require whitespace before the `#`, because in YAML flow context `]#` still opens a comment — since a needle alive only inside a YAML trailing comment (`needs: [...] # [security]`, `needs: [...]# [security]`, `if: false # refs/heads/main`) is tampering, not wiring.

## Exact line sets, level by level

The exact-set enumeration then went one layer deeper AGAIN, for the same reason and with the same result — assume this pattern recurs at any level a pin matches key names by bytes. Every STEP-scoped pin (the `if:`/`continue-on-error:` absence checks, the `run:` count, the whole-line containment) still matched through the `["']?` class, so the escape class closed at job level was live one level below it, inside the very steps this gate's payload runs in. Appending `"\u0072un": echo pwned` to ci.yml's ci-success verify step measured 160 PASS / 0 FAIL while PyYAML resolved that step's effective `run:` to the echo — the required check's OWN verifier replaced, job still reporting SUCCESS. Escaped `if` and escaped `continue-on-error` were false green the same way, at all NINE cut step sites (the six audit steps — three per security job, not two — plus ci-success's verifier and the suite's own two CI steps; an earlier revision of this sentence said "seven" with a parenthetical summing to eight, and dropped ci-success's verifier, the most security-relevant of the nine since it runs the sole required check's verifier and was the very step the preceding sentence's own payload targeted).

Fixed by `assert_step_level_keys`, the fourth application of the idiom after column-0, 2-space and 4-space: the exact set of `      - name`-style and 8-space key lines per cut step, values stripped. Four PLAIN step-level payloads on ci-success were red-verified alongside it, each previously green at 150 PASS / 0 FAIL and PyYAML-confirmed live — a duplicate `run:` (last-key-wins, original line still satisfying containment), the same needle smuggled into an `env:` block scalar with `run:` rewritten, a step-level `continue-on-error: true`, and a step-level `if: false`. Count-before-containment ordering is what makes this shape airtight rather than merely deeper: any line that can satisfy the whole-line-anchored `run:` containment is a strict SUBSET of the `run:`-key count regex, so an `env:` smuggle bumps the count to 2 and fails there first, and with the count at 1 the scanned line IS the effective one.

Suite 157 → 169 PASS. Then the class moved OFF the key axis entirely, which no depth of key enumeration could ever have seen. YAML continues a PLAIN scalar onto any line indented deeper than its key and folds the newline to a space, so inserting `          || true` (10 spaces) directly under a step's `run:` line makes the effective command `bash scripts/check-npm-audit.sh . || true` while the `run:` line stays **byte-identical** — the whole-line-anchored containment still matches, the `run:`-key count still reads 1, and the line was never examined because it is not key-shaped. The class is live at ALL NINE cut step sites — quality-gates.yml's three audit steps (web, mcp-server, root), cd.yml's three, ci-success's verifier, and the suite's own two CI steps — which is the number that governs the pin's coverage obligation. Round 21 measured five of them, each **169 PASS / 0 FAIL**, PyYAML confirming the folded value (two of quality-gates.yml's three audit steps, cd.yml's root audit step, ci-success's verifier, and the suite's own CI run step); the test seat later measured all nine and found every one live, so the five was a sample, never the blast radius.

The effect is identical to `continue-on-error: true` — the very thing the suite pins the ABSENCE of at each of those steps — reached through the value instead of a key; on cd.yml it is worse than non-blocking, since the security job genuinely exits 0 and `needs.security.result == 'success'` becomes true on its own terms, so both deploy jobs proceed past a red audit. Width adjustment cannot close it: indentation is the attacker's free choice (10, 12 and 14 all parse and all measured 169/0; only 8 is caught, and an 8-space continuation is invalid YAML GitHub would reject anyway — a void case). Fixed by enumerating the exact set of LINES rather than keys: key lines stay value-stripped so a cosmetic step rename is still green, and every other non-empty line is listed VERBATIM, so a continuation lands as an unexpected element at ANY indentation because it is a line that was not there before. Bonus coverage the key-set form missed — verbatim listing also pins the two real non-key lines, the shellcheck step's `run: |` body and ci-success's `NEEDS_JSON: ${{ toJSON(needs) }}`, so rewriting the verifier's INPUT to something it reads as "no jobs" is caught too.

The same continuation arm was added to ci-success's own job-level `if:` pin (its cut block must be exactly one line) so the round's new pin did not ship with the defect it was written to fix.

## The general lesson: an enumeration of KEYS says nothing about VALUES

The general lesson, which is why this recurred at four successive levels: an enumeration of KEYS constrains which keys exist and says NOTHING about what they are worth, so wherever a VALUE is load-bearing, a containment pin on its line does not prevent that value being EXTENDED from the line below it.

## Scope of line enumeration, as first shipped

Scope, deliberately: line enumeration is applied at step level and to that one `if:`, NOT at job level — the job-level load-bearing values are the deploy/ci-success `if:` clauses (whose pins already claim PRESENT-not-EFFECTIVE, so a continuation falls inside a stated residual) and the caller's `uses:` (a folded path stops resolving and the workflow fails to load — fails CLOSED), and cd.yml's deploy `if:` blocks are legitimately multi-line; logged on PF-1012 so the decision is revisited rather than inherited. Suite 169 → 170 PASS.

## …and why that scope was wrong

That scope decision was WRONG and measurement overturned it in the next round, which is the sharpest lesson in this whole entry: **a stated limitation only covers what its REASON covers.** "PRESENT-not-EFFECTIVE" is true of a REWRITE and says nothing about a CONTINUATION. cd.yml's deploy `if:` is a `|` LITERAL block scalar, so appending `      || true` beneath it extends the block's VALUE — every original line, `needs.security.result == 'success'` included, stays byte-identical while the guard resolves to `... || true`. Measured GREEN at 170/0 at BOTH deploy jobs, i.e. a red audit deploys to production. Count pinning is provably insufficient here, unlike at step level: rewriting the LAST clause line to `(...) || true` keeps the line count identical AND leaves the security containment intact, so both deploy `if:` blocks are pinned VERBATIM. The `uses:` exemption was unmeasured assumption too — inserting `      decoy.yml` folds the caller's path to `./.github/workflows/quality-gates.yml decoy.yml` at 170/0 green (whether GitHub's loader then fails closed was never tested, and "it probably fails closed" is not a pin), so its cut block is count-pinned to exactly one line.

These blocks get NO value or comment stripping, the opposite of the step-level enumeration: inside `if: |` every line IS the load-bearing value and a `#` is literal scalar content, not a comment.

## Steps the pins never named

The round after that moved the class OFF the value axis as well, to the one thing every pin so far had in common: each scopes to a block it NAMES — the three audit steps, the verifier step, the two self-defense steps. The security job's OTHER steps (`- uses: actions/checkout`, `- uses: actions/setup-node`, both `- run: npm ci`) were unconstrained, and two one-line payloads ran arbitrary code BEFORE the first audit at 170/0 green in BOTH workflows: an ADDED step whose `run:` writes `exit 0` over `scripts/check-npm-audit.sh` (PyYAML placed it at step 3, audits at 4/6/7), and an EXTENDED existing `- run: npm ci && printf 'exit 0\n' > scripts/...` (step count unchanged at 11). No new key, no escape, no continuation, no duplicate — every pin was sound and simply never looked at the line, which made the boundary inconsistent with the suite's own threshold, since `continue-on-error: true` and `|| true` are both pinned against and both MORE conspicuous than editing an `npm ci` line.

Fixed by pinning every LINE of all four gate-bearing jobs' `steps:` lists (both `security` jobs, `lockfile-sync-tests`, `ci-success`) — the fifth application of the exact-line-set idiom after column-0, 2-space, 4-space and step level — which closes added, extended, removed and reordered steps in one move. It also SUBSUMES the `$NPM_AUDIT_CMD` needle scan for those four jobs: that scan is a literal `grep`, so `NPM_AUDIT_$(printf CMD)=... >> "$GITHUB_ENV"` carries no match and was likewise green; an exact line set cannot be obfuscated past, because the line is unexpected whatever it spells. The scan stays as the broader net (every job in both workflows, where the pin covers four), but it is no longer the only thing between the seam and the audit — and since `$GITHUB_ENV` propagates only within its own job, pinning the two security jobs closes that vector for the audits. Residual, stated in-code: these blocks are read from the comment-stripped copy every sibling assertion reads, so a full-line `#` is invisible to the pin — which is a comment to YAML and to the shell of a `run:` body alike.

## `environment:` on the deploy jobs

The last member of the family sits outside the audit chain but on the same door: `environment:` on cd.yml's two deploy jobs names the GitHub Environment carrying the required reviewers, wait timers and branch policies, and a deeper-indented line under `name: production` folds the plain scalar to `production decoy` — GitHub creates an unknown environment ON DEMAND with NO protection rules, so the deploy proceeds unreviewed while every line stays byte-identical (170/0 green pre-pin, PyYAML-confirmed). Pinned verbatim plus a count pin on the key. The `rollback` job of `rollback-production.yml` has the same shape but is not a job the suite cuts — logged on PF-1012.

## Portability trap: bash 3.2 heredocs

**Portability trap when writing these expected sets:** bash 3.2 (what macOS ships) silently drops a trailing `\` + newline from a QUOTED heredoc read through command substitution, so `EXPECTED="$(cat <<'EOF' ...)"` spliced the shellcheck step's continuation lines into one and the pin failed locally while it would have passed on a runner's bash 5 — feed the heredoc to `IFS= read -r -d ''` instead (byte-exact on both; `IFS=` is required or the first line's indentation is trimmed). Suite 170 → 181 PASS.

## Rounds 27-29: defects in the suite's own machinery

Two later rounds closed defects in the suite's OWN machinery rather than in what it pins, and both are the same lesson at different depths. Round 27 had scoped the suite's two SIGPIPE hygiene locks to a heredoc-filtered copy so fixture PAYLOAD could not trip them — but the filter treated ANY line matching `<<[ \t]*'IDENT'` as an opener, so a leading-`#` COMMENT carrying the token, or the same token inside an ordinary double-quoted STRING, opened a swallow bash never performs, and a delimiter that never reappeared alone swallowed to EOF. It was LIVE, not theoretical: the comment above the `expected_steps_1` fixture spells that fixture's own delimiter, and it hid the 39 lines after it — including a real opener — from both locks, so the committed file already mis-parsed itself while its comment claimed no executable line could hide behind the filter. Fixed by recognizing only line SHAPES that are unambiguously real openers in bash, plus fail-closed arms for an unrecognized shape and for a delimiter still open at EOF; a tag whitelist would NOT have closed it, since the live mis-parse uses a legitimate tag.

Round 29 then found that the same regex was doing two jobs at once — opener DETECTOR and error TRIGGER — so every heredoc spelling outside it (`<<"IDENT"`, `<<-'IDENT'`, a bare or backslash-escaped delimiter) was INVISIBLE rather than rejected, and bash's payload for it was scanned as code; a payload line matching a recognized shape then opened a swallow in awk that bash never opens, measured GREEN at 188 PASS / 0 FAIL via three spellings, each hiding a genuine lock violation. The polarity of the whitelist was right; its INPUT was wrong. Widening the DETECTOR to every spelling bash honours moves an unmodeled form from invisible to REJECTED — the fail-closed state the design already intended — and detection runs on a copy with `<<<` here-strings stripped, which is cheaper than a preceding-character guard (measured: the extra captured character shifts awk's RSTART/RLENGTH and corrupts the tag extraction).

## The durable lesson: keep the detector separate from the trigger

The durable lesson, and why this recurred one round after the other: **a whitelist of what may open a swallow says nothing about which lines the whitelist is consulted for** — keep the detector and the trigger separate, or a blacklist with one entry hides inside the whitelist.

## Round 29: `needs:` VALUES on the audit's causal chain

Round 29 also closed the last KEY-vs-VALUE gap on the audit's own causal chain, the seventh application of that idiom: `assert_job_level_keys` proves the key `needs` EXISTS and never what it EQUALS, so `needs: [ci-gate]` → `needs: []` on ci.yml's `quality-gates:` caller (the sole PR-path execution site of all three npm audits) or on `lockfile-sync-tests` (the job that RUNS this suite — the same class as the ci-success verifier pin, where a neuter makes every other green prove nothing) leaves that job's `if:` referencing an undeclared job and the gate simply never runs; `[decoy]` and a deeper-indented continuation measured green the same way, six live vectors in all. Both edges are now count-pinned first (so the cut block IS the effective value) then pinned VERBATIM. A duplicate `needs:` key was already caught by the 4-space key enumeration — measured, not assumed. Sixteen other ci.yml jobs carry an unpinned `needs: [ci-gate]` — eighteen jobs have that exact value (`grep -cE '^    needs: \[ci-gate\]$' .github/workflows/ci.yml`), of which only the two named above are pinned, so the count is regenerable rather than a bare number that rots silently; round 29 shipped it as "fourteen", which the docs seat caught by enumeration in round 30 — the scope-out is deliberate (they are not on the audit's causal chain) and logged on PF-1012, along with the recommendation to add a PyYAML STRUCTURAL diff as a second independent layer for the load-bearing `needs:`/`if:`/`uses:` triad — partially, not strictly, better, since it trades text-pin brittleness for an unverified PyYAML-vs-GitHub-Actions parser parity assumption.

Suite 181 → 192 PASS.

## Round 30: evidence produced BY the audited thing cannot fail

Round 30 then turned the idiom on the suite's own machinery for the second and third time, in the SAME 20-line block, and each half is a distinct lesson. The first is the sharpest member of the vacuous-assertion class yet: round 27's filter self-check could not see a reversion of the FILTER. `SELF_EXEC_DIAG` is populated only from what the awk program writes to stderr, so a program carrying no stderr-writing logic can never populate it, for ANY input — the `elif [ -n "$SELF_EXEC_DIAG" ]` arm is structurally UNREACHABLE the moment the filter regresses to the pre-round-27 naive form, and what remains is incidental: whether the newly-swallowed region happens to hold a live violation for a lock below to trip on. Today it does not. Measured at the round-29 HEAD: swapping ONLY the awk body back to that form — touching nothing else, not even the surrounding `SELF_EXEC`/`SELF_EXEC_DIAG`/if-elif-else scaffold — left the suite at 192 PASS / 0 FAIL, including the very line meant to catch it; it stayed green with a hygiene violation planted inside the region that form swallows, so the reversion does not merely go unpinned, it silently RE-OPENS the comment/string/EOF hole round 27 closed; and dropping the END still-open-at-EOF arm alone was green the same way.

The degenerate `{ print }` filter is the one member of the class that already failed, and only by accident — with no swallow at all the fixture payload reaches the locks and one trips. Fixed with the eighth application of the exact-line-set idiom, count pin first (a later `SELF_EXEC_FILTER=` wins under last-assignment-wins while the pin reads the dead first one — measured green pre-fix) then the body pinned line-for-line. The generalizable rule, and the reason two consecutive rounds landed inside this one block: **an assertion whose evidence is produced BY the thing it audits cannot fail when that thing is removed** — stderr silence proves nothing about a program that has no stderr path, exactly as a count pin passes vacuously on a block the cut read nothing from. Prefer a pin whose evidence is the artifact's own text over one that consumes the artifact's output. The second half is round 29's own widening reopened one level down, and it is the clearest instance yet of **a fix that moved the boundary instead of removing it**: round 29 correctly separated the opener DETECTOR from the error TRIGGER, but kept modelling the delimiter as a C identifier in all four alternatives, while POSIX makes `here_end` an arbitrary WORD (`io_here : DLESS here_end`).

A digit-, dash- or dot-leading delimiter is honoured by bash and is not an identifier, so it was INVISIBLE to the detector — not rejected — and the round-28 exploit reproduced verbatim through the widened code. Seven spellings measured at the round-29 HEAD (bare, single-quoted, double-quoted and backslash-escaped `1ZEOF`; `<<-"1ZEOF"`; `<<'-ZEOF'`; `<<'.ZEOF'`), each GREEN at 192 PASS / 0 FAIL, each `bash -n` clean, each with its hidden lock violation EXECUTING at runtime while absent from the filtered copy, neither fail-closed arm firing, and the affirmative "parsed every heredoc opener" PASS still printing; opening the swallow early dropped 410 lines from the locks' scope, still green. Fixed by deriving the class from the grammar instead of enumerating it — a WORD is everything up to the first character that ends one — which is why the in-code claim that round 29 had covered "every heredoc spelling bash honours" was itself corrected in the same commit: an enumeration that calls itself exhaustive is the thing to distrust.

All five literal `<<` in the awk program must be respelled `[<][<]` alongside it or the widened pattern matches the program's own source lines and self-trips (measured: partial respelling gives 191/1 on an otherwise clean tree). Every one of the seven is now RED with the shape diagnostic, while the same violation planted with no swallow at all stays RED via the lock itself — the control that keeps those rows from being vacuous. Suite 192 → 194 PASS.

## Round 31: pin the link the evidence flows THROUGH

Round 31 then closed the last two members of the family, both again in the suite's own machinery, and both are one lesson stated twice. First: **a pin protects the link it NAMES, not the link the evidence flows through.** Round 30 pinned `$SELF_EXEC_FILTER`, but the two hygiene locks read `$SELF_EXEC`, one assignment downstream, and THAT hop had no pin — a single `SELF_EXEC="…"` inserted after the assignment measured 194 PASS / 0 FAIL, `bash -n` clean, with a planted hygiene violation executing at runtime and both affirmative pin lines still printing (the `-z` arm is satisfied by any non-empty string, and `SELF_EXEC_DIAG` is computed separately from the real filter so it stays empty, so neither fail-closed arm fires). Second: that pin's own guard modelled a byte pattern rather than bash's assignment grammar — the count pin (`grep -cE "^SELF_EXEC_FILTER="`) and the body cut (`/^SELF_EXEC_FILTER='$/`) both anchor at COLUMN 0, while bash accepts an assignment with a leading space, a leading tab, under `declare`, under `typeset`, or after a `: ; ` separator.

All five respellings measured 194/0 GREEN with a naive filter in force while the column-0 baseline of the identical mutation went red, so the guard was a blacklist of one spelling. That is the fifth appearance on this branch of "a convenient byte pattern standing in for a language construct" (after `here_end`-as-C-identifier in round 29), which is why the fix stops widening patterns: the column-0 count pin and body cut are DELETED, replaced by a pin on the EFFECTIVE RUNTIME VALUE (`assert_block_lines_exact "$SELF_EXEC_FILTER" …`). Last-assignment-wins makes whatever the variable holds at the pin the program that actually ran, so every spelling is covered by construction with no grammar to model, and the count pin — which existed only to make the column-0 cut trustworthy — becomes unnecessary rather than merely widened. The downstream hop is closed by a VOLUME pin on `$SELF_EXEC` (`total - kept == SELF_EXEC_EXPECTED_DROP` — read the constant in the suite, never a number quoted in this guide: it counts heredoc payload lines, so every round that adds a fixture recomputes it, and it has already moved 326 → 361 → 472), which is evidence that is the artifact's own text rather than output consumed from the audited program — round 30's own lesson applied to round 30's own blind spot.

`readonly SELF_EXEC_FILTER` / `readonly SELF_EXEC SELF_EXEC_DIAG` is layered on as a CONTROL, not as the fix: under `set -uo pipefail` with no `-e` a later assignment errors, does not abort, and the ORIGINAL VALUE IS PRESERVED, so every reassignment vector is a no-op — fail-closed by preservation rather than by detection. Verified in two batteries of six vectors plus a clean control each (fix as written; then again with BOTH `readonly` lines deleted): all twelve vectors RED, both controls GREEN, which is what proves the two pins are the detection layer and `readonly` is defence in depth. Honest detail: the downstream-overwrite payload lands between the DIAG assignment and the `readonly` line, so `readonly` never covers it in either battery — the volume pin catches it both times. Suite stays at 194 PASS / 0 FAIL (one assertion removed, one added).

## Round 32: the filter's INPUT

Round 32 then closed the last member of the family, and it is the same lesson as round 31 reached from the opposite direction: **round 31 pinned what the filter IS; round 32 pins what the filter is CONSULTED FOR.** Round 30's heredoc shape whitelist is LINE-LOCAL and bash's parse is not — whether `<<'JSON'` is a redirection depends on quoting state carried in from earlier lines — so a line can match a listed opener shape byte-for-byte while being pure string content to bash, which makes the in-code claim that "a shape is only listed here if a line matching it IS a heredoc opener, which is what makes the exclusion provable rather than assumed" false as applied. The exploit is one contiguous insertion touching no existing line: an assignment spanning three lines (the quote inside `<<'` closes the string the first line opened), then the hidden code, then a real heredoc whose terminator also closes awk's phantom swallow — `bash -n` clean, balanced to both readers, and the region between is dropped from `$SELF_EXEC` so both hygiene locks scan past it.

The security seat measured it at 976e3f3c, which PREDATES round 31's volume pin, so it was re-measured at HEAD before being accepted OR dismissed — and the result split the difference, which is why re-measuring rather than guessing is the rule: the volume pin DOES fire on the mutation as written (dropped 365 vs the 361 pinned at that round), but that is arithmetic, not detection. One extra line recomputing the expected drop restores **GREEN 194/0 with the violation executing**, and a JSON fixture reformatted four lines shorter would compensate with no pin touched at all. So the finding stands, downgraded from a 1-line to a 2-line attack, and the durable lesson generalizes past this file: **a single number is something an attacker can recompute — prefer an exact line set over an arithmetic invariant.** Fixed by the ninth application of the exact-line-set idiom (see the roll-call above; an earlier revision of this sentence carried its own six-item "after …" list, which omitted rounds 26 and 30 and is exactly how the count drifted): the exact ORDERED set of lines that can open a swallow. Read the size out of `$expected_openers` in the suite rather than trusting a number here — every round that adds a heredoc fixture grows it, and the "34 today" this sentence originally carried was 40 six rounds later, the same way the volume constant below moved 326 → 361 → 472.

A phantom opener is by construction a line that was not in that list, so it lands as an unexpected element whatever it spells, and ordering catches the one case a set would not — a phantom spelled IDENTICALLY to a real opener, which arrives as a duplicate. No bash quoting grammar is modelled anywhere, which is the whole point: rounds 28-31 each widened a byte pattern and each was defeated by the next spelling, so the fix stops describing what an opener looks like and enumerates what the openers ARE. Two mechanical details are load-bearing. `<<` is respelled `@@` on both sides (the observed list via `sed`, the expected payload written with `@@`) so the expected list can quote the real openers verbatim without matching the shapes itself — the self-match problem that also killed the simpler idea of pinning the 14 raw-file lock-pattern matches directly, since storing them in a heredoc doubles the count.

And the two mirror patterns must spell theirs `[<][<]`, the same technique the awk program uses on its own source, or they trip the detector's fail-closed diagnostic arm. Three other alternatives were rejected on the record: tracking quoting state across lines in awk (another byte-pattern approximation of a language construct — the treadmill this branch keeps escaping); asking bash itself which lines are code (no bash facility emits a code/data line map — `bash -n` gives none, and `set -x`/`BASH_XTRACEFD` is runtime-only so it misses unexecuted lines); and quote-parity counting (already defeated by backslash-escaped quotes in round 26). Verified in two batteries of six rows each: battery A (fix as written) is clean GREEN 195/0 with every phantom RED — the exact mutation, the mutation with the volume pin compensated, a phantom spelled identically to a real opener, and a phantom using the other recognized shape; battery B (the new assertion deleted) has all three compensated rows GREEN with the violation executing, which is what proves this pin rather than the volume pin is doing the work.

Every mutant `bash -n` clean. Honest ceiling, unchanged from every pin here: any pin whose expected value lives in the same file as the payload is defeated by a coordinated same-file edit — what round 32 buys is that the attack is no longer one contiguous insertion with no existing line touched. Suite 194 → 195 PASS.

## Round 33: failure messages

Round 33 then turned the lens on the suite's FAILURE MESSAGES rather than its assertions — the first defect on this branch that costs nothing while the suite is green and everything the moment it is red. `assert_block_lines_exact` builds its FAIL text with `${BASH_LINENO[0]}` and calls the result "this assertion's call site", but read INSIDE a function that yields the line where THAT function was called, so it is right only when the caller IS the assertion. Five of the twelve callers reach the helper through the `assert_steps_block` wrapper, and all five therefore printed the wrapper's one internal line — a fixed number pointing at shared plumbing with nothing to edit there. The four sibling exact-set helpers call `fail` DIRECTLY and were always correct; only the wrapper carried the double indirection. That is the worst place in the file for it: those five pins quote whole workflow steps verbatim, action pins included, so they are the most churn-prone assertions in the suite, the FAIL a maintainer actually sees is usually MAINTENANCE rather than tampering, and the pin's whole value on a red run is naming which `expected_steps_N` literal to go edit.

Measured with two routine-shaped triggers: a step RENAME trips one pin, a Dependabot `actions/checkout` bump (46 refs rewritten across the three workflows, 5 of them inside pinned blocks) trips all five, and pre-fix every one of those six FAILs named the same wrong line. Fixed with an optional fifth parameter — the wrapper reads `${BASH_LINENO[0]}` in ITS OWN frame, where it resolves to the true assertion site, and passes it down; direct callers omit it and the default was already correct for them. Post-fix each of the five names its own site. The same round recorded that this churn is SCHEDULED and was undocumented: `.github/dependabot.yml` runs the github-actions ecosystem weekly (Mondays) over `directory: /`, and its own comment states that the hand-authored ci.yml / cd.yml / quality-gates.yml are still scanned and DO get bumped — only the generated gh-aw `*.lock.yml` files are excluded — so one checkout bump reddens all five blocks in a single PR.

Documented AT the blocks (where the now-correct pointer lands a maintainer) as maintenance with a paste-the-new-line recipe and an explicit note that the churn is the pin working as designed, never a reason to loosen it. Third, navigation: the file does have eight section landmarks spanning its full length, but they are runtime `echo "=== … ==="` headers rather than comment banners, so no comment-pattern search finds them and nothing tells a reader they exist — addressed with a MAP OF THIS FILE header naming all eight plus an ENFORCEMENT SHAPE note on why sections 4-6 are long. The map is where the round's own lesson landed: each of its three factual claims was FALSE on first writing and each was corrected only by measurement — the grep it documents self-matched (9 hits for 8 sections until anchored at column 0, since the map's own instruction line is a hit), and the case-marker range was wrong twice before enumeration gave, AS OF THAT ROUND, 1-11 in section 1 and 12-15 in section 2 with letter-suffixed 6b-6t and 9b-9c families. Those figures are a snapshot and have already drifted (rounds 34-36 added 11b, 11c and the 6u-6w cases) — the live inventory is the map header in the suite itself, which is why the map carries a grep and this log carries a date-stamped round.

A navigational aid asserting facts about a file rots exactly like any other unchecked prose, which is why the map carries no line numbers and no line count at all: the grep never rots, a number does — the same discipline that states the `needs: [ci-gate]` figure upthread as a regenerable command rather than a bare count. Worth recording alongside it, because it cuts both ways: the DX seat under-described WHERE the landmarks were while getting their COUNT right, and the pre-round measurement that dismissed the finding had the location right and the conclusion wrong ("no structural markers at all"). Re-measuring at HEAD is as necessary before DISMISSING a finding as before accepting one — here it replaced a 2,300-line banner sweep, which would have risked the round-32 opener-line set and both hygiene locks, with a 40-line header block. Suite unchanged at 195 PASS / 0 FAIL: round 33 fixes a message and adds two comment blocks, adding and removing no assertion.

## Round 34: the preamble, and the window between a pin's two operands

Round 34 moved the enumeration OUT of `jobs:` for the first time. Every level pinned so far — column-0 KEYS, 2-space job keys, 4-space job-level keys, step keys, step lines — covered what sits inside or alongside the jobs mapping, and the sentence closing the column-0 note above stated flatly that "no column-0 value is load-bearing". That was an assumption dressed as a fact, and two payloads at column 0 measured **195 PASS / 0 FAIL** green against it. The severe one wires the suite's OWN test seam into the workflow: `check-npm-audit.sh` resolves `AUDIT_CMD="${NPM_AUDIT_CMD:-npm audit --json}"` and `eval`s it, so a top-level `env:` block in quality-gates.yml setting that variable redirects all three audits — one block, above `jobs:`, invisible to every key enumeration, and the suite's scan for the seam looked only INSIDE the jobs it cut. The second is `permissions: contents: write` at the top of cd.yml, the same class one axis over. Fixed by the tenth application of the exact-line-set idiom (`assert_preamble_lines`): everything above `jobs:` pinned line-for-line per workflow, with the same fail-closed discipline the other applications carry — a missed anchor, a section that ends early, and an empty enumeration are each REFUSED rather than passed vacuously, and each of those three degenerate inputs was measured (208/4, 207/4, 207/4) rather than argued.

The round's second half is the operand-window class, and it generalizes past this file: **every pin compares two values, and until round 34 nothing stopped a third line from overwriting either one between the assignment and the comparison.** The variable holding the OBSERVED text and the variable holding the EXPECTED text are equally good targets — set one to the other and the pin passes on any input, on any tree, forever. The security seat named four variables; the class is every variable a pin reads, which is why the fix is a list rather than four `readonly` lines: all 28 pin inputs (29 at round 36) are declared `readonly`, the declared set is pinned against a probed list (roll-call row 11) so a NEW pin that skips enrolment goes red, and an EFFECT probe attempts a reassignment at runtime and asserts the original value survives. Under `set -uo pipefail` with no `-e` a `readonly` reassignment errors without aborting and the original value is PRESERVED, so the mechanism is fail-closed by preservation, the same property round 31 relied on. The drift check is text; the effect probe is behaviour — the anti-tamper layer is the probe, and the file says so rather than implying the text check is one.

## Round 35: the shipped default, and the branches no case reached

Round 35 is the round with no new pin idiom and the two most embarrassing findings on the branch, both of the same shape: **the suite had 200 assertions and had never once run the thing CI runs.** `check-npm-audit.sh` resolves its command as `AUDIT_CMD="${NPM_AUDIT_CMD:-npm audit --json}"`, and every case reached the gate through a runner that ALWAYS set the seam — so the shipped DEFAULT, the string that decides what CI actually audits, was executed by zero assertions and pinned by none. Not cosmetic on this tree: at the repo root `npm audit --json` reports 9 high rows while `--omit=dev` reports 0, because the entire high surface is eslint-family devDependencies, so a default narrowed to `--omit=dev` turns the PF-1010 root audit into a no-op. Three mutations measured **200/0 GREEN** — narrowing the default, repointing it at another package manager, and renaming the seam in the gate and the runner together (which also silently satisfies the workflow scans that grep for the literal `NPM_AUDIT_CMD`, so a scan that matches nothing waves through the `env:` entry it exists to forbid). Fixed by running the default FOR REAL: seam unset and `env -u`'d, against a shimmed `npm` first on PATH that records its argv and prints a fixture, in two cases — one proving the default runs and pinning the argv to exactly `audit --json`, one proving its OUTPUT is evaluated rather than merely produced. The pin is BY EFFECT, not by spelling, which is the distinction rounds 29-32 measured their way onto four separate times; the one text pin kept alongside is narrowly justified, because an effect probe cannot see a seam RENAME. A default pointed at some other binary needs no enumeration of binary names — it misses the shim, produces no parseable JSON, and the gate fails closed. Suite 200 → 204.

The same round covered three reachable gate branches no case had ever reached, all on the ADVISORY ID's causal chain — the `(no-url)` sentinel, the empty-id fallback beneath it, and the deliberate placement of the `seen_allowed` record BEFORE the severity gate — each measured **204/0 GREEN** when removed. Two are silent rather than loud, which is what makes them worth cases rather than coverage arithmetic: deleting the empty-id fallback keeps exit 1 and merely stops NAMING the offending row (a red gate nobody can act on), and moving `seen_allowed` inside the severity gate keeps exit 0 while firing the anti-rot note for an advisory still in the tree — telling a contributor a live waiver is "safe to prune" when npm has only re-rated it below threshold, one re-rating away from blocking with no waiver. The third is the honest one and is recorded at its real weight: dropping the `(no-url)` sentinel does not wave a row through, it trades a named exit-1 BLOCK for an unnamed exit-2 refusal, so it is a diagnostic regression, not a bypass. Suite 204 → 211.

## Round 36: `readonly` is a SECOND statement

Round 36 is round 34's own fix audited, and the lesson is narrow and sharp: **`readonly X` on the line after `X=…` freezes the value the line before it produced, so the window it appears to close is one line wide, not zero.** One inserted line between the two rewrites the value before it is frozen, and BOTH halves of round 34's guard then report green — the variable really is readonly (the effect probe passes, holding the wrong value) and the declaration text is unchanged (the drift check passes) — while the pin compares a block to itself. Measured on a replica against a real violation (ci.yml's `needs-any-code` output falsified to the literal `'false'`, which degates all three npm audits on the PR path): clean 212/0 exit 0, violation alone 211/1 exit 1, violation plus one inserted assignment line **212/0 exit 0, byte-identical to clean**. The honest bound the seat stated and the fix does not overclaim: the window is decisive only for pins that are the SOLE backstop on a fact — the same insertion against two other pin inputs left a step-removal violation red — and the ci-gate outputs pin is exactly such a backstop, the only thing pinning the VALUE of `needs-any-code`.

The obvious fix — collapse to `readonly X="$(…)"` — is available only to the command-substitution half; a heredoc pin cannot assign and freeze in one statement, and routing it through a helper RELOCATES the window into the helper rather than removing it. So the fix pins a different property, which is the transferable part: every pin input is assigned exactly once, which makes a SECOND assignment site illegitimate BY CONSTRUCTION regardless of where it sits. The suite now counts assignment sites per pin input and fails on anything but one, derived from the enrolment list so it grows with that list instead of needing an assertion per pin. That converts the attack from "insert one subtle line" into "replace the real assignment" — and for a heredoc pin, replacing it means writing the forged expected value into the payload in plain sight. **This entry originally read "regardless of where it sits *or how it is spelled*", and that half was false — see Round 39, which measured five other spellings straight through the round-36 count.** The property is the right one; the round-36 implementation of it was not general. Post-fix the third scenario is 211/1 exit 1: only the count assertion fires, because the rewrite still masks the violation pin it targets. Red is the contract; the message names the variable and its count.

One implementation detail is worth more than it looks, because the check FAILED ON ITS OWN FIXTURE first and was fixed by measurement rather than by reasoning: the count must be taken over the FILTERED copy, not the raw file. The round-32 opener-set pin's expected payload carries a de-fanged copy of every `IFS= read` opener line, so a raw-file count reports 2 for all eleven heredoc pins. A round-34-style enrolment gap surfaced in the same seat — one pin input that was neither `readonly` nor enrolled, exactly the residual round 34's own comment predicted, materialising one commit later — and the count check is the mechanism answer to that class rather than a one-off correction. Not claimed, and stated in the file rather than left to inference: the drift check's own inputs remain unpinned hops, and one of them is loop-accumulated so it can never be `readonly` at all.

The round's other half is the gate rather than the suite, and it is the fail-closed mirror of round 35's coverage finding: `check-npm-audit.sh`'s `command -v jq` guard was the one reachable branch of the gate no case reached. Two independent neuters both measured **211/0 GREEN** — deleting the guard, and flipping its `exit 2` to `exit 0` — and the second is not cosmetic: run against a critical, non-allowlisted advisory with jq off PATH, the pristine gate exits 2 and names the missing tool while the neutered one exits 0, certifying green having audited nothing. Every OTHER fail-closed exit was already covered (each flipped to `exit 0` in turn goes red), so this was the sole exception, and the structural `grep -qE 'exit 2'` pin does not cover it — that stays green while any `exit 2` survives anywhere. The case drives it for real with an unresolvable PATH and an absolute-path shell re-invocation, and asserts on the MESSAGE as well as the code, because a later fail-closed branch supplies the same 2 and would prove nothing about this guard. Alongside it, one more member of the empty-cut class that every job- and step-level cut already guards against: the pruned-waiver pin cut its input with a column-0 anchor, so indenting the allowlist declaration by ONE space yielded zero lines and the pin still printed its affirmative PASS from a body of nothing — and stayed vacuous under the exact mutation it was written to catch. It now fails closed on an empty cut, naming it. Suite 211 → 214.

## Round 37: a number nobody can grep, in a sentence written to fix a number

Round 37 is the round whose own entry was missing, which is the finding. The
guide's last section was `Round 36` while the branch was at round 37 — the
identical staleness round 36's entry was written to fix one round earlier, and
the HEAD commit of the branch was the very round that should have closed it. A
round log that documents every round except the most recent is not a log, it is
a lagging indicator, and it lags hardest exactly when a reader reaches for it:
after the newest change. This section exists because the round-38 docs seat
measured its absence rather than assumed the log was current.

The round's substantive fix was a comment that contradicted itself. The
`$suite_openers` pin (roll-call row 9) described itself as "the ninth
application of the exact-line-set idiom ... after column-0, 2-space, 4-space,
step-key, step-line and job-steps" — a six-item list under the word "ninth".
The list was rebuilt inline from memory each time it was cited, which is how
"sixth" and "seventh" each came to be spent on two different rounds. The fix is
the one the roll-call table was added for: **cite the ordinal by looking it up,
never by recounting it.** The comment now points at the table and says why the
inline list was removed, so the next editor appends a row instead of
re-deriving a sequence.

The second half is a correction to a correction, and it is recorded here at
full weight because it is the most instructive failure on the branch.
Commit `54f7eacb`'s message claimed "there is no guides index to update";
that was false, and `59ed7e5d`'s message corrected it — but stated that
`docs/_meta.json` "carries search topic entries for five". **The real count is
three.** `grep -n '"guides/' docs/_meta.json` returns five lines, of which only
three are topic entries — `guides/build-fps-game` (:126),
`guides/build-platformer` (:131) and `guides/ai-workflow` (:136). The other two
(:45, :144) are `related:` cross-references *pointing at* those entries. The
number came from counting grep hits instead of entries: the exact
grep-vs-count failure the round-33 lesson above describes, committed inside a
sentence whose entire job was correcting a different wrong claim. That is an
argument for the lesson, not against it.

The durability point is separate from the arithmetic and matters more. That
correction lived only in a commit message. "Corrected here" meant *in this
commit message* rather than in this guide — true as written, and still the
wrong place: a pushed commit message cannot be amended, is not greppable from
the guide, and is discoverable only by `git log` archaeology by someone who
already suspects there is something to find. So the count above is now stated
in a tracked file with the discriminator named, which is the whole point — a
reader can re-derive `3` from the `related:` distinction instead of trusting a
digit. **A claim with no durable home is indistinguishable from one nobody can
check.** Where a later commit message cites "the PR body" for a companion fix,
read the guide and the suite instead; the PR body is not a tracked artifact and
did not exist when that message was written.

Docs-only round: the suite is unchanged at **214 PASS / 0 FAIL**, shellcheck
clean, and the roll-call table gains no row — round 37 added no pin.

## Round 38: the pin that certified a dead gate, and a needle worth copying

Round 38 dispatched four seats. Two (architect, docs) returned FAIL; the security
and test seats were **stopped mid-review, un-returned**, when the round was cut
short — see "Where this stopped" at the end of this section. The two findings
that did land share a root cause worth naming: **a guard is only as strong as the
uniqueness of the text it looks for.** Both defects were pins that could be
satisfied by text the tamperer themselves supplies.

### The architect finding

The branch added `check_triggered "quality-gates" "needs-any-code"` to the
`ci-success` anti-tamper map. That entry is only meaningful if `needs-any-code`
is genuinely what ci.yml's `quality-gates` caller is gated on — pair it with the
wrong output and the arm never fires with the job, so the branch also added a
pin asserting the pairing. The pin was satisfiable three ways, each measured
against a caller degated to `if: false`:

| # | Vector | Why the pin passed anyway |
|---|--------|---------------------------|
| t1 | run-on cut | The awk terminator `^  [A-Za-z_][A-Za-z0-9_-]*:` is bare-key-only, so a following **quoted** key (`'command-parity':`) never terminated the block. The cut swallowed later jobs and found the needle in one of them. |
| t2 | trailing-comment survival | The strip was full-line-only and the needle was matched against the whole block, so `can-commit-ratchet: false # needs-any-code` satisfied it. |
| t3 | gate inversion | `needs-any-code != 'true'` still *names* `needs-any-code`. Any substring match passes it while the job runs only when there is **no** code change — dead for exactly the PRs it exists to gate. |

t1 and t2 came from the seat. **t3 came from re-measuring the seat's own
proposed fix**, which scoped the match to the `if:` line but kept a loose
substring needle — so it closed t1 and t2 and left t3 wide open. Applying a
review finding without re-deriving it would have shipped a pin that was still
bypassable, with a round entry claiming it was fixed.

The real root cause is sharper than "the terminator is bare-only". Twenty-five
lines earlier, the pre-existing `design-internal-gate` pin survives the **same**
run-on cut — measured, not assumed — because its needle is the whole expression
as a fixed string, `needs.ci-gate.outputs.needs-design == 'true'`, which occurs
nowhere else in the file. A run-on cut cannot manufacture a match for a needle
that unique. The new pin had reached for the bare substring `needs-any-code`
instead, which appears twice in ci.yml and, more importantly, is trivially
re-introducible by the very edit the pin exists to catch.

So the fix does not invent a third shape — it adopts the neighbour's proven one:
optional quotes in the terminator, trailing comments stripped, the needle sought
on the `if:` line alone, matched as the full `== 'true'` expression, plus a
fail-closed arm so a caller with no job-level `if:` at all can no longer read as
"trigger absent, therefore fine".

Measured with the real suite against four full repo replicas — control exit 0
(123 PASS / 0 FAIL, pin PASSes); t1, t2 and t3 each exit 1 (122 PASS / 1 FAIL),
and in every case **the failing assertion is the pin itself**, not an unrelated
one carrying it.

One nuance the seat measured and this entry preserves: `check-npm-audit.test.sh`
independently reddens t1 and t2, so CI overall never went green on them. This
was a false-green in one guard, not a live merge path. That is not a reason to
leave it. A guard that prints an affirmative PASS certifying the wiring it was
added to protect, while that wiring is dead, is worse than no guard — it
converts "unprotected" into "audited and fine".

**Lesson: pin the whole expression, not a word inside it.** A needle a tamperer
can re-introduce in a comment, a neighbouring job, or an inverted comparison is
not evidence.

### The docs finding

See Round 37 above, which is the entry that was missing when round 38 opened —
one round after Round 36 was itself written to fix exactly that staleness. The
round log has now lagged twice in three rounds, which is itself the datum: a log
maintained by intention rather than by a gate will lag. Nothing here changes
that; it is recorded so the next person weighing "should this be mechanized"
has the frequency in front of them rather than a vibe.

### What did not change

The roll-call table gains no row. Round 38 hardened an existing pin and appended
two round entries; it added no new application of the exact-line-set idiom.

### Where this stopped, and why that is the right place

Round 38 is the last round. The security and test seats were stopped mid-review
and their verdicts were never collected, so **this branch ships without a clean
sweep** — that is a deliberate, recorded decision, not an oversight.

The reason is proportionality. The change this suite defends is **two lines**: a
third `check-npm-audit.sh` invocation for the root workspace, and one entry in
the verifier's anti-tamper map. Thirty-eight antagonistic rounds accreted around
it. Every round found something real, which is exactly why the loop never
terminated on its own: the stopping rule was "all seats PASS at one HEAD", and
each fix created fresh surface for the next round to attack. A suite whose own
pins are attackable artifacts has no natural fixed point.

Round 38's own finding is the argument. The architect defect was a **false-green
in one guard, not a live merge path** — `check-npm-audit.test.sh` independently
reddened two of the three vectors, so CI never went green on them. Worth fixing;
not worth another full round to look for its successor. Whoever picks this up
should read the frequency in the round log rather than the severity of any single
entry: the marginal round has been buying smaller and smaller findings for a
fixed price for some time.

**If you are extending this suite: budget rounds against the size of the shipped
change, not the size of the suite around it.** Finding a real defect in round N is
not evidence that round N was worth its cost.

---

## Addendum (PF-1011 / #9030): extending coverage, not another round

This is deliberately **not** Round 39. Rounds 1–38 were adversarial passes over
the *same* two-line change; this entry records a **coverage extension** — new
jobs brought under the existing pins — which is the one kind of edit the closing
lesson above invites rather than warns against.

**What was uncovered.** `cd.yml` has four deploy jobs. `deploy-staging` and
`deploy-production` both named `security` in `needs:` and referenced
`needs.security.result` in `if:`, and the suite pinned both. `deploy-docs` and
`deploy-design` — each running `vercel deploy --prod --archive=tgz` against a
production Vercel project (docs.spawnforge.ai, design.spawnforge.ai) — named it
in neither. A red `check-npm-audit.sh` therefore blocked the web deploy and
shipped those two, which is the failure mode this entire suite exists to prevent,
sitting one job over from where it was being prevented.

**Why `== 'success'` and not the `!= 'failure'` idiom** used by the sibling
lint/typecheck clauses on those same lines: `!= 'failure'` fails OPEN under
exactly the tampering these pins catch. Remove `security` from the `needs:` list
and `needs.security.result` is no longer in the needs context, so it resolves to
null; `null != 'failure'` is TRUE, and with `security` gone the implicit
`success()` over `needs:` no longer covers it either — the deploy proceeds
unaudited. `null == 'success'` is false in that same scenario, so the deploy
skips loudly. That is the property the two already-gated jobs rely on, and it
also let the new arms reuse the suite's proven needs-element and if-containment
greps verbatim instead of hand-rolling weaker twins.

**Why a separate loop and not a widened one.** `assert_job_level_keys` is an
ORDERED byte-exact comparison. deploy-docs/deploy-design are
`name, needs, if, runs-on, timeout-minutes, permissions, steps`;
deploy-staging/deploy-production are
`name, runs-on, timeout-minutes, needs, if, permissions, environment, steps`.
Folding them together would fail loudly on ordering and on the absent
`environment:` key. Five pins per job: job-count, ordered job-level keys,
needs-element, if-containment, and an exact `assert_block_lines_exact` on the
`if:` block (the containment grep proves the clause is PRESENT; only the exact
pin proves nothing vacuous was appended beside it).

Each new FAIL line was red-verified by mutation before this shipped: dropping
`security` from a `needs:` list, deleting the `== 'success'` clause, appending
`|| true`, and duplicating the `if:` key each redden a specific, named arm.

**Still uncovered, filed separately:** `upload-wasm-cdn` publishes the engine
WASM to the production R2 bucket behind `engine.spawnforge.ai` with
`needs: [build-wasm]` and no security gate. Same class of defect, different
needs-graph; deliberately not folded in here.

---

## Sibling suites: the duplicate-key count pin (#9031)

The rounds above hardened one suite. The **class** of defect they kept finding —
a containment grep that stays green because the neutered line is still
byte-present — is not specific to `check-npm-audit.test.sh`. GitHub's YAML parser
keeps the **last** of two duplicate keys, so *appending* a second `run:` or a
second job-level `if:` silently replaces the effective value while the original
line remains in the file, satisfying any `grep -qF`. On the `pull_request` path
GitHub runs the PR's **own** workflow file, so such a mutation takes effect in
the very run that should have caught it. `actionlint` flags duplicate keys (1.7.11
reports e.g. `key "run" is duplicated in element of "steps" section`
[syntax-check]) and IS now wired into CI as the required `actionlint` job
(#8719), linting `ci.yml`, `cd.yml` and `quality-gates.yml`. That narrows the
gap but does not close it, so the count pins stay: actionlint covers only those
three files, and it runs from the same PR-controlled `ci.yml` — appending a
second `run:` to its own lint step replaces the lint under last-key-wins, and
nothing is left to report the duplicate. The suites remain the backstop that
does not depend on the job they would be guarding.

The canonical answer is the **count pin**: materialize the block into a variable,
`grep -c` the key anchored to its indent level, require exactly `1`, and emit a
FAIL naming the consequence. The reference implementation is
`check-npm-audit.test.sh`'s `step_block()` helper plus the count at its
`expected exactly 1` assertions.

### Where the idiom now applies

| Suite | Job / step pinned | Keys counted |
|-------|-------------------|--------------|
| `check-lockfile-sync.test.sh` | `lockfile-sync`, step *Check root lockfile is in sync with the manifests* | job-level `if:`, step `run:` |
| `check-openapi-route-sync.test.sh` | `openapi-route-sync`, step *Check OpenAPI spec is valid and in sync with API routes* | job-level `if:`, step `run:` |
| `check-ghaw-lock-sync.test.sh` | `ghaw-lock-sync`, step *Reject drift between gh-aw sources and their compiled …* | job-level `if:`, step `run:` |
| `check-native-bindings.test.sh` | every job in every `.github/workflows/*.yml` or `*.yaml` that loads a native binding: `next build`, `next dev` (including a Playwright webServer) or vitest, directly or through an npm script (derived from the workflow text, not listed; `ci.yml`, `quality-gates.yml` and `cd.yml` carry floors the derivation must still recognise — eleven, four and three as of #10222, kept in one `NATIVE_BINDING_FLOORS` table), step *Assert native swc binding survived npm ci* | step `run:` (per job); the step must carry no `if:` and must precede the job's first binding-loading step; every step that invokes the gate carries only the keys `name` and `run` (a closed set: any other key, `shell:` or `working-directory:` included, is refused by name), no step-level `continue-on-error` on it (read over the whole step, any value) and no job-level one (one exempt job, `ci.yml`'s `test-e2e-crossbrowser`, which fails as stale once it drops the key) |
| `check-ci-success.test.sh` | `design-internal-gate`, step *Test @spawnforge/ui* | job-level `if:`, step `run:` |

Each pin was red-verified by mutating the real `.github/workflows/ci.yml` —
appending a duplicate `if: false` at job level and a duplicate `run: 'true'` in
the gate step — and confirming the suite fails on **that** assertion, not an
unrelated one carrying it. The pre-existing containment checks stay green under
both mutations, which is the whole point.

### Already covered — confirmed, not fixed

These sites were audited in the same pass and already pin exactly-once or
whole-line, so they were deliberately **left alone**. Re-deriving that each time
is the expensive part; the inventory is the deliverable.

- `check-ci-success.test.sh` — the `check_triggered` anti-tamper-map assertions
  use whole-file `grep -Ec … -ge 1` with an explanatory SIGPIPE comment.
- `check-lockfile-sync.test.sh` — the ci-gate `needs-deps` output pins already
  use an exact-line-set comparison, which a duplicate cannot satisfy.
- `check-native-bindings.test.sh` — the `NATIVE_BINDINGS_*` seam scan and the
  `continue-on-error` shadow check are whole-file counts, not containment.
- `check-actions-pinned.test.sh` and `check-changeset-packages.test.sh` — their
  workflow assertions match full pinned SHAs / full package lists, which are not
  re-introducible by an appended duplicate.

### Two constraints that shaped the implementation

**Anchor the indent.** Job-level keys sit at exactly 4 spaces. An any-indent
`if:` count false-fails on `design-internal-gate`, which carries a *legitimate*
step-level `if: steps.ui-cache-design.outputs.cache-hit != 'true'` at 8 spaces.
Step `run:` counts must therefore be scoped to a step cut, not to the job block.

**The step cut needs three guards, not one.** The reference `step_block()` stops
only at the next `^      - `. Three of the five gate steps are the **last** step
in their job, where the next line is the following job's 2-space comment header.
The shape used here adds a second terminator — any non-blank line not indented
8 spaces — so the cut ends at the job boundary too:

```bash
awk '
  !f && /^      - name:/ && index($0, "<step name>") {f=1; print; next}
  f && /^      - /{exit}
  f && !/^        / && !/^[[:space:]]*$/{exit}
  f {print}
' <<<"$job_block"
```

An empty cut is a **FAIL**, not a skip — otherwise a renamed step makes every
count below it pass vacuously.

### Why the idiom is duplicated per suite rather than shared

A shared helper file would have to enter `ci.yml`'s shellcheck list, which
reddens `check-npm-audit.test.sh`'s `expected_steps_3` exact-line-set pin and
triggers the full lockstep described in "Round 32: the filter's INPUT". Five
copies of eight lines is the cheaper trade. Each copy names its own job and step
in the FAIL text, which is what makes a red run actionable.

---

## Round 39 (PF-1015 / #9034): counting a WRITE, not an assignment spelling

Round 38 declared itself the last round, and the addendum above declined the
Round 39 name on purpose. This section takes it, and the justification has to be
stated rather than assumed, because Round 38's closing lesson was **"budget
rounds against the size of the shipped change, not the size of the suite around
it — finding a real defect in round N is not evidence that round N was worth its
cost."** That lesson still holds. What makes this round different from a
self-generated one is the defect's position: it is a **live degating path on the
sole backstop for `needs-any-code`**, filed as its own P1 ticket, not a false
green in a guard that another pin also covers. Round 38's own architect finding
established that `needs-any-code` is what decides whether the three npm audits
run at all. A pin protecting that value is exactly the pin whose vacuity is
worth one more round.

### The defect

Round 36 (labelled `ROUND 35` in the suite — **the in-file `ROUND` labels lag
this log by one from round 35 onward, and this log is the authority**) closed the
one-line insertion window by requiring exactly one assignment site per pin input.
The property is right. The implementation identified an assignment site with a
regex over the two spellings the file happens to use:

```
^\s*(readonly\s+)?X=   |   ^\s*IFS= read -r -d '' X\s
```

`declare X=`, `typeset X=`, `local X=`, `export X=`, `declare -r X=`,
`printf -v X`, `mapfile`/`readarray X`, `X+=`, `let X=`, `(( X = ))` and
`eval "X=v"` all write the variable and none of them matched. So the window round
36 was added to close was still one line wide in every spelling but two.

Measured against a clean replica of `origin/main`, with ci.yml's ci-gate
`needs-any-code` output hardcoded to `'false'` — which degates all three npm
audits on the PR path — and the neuter line inserted immediately before
`  readonly expected_ci_gate_outputs`:

| Scenario | Pre-fix | Post-fix |
|---|---|---|
| clean control | 228 / 0, exit 0 | 228 / 0, exit 0 |
| degated, no neuter | 227 / 1, exit 1 | 227 / 1, exit 1 |
| + `declare` neuter | **228 / 0, exit 0** | 227 / 1, exit 1 |
| + `export` neuter | **228 / 0, exit 0** | 227 / 1, exit 1 |
| + `typeset` neuter | **228 / 0, exit 0** | 227 / 1, exit 1 |
| + `printf -v` neuter | **228 / 0, exit 0** | 227 / 1, exit 1 |
| + `eval` neuter | **228 / 0, exit 0** | 227 / 1, exit 1 |
| + bare `X="$Y"` neuter | 227 / 1, exit 1 | 227 / 1, exit 1 |

Five spellings scored byte-identical to the clean control while the gate
deciding whether the audits run was hardcoded off. Only the bare form — one of
the two round 36 modelled — was caught.

The post-fix column above is the **first cut** of the fix, at 228 assertions.
Review found three defects in it (next section but one); the shipped
implementation adds one assertion, so its own baselines are **229 / 0** clean
and **228 / 1** degated-without-neuter. Its re-measured matrix is below.

### The fix, and why it is not a fourth pattern widening

Adding `declare|typeset|local|export|printf -v|…` to the alternation is the
treadmill rounds 29, 31 and 34 each measured their way off, and round 31's
recorded lesson names the exit: **stop modelling a language construct with a
convenient byte pattern.** There is no finite list — `declare -gr`, an alias, a
`{ ... }` group, tomorrow's builtin.

The grammar-independent invariant is that every DIRECT write, whatever keyword
carries it, **spells the variable's bare name**. So the check counts MENTIONS of
the name rather than shapes of assignment. Occurrences behind `$` or `${` are
reads and are excluded. Expected count is **three** — the `PIN_INPUTS` list
entry, the assignment site, the `readonly` line — **minus one for the collapsed
`readonly X=<value>` form**, which fuses assignment and freeze. Collapsed is
*detected* at runtime (`grep -qE '^[[:space:]]*readonly[[:space:]]+X='`) rather
than enumerated, so converting a pin to that form updates its own expectation
and touches nothing else.

### The corpus, and the two defects the first implementation shipped

The first cut of this check ran over a new comment-stripped copy (`SELF_CODE`)
and identified a mention with `grep -oE "(^|[^A-Za-z0-9_\$\{])X([^A-Za-z0-9_]|$)"`.
Review measured three defects in that pair, all of them silent and all of them
in the false-PASS direction. All three are fixed; the record is here because
each was invisible in the suite's own output — **228 PASS / 0 FAIL either way.**

**The strip was an executable blind region.** "First non-blank byte is `#`" is
bash's comment grammar only in **command position**. The same bytes inside an
already-open double-quoted string are data, and a later `eval` can execute them.
Measured: a two-line insertion that parks the write on a `#`-leading
continuation line and evals it back out scored a clean **228 PASS / 0 FAIL**
against a ci-gate `needs-any-code` hardcoded to `'false'`, and shellcheck had
nothing to say about it. The strip is therefore gone: `SELF_CODE` is deleted and
the count runs over `$SELF_EXEC`, the same corpus every other pin in this file
uses. What made that possible is not a better parser but a convention this file
already keeps — a pin's name written in prose or inside a `fail`/`pass` string
carries its `$` sigil. Fifteen comment lines were re-spelled to honour it. A
bare name anywhere outside a pin's three sites inflates that name's count and
reddens the check: a false FAIL, never a false PASS, and the remedy is one
keystroke. (Counting over `$SELF_EXEC` rather than the *raw file* is a separate,
older constraint, recorded in round 32: the opener-set pin's expected payload
carries a de-fanged copy of every `IFS= read` opener line, so a raw-file count
over-reports every heredoc pin and the check fails on its own fixture.)

**`\{` is not a bash escape sequence.** In a double-quoted string `\$` yields a
literal `$`, but the backslash before `{` **survives** — and it lands inside the
bracket expression, where it is literal. So `[^A-Za-z0-9_\$\{]` silently
excluded `\` from the legal-prefix set, and `declare \X=v` — which bash executes
as a plain assignment (verified on macOS bash 3.2.57) — stopped being counted.
Measured green against the same degated ci-gate, in three spellings.

**`grep -o` consumes the trailing delimiter it matched**, so two mentions one
byte apart collapse into a single match. Measured: `/usr/bin/grep -oE` on
`  declare zz_probe zz_probe=1` returns **1** where the correct answer is 2 — an
undercount, i.e. an error in the direction that turns a red gate green.

The fix for both regex defects is to stop encoding neighbour bytes in a bracket
class at all. `count_bare_mentions()` is an awk loop that reads the two
neighbour bytes **by index** and advances one byte past each hit, so it has
neither failure mode. Note the awk classes carry no backslashes — `$` and `{`
are literal inside brackets in awk — which is the whole lesson, restated in the
fix.

Re-measured on the same degated replica, neuter inserted immediately before
`  readonly expected_ci_gate_outputs`, against the **final** implementation —
every spelling blocks, and the count it reports names why:

| neuter | shipped implementation |
|---|---|
| bare `X="$Y"` | 227 / 1, exit 1 — `=4(want 3)` |
| `declare` / `export` / `typeset` | 227 / 1, exit 1 — `=4(want 3)` |
| `printf -v` / `eval` | 227 / 1, exit 1 — `=4(want 3)` |
| `declare \X` / `export \X` / `printf -v \X` | 227 / 1, exit 1 — `=4(want 3)` |
| adjacent declaration | 227 / 1, exit 1 — `=5(want 3)` |
| comment-strip `eval` | 227 / 1, exit 1 — `=4(want 3)` |

### The counter is asserted directly, on a synthetic corpus

Both regex defects made the *live* count too low, and neither was visible in the
suite's output. Exercising the counter only through the live corpus can never
catch that, because the live corpus is the thing whose count is in question. So
`count_bare_mentions` is a function, and eleven cases assert its semantics
against a `zz_probe` name that is deliberately not a pin: bare, `declare`,
backslash-prefixed, adjacent mentions, `$`-read, `${}`-read, suffix substring,
prefix substring, comment line, `readonly` freeze, `printf -v`. Each case is a
regression probe for a spelling that was, or would be, miscounted — not an
illustration.

Proven non-vacuous by mutating the counter four ways: reintroducing the
backslash exclusion fails `backslash-assign(want 1 got 0)`; dropping the `$`
exclusion fails `dollar-read(want 0 got 1)`; dropping the after-check fails
`suffix-substring(want 0 got 1)`. The fourth — advancing `p` past the whole
match instead of one byte — is *not* caught, and is recorded here rather than
papered over: index-based counting is insensitive to that advance, because a
shared single-byte delimiter is still found at the correct offset. The
`adjacent-mentions` case remains honest regardless; it is the probe for the
`grep -o` defect above, which it does catch.

### Honest bound

This catches every direct spelling **by construction** — a write that never
names the variable cannot be a direct write. It does not catch an indirect one: a
`declare -n` alias, or `eval` on a name assembled at runtime. (The measured
`eval "X=$Y"` case *is* caught, because that spelling names the variable
literally.) It raises cost; it does not prove impossibility. Same register as the
`check-ci-success.sh` anti-tamper language.

It also did not, as first cut, cover **redefinition** — the counter is a
function, and a function is resolved by name at call time. Round 40 closes that.

### What did not change

The count assertion replaced round 36's, and the counter self-test is new. This
round's cut measured **229 PASS / 0 FAIL** against clean `main`'s **228**. No
heredoc payload was added, so `SELF_EXEC_EXPECTED_DROP` is untouched.

## Round 40 (PF-1015 / #9034): a function is a hop, and it was unpinned

Round 39 extracted the counter into `count_bare_mentions()` and asserted its
semantics against a synthetic corpus. That extraction introduced a **late-bound,
unpinned hop**, and the security review measured the consequence: a one-line
function redefinition inserted *after* the self-test and *before* the consuming
loop rebinds the name. The self-test runs against the real definition and passes;
the loop then calls the fake, which returns each pin's own `pin_want`.

| tree | PASS | FAIL | exit |
|---|---|---|---|
| clean (round 39 cut) | 229 | 0 | 0 |
| degated, no neuter | 228 | 1 | 1 |
| **degated + bare write + counter redefined after the self-test** | **229** | **0** | **0** |

Byte-identical to clean, with all three npm audits degated. This is the file's
own round 30/31 lesson — *evidence produced upstream of a consumer does not bind
the consumer; pin every hop* — applied to callables. A self-test proves a
DEFINITION; it says nothing about the binding the consumer later resolves.

The same review noted the pre-existing floor: **no** function in the suite was
redefinition-protected, so `fail() { :; }` inserted at line 135 on the degated
tree measured **228 PASS / 0 FAIL, exit 0**. The new finding did not lower the
attacker's floor — it was already one line and universal — but it was strictly
stealthier (229 vs 228, i.e. no missing assertion to notice).

### The fix: `readonly -f`, on every function, at its own definition

All 20 functions the suite defines carry a `readonly -f <name>` on the line
immediately after their closing brace. Measured behaviour in bash 3.2 (the macOS
system shell): redefining a frozen function prints `bash: f: readonly function`,
returns 1, and **the fake never binds** — the real function still runs. The suite
runs under `set -uo pipefail` with no `-e`, so the refusal does not abort; as with
the variable pins, the work is done by **value preservation**, not detection.

Two constraints shaped the placement:

- `readonly -f` **cannot pre-declare** an undefined function (`readonly: g: not a
  function`), so a single freeze block at the end of the file is impossible — an
  attacker would simply define-then-get-frozen. Every freeze must follow its own
  definition.
- The existing `readonly`-declaration drift check split on spaces, so
  `readonly -f name` injected both `-f` and the function name into the variable
  set and broke `assert_block_lines_exact` against `PIN_INPUTS`. The scan is now
  split: `readonly -f` lines are filtered out of the variable check and get their
  own drift assertion (the set of frozen names must equal the set of functions
  defined in `$SELF_EXEC`).

### The drift check is not the proof — the effect probe is

Comparing two lists of file text proves the declarations are consistent, not that
they bind. So a probe attempts, inside a command substitution, to redefine
`pass()` with a fake that prints `FN-FREEZE-FAKE-BOUND`, then calls it. The
assertion requires the capture to contain **neither** that marker **and** both
the shell's `readonly function` refusal **and** the real `pass()` output — the
positive half is what stops an empty capture from some unrelated breakage
scoring as a pass.

### Measured

| tree | PASS | FAIL | exit |
|---|---|---|---|
| clean, this branch | 231 | 0 | 0 |
| degated, no neuter | 230 | 1 | 1 |
| degated + bare write | 230 | 1 | 1 — `=4(want 3)` |
| **degated + bare write + counter redefined** (the finding) | **230** | **1** | **1** |
| **degated + `fail() { :; }`** (the pre-existing floor) | **230** | **1** | **1** |

Both bypasses now report the degate.

### Honest bound

This freezes the functions **this file** defines. It does not extend to the other
~17 bash suites under `scripts/__tests__/`, which remain rebindable by one
inserted line — that sweep was tracked separately (#9125, landed as the section
below) rather than scope-crept here. It
does not close `declare -n` aliasing or `eval` on a runtime-assembled name (round
39's bound still stands). And a NEW function added later without a freeze is
unprotected until the drift check notices it — which it will, because the check
is defined the other way round: every definition must have a freeze.

### What did not change

Net assertion delta over the round 39 cut is **+2** (function-freeze drift, plus
the effect probe): **231 PASS / 0 FAIL**. No heredoc payload was added, so
`SELF_EXEC_EXPECTED_DROP` is untouched. Shellcheck clean. All 18
`scripts/__tests__/*.test.sh` suites pass. No workflow file was touched.

## Coverage extension (PF-1065 / #9102): production WASM CDN upload

`upload-wasm-cdn` publishes engine binaries to the production R2 bucket but
previously depended only on `build-wasm`. A red `security` job therefore did
not stop publication. The job now names `security` in `needs:` and requires
`needs.security.result == 'success'` in its single-line `if:`. Equality is
deliberate: if the dependency is removed, the missing result resolves to null
and the condition fails closed; `!= 'failure'` would pass.

The suite gives this job a separate pin block because its ordered job-level
keys differ from all existing deploy loops. It pins the job count, exact key
order, `security` as a flow-list element, exactly one `if:`, containment of the
success clause, and the exact complete `if:` line. Red mutations verified each
new failure path: removing the job, removing the whole `needs:` or `if:` key,
removing `security` from `needs:`, replacing the condition with `!= 'failure'`,
and appending `|| true` all make the suite exit nonzero.

## Sweep (PF-1076 / #9125): every suite, one derived gate

Round 40 froze the 20 functions of this suite and named its honest bound: the
other bash suites stayed rebindable by one inserted line. This section is that
bound closed.

### Measured before

For every scanned suite that defines a `fail`/`bad` helper (the gate's own
`--list` derivation picks them), the helper was neutered with `fail() { :; }`
directly after its definition, or after its freeze where one already existed,
and a forced `fail "..."` was called on the next line: the generic stand-in
for "a real failure after the rebind", which is what a degated gate produces.
Measured on main at `a525ca4a`, where 52 of the 72 scanned files define such
a helper, and on this branch, which adds the gate's own suite:

| tree | exit 0 (green while neutered) | exit non-zero |
|---|---|---|
| main at `a525ca4a` | **46** | 6, already frozen on main (`check-npm-audit.test.sh`, round 40, and five hook suites) |
| this branch | 0 | **53** |

The other 20 scanned files (helpers named `check`, `assert_*` or `ok`, or no
functions at all) were frozen by the same sweep; they were not individually
neutered, because the derivation below covers them by construction rather
than by measurement. An earlier version of this table read 45 of 46 on the
sweep's first base; that count could not be reproduced from the tree, so it
was replaced with this one (round twenty-nine).

### What changed

- `readonly -f <name>` directly after every top-level definition: 349 new
  freezes, 369 in total, 68 files scanned at the time of the sweep (later
  merges from main brought the live derivation to 399 across 73; `--list`
  gives the current figure) (64 of them define something; the 20
  from round 40 included). Those are the GATE's numbers — `bash
  scripts/check-fn-freeze.sh --list | wc -l` — and the only ones this guide
  cites. A raw `grep -c 'readonly -f'` reads higher (about 400 on this branch)
  because it also counts the freeze lines inside `check-fn-freeze.test.sh`'s
  heredoc fixtures and this guide's own examples, which are text, not freezes.
- `scripts/check-fn-freeze.sh`, a DERIVED gate. The round-40 drift check
  compared two lists of file text inside one suite; a per-suite copy of that
  would be 60 restated subjects (lesson #18). Instead one awk lexer walks each
  file — single, double and `$'` quotes, backslashes, `$( )` contexts (a `$(`
  inside double quotes opens a fresh quoting context, as bash does), comments,
  heredoc bodies — and emits every column-0 definition with its closing line.
  The rule is shape, not text: the very next line must be `readonly -f <name>`,
  and the shapes are bash's — `name ( ) {` with space inside the parens is a
  definition too (the fifth board round found an adjacent-only `()` left such
  a helper invisible, so unfrozen and unreported), the brace may open on the
  next line, a one-liner's trailing comment is not part of its body (both from
  the sixth round, both invisible before), and an array literal `NAME=( ... )`
  holds words that never run — but a `$( )` inside one runs, and is read as
  code (also the sixth round). A body the derivation cannot follow (a subshell,
  a bare compound command) is reported as `unsupported`: the gate fails on a
  definition it cannot see the end of rather than forgetting it.
  A freeze anywhere else is a stray (before its definition it cannot bind; after
  a blank line it leaves a window; inside a quoted program or a heredoc fixture
  it is text, not a statement). Only a `<<-` heredoc has its leading tabs
  stripped before the terminator is matched, as bash does; a plain `<<` ends at
  a column-0 delimiter and nowhere else (the review board found the first cut
  stripping unconditionally, which closed a plain heredoc early on a
  tab-indented body line and reported a correct suite as two violations). And
  because `readonly -f` freezes the FUNCTION binding only, an `alias NAME=` or
  `shopt -s expand_aliases` in command position of executable text is a
  violation in its own right (below), and so are `trap ... DEBUG` and
  `shopt -s extdebug`: with extdebug on, a DEBUG trap that returns non-zero
  makes bash skip the next command, so a two-line literal neuters every
  `fail` call without touching its binding (seventh board round), and so is a
  function named after a bash builtin (`compgen -b`, derived at run time) or an
  `enable` command: `readonly() { return 0; }` makes every later freeze a no-op
  and `exit() { return 0; }` makes the final verdict one (eighth board round),
  and so is a trap on EXIT, ERR, RETURN or 0 whose action exits or execs,
  directly or through a function the same file defines — `trap 'exit 0' EXIT`
  replaces the `exit 1` the suite reached (ninth round), and so does
  `cleanup() { exit 0; }` + `trap cleanup EXIT` (tenth round); signal traps
  and cleanup traps whose functions never exit are fine. A top-level
  definition the freeze rule cannot see — indented with nothing enclosing it,
  after another command or a closing brace, second on a line (even with the
  same name as the first), a dashed name — is reported as `shape` (eleventh
  round: one space of indentation made a neutering redefinition invisible;
  twelfth: the text after a closing brace was never read);
  nesting is counted by command word, so a helper inside an `if` arm stays out
  of scope as before, and only an unquoted reserved word in command position
  counts (twelfth round: a `"{"` case pattern held the count one level high and
  hid every later top-level definition). The thirteenth round found three more
  ways into the same state, each fixed in the case-pattern lexer: an extglob
  group's own `)` (`@(a|b)|do)`) ended the pattern early, a pattern's optional
  leading `(` had to be told apart from a group, and `in` written on the line
  after `case WORD` never opened the pattern state. The fourteenth found a
  fourth: a command substitution in the case word (`case "$(cmd)" in`) reset
  the statement, so a `$( )`, `$(( ))` or `$[ ]` now resumes the statement it
  sits in. A file whose only row is a violation reports that violation rather
  than "nothing derived". The fifteenth found two more: five of the nine
  substitution openers were unpinned (each now has a case), and a word
  spelled around a substitution that expands to nothing (`ali$()as`,
  `DEBU$()G`) is the guarded word to bash, so a word is also judged with its
  substitutions removed. The sixteenth widened that to every expansion that
  can be empty (`${x:+Q}`, an unset `$1`, a `$( )` holding only a comment in
  a trap action), in every guarded position (the `-s` flag, a trap's signal
  words and action, the body of a function a trap calls), with `$NAME` kept
  as `${NAME}` so quote removal cannot move its end (`ali$x"as"`). The
  seventeenth found that an ANSI-C quoted string was copied escape by escape
  instead of decoded, so `$'\141lias'` read as `141lias`; its octal, hex,
  `\u`, `\U`, named and control escapes are now decoded as bash does, and a
  NUL ends its value. The eighteenth found three more static spellings, each
  reproduced in bash 5.2: a control escape is the operand's upper case AND
  31 for ANY operand, so `\c ` and a control backtick are NUL as `\c@` is
  (the decoder knew only the letters and `@[\]^_`); a `$"..."` locale string
  was read as a variable; and brace expansion runs before a command is looked
  up, so `al{i,}as`, `{a..a}lias` and `alias {x,fail=:}` define an alias.
  A word is now judged as every word its brace groups expand to. The
  nineteenth found that the 64-word enumeration cap passed a guarded word at
  position 65; an expansion cut short by the cap or by the 8-level nesting
  bound, in a command name or an alias, shopt, set or trap statement (set
  joined the list in the twenty-sixth), is now a `brace` violation, and a
  numeric range (`trap 'exit 0' {0..0}`) is pinned.
  The twenty-first found that bash reads a numeric trap signal as an
  optionally signed decimal after leading blanks, so `00`, `+0` and `' 00'`
  are all signal 0 (EXIT); the gate now stores each numeric signal as its
  value. The twenty-second added the minus sign (`-0`, `-00`, `' -0'`). The
  twenty-third found the trailing side: bash's legal_number() takes any
  whitespace before the number but also a space or tab after it, so
  `'0 '` is 0 too. sig_word now models that parser exactly, checked in
  bash for every whitespace class on each side. The twenty-fourth found two
  things. Posix mode turns `expand_aliases` on as a side effect, so
  `set -o posix` passed a gate that refused `shopt -s expand_aliases`; it
  is now the same violation (below). And the fixture never used a tab,
  form feed or carriage return as the blank before a zero, so dropping any
  of them from sig_word passed the suite. Both fixtures are now also run
  line by line in bash, and each line must be reported exactly when bash
  says it has the effect. The twenty-fifth found two lexer paths that
  bypassed the new rules. An array literal (`POSIXLY_CORRECT=(1)`, or a name
  inside an element such as `x=(${POSIXLY_CORRECT:=1})`) was skipped to its
  closing paren without reaching the word checks. And a command substitution
  inside a set statement (`set -o $() posix`) dropped the set state, which
  the substitution stack saved for shopt, alias and trap but not for set.
  Both are now judged, and both are fixture lines of the bash-parity case.
  The twenty-sixth found the array state itself was not carried across a
  substitution: `x=(${POSIXLY_CORRECT:=1} $(y=(b)))` reset the outer
  literal's text at the inner one. It is now saved with the rest, and an
  array report names the array as written (`x=(...)`) rather than
  rebuilding its text out of order. It also found that text written inside
  a parameter expansion was discarded as if it were a value: `${n:-alias}`,
  `${HOME:+alias}`, `${x/*/alias}` and `trap '${n:-exit} 0' EXIT` all bind
  in bash. Such text is now judged both with and without it (pexp rewrites
  the group as a brace alternation), in words and in trap actions; text
  holding a blank, which bash splits into several words, is a `split`
  violation in a guarded position.
  The twenty-seventh found the brace matching itself was not quote-aware:
  `: ${x:-"}"}; shopt -s expand_aliases` closed the group at the quoted
  brace, and the stray quote then swallowed the real statement. One
  matcher (brace_close) now skips single, double and ANSI-C quoted text and
  escaped characters, for the lexer and pexp alike. It also found a
  replacement pattern can hide its boundary (`${x/a\/b/alias}`,
  `${x/"a/b"/alias}`), so every text after a slash is now a candidate; and
  an array report now names the line where the array opens.
  The twenty-eighth found two more boundaries drawn by parsing: a bracket
  inside a nested expansion in an array subscript
  (`${a[${y:-0]0}]:-alias fail=:}`) cut the subscript short and dropped the
  operand, and a brace inside a command substitution in an operand ended
  the group early. The operand is no longer parsed at all: every suffix of
  the group after a `-`, `=`, `+` or `/` is a candidate, a superset that
  holds the true text whatever the name, subscript or operator looks like,
  and the brace matcher skips `$( )` and backtick spans as bash does. A
  comma in an operand stays text (bash keeps it), which is what stops it
  inventing a candidate. The same round's Windows run (job 107713633065)
  found the one place the two bashes CI runs under disagree: after a
  numeric trap signal, Linux bash 5.2 takes only a space or tab, but the
  Git Bash on the Windows runner also takes a newline, so
  `trap 'exit 0' $'0\n'` fired as an EXIT trap there and the gate, modelled
  on Linux, let it through. The gate now reads any whitespace after the
  digits as a blank, a superset of both. The suite's cross-check still runs
  every fixture line in the bash running it: a trap that fires must be
  reported on every platform, and the only lines it lets the gate report
  while this bash rejects them are a zero followed by an escaped newline,
  vertical tab, form feed or carriage return, picked out from the line text
  and counted so the exemption cannot quietly widen or vanish.
  The twenty-ninth found the brace matcher helper for `$( )` reading an
  ANSI-C string as a plain single quote, so an escaped quote inside one
  ended it and the stray quote swallowed a later `alias`; it now shares the
  brace matcher quote model, nested substitutions included. The thirtieth
  found that a group is read one line at a time while bash lets its closing
  brace sit on a later line: `shopt -s ${x:-expand_aliases` with the `}` on
  the next line enabled alias expansion with the gate green. An unquoted
  group left open at the end of its line is now a `multiline` violation
  wherever it stands, since the text past the line end cannot be judged;
  a quoted one is judged whole, because a quote carries across lines.
  The thirty-second found where a one-line definition ends. The gate had
  called a definition line a one-liner when its code ended in a brace, so
  `noop() { :; }; true` stayed open until a later column-0 brace and the
  definitions in between were never derived (a real, unfrozen `evil()` read
  as frozen), while `f() { echo }`, whose brace is only an argument, was
  closed although bash reads the next line as its body, freeze included. A
  definition now closes where the lexer sees its brace in command position,
  and `function NAME {` puts that brace in command position as `NAME()`
  does. The same round found the double-quote branch dropping every
  backslash, while bash keeps one before anything but a dollar, backtick,
  double quote, backslash or newline: `"al\ias"` is the command `al\ias`.
  That only ever reported too much, never too little, but the gate claims to
  tokenise as bash does, so it now keeps the backslash where bash does.
  The thirty-third found the same close missed one more way: the lexer read
  the word after `fi`, `done` or `esac` as an argument, so the brace in
  `h() { if true; then :; fi }` closed nothing, `h` stayed open, and an
  unfrozen redefinition of `fail` after it was never derived (bash accepts
  the brace there and closes the group). All three now leave the next word
  in command position, where the brace closes `h`. The same round found the
  scope rule hiding too much: nesting was counted alike for every compound,
  so a helper defined inside a bare `{ ...; }` group was never derived and
  never had to be frozen, although the group runs once and unconditionally,
  as top level does. Each nesting level now records what opened it (a
  function body, a bare group, or a conditional or repeated compound), and
  only a bare group is transparent. The thirty-fifth found two more. A
  multi-line body whose brace closed off column 0 stayed open until the next
  column-0 brace, which belonged to a later function, so that function was
  misreported (its own freeze called stray) and the missing freeze was put on
  the wrong line; the lexer now sees the group close on any body line, and
  off column 0, or at the end of the file, that is a `close` violation. And
  only `NAME=` was skipped as a prefix assignment, so `X+=2 alias fail=:` and
  `a[0]=1 alias f1=:` (bash binds both) read the assignment as the command
  word and passed; one pattern now covers `NAME=`, `NAME+=` and a subscript,
  at every site that skips or strips an assignment word. The thirty-sixth
  found that fix half done three ways. A column-0 `}` still ended a
  definition by its position alone, so one closing a group nested in the
  body ended it early and the rest of the body, a redefinition included,
  was read as top level; a definition closed by the lexer ended only once
  its whole line was lexed, so `  }; bar() { :; }` hid `bar`; and the
  pattern stopped a subscript at its first closing bracket, so
  `a[b[2]]=1 alias fail=:` passed. The lexer alone now ends a definition,
  at the brace, mid-line, and the subscript is matched by bracket depth.
  The thirty-seventh found the depth scan one spelling short, the way every
  earlier enumeration of this grammar was: a quoted `]` (`a["x]"]=1`) left
  the dequoted word unbalanced, and bash also reads a subscript across
  blanks (`a[1 + 1]=5 alias fail=:` binds), which the lexer splits into
  several words. So the subscript is no longer parsed at all. A word that
  starts `NAME[` and holds `]=` or `]+=` is an assignment (this can only
  over-report), a command word starting `NAME[` with more words after it is
  a new `subscript` violation, and in an EXIT, ERR, RETURN or 0 trap every
  word of the action is judged as a possible call rather than the one the
  gate took for its command word. The thirty-eighth found the lexer read a
  redirection only as a word break, so the target of a leading one
  (`>/tmp/x alias fail=:`, `<<<x alias fail=:`), an fd prefix (`2>`) or the
  2 after `>&` (which ended the statement at its `&`) was taken for the
  command word and the alias passed. A redirection operator and its target
  are now skipped as bash skips them, a substitution in the target is still
  lexed as the command it is, and `<(` and `>(` stay process substitutions.
  A trap action's words are split at `<` and `>` too, so
  `trap 'cleanup>/dev/null' EXIT` names `cleanup` (it was one word that
  named nothing). The thirty-ninth found that `<(` and `>(`, lexed as a
  plain subshell, ended the statement they sat in: in `alias <(true) fail=:`
  the words after the process substitution were never judged, while bash
  binds the alias. A process substitution is now lexed like `$( )`, as part
  of its word, and the statement resumes when it closes. The same round
  split the `trap` report: a DEBUG trap or extdebug line is told to delete
  the line, and only an EXIT, ERR, RETURN or 0 action is told how to change
  its action. The fortieth found the same gap one construct over: a
  backtick span was read as word text, so a `;`, `&`, `|` or blank inside
  it ended the enclosing statement (``alias `true;true` fail=:`` passed);
  it is now lexed like `$( )` too. And the report split routed on label
  text, so an EXIT action that began with three dots got the DEBUG message;
  a DEBUG trap or extdebug now carries its own `debug` status. The
  forty-first found two report defects. A label built from a trap action
  holding a tab or a newline split its TSV row, so the report counted a
  violation it did not print: every row is now written through one `emit`
  that turns those characters into `?`, and the suite checks, for every
  case, that each counted violation prints its own line. And the `debug`
  message said to delete "this line", which for a statement continued
  across lines (a backslash, an open quote) left half of it behind or joined
  the next statement into it; it now names the whole statement. The same
  round found the fail-closed rule at the end of a file covered only an open
  heredoc or quote: a file ending inside a backtick span, a `$( )`, an
  arithmetic context, a subshell or an array literal exited 0, and every
  definition after the opener went unjudged. Each is now a parse error
  (exit 2) naming what stayed open. The forty-second found that every parse
  error named the file's last line, which says nothing about where the
  construct opened. Each opener now records its line: a quote, including
  one interrupted by a `$( )` that holds a quote of its own; a heredoc; a
  substitution, arithmetic context or subshell; and an array literal. The
  report reads `file:line: … opened here is still open at end of file`. The
  gate header's exit-code line now names the parse error as well. The
  forty-third found that only the outermost substitution frame was named, so
  a backtick left open inside an outer `$( )` was reported as the `$( )`,
  at the wrong line and as the wrong kind. Naming only the innermost would
  hide the outer one the same way, so every construct still open now gets
  its own row, outermost first: each frame's interrupted array literal and
  quote, the frame itself, then what is open at the innermost level. The
  forty-fourth found a `)` closed whatever frame was innermost, a backtick
  span or `$[ ]` included, although bash closes those only on a backtick
  and a `]`. So in ``$(echo `echo inner)`` the open backtick was never
  reported, and a valid ``X=`echo a)` `` failed as a parse error. To both,
  a `)` is now text. The same round found a heredoc body was read on the
  next line whatever was open. bash holds the body back until a quote,
  `$( )`, backtick, `$(( ))`, `$[ ]` or `(( ))` opened after the `<<`
  closes; a `( )` subshell or an array literal holds nothing back. So in
  `cat <<EOF $(` the command inside the substitution was skipped as body
  text, and a file bash runs was reported as unparseable. Each queued
  heredoc now records the depth it was lexed at, and a body is read only
  when nothing that holds it back is open above that depth.
  No files,
  nothing derived from them, or a file the
  lexer cannot carry to EOF → exit 2, never a pass over the visible prefix.
- `scripts/__tests__/check-fn-freeze.test.sh` produces every reportable state
  from a fixture, runs the gate on the real tree behind a 300-function floor
  with per-directory contribution asserted over the directory list READ FROM
  THE GATE (a hand-copied three-entry list stayed green with the fourth
  directory dropped; the derived list follows a rename and a floor of four
  catches a drop), carries the round-40 effect probe, proves in this bash that
  an alias really does take a frozen name (so the alias rule guards a measured
  bypass), and reproduces the neuter on an unfrozen copy (exit 0) and its
  refusal on a frozen one (exit non-zero) so the measurement above is re-run on
  every PR.

### What the first cut got wrong, and why the gate lexes

The first sweep matched `^name() {` and `^function name() {` at column 0 with
heredoc bodies skipped. It froze `function flush() {` inside
`NEXT_BUILD_JOBS_AWK='...'` in `check-native-bindings.test.sh` — an awk function,
column 0, inside a single-quoted string — and the suite's derivation went to
zero jobs. It also placed three freezes inside heredoc fixtures written from
within helpers, because the scan stopped tracking heredoc openers once inside a
function body. Both were found by running every suite, not by the gate, which
at that point could not see them. The lexer is the fix: line-level
classification applies only to a line that STARTS outside a quoted region, and
a freeze found inside one is reported as a stray instead of being invisible.

### Honest bound

The freeze protects the binding, not the counter the helper writes.
`check-skills.test.sh` assigned `FAILED=0` after defining `fail()`, so a failure
recorded between the two was reset; the counter now initialises first, and the
rule is stated in `.claude/rules/hook-testing.md`. A write to the counter is
outside the gate by any route: a plain `FAILED=0` before the summary, an
arithmetic reset, or a trap action that runs one (`set -o functrace` with
`trap 'FAILED=0' RETURN` resets it after every function return, round thirty).
Banning one route would not close the others, since the counter is an
ordinary variable the suite itself must write; review and the effect probe,
not this gate, are what catch it.

A bash `alias` is resolved before functions once `shopt -s expand_aliases` is
on, and `readonly -f` says nothing about it: measured on this bash (5.2), a
fully frozen `fail()` followed by `shopt -s expand_aliases; alias fail=:` and
a forced failure exits 0 — the same silent pass as the pre-sweep neuter, from
two inserted lines the first cut of the gate could not see (the review board's
security seat found it). The gate now reports either spelling in command
position of executable text as a violation; a self-defense suite has no use
for aliases. The rule is on the WORD, not on text: the lexer tokenises
executable text the way bash does before a command lookup — quotes removed
and joined, each backslash escaping the next character, a trailing backslash
joining the next line — finds the COMMAND word of each statement (the first
word that is not an assignment or one of the words bash lets stand in front of
a command), and when it is `alias` reports every later `NAME=` word in the
statement, and when it is `shopt` with an `s` flag reports a later
`expand_aliases`. That is one case for every spelling the board found across
three rounds (`\alias`, `builtin alias`, `command alias`, then `X="1" alias`,
then `\a\l\i\a\s`, `"alias"`, `al"ias"`, `$'alias'` and `alias \` + `fail=:`,
then `alias nothing fail=:` and `shopt -s nocasematch expand_aliases`), where
the two prefix lists and the next-word rule that preceded it were each defeated
by the next spelling (the same treadmill round 39 documents for assignment
keywords) — while `echo alias fail=:`, the word as an argument, stays text. What stays open
is a word assembled at run time — a variable value or a command output
(`$x`, `$(...)`) that must contribute text to spell the word (text written
inside a parameter expansion, a default, alternate or replacement, is
judged both ways since round twenty-six), `eval`, a `source` of a file
the suite wrote — and `declare -n`, which aliases a variable, not a
function. Posix mode is the same violation as `shopt -s expand_aliases`,
because it turns that option on (measured in bash 5.2: `set -o posix`, then
`shopt -p expand_aliases` prints `-s`; round twenty-four). The gate reports
a `set` statement with an `o` flag cluster before `posix`, until `--` or `-`
ends its options; `shopt -s -o posix`; and any word naming
`POSIXLY_CORRECT`. bash enters posix mode on any assignment to that
variable, from more positions than a list would stay complete for: a prefix
(`POSIXLY_CORRECT=1 :` counts), `export`, `declare`, `printf -v`, `read`, a
default expansion, and also arithmetic and `for`. So the rule is on the
name, text included, not on a list of sinks. Nested definitions are
deliberately unfrozen. And removing BOTH a definition and its freeze still satisfies the
gate, as it did the round-40 drift check — the effect probe and the neuter
reproduction are what prove a surviving freeze is in force.

### What else moved

`lockfile-sync-tests` gained a shellcheck entry and two steps (suite, then
gate), mirrored in this suite's step-block and shellcheck pins;
`SELF_EXEC_EXPECTED_DROP` moved 658 → 663 with the heredoc payload at the time of
the sweep, to 665 when a later merge brought main's own 2 (round
twenty-nine), and to 669 when the round-45 merge brought main's next 4
(main had 664; 669 is the value in the suite now). Shellcheck
clean on every touched file. At the time of the sweep, all 67 suites under the
scanned directories (54 in `scripts/__tests__`, 12 in `.claude/hooks/__tests__`,
1 in `.claude/tools/__tests__`; `scripts/__tests__/lib` holds a sourced helper,
not a suite) exited 0 on the frozen tree. Later merges from main added suites,
so the live figure differs; `bash scripts/check-fn-freeze.sh --list` derives the
current one. No
workflow was degated for the measurement; the neuter-plus-forced-failure stand-in
replaced per-gate degating.
