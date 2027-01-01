# M4 implementation team

Read the [breakdown](m4-work-breakdown.md) §3 for individual acceptance criteria and §4 for
cross-module security. The ledger assigns 186 previously uncovered criteria, including inherited
variants. Use the actual L-doc for the complete rule. The freeze is a baseline for implementation.
A declared procedure or module interface is not evidence that the desktop can use it.

## Starting point and ownership

Use a clean isolated branch based directly on the integration commit. Verify its identity and status
before installing dependencies from the frozen lockfile. Only the coordinator edits contracts,
migration history, dependencies, shared configuration, composition and coverage baselines.
Communicate mismatches immediately. Keep files focused, use the existing clock and id generators,
return catalogued errors and translate new keys in both locales. Use the public index of each Core
module. Do not introduce new public paths across privilege boundaries.

The [integration freeze](m4-work-breakdown.md#2-coordinator-freeze-before-wave-1)
at `39b4395a` contains the contract from `373554a5`, six migrations from `24720857`
and module ports through `6bb0bc4a`.
The 0.5.0 contract adds 90 paths, with owners listed below. Route handlers delegate to
`ContextService` from the contracts package. In the absence of a service they deliberately
raise `rpc.not_found` and omit the capability. The scope also includes two older storage procedures. Use the parsed input and
the authenticated caller, including the client id for single-use grants. Return a real change
sequence for each command. Private bridge calls have their own input and result parsers.
Keep stream offsets in decoded bytes. The caller's principal always comes from transport.

| Wave | Package and decisions                           | Implementation boundary                                                                                                                                       |
| ---- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | D · R270                                        | Agent accounting, reservations, recount, cache eviction, reusable archive validation and storage jobs. Expose AgentAccounting via storage.                    |
| 1    | E · R271                                        | Memory embedding and OCR worker, pinned manifest, space lifetime and the one retrieval implementation used by both corpora. Expose Embeddings through memory. |
| 1    | U · R272                                        | Uploads, blob visibility and bounded streams, attachments, conversions, avatar and voice. Expose UploadsModule.                                               |
| 2    | M · R273                                        | Memory lifecycle, consolidation, policies, tools' memory ports, import and recall. Compose the memory service with E.                                         |
| 2    | S · R274                                        | Skills, materialization, versions, grants, user review and templates. Implement the existing agent SkillsPort.                                                |
| 2    | A · R275                                        | Artifact ownership and snapshots, safe OS operations, discovery, rescans and registration of tool writes.                                                     |
| 3    | K · R276                                        | Knowledge items, connectors, worker ingestion, approved source access, freshness, retrieval and citations.                                                    |
| 3    | I · R277                                        | Agents export and import, archive jobs, staged reviews, engine history and deletion.                                                                          |
| 3    | F · R278                                        | Protocol registration, frame navigation, file drops, path grants and private bridge handlers.                                                                 |
| 4    | X · R279                                        | Context assembly and compaction, snapshots and accounting, runner queue boundaries and model changes.                                                         |
| 4    | T · R280                                        | Tool registry and policies, provider-native search, snippet projection, attachment and artifact actions.                                                      |
| 4    | P · R281                                        | Legacy preference reader, key-specific filtering and import evidence.                                                                                         |
| 5–6  | Transport and desktop · assigned at integration | Dual contract tests, mock handlers, renderer stores, screens and end-to-end checks.                                                                           |

The numbered decision for a package records its first implementation choice. Request further
identifiers when needed. Stage only the exact files belonging to the change. Update the L-doc
and decision ledger in the same commit as each decision. No changes to other branches or remotes.
After each wave the coordinator integrates and checks one branch at a time.

## Transaction and data boundaries

Follow [ADR 0030](../adr/0030-context-boundaries.md). Pass a WriteTx into mutations, never
start an inner transaction and never await while holding the writer. Prepare and verify files
before committing ownership. A reservation must cover the whole write including output written
by another active run. Exercise loss of access, duplicate claim, rollback and restart.
Use `publishEvent` for M4 events. Its dependencies are the existing event store and domain bus.
For skills only agent authors are stored. Append the existing feed topics inside the owner
transaction. Redact before persistence. Send no credentials, raw network responses, unfiltered
errors, document text in event payloads or disk paths across the renderer boundary except for
explicitly contracted user picks and results.

Model downloads and OCR are separately consented. Test with pinned fixture hashes, fake
providers, clocks and temporary profiles before measuring the actual worker. A real download
must never run as part of application boot, the default test suite or an unapproved model switch.
Use the approved network funnel. Check current permission and principal before every blob read.
Use the shared policies and bootstrap for frame output. Do not run scripts from imported content.

## Evidence and integration

Serialize every resource-intensive command including installs, builds, formatters and suites.
Retain a log and exact exit status. Run targeted tests and strict TypeScript checks on each branch.
Use concrete titles such as `L14 AC 3` only when the test exercises the criterion. Diagnostic
failures must be reproduced before fixing them. Verify rollback, restart and actual composition
with the production router and fake services at the external boundary. Any test needing another
package must be named in the handoff, with its owner. Keep a clear distinction between verified
behavior, typed refusals, remaining wiring and unavailable platform evidence.

Report the commit, affected modules, decisions, commands and counts, implementation entry points,
tests still due in composition and any unverified extension, platform or provider claims.
The coordinator checks the evidence and completes §5 of the breakdown before declaring closure.
