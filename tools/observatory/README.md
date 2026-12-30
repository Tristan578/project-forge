# Observatory repository inventory

This internal tool maps every tracked file of the repository to one capability,
or excludes it with a reason ([#9752](https://github.com/Tristan578/project-forge/issues/9752)).

File attribution does not establish that a feature works, has runtime evidence,
or meets its acceptance criteria.

## Accounting

The CLI uses `git ls-files -z`, including staged paths and excluding untracked
files. Every unique path belongs to one bucket:

| Bucket | Meaning |
| --- | --- |
| `owned` | Attributed to one capability. |
| `excluded` | Matched by a generated, vendored, or binary exclusion with a nonblank reason. |
| `unmapped` | Inside a covered scope without an ownership or exclusion rule. |
| `notYetCovered` | Unowned and non-excluded, outside all covered scopes. |

The bucket counts sum to the tracked-file count. Secondary links never add to
that denominator. A reconciled count proves complete classification, not complete
capability coverage.

## Run and validate

Install dependencies at the repository root with `npm ci`, then:

```sh
cd tools/observatory
npm run observatory:scan
npm test
npm run typecheck
```

The scanner writes `inventory.json` and `unmapped-report.md` in this directory.
Both are ignored by this package's committed `.gitignore`. Set
`OBSERVATORY_OUT_DIR` to an existing directory to redirect them. A Git, input-file,
or output-write error exits unsuccessfully. Reported inventory gaps are data;
the CLI does not yet enforce a repository-wide drift policy.

From the repository root, CI runs:

```sh
npx tsc --noEmit -p tools/observatory/tsconfig.json
npx vitest run --config tools/observatory/vitest.config.ts
```

The Observatory Tests job runs for scanner, CI, or dependency changes and is
required by CI Success. Unit and CLI tests are enforced separately from the
deferred inventory-drift policy.

## Rules

`capabilityRules.ts` defines the ownership rules, exclusions, planned
capabilities, and domain labels. For each file, the first of these that knows it
decides:

1. `CAPABILITY_RULES`: capabilities that were looked at one by one.
2. `EXCLUSION_RULES`: generated, vendored and binary files.
3. `AREA_RULES`: areas that are one capability, like the agents' own files.
4. `FOLDER_RULES`: everything else. Each folder is a capability, and so is each
   module of a flat folder: `web/src/lib/audio/` is `lib.audio`, and
   `engine/src/core/commands/audio.rs` is part of `engine.audio`. The rules only
   say to which domain a name belongs.

So a new file in a known folder needs no change here. A new folder in
`web/src/lib/` or a new group of routes in `web/src/app/api/` does: it is a gap
until its name is in the list of a domain.

```ts
interface CapabilityRule {
  capabilityId: string;
  domain: string;
  confidence: 'reviewed' | 'extracted';
  own: string[];
  primaryOwner?: string;
  crossLink?: string[];
}
```

- Within a list, declaration order determines ownership: the first matching `own` rule wins.
  Other matching capabilities receive secondary links. Explicit `crossLink`
  patterns add links to files owned elsewhere.
- Ownership takes precedence over exclusions. Exclusions require a nonblank
  reason even if they match no current file.
- A declared `primaryOwner` must be owned by that capability. Missing or
  incorrectly attributed representatives produce structural gaps.
- `reviewed` and `extracted` are declared mapping-confidence labels.
  Directory catch-alls can establish accounting while remaining extracted
  candidates; they do not prove functional completeness.
- Planned capabilities represent requirements before implementation. They do
  not need an artifact merely to appear in the inventory.

`aliases.json` requires an `aliases` array with nonblank string `from` and `to`
fields; use an empty array for an explicitly empty history. Invalid structure
fails before any artifacts are written. The mappings connect prior capability
IDs to current IDs. Valid chains resolve
to their terminal target. Missing targets, cycles, and conflicting targets
produce diagnostics. The exported `resolveCapabilityId` throws on cyclic or
ambiguous resolution instead of returning an arbitrary ID.

## Links

`edges.ts` reads how the parts use each other from the text of the web and engine
sources, without their tests:

| Contract | Offered by | Used by |
| --- | --- | --- |
| route | `serves`: a `route.ts` under `web/src/app/api/` | `calls`: an address in the web source |
| command | `serves`: an arm of the engine, a handler of the assistant, a local script command | `calls`: a dispatch, the tools in the manifest, the commands of scripts |
| event | `emits`: the engine | `consumes`: a handler, or a comparison with its name |
| table | | `persists`: an insert, update or delete |

A name that only one side has is a gap. It is `inferred`: it stands in the text, and
nothing confirms it. A command whose name is put together while the program runs is
listed by file, and not guessed. A link does not prove that a feature works.

## Operations

`operations.json` holds what the product has to be able to do: the 31 domains of
[#9773](https://github.com/Tristan578/project-forge/issues/9773), their requirements,
and the 394 operations that those name, each with the issue that delivers it and the
one that accepts it. `npm run observatory:operations` writes it from the tables in the
issues, with the GitHub CLI, and stops when they do not agree. Do not edit it by hand.

Each requirement is a planned capability, so it is in the inventory before a file is.
For each operation, the inventory lists the files that name its ID: manual controls
(`web/src/components/`), the assistant, other source, and tests. To connect a test or
a control to an operation, write the ID there, as in `describe('... (ai.FR-1.OP-01)')`.
An operation without a file is pending. A name proves nothing about its behaviour.

## Artifacts

`inventory.json` contains the schema version, coverage scopes, accounting,
capabilities, exclusions, uncovered paths, structural gaps, aliases, the links,
the operations, and the commit that they were read from. `unmapped-report.md` summarizes those findings for review, including missing
or incorrectly attributed primary owners and alias problems.

Reports render filenames and configuration strings as literal text so unusual
names cannot introduce Markdown headings or table columns. Output ordering is
stable and contains no timestamps; identical inputs produce identical artifacts.

After a change to the rules, run the tests and inspect both artifacts.

## Remaining work

Enforcement of the inventory in CI, and the named sub-operations of each operation with
their schemas and fixtures, remain part of #9752. Most capabilities are extracted from the
folders and are waiting for a review.
