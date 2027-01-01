# Bridge reply policy

## Composition

Import `replyFacts` from `src/core/api/compose/m5-reply`. After routing, supply
the live run, integration ID, selected account ID, original vendor tool name,
final arguments without the account selector, and the catalogue's
`recipientArgs` and `replyTool`. Merge the result with the current grant and
classes in the synchronous integration decision. Keep the effective account
and arguments identical at dispatch. Never cache this decision.

The normal policy still controls the send flag, ask-first and explicit rules.
The exception requires a running local native bridge turn. Other deliveries
need verified account provenance before they can qualify. The pipeline writes
the audit reservation, send first use and recipient hash in one transaction.
A dry evaluation reserves nothing. The rolling hour includes outstanding
pre-authorisations across the agent's tools and accounts.

## Evidence

- `m5-rp-scope-red` reproduced the missing conversation ID on a delivered
  run. `m5-rp-scope-green` passed seven checks after fixing both queries.
- `m5-rp-first-red` reproduced the missing first use and recipient records.
  The regression includes rollback and an approval request.
- `m5-rp-binding-red` reported the missing module. With a non-authorising
  fallback, `m5-rp-baseline` failed six behavioural tests. `m5-rp-green1`
  passed 51 tests but exposed a restricted fixture import and a complexity
  warning. `m5-rp-green2` then reproduced an inbound URL suffix collision.
  Exact matching now preserves the original punctuation.
- `m5-rp-green3` passed 94 tests in 10 files with a limit of eight
  workers. Core type checking, lint and the complexity check at 12 passed.
- L09 AC 5, 25, 57, 61 and L16 AC 33 exercise recipient extraction, scoped
  external decisions, protected records, sender binding and reply permission.
  The tests deliver through the engine with a signed agent and a local model.
  They reopen the completed turn for deterministic policy calls. The registry
  lookup in the decision test supplies the grant and tool classes. The
  attachment test seeds the version, step and tool call in the migrated store.

## Remaining checks

Verify the complete dynamic registry and dispatch path on the integrated
tree. No vendor or packaged app was used. Recheck the native Intercom field
mapping and CLI acknowledgements in M6 (L09 AC 76). The producer must
revalidate attachment identity and current content before sending bytes.
Repeat sender isolation, memory and skill filtering, taint propagation,
group delivery and loop suppression with the M7 producers (L09 AC 25, 56,
57, 61, 62, 77 and L16 AC 33, 35, 40). Automation intake currently carries
no delivering account and cannot establish the reply exception.
