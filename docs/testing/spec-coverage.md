# Checking acceptance criteria

`pnpm spec:coverage` checks every numbered criterion in §10 of the documents in
[L00 §7](../spec/logic/L00-overview.md#7-documents), including L24b. A nonzero exit means a
missing test or a failed [L28 §5.9](../spec/logic/L28-testing-quality.md#59-ci-gates-and-speccoverage)
check. The inventory counts distinct criteria. Several tests can cover one criterion.

| Command                              | When to use it                                                                                                           |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `pnpm spec:coverage`                 | Check the full specification. This is the M11 gate.                                                                      |
| `pnpm spec:coverage --report`        | Inspect current gaps, exceptions and marker results without gating.                                                      |
| `pnpm spec:coverage --report --json` | Read the inventory with source locations, test locations and checklist assignments.                                      |
| `pnpm spec:coverage --ratchet`       | During implementation, allow only the remaining gaps in the committed inventory.                                         |
| `pnpm spec:coverage --tighten`       | After adding coverage, validate the ratchet and write the improved inventory. Review and commit its diff with the tests. |

The three modes `--report`, `--ratchet` and `--tighten` are mutually exclusive. Any mode accepts
`--json`. `rows` lists every criterion, `summary` groups by document and `milestones` groups by the
ownership ranges in L00. A shared document appears in each applicable milestone. The `all` group
holds cross-cutting documents. Use `counts` for global totals. A milestone group is an aid to
planning, since L00 assigns entire documents and individual criteria can span milestones.

[The ratchet](spec-coverage.json) records the total count per document and the numbers already
named in tests or covered by valid exceptions. It rejects losing any named test, removing a
criterion, losing an exception without replacing it or adding a gap. The registry, tag, marker,
checklist and deferral checks run in both gating modes.

## Link a test

Name the criterion in the declaration, for example `it('L04 AC 9: sends the effort to the fake provider', …)`.
Name multiple criteria only if the test exercises each one. Check the assertions and run the
suite on every required platform. A name records a link to the test. It cannot establish that the
test passes, exercises every branch or ran on this machine.

The scanner reads TypeScript syntax trees for the test files selected by the Vitest and Playwright
projects. That includes the projects that only a job of their own runs: `ssh`, `ssh-windows` and
`helpers` (R5359). Keep `scripts/spec-coverage/titles.ts` and its tests in sync with those configurations.
It reads `it` and `test` titles, including literal portions of template strings and parameterised
tests. A suite title containing a complete reference applies to its individual tests. Keep both
document and number in the same title. Legacy forms like `L24b-AC7`, `L01 §10.14`, `L04 AC 1, 2` and
`L26 §5.1 (AC 1)` are recognised.

Comments, example strings, variable ids, pending cases, explicit skips and deferral lists earn no
credit. A runner-dependent conditional can still name a test. Static discovery does not run
conditionals or collect tests dynamically. This lets a Linux report include tests intended for
other systems without loading a live provider, Electron or native helpers.

## Record an exception

- Assign a real-machine check only to a criterion carrying `[manual]`, `[macos-ci]` or
  `[windows-ci]`. List the full id in the Criteria column of the corresponding
  [manual checklist](manual-checklist.md) row. Every `[manual]` criterion needs an assignment.
  A separate `[linux-ci]` part still requires a named test. The release log records actual results.
- [Deferrals](ac-deferrals.json) are an array of objects with `criterion` in the form `L04 AC 9`,
  `milestone` in the form `M2` and a non-empty `reason`. Use a deferral only when the target
  milestone exists in the [plan](../plan/logic-phase.pt-BR.md) and has a dated closing record.
  Remove the entry when adding a test. Future work stays visible in the gap list.
- Record each `m<N>-verify` or `verify at M<N>` marker in the [verification log](verify-log.md).
  Its index row has four cells. Use the normalised marker, the current `Lxx:line` location, a
  Markdown link to the evidence and a result beginning with `Verified ` or `Not verifiable here. `
  followed by what was checked or the specific blocker. Update the index when editing the source.
  Closing a milestone requires all its marker rows. The M11 gate requires all markers across all
  milestones. Keep the detailed observations under the index.

## Write checkable specification text

Use consecutive, top-level numbered criteria. Put manual substeps in a separate subsection,
as in L05 §10.1. Use L28 §1 environment tags explicitly. Fenced code examples stay outside the
criterion count.

- State domain events in the document's events table or a list beginning with `Emitted:` or
  `Domain events:`. Name individual events as `domain event ` followed by the backticked id.
  L18 §2.6 owns domain events. L06 §3.4 owns the separate session log.
- Declare errors in a `Code` table or an explicit `Error codes defined here:` list. Use procedure
  `Errors` cells or `error code` followed by a backticked id for references. Modules that already
  declare their own failures in §3 or §6 use the ownership map in `references.ts`. A cross-module
  use cannot define a second owner's error.
- Reference an L26 key with the word `setting` followed by the backticked key, or list it in a
  Settings keys table. L26 §5.1 includes removed keys. For each numeric range, include the
  registered key, a backticked table column or the word `fixed` in the same sentence or table row.

These checks recognise the documented Markdown forms. A reviewer still needs to inspect prose,
test assertions, evidence and ownership changes. Run `pnpm exec vitest run --project node test/lint/spec-coverage.test.ts test/lint/spec-references.test.ts` when changing the formats.
